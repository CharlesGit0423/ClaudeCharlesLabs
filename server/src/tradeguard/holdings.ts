import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asReader, asUser, type Ctx, type Db } from '../db.ts';
import { DateStr } from '../ledger.ts';
import { fxToSgd } from '../market.ts';
import { addDays, AppError, diffDays, round2 } from '../util.ts';
import { againstIndex, replay, valueNow } from './ledger.ts';
import { lockHolding, sameSplit, settle, splitsOf, toEvents } from './sync.ts';
import { runWorker } from './worker.ts';

const INDEX: Record<string, [string, string]> = { US: ['^GSPC', 'S&P 500'], SG: ['^STI', 'Straits Times Index'], HK: ['^HSI', 'Hang Seng Index'], JP: ['^N225', 'Nikkei 225'] };
/** Yahoo writes Hong Kong codes with four digits: 700.HK is 0700.HK. */
export const Symbol = z.string().trim().toUpperCase().regex(/^[A-Z0-9.\-]{1,15}$/, 'Use a Yahoo symbol such as D05.SI').transform((s) => /^\d{1,3}\.HK$/.test(s) ? s.padStart(7, '0') : s);
const Id = z.object({ id: z.uuid() }), TagIn = z.enum(['trade', 'long']), Why = z.string().trim().min(10, 'Write at least 10 characters').max(1000), Amount = z.number().min(0).max(1e10), Units = z.number().positive().max(1e9), Rate = z.number().positive().max(1e4).nullish();
const Trade = z.object({ symbol: Symbol, tag: TagIn, side: z.enum(['bought', 'sold']), date: DateStr, units: Units, price: Amount, fees_sgd: Amount.nullish(), fx_rate: Rate, note: z.string().trim().max(500).nullish(), wrong_if: Why.nullish() });
const Fee = z.object({ pct: z.number().min(0).max(10), min: z.number().min(0).max(1000) });
const Limits = z.object({ risk_pct: z.number().positive().max(100), trades_per_day: z.number().int().min(1).max(1000), day_loss_sgd: z.number().positive().max(1e9), spare_cash_sgd: Amount.nullable(), fees: z.object({ US: Fee, SG: Fee, HK: Fee, JP: Fee }) }).partial();
const EventIn = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dividend'), date: DateStr, gross: Amount, tax_withheld: Amount.default(0), fx_rate: Rate }),
  z.object({ kind: z.literal('split'), date: DateStr, ratio: z.number().min(1e-4).max(1e4) }),
  z.object({ kind: z.literal('adjustment'), date: DateStr, units: z.number().min(0).max(1e9), price: Amount, fx_rate: Rate }),
]);
type TradeIn = z.infer<typeof Trade>;
const sgdText = (n: number) => `S$${Math.abs(n).toLocaleString('en-SG', { maximumFractionDigits: 2 })}`;

/** How many units can fall by twice the usual daily range without losing more than the limit, in whole lots. */
export const sizeLimit = (o: { capital: number; riskPct: number; atr: number; fx: number; lot: number }) => Math.floor(o.capital * o.riskPct / 100 / (2 * o.atr * o.fx) / o.lot + 1e-9) * o.lot;
/** Wilder's 14-day average range. Null until there are enough days. */
async function atr(c: Db, symbol: string) {
  const b = (await c.query('select high, low, close from tg_prices where symbol = $1 order by trade_date', [symbol])).rows, r = b.slice(1).map((x, i) => Math.max(x.high - x.low, Math.abs(x.high - b[i].close), Math.abs(x.low - b[i].close)));
  if (r.length < 14) return null;
  return r.slice(14).reduce((a, x) => (a * 13 + x) / 14, r.slice(0, 14).reduce((a, x) => a + x, 0) / 14);
}
const settings = async (c: Db) => (await c.query('select risk_pct, trades_per_day, day_loss_sgd, spare_cash_sgd, fees from tg_settings where user_id = app_user()')).rows[0];
const weekdays = (from: string, to: string) => { let n = 0; for (let d = addDays(from, 1); d <= to && n < 99; d = addDays(d, 1)) if (![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) n++; return n; };

/** Every holding the caller can see, worked out from its events. */
async function load(c: Db, x: Ctx, id?: string) {
  const rows = (await c.query(`select h.id, h.symbol, h.tag, h.wrong_if, h.cost_estimated, h.owner_id = app_user() as mine, u.display_name as owner, i.name, i.market, i.lot_size, a.id as asset_id, a.currency, a.quantity, a.unit_price, a.price_date, fx_on(a.currency, current_date) as rate, s.score, s.status as score_status, s.regime, s.valuation_label
    from tg_holdings h join assets a on a.id = h.asset_id join tg_instruments i on i.symbol = h.symbol join users u on u.id = h.owner_id
    left join lateral (select * from tg_scores z where z.symbol = h.symbol and z.rule = h.tag order by trade_date desc limit 1) s on true
    where $1::uuid is null or h.id = $1 order by a.quantity = 0, i.name, h.tag`, [id ?? null])).rows;
  const events = (await c.query('select * from tg_events where holding_id = any($1) order by event_date desc, created_at desc', [rows.map((r) => r.id)])).rows;
  return rows.map(({ rate, quantity, ...h }) => {
    const mine = events.filter((e) => e.holding_id === h.id), p = replay(toEvents(mine)), v = rate === null ? null : valueNow({ ...p, units: quantity }, h.unit_price, rate);
    return { h, rate, events: mine, p, item: { ...h, units: quantity, avg_price: p.avgPrice, cost_sgd: p.costSgd, value_native: round2(quantity * h.unit_price), value_sgd: v && v.valueSgd, unrealised_sgd: v && v.unrealisedSgd, price_part_sgd: v && v.priceSgd, currency_part_sgd: v && v.currencySgd, fees_part_sgd: v && v.feesSgd, realised_sgd: p.realisedSgd, dividends_sgd: p.dividendsSgd, stale: quantity > 0 && weekdays(h.price_date, x.today) > 5 } };
  });
}
const shown = ({ household_id, owner_id, visibility, created_at, ...e }: any) => e;
const tagged = (t: string) => t === 'long' ? 'long-term' : 'trade';
/** Yahoo dates a dividend by its ex-date and the owner by the day it was paid, often weeks later. */
const typedFor = (e: any, all: any[]) => { const t = e.kind === 'dividend' && all.find((o) => o.kind === 'dividend' && o.source === 'owner' && o.event_date >= e.event_date && diffDays(o.event_date, e.event_date) <= 100); return t ? { event_date: t.event_date, gross: t.gross } : null; };
const ask = (l: Awaited<ReturnType<typeof load>>) => l.filter((r) => r.h.mine).flatMap((r) => r.events.filter((e) => e.status === 'pending').map((e) => ({ ...shown(e), typed: typedFor(e, r.events), symbol: r.h.symbol, name: r.h.name, currency: r.h.currency }))).sort((a, b) => a.event_date < b.event_date ? -1 : 1);

/** Undoes everything done so far and still returns the answer. */
class Rollback { constructor(public out: any) {} }

async function record(c: Db, x: Ctx, b: TradeIn, i: any, fx: number, notes: string[]) {
  const set = await settings(c), fees = b.fees_sgd ?? round2(Math.max(set.fees[i.market].min, b.units * b.price * fx * set.fees[i.market].pct / 100)), warnings = [...notes];
  const before = (await load(c, x)).filter((r) => r.h.mine), held = round2(before.reduce((a, r) => a + (r.item.value_sgd ?? 0), 0)), capital = round2(held + (set.spare_cash_sgd ?? 0));
  let id = before.find((r) => r.h.symbol === b.symbol && r.h.tag === b.tag)?.h.id;
  // The same share typed under Wealth may already include this trade.
  const loose = (await c.query(`select a.symbol, a.quantity, a.kind from assets a where a.owner_id = app_user() and a.kind in ('stock','fund') and a.quantity > 0 and a.symbol is not null and not exists (select 1 from tg_holdings h where h.asset_id = a.id)`)).rows.filter((a) => Symbol.safeParse(a.symbol).data === b.symbol), count = loose.reduce((n, a) => n + a.quantity, 0).toLocaleString('en-SG', { maximumFractionDigits: 6 });
  if (!id && loose.some((a) => a.kind === 'stock')) throw new AppError(409, `Wealth already has ${count} units of ${i.name}. Tag them first under “Needs a tag” on the Holdings page, then record this trade. Otherwise they could count twice.`);
  if (loose.length) warnings.push(`Wealth also has ${count} units of this share without a tag. If this trade is already in them, it counts twice.`);
  if (!id) {
    if (b.side === 'sold') throw new AppError(422, `There is no ${tagged(b.tag)} holding of ${i.name} to take this from.`);
    if (!b.wrong_if) throw new AppError(422, 'Write what would prove you wrong, in at least 10 characters.');
    const { rows: [a] } = await c.query(`insert into assets (household_id, owner_id, kind, name, symbol, currency, quantity, unit_price) values ($1,$2,'stock',$3,$4,$5,0,$6) returning id`, [x.householdId, x.userId, i.name, i.symbol, i.currency, b.price]);
    id = (await c.query('insert into tg_holdings (household_id, owner_id, asset_id, symbol, tag, wrong_if) values ($1,$2,$3,$4,$5,$6) returning id', [x.householdId, x.userId, a.id, i.symbol, b.tag, b.wrong_if])).rows[0].id;
  }
  await lockHolding(c, id!);
  const { rows: [e] } = await c.query('insert into tg_events (household_id, owner_id, holding_id, kind, event_date, units, price, fx_rate, fees_sgd, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [x.householdId, x.userId, id, b.side, b.date, b.units, b.price, fx, fees, b.note || null]);
  const p = await settle(c, id), splits = (await c.query(`select event_date as date, ratio from tg_events where holding_id = $1 and kind = 'split' and status = 'applied' and event_date > $2 order by 1`, [id, b.date])).rows, later = splits.reduce((m: number, s: any) => m * s.ratio, 1);
  const sale = p.sales.find((s) => s.id === e.id);

  // Saved prices are restated after a split, so a price typed from an old contract note should be `later` times the saved one.
  const { rows: [q] } = await c.query('select close from tg_prices where symbol = $1 and trade_date <= $2 and trade_date > $2::date - 6 order by trade_date desc limit 1', [b.symbol, b.date]), off = (p: number) => Math.abs(b.price / p - 1);
  // Prices are kept for 420 days. For an older trade only the owner can tell.
  const restated = Math.abs(later - 1) > .25 && (!q || off(q.close) < .25 && off(q.close * later) > .25);
  if (q && !restated && off(q.close * later) > .25) warnings.push('The price is more than 25% away from that day’s close. Check the price and the date.');

  const today = (await c.query(`select count(*) n from tg_events where owner_id = app_user() and kind in ('bought','sold') and event_date = $1`, [b.date])).rows[0].n;
  if (today > set.trades_per_day) warnings.push(`That makes ${today} trades on this day. Your limit is ${set.trades_per_day}.`);
  const rest = before.filter((r) => r.h.id !== id).flatMap((r) => r.p.sales), day = round2([...rest, ...p.sales].filter((s) => s.date === b.date).reduce((a, s) => a + s.profitSgd, 0));
  if (sale && -day > set.day_loss_sgd) warnings.push(`Losses realised on this day come to ${sgdText(day)}. Your limit is ${sgdText(set.day_loss_sgd)}.`);
  let limit = null, share_of_capital_pct = null;
  if (b.side === 'bought' && b.tag === 'trade') {
    const range = await atr(c, b.symbol);
    if (range && capital) {
      limit = { units: sizeLimit({ capital, riskPct: set.risk_pct, atr: range, fx, lot: i.lot_size }), lot: i.lot_size, capital_sgd: capital, spare_cash_entered: set.spare_cash_sgd !== null, risk_pct: set.risk_pct };
      if (b.units * later > limit.units) warnings.push(limit.units ? `This is more than the ${limit.units.toLocaleString('en-SG')} units that keep the loss within ${set.risk_pct}% of capital if the price falls by twice its usual daily range.` : `Even one lot (${i.lot_size}) could lose more than ${set.risk_pct}% of capital if the price falls by twice its usual daily range.`);
    }
  } else if (b.side === 'bought') {
    const worth = (before.find((r) => r.h.id === id)?.item.value_sgd ?? 0) + b.units * b.price * fx;
    share_of_capital_pct = round2(worth / (set.spare_cash_sgd === null ? held + b.units * b.price * fx : Math.max(capital, worth)) * 100);
  }
  return { holding_id: id, event_id: e.id, units: p.units, units_today: round2(b.units * later * 1e4) / 1e4, avg_price: p.avgPrice, fx_rate: fx, fees_sgd: fees, profit_sgd: sale?.profitSgd ?? null, splits, later, restated, price_known: !!q, limit, share_of_capital_pct, warnings };
}

export async function holdingRoutes(r: FastifyInstance) {
  const past = (x: Ctx, d: string) => { if (d > x.today) throw new AppError(422, 'The date cannot be in the future.'); };
  const findShare = async (x: Ctx, symbol: string) => { const i = await asReader(x, async (c) => (await c.query('select * from tg_instruments where symbol = $1', [symbol])).rows[0]); if (!i) throw new AppError(422, 'TradeGuard does not follow that share yet. Look it up first.'); return i; };
  const mine = async (c: Db, id: string) => { const { rows: [h] } = await c.query('select h.*, a.currency from tg_holdings h join assets a on a.id = h.asset_id where h.id = $1', [id]); if (!h) throw new AppError(404, 'Not found, or it is not yours to change.'); return h; };
  const event = async (c: Db, id: string) => { const { rows: [e] } = await c.query('select e.*, a.currency from tg_events e join tg_holdings h on h.id = e.holding_id join assets a on a.id = h.asset_id where e.id = $1', [id]); if (!e) throw new AppError(404, 'Not found, or it is not yours to change.'); return e; };

  r.get('/holdings', async (req) => asReader(req.ctx, async (c) => {
    const l = await load(c, req.ctx), own = l.filter((r) => r.h.mine).map((r) => r.item), sum = (k: 'value_sgd' | 'unrealised_sgd' | 'realised_sgd' | 'dividends_sgd' | 'cost_sgd') => round2(own.reduce((a, i) => a + (i[k] ?? 0), 0)), { spare_cash_sgd } = await settings(c);
    return { items: l.map((r) => r.item), totals: { value_sgd: sum('value_sgd'), unrealised_sgd: sum('unrealised_sgd'), realised_sgd: sum('realised_sgd'), dividends_sgd: sum('dividends_sgd'), spare_cash_sgd, capital_sgd: round2(sum('value_sgd') + (spare_cash_sgd ?? 0)) }, missing_fx: [...new Set(own.filter((i) => i.units && i.value_sgd === null).map((i) => i.currency))], questions: ask(l) };
  }));
  /** Shares entered under Wealth that TradeGuard could look after. */
  r.get('/holdings/untagged', async (req) => asUser(req.ctx, async (c) => (await c.query(`select a.id, a.name, a.symbol, a.quantity, a.unit_cost, a.currency from assets a where a.owner_id = app_user() and a.kind = 'stock' and a.quantity > 0 and (a.symbol !~ '\\.' or a.symbol ~ '\\.(SI|HK|T)$') and not exists (select 1 from tg_holdings h where h.asset_id = a.id) order by a.name`)).rows));
  r.get('/holdings/:id', async (req) => asReader(req.ctx, async (c) => {
    const l = await load(c, req.ctx, Id.parse(req.params).id); if (!l.length) throw new AppError(404, 'Not found.');
    const { h, events, p, item } = l[0], evs = toEvents(events), from = evs.map((e) => e.date).sort()[0], [symbol, name] = INDEX[h.market];
    const closes = new Map<string, number>((await c.query('select trade_date, close from tg_benchmarks where symbol = $1 and trade_date > $2::date - 15 order by 1', [symbol, from ?? req.ctx.today])).rows.map((b) => [b.trade_date, b.close])), latest = [...closes.values()].at(-1), vs = latest ? againstIndex(evs, closes, h.unit_price, latest) : null, profit = new Map(p.sales.map((s) => [s.id, s.profitSgd]));
    return { ...item, events: events.map((e) => ({ ...shown(e), profit_sgd: profit.get(e.id) ?? null })), against_index: vs && { name, ...vs }, questions: ask(l) };
  }));

  r.post('/holdings/adopt', async (req) => {
    const b = z.object({ asset_id: z.uuid(), tag: TagIn, wrong_if: Why, date: DateStr.nullish(), fx_rate: Rate, unit_cost: Amount.nullish() }).parse(req.body), x = req.ctx, date = b.date ?? x.today; past(x, date);
    const a = await asUser(x, async (c) => (await c.query(`select a.*, h.id as holding from assets a left join tg_holdings h on h.asset_id = a.id where a.id = $1 and a.owner_id = app_user() and a.kind = 'stock' and a.quantity > 0`, [b.asset_id])).rows[0]);
    if (!a) throw new AppError(404, 'Not found.'); if (a.holding) throw new AppError(409, 'TradeGuard already looks after this one.');
    const cost = b.unit_cost ?? a.unit_cost; if (cost === null) throw new AppError(422, 'Enter the average cost per unit.');
    const symbol = Symbol.parse(a.symbol); let i = await asUser(x, async (c) => (await c.query('select * from tg_instruments where symbol = $1', [symbol])).rows[0]);
    if (!i || (!i.full_history && diffDays(x.today, date) > 400)) { await runWorker('share', symbol); i = await findShare(x, symbol); }
    if (i.currency !== a.currency) throw new AppError(422, `${i.name} is priced in ${i.currency}, but Wealth has it in ${a.currency}. Correct the currency and prices under Wealth first.`);
    const fx = b.fx_rate ?? (await fxToSgd(a.currency, date)).rate;
    await todaysRate(x, a.currency);
    return asUser(x, async (c) => {
      // The units in Wealth are today's, so an earlier opening date is put in the units of that day.
      const later = (await splitsOf(c, symbol)).filter((s) => s.date > date).reduce((m, s) => m * s.value, 1);
      if ((await c.query('select 1 from tg_holdings where owner_id = app_user() and symbol = $1 and tag = $2', [symbol, b.tag])).rowCount) throw new AppError(409, `You already have a ${tagged(b.tag)} holding of ${i.name}. Pick the other tag, or record these units there and delete this entry under Wealth.`);
      if (symbol !== a.symbol) await c.query('update assets set symbol = $2 where id = $1', [a.id, symbol]);
      const { rows: [h] } = await c.query('insert into tg_holdings (household_id, owner_id, asset_id, symbol, tag, wrong_if, cost_estimated) values ($1,$2,$3,$4,$5,$6,$7) returning id', [x.householdId, x.userId, a.id, symbol, b.tag, b.wrong_if, !b.fx_rate && a.currency !== 'SGD']);
      await c.query(`insert into tg_events (household_id, owner_id, holding_id, kind, event_date, units, price, fx_rate) values ($1,$2,$3,'opening',$4,$5,$6,$7)`, [x.householdId, x.userId, h.id, date, a.quantity / later, cost * later, fx]);
      await settle(c, h.id); return { holding_id: h.id };
    });
  });

  /** A first share in HKD or JPY would otherwise be valued at the rate of an old trade until the next hourly refresh. */
  const todaysRate = (x: Ctx, currency: string) => fxToSgd(currency, x.today).catch(() => null);
  const save = async (x: Ctx, body: unknown, keep: boolean) => {
    const b = Trade.parse(body), notes: string[] = []; past(x, b.date); let i = await findShare(x, b.symbol);
    if (!i.full_history && diffDays(x.today, b.date) > 400) try { await runWorker('share', b.symbol); i = await findShare(x, b.symbol); } catch { notes.push('Splits from before last year could not be checked yet. They are added when prices next update.'); }
    const fx = b.fx_rate ?? (await fxToSgd(i.currency, b.date)).rate;
    await todaysRate(x, i.currency);
    const go = () => asUser(x, async (c) => { const out = await record(c, x, b, i, fx, notes); if (!keep) throw new Rollback(out); return out; });
    try { return await go().catch((e) => { if (e.code === '23505') return go(); throw e; }); } // two first purchases at once: the second joins the first
    catch (e) { if (e instanceof Rollback) return e.out; throw e; }
  };
  r.post('/trades', async (req) => save(req.ctx, req.body, true));
  /** The same work as recording it, then undone. */
  r.post('/trades/preview', async (req) => save(req.ctx, req.body, false));

  r.post('/holdings/:id/events', async (req) => {
    const { id } = Id.parse(req.params), b = EventIn.parse(req.body), x = req.ctx; past(x, b.date);
    const h = await asUser(x, (c) => mine(c, id)), fx = b.kind === 'dividend' ? b.fx_rate ?? (await fxToSgd(h.currency, b.date)).rate : null;
    if (b.kind === 'dividend' && b.tax_withheld > b.gross) throw new AppError(422, 'Tax cannot be more than the dividend.');
    return asUser(x, async (c) => {
      await lockHolding(c, id); const rows = (await c.query('select * from tg_events where holding_id = $1', [id])).rows, put = (k: string, o: Record<string, unknown>) => c.query(`insert into tg_events (household_id, owner_id, holding_id, kind, event_date, ${Object.keys(o).join(', ')}) values ($1,$2,$3,$4,$5,${Object.keys(o).map((_, i) => `$${i + 6}`).join(',')})`, [x.householdId, x.userId, id, k, b.date, ...Object.values(o)]);
      if (b.kind === 'dividend') await put('dividend', { gross: b.gross, tax_withheld: b.tax_withheld, fx_rate: fx });
      else if (b.kind === 'split') {
        if (rows.some((r) => r.kind === 'split' && r.status !== 'undone' && sameSplit(r, b.date, b.ratio))) throw new AppError(409, 'That split is already recorded.');
        await c.query(`delete from tg_events where holding_id = $1 and kind = 'split' and status = 'undone' and event_date = $2`, [id, b.date]); await put('split', { ratio: b.ratio });
      } else {
        // Without a rate, each unit keeps the exchange rate it was bought at.
        const p = replay(toEvents(rows).filter((e) => e.date <= b.date)), usual = p.costNative ? (p.costSgd - p.feesSgd) / p.costNative : null;
        await put('adjustment', { units: b.units, price: b.price, fx_rate: b.fx_rate ?? usual ?? (await fxToSgd(h.currency, b.date)).rate });
      }
      await settle(c, id); return { ok: true };
    });
  });
  const ALLOWED: Record<string, string[]> = { split: ['applied', 'undone'], dividend: ['applied', 'dismissed'], fall: ['dismissed'] };
  r.patch('/events/:id', async (req) => {
    const { id } = Id.parse(req.params), b = z.object({ status: z.enum(['applied', 'undone', 'dismissed']), gross: Amount.optional(), tax_withheld: Amount.optional(), fx_rate: Rate }).parse(req.body), x = req.ctx, e = await asUser(x, (c) => event(c, id));
    if (!ALLOWED[e.kind]?.includes(b.status)) throw new AppError(422, 'That cannot be done with this entry.');
    const gross = b.gross ?? e.gross, tax = b.tax_withheld ?? e.tax_withheld; if (tax > gross) throw new AppError(422, 'Tax cannot be more than the dividend.');
    const fx = e.kind === 'dividend' && b.status === 'applied' ? b.fx_rate ?? e.fx_rate ?? (await fxToSgd(e.currency, e.event_date)).rate : e.fx_rate;
    return asUser(x, async (c) => { await lockHolding(c, e.holding_id); await c.query('update tg_events set status = $2, gross = coalesce($3, gross), tax_withheld = coalesce($4, tax_withheld), fx_rate = $5 where id = $1', [id, b.status, b.gross ?? null, b.tax_withheld ?? null, fx]); await settle(c, e.holding_id); return { ok: true }; });
  });
  /** Answers every dividend suggestion of a holding at once. */
  r.patch('/holdings/:id/dividends', async (req) => {
    const { id } = Id.parse(req.params), b = z.object({ status: z.enum(['applied', 'dismissed']) }).parse(req.body), x = req.ctx;
    const { h, list } = await asUser(x, async (c) => ({ h: await mine(c, id), list: (await c.query(`select * from tg_events where holding_id = $1 and kind = 'dividend' and status = 'pending'`, [id])).rows })), rates: number[] = [];
    if (b.status === 'applied') for (const e of list) rates.push((await fxToSgd(h.currency, e.event_date)).rate);
    return asUser(x, async (c) => { await lockHolding(c, id); for (const [i, e] of list.entries()) await c.query(`update tg_events set status = $2, fx_rate = $3 where id = $1 and status = 'pending'`, [e.id, b.status, rates[i] ?? null]); await settle(c, id); return { ok: true }; });
  });
  r.delete('/events/:id', async (req) => asUser(req.ctx, async (c) => {
    const e = await event(c, Id.parse(req.params).id); if (e.source === 'yahoo' || e.kind === 'tag') throw new AppError(422, 'Only entries you typed can be deleted. A reported split can be undone instead.');
    await lockHolding(c, e.holding_id); await c.query('delete from tg_events where id = $1', [e.id]); await settle(c, e.holding_id); return { ok: true };
  }));
  r.patch('/holdings/:id', async (req) => {
    const { id } = Id.parse(req.params), b = z.object({ tag: TagIn.optional(), wrong_if: Why.optional() }).parse(req.body), x = req.ctx;
    return asUser(x, async (c) => {
      await lockHolding(c, id); const h = await mine(c, id); await c.query('update tg_holdings set tag = coalesce($2, tag), wrong_if = coalesce($3, wrong_if) where id = $1', [id, b.tag ?? null, b.wrong_if ?? null]);
      if (b.tag && b.tag !== h.tag) await c.query(`insert into tg_events (household_id, owner_id, holding_id, kind, event_date, tag) values ($1,$2,$3,'tag',$4,$5)`, [x.householdId, x.userId, id, x.today, b.tag]);
      return { ok: true };
    });
  });
  r.delete('/holdings/:id', async (req) => asUser(req.ctx, async (c) => { const h = await mine(c, Id.parse(req.params).id); await lockHolding(c, h.id); await c.query('delete from tg_holdings where id = $1', [h.id]); await c.query('delete from assets where id = $1', [h.asset_id]); return { ok: true }; }));

  r.get('/settings', async (req) => asUser(req.ctx, settings));
  r.patch('/settings', async (req) => { const b = Limits.parse(req.body), k = Object.keys(b); return asUser(req.ctx, async (c) => { if (k.length) await c.query(`update tg_settings set ${k.map((n, i) => `${n} = $${i + 1}`).join(', ')} where user_id = app_user()`, Object.values(b)); return settings(c); }); });
}
