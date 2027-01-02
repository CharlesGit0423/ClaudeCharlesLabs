import { asSystem, type Db } from '../db.ts';
import { AppError, diffDays, round2 } from '../util.ts';
import { NegativeUnits, replay, unitsBefore, type Ev, type Position } from './ledger.ts';

/** Brings holdings up to date with what the worker stored. Splits and prices are saved together, so units and price never disagree. */
const TAX: Record<string, number> = { US: 30, JP: 15.315, SG: 0, HK: 0 };
const KINDS = ['opening', 'bought', 'sold', 'dividend', 'split', 'adjustment'];
export const toEvents = (rows: any[]): Ev[] => rows.filter((r) => r.status === 'applied' && KINDS.includes(r.kind)).map((r) => ({ id: r.id, kind: r.kind, date: r.event_date, units: r.units ?? undefined, price: r.price ?? undefined, fx: r.fx_rate ?? undefined, fees: r.fees_sgd ?? undefined, ratio: r.ratio ?? undefined, gross: r.gross ?? undefined, tax: r.tax_withheld ?? undefined }));
const isTrade = (r: any) => ['opening', 'bought', 'sold', 'adjustment'].includes(r.kind);
/** Typed and reported dates can differ by a few days, and Yahoo sometimes moves one. */
export const sameSplit = (a: { event_date: string; ratio: number }, date: string, ratio: number) => Math.abs(diffDays(a.event_date, date)) <= 7 && Math.abs(a.ratio / ratio - 1) < 1e-3;
/** What Yahoo reported, oldest first. A split whose date Yahoo moved is stored under both dates and counted once. */
export const splitsOf = async (c: Db, symbol: string): Promise<{ date: string; value: number }[]> => (await c.query(`select action_date as date, value from tg_actions where symbol = $1 and kind = 'split' and action_date <= current_date + 1 order by 1`, [symbol])).rows.reduce((l: { date: string; value: number }[], s) => l.some((k) => sameSplit({ event_date: k.date, ratio: k.value }, s.date, s.value)) ? l : [...l, s], []);
/** Take this before touching a holding's events. Every change locks in the same order, so two at once wait instead of failing. */
export const lockHolding = (c: Db, id: string) => c.query('select 1 from assets where id = (select asset_id from tg_holdings where id = $1) for update', [id]);
const nice = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Adds new splits and questions, then works the holding out again and saves it. Call it after every change, in the same transaction. */
export async function settle(c: Db, id: string): Promise<Position> {
  const { rows: [h] } = await c.query('select h.*, i.market from tg_holdings h join tg_instruments i using (symbol) where h.id = $1', [id]);
  if (!h) throw new AppError(404, 'Not found, or it is not yours to change.');
  await lockHolding(c, id);
  const load = async () => (await c.query('select * from tg_events where holding_id = $1 order by event_date, created_at', [id])).rows as any[];
  const add = (kind: string, date: string, status: string, o: { ratio?: number; gross?: number; tax?: number } = {}) => c.query(`insert into tg_events (household_id, owner_id, holding_id, kind, event_date, status, ratio, gross, tax_withheld, source) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'yahoo') on conflict do nothing`, [h.household_id, h.owner_id, id, kind, date, status, o.ratio ?? null, o.gross ?? null, o.tax ?? null]);
  let rows = await load();
  const first = rows.find(isTrade)?.event_date;
  if (first) {
    const splits = await splitsOf(c, h.symbol), dividends = (await c.query(`select action_date as date, value from tg_actions where symbol = $1 and kind = 'dividend' and action_date <= current_date + 1 order by 1`, [h.symbol])).rows as { date: string; value: number }[];
    for (const s of splits) {
      if (s.date <= first || rows.some((r) => r.kind === 'split' && sameSplit(r, s.date, s.value))) continue;
      const fits = (() => { try { replay([...toEvents(rows), { id: '', kind: 'split', date: s.date, ratio: s.value }]); return true; } catch { return false; } })();
      await add('split', s.date, fits ? 'applied' : 'pending', { ratio: s.value }); rows = await load();
    }
    const evs = toEvents(rows), owned = (d: string) => { try { return unitsBefore(evs, d); } catch { return 0; } };
    // Yahoo divides old dividends by every later split. Scaling back by the splits counted here fits the units of that day, and a split left out means the trades were typed in today's units.
    const counted = rows.filter((r) => r.kind === 'split' && r.status === 'applied' && splits.some((s) => sameSplit(r, s.date, s.value)));
    for (const d of dividends) {
      const was = rows.find((r) => r.kind === 'dividend' && r.source === 'yahoo' && r.event_date === d.date); if (was && was.status !== 'pending') continue;
      const units = owned(d.date), gross = round2(units * d.value * counted.filter((s) => s.event_date > d.date).reduce((m, s) => m * s.ratio, 1)), tax = round2(gross * TAX[h.market] / 100);
      if (was) await c.query(units ? 'update tg_events set gross = $2, tax_withheld = $3 where id = $1' : 'delete from tg_events where id = $1 and $2::numeric is not null and $3::numeric is not null', [was.id, gross, tax]); else if (units) await add('dividend', d.date, 'pending', { gross, tax });
    }
    const near = (d: string) => rows.some((r) => r.kind === 'split' && Math.abs(diffDays(r.event_date, d)) <= 7);
    for (const { d } of (await c.query('select trade_date d from (select trade_date, close, lag(close) over (order by trade_date) was from tg_prices where symbol = $1) p where close < was * .75 and trade_date > $2', [h.symbol, first])).rows) if (!near(d) && owned(d)) await add('fall', d, 'pending');
    for (const r of rows) if (r.kind === 'fall' && r.status === 'pending' && (near(r.event_date) || !owned(r.event_date))) await c.query('delete from tg_events where id = $1', [r.id]);
  }
  else { await c.query(`delete from tg_events where holding_id = $1 and source = 'yahoo'`, [id]); rows = await load(); } // no trade left for it to apply to
  let p: Position;
  try { p = replay(toEvents(rows)); } catch (e) { if (e instanceof NegativeUnits) throw new AppError(422, `That would leave more units sold than owned on ${nice(e.date)}.`); throw e; }
  const { rows: [last] } = await c.query('select close, trade_date from tg_prices where symbol = $1 order by trade_date desc limit 1', [h.symbol]);
  await c.query(`select set_config('app.tg_saving', 'on', true)`);
  await c.query('update assets set quantity = $2, unit_cost = $3, unit_price = coalesce($4, unit_price), price_date = coalesce($5, price_date) where id = $1', [h.asset_id, p.units, p.units ? p.avgPrice : null, last?.close ?? null, last?.trade_date ?? null]);
  await c.query(`select set_config('app.tg_saving', '', true)`);
  return p;
}

/** After each worker run. One holding failing does not stop the rest. */
export async function syncHoldings(symbol?: string) {
  const { rows } = await asSystem((c) => c.query('select id, symbol from tg_holdings where $1::text is null or symbol = $1', [symbol ?? null]));
  for (const h of rows) try { await asSystem((c) => settle(c, h.id)); } catch (e) { console.warn(`TradeGuard could not update ${h.symbol}: ${(e as Error).message}`); }
}
