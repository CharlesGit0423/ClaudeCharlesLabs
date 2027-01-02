import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asReader, asUser, type Db } from '../db.ts';
import { AppError, round2 } from '../util.ts';
import { COMPLETE, lastRuns, runWorker, workerState } from './worker.ts';

const MARKETS = ['US', 'SG', 'HK', 'JP'] as const, Rule = z.enum(['trade', 'long']);
/** Yahoo writes Hong Kong codes with four digits: 700.HK is 0700.HK. */
const Symbol = z.string().trim().toUpperCase().regex(/^[A-Z0-9.\-]{1,15}$/, 'Use a Yahoo symbol such as D05.SI').transform((s) => /^\d{1,3}\.HK$/.test(s) ? s.padStart(7, '0') : s);
const List = z.object({ id: z.uuid() }), ListName = z.object({ name: z.string().trim().min(1).max(80) });
/** Shares trading under this much a day (S$) are left out of Setups. */
const MIN_TURNOVER = 1e6;

/** A share's newest close and scores. `s` is tg_instruments. */
const LATEST = `
  left join lateral (select trade_date, close from tg_prices where symbol = s.symbol order by trade_date desc limit 1) p on true
  left join lateral (select case when s.currency = 'SGD' then 1 else (select rate_to_sgd from tg_fx where base = s.currency order by rate_date desc limit 1) end as rate) fx on true`;
const sgd = (close: number | null, rate: number | null) => close === null || rate === null ? null : round2(close * rate);

const ema = (xs: number[], n: number) => { const out: (number | null)[] = []; let e = 0; xs.forEach((x, i) => { e = i < n ? e + x / n : x * 2 / (n + 1) + e * (1 - 2 / (n + 1)); out.push(i < n - 1 ? null : e); }); return out; };
const sma = (xs: number[], n: number) => { let t = 0; return xs.map((x, i) => { t += x - (i >= n ? xs[i - n] : 0); return i < n - 1 ? null : t / n; }); };
const tidy = (x: number | null) => x === null ? null : Number(x.toPrecision(7));

async function accepted(req: FastifyRequest) {
  const ok = await asUser(req.ctx, async (c) => (await c.query('select 1 from tg_settings where accepted_at is not null')).rowCount);
  if (!ok) throw new AppError(403, 'Read and accept the notice on the TradeGuard page first.', 'disclaimer');
}

export async function tradeguardRoutes(app: FastifyInstance) {
  app.get('/status', async (req) => {
    const last = await lastRuns();
    return asReader(req.ctx, async (c) => {
      const markets = (await c.query(`select m as market, count(s.symbol) filter (where s.active) as shares, max(p.trade_date) as as_of_date from unnest($1::text[]) m left join tg_instruments s on s.market = m left join lateral (select trade_date from tg_prices where symbol = s.symbol order by trade_date desc limit 1) p on true group by m`, [MARKETS])).rows;
      const runs = (await c.query(`select distinct on (kind) kind, started_at, finished_at, ok, failed, error, ${COMPLETE} as complete from tg_runs where kind <> 'share' order by kind, started_at desc`)).rows;
      return { accepted: !!(await c.query('select 1 from tg_settings where user_id = app_user() and accepted_at is not null')).rowCount, worker: workerState(), markets: Object.fromEntries(markets.map(({ market, ...m }) => [market, m])), runs: Object.fromEntries(runs.map(({ kind, ...r }) => [kind, { ...r, last_ok: last[kind as 'asia'] }])) };
    });
  });
  app.post('/accept', async (req) => asUser(req.ctx, async (c) => { await c.query('insert into tg_settings (user_id, household_id, accepted_at) values ($1, $2, now()) on conflict (user_id) do update set accepted_at = coalesce(tg_settings.accepted_at, now())', [req.ctx.userId, req.ctx.householdId]); return { ok: true }; }));

  await app.register(async (r) => {
    r.addHook('preHandler', accepted);

    r.get('/markets/:market/top-setups', async (req) => {
      const { market } = z.object({ market: z.enum(MARKETS) }).parse(req.params), q = z.object({ rule: Rule.default('trade'), limit: z.coerce.number().int().min(1).max(50).default(10), min_score: z.coerce.number().int().min(0).max(100).default(0) }).parse(req.query);
      return asReader(req.ctx, async (c) => {
        // A share that stopped trading keeps its last score, so anything over a week behind the market is left out.
        const { rows } = await c.query(`
          with newest as (select max(x.trade_date) d from tg_scores x join tg_instruments s using (symbol) where s.market = $1),
          latest as (select distinct on (x.symbol) x.* from tg_scores x join tg_instruments s using (symbol), newest where s.market = $1 and s.active and x.rule = $2 and x.trade_date >= newest.d - 7 order by x.symbol, x.trade_date desc)
          select s.symbol, s.name, s.currency, s.sector, p.close, fx.rate, x.score, x.regime, x.valuation_label, x.trade_date, (select d from newest) as newest
          from latest x join tg_instruments s using (symbol) ${LATEST}
          cross join lateral (select avg(close * volume) t from (select close, volume from tg_prices where symbol = s.symbol order by trade_date desc limit 20) z) v
          where x.score >= $3 and (fx.rate is null or v.t * fx.rate >= $4) order by x.score desc, s.symbol limit $5`, [market, q.rule, q.min_score, MIN_TURNOVER, q.limit]);
        const as_of_date = rows[0]?.newest ?? (await c.query('select max(x.trade_date) d from tg_scores x join tg_instruments s using (symbol) where s.market = $1', [market])).rows[0].d;
        return { market, rule: q.rule, as_of_date, disclaimer_tag: 'INFORMATIVE_ONLY', items: rows.map((x) => ({ symbol: x.symbol, name: x.name, sector: x.sector, currency: x.currency, close_native: x.close, close_sgd: sgd(x.close, x.rate), setup_score: x.score, regime: x.regime, valuation_label: x.valuation_label, trade_date: x.trade_date })) };
      });
    });

    const find = async (c: Db, symbol: string) => {
      const { rows: [s] } = await c.query(`select s.symbol, s.name, s.market, s.currency, s.lot_size, s.sector, s.industry, p.close, p.trade_date, fx.rate, f.as_of as figures_as_of from tg_instruments s ${LATEST} left join tg_fundamentals f on f.symbol = s.symbol where s.symbol = $1 and s.active`, [symbol]);
      if (!s) throw new AppError(404, 'TradeGuard does not follow that share yet.');
      const scores = (await c.query(`select distinct on (rule) rule, trade_date, score, status, regime, valuation_label, parts->'parts' as parts, parts->'missing' as missing from tg_scores where symbol = $1 order by rule, trade_date desc`, [symbol])).rows;
      const { close, rate, ...rest } = s;
      return { ...rest, close_native: close, close_sgd: sgd(close, rate), disclaimer_tag: 'INFORMATIVE_ONLY', scores: Object.fromEntries(scores.map(({ rule, ...x }) => [rule, x])) };
    };
    const Share = z.object({ symbol: Symbol });
    r.get('/shares/:symbol', async (req) => asReader(req.ctx, (c) => find(c, Share.parse(req.params).symbol)));
    /** Prices here are adjusted for splits only, so they match what was paid. */
    r.get('/shares/:symbol/prices', async (req) => asReader(req.ctx, async (c) => {
      const { rows } = await c.query('select trade_date as date, open, high, low, close, volume from tg_prices where symbol = $1 order by 1', [Share.parse(req.params).symbol]), x = rows.map((b) => b.close), e = ema(x, 21), a = sma(x, 50), b = sma(x, 200);
      return rows.map((p, i) => ({ ...p, ema21: tidy(e[i]), sma50: tidy(a[i]), sma200: tidy(b[i]) }));
    }));
    r.post('/shares', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
      const { symbol } = Share.parse(req.body), known = await asReader(req.ctx, (c) => find(c, symbol).catch((e) => { if (e.status === 404) return null; throw e; }));
      if (known) return known;
      await runWorker('share', symbol);
      return asReader(req.ctx, (c) => find(c, symbol));
    });

    r.get('/watchlists', async (req) => asReader(req.ctx, async (c) => {
      const lists = (await c.query('select w.id, w.name, w.owner_id = app_user() as mine, u.display_name as owner from tg_watchlists w join users u on u.id = w.owner_id order by mine desc, w.created_at')).rows;
      const items = (await c.query(`select i.watchlist_id, i.symbol, i.rule, i.note, s.name, s.market, s.currency, p.close as close_native, p.trade_date, x.score, x.status, x.regime, x.valuation_label from tg_watchlist_items i join tg_instruments s using (symbol) ${LATEST}
        left join lateral (select * from tg_scores z where z.symbol = s.symbol and z.rule = i.rule order by trade_date desc limit 1) x on true order by i.added_at`)).rows;
      return lists.map((w) => ({ ...w, items: items.filter((i) => i.watchlist_id === w.id).map(({ watchlist_id, ...i }) => i) }));
    }));
    r.post('/watchlists', async (req) => { const b = ListName.parse(req.body); return asUser(req.ctx, async (c) => (await c.query('insert into tg_watchlists (household_id, owner_id, name) values ($1, $2, $3) returning id, name', [req.ctx.householdId, req.ctx.userId, b.name])).rows[0]); });
    const own = async (c: Db, sql: string, args: unknown[]) => { const x = await c.query(sql, args); if (!x.rowCount) throw new AppError(404, 'Not found, or it is not yours to change.'); return { ok: true }; };
    r.patch('/watchlists/:id', async (req) => { const { id } = List.parse(req.params), b = ListName.parse(req.body); return asUser(req.ctx, (c) => own(c, 'update tg_watchlists set name = $2 where id = $1', [id, b.name])); });
    r.delete('/watchlists/:id', async (req) => asUser(req.ctx, (c) => own(c, 'delete from tg_watchlists where id = $1', [List.parse(req.params).id])));
    r.post('/watchlists/:id/items', async (req) => {
      const { id } = List.parse(req.params), b = z.object({ symbol: Symbol, rule: Rule.default('trade'), note: z.string().trim().max(500).nullish() }).parse(req.body);
      return asUser(req.ctx, async (c) => {
        await own(c, 'select 1 from tg_watchlists where id = $1', [id]); await find(c, b.symbol);
        return own(c, 'insert into tg_watchlist_items (watchlist_id, symbol, rule, note) values ($1, $2, $3, $4) on conflict (watchlist_id, symbol) do update set rule = excluded.rule, note = excluded.note', [id, b.symbol, b.rule, b.note || null]);
      });
    });
    r.delete('/watchlists/:id/items/:symbol', async (req) => { const p = List.extend({ symbol: Symbol }).parse(req.params); return asUser(req.ctx, (c) => own(c, 'delete from tg_watchlist_items where watchlist_id = $1 and symbol = $2', [p.id, p.symbol])); });

    r.post('/refresh', async (req) => {
      const state = workerState();
      if (state === 'off') throw new AppError(503, 'Market data is turned off on this computer (MARKET_DATA=none).');
      if (state === 'not_installed') throw new AppError(503, 'TradeGuard needs Python. Run npm run setup:trade on the computer the app runs on.');
      if (state === 'running' || await asReader(req.ctx, async (c) => (await c.query(`select 1 from tg_runs where kind in ('asia','us') and started_at > now() - interval '10 minutes'`)).rowCount)) throw new AppError(429, 'Prices were updated in the last 10 minutes, or are being updated now.');
      void (async () => { for (const k of ['asia', 'us'] as const) try { await runWorker(k); } catch (e) { console.warn(`TradeGuard: ${(e as Error).message}`); } })();
      return { ok: true };
    });
  });
}
