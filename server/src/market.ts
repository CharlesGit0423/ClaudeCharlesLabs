import { config } from './config.ts';
import { asSystem } from './db.ts';
import { addDays, AppError } from './util.ts';

export type Point = { date: string; value: number };
/** Swap this to change data provider. */
export interface MarketDataAdapter {
  name: string;
  fxToSgd(base: string, from: string, to: string): Promise<Point[]>;
  quote(symbol: string): Promise<Point & { currency: string }>;
}

export const yahoo: MarketDataAdapter = {
  name: 'yahoo',
  async fxToSgd(base, from, to) {
    // Yahoo keeps no history for some pairs, such as JPY.
    const r = await chart(`${base}SGD=X`, from, to).catch(() => null);
    return r?.points.length ? r.points : frankfurter(base, from, to);
  },
  async quote(symbol) {
    const to = new Date().toISOString().slice(0, 10);
    const r = await chart(symbol, addDays(to, -10), to);
    const p = r.points.at(-1);
    if (!p) throw new Error(`No price for ${symbol}`);
    return { ...p, currency: r.currency };
  },
};
/** European Central Bank rates. */
async function frankfurter(base: string, from: string, to: string): Promise<Point[]> {
  const res = await fetch(`https://api.frankfurter.dev/v1/${from}..${to}?base=${base}&symbols=SGD`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Frankfurter returned ${res.status} for ${base}`);
  return Object.entries<any>((await res.json() as any).rates ?? {}).map(([date, r]) => ({ date, value: r.SGD })).filter((p) => p.value > 0).sort((a, b) => a.date < b.date ? -1 : 1);
}
async function chart(symbol: string, from: string, to: string) {
  const sec = (d: string) => Date.parse(d + 'T00:00:00Z') / 1000;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${sec(from)}&period2=${sec(addDays(to, 1))}&interval=1d`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Yahoo Finance returned ${res.status} for ${symbol}`);
  return parseChart(await res.json());
}
export function parseChart(j: any): { currency: string; points: Point[] } {
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error('Unexpected Yahoo Finance response');
  const off = r.meta?.gmtoffset ?? 0, closes = r.indicators?.quote?.[0]?.close ?? [];
  const points = (r.timestamp ?? []).map((t: number, i: number) => ({ date: new Date((t + off) * 1000).toISOString().slice(0, 10), value: closes[i] })).filter((p: Point) => p.value > 0);
  return { currency: r.meta?.currency ?? '', points };
}

let adapter: MarketDataAdapter | null = config.marketData === 'yahoo' ? yahoo : null;
export const setMarketAdapter = (a: MarketDataAdapter | null) => { adapter = a; lastTry.clear(); };
const lastTry = new Map<string, number>();

/** SGD value of 1 unit of `base` on `date`, or on the last day before it that has a rate. Market rates serve for 10 days, ones typed under Settings until a newer rate exists. */
export async function fxToSgd(base: string, date: string): Promise<{ rate: number; date: string }> {
  if (base === 'SGD') return { rate: 1, date };
  const saved = async () => (await asSystem((c) => c.query(
    `select rate_to_sgd as rate, rate_date as date, source from fx_rate_cache where base = $1 and rate_date <= $2::date and (rate_date >= $2::date - 10 or source = 'manual') order by rate_date desc limit 1`, [base, date]))).rows[0];
  const hit = await saved();
  if (hit?.date === date && hit.source !== 'manual') return { rate: hit.rate, date: hit.date };
  const key = `${base}:${date}`;
  if (adapter && Date.now() - (lastTry.get(key) ?? 0) > 3600e3) {
    lastTry.set(key, Date.now());
    try {
      const pts = await adapter.fxToSgd(base, addDays(date, -7), date);
      // A market rate takes over from a typed one for the same day.
      await asSystem(async (c) => {
        for (const p of pts) await c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ($1,$2,$3,$4) on conflict (base, rate_date) do update set rate_to_sgd = excluded.rate_to_sgd, source = excluded.source, fetched_at = now() where fx_rate_cache.source = 'manual'`, [base, p.date, p.value.toFixed(8), adapter!.name]);
      });
    } catch (e) { console.warn(`FX lookup failed: ${(e as Error).message}`); }
  }
  const near = await saved();
  if (near) return { rate: near.rate, date: near.date };
  throw new AppError(422, `No ${base}/SGD rate is available for ${date}. The household admin can add one under Settings, Exchange rates.`, 'fx_unavailable');
}

/** The rate in use for each currency, and every rate typed by hand. */
export const listRates = (today: string) => asSystem(async (c) => ({
  current: (await c.query(`select distinct on (base) base, rate_to_sgd as rate, rate_date as date, source = 'manual' as manual from fx_rate_cache where rate_date <= $1::date order by base, rate_date desc`, [today])).rows,
  manual: (await c.query(`select id, base, rate_to_sgd as rate, rate_date as date from fx_rate_cache where source = 'manual' order by rate_date desc, base limit 50`)).rows,
}));
const USUAL = { MYR: .3, USD: 1.3, HKD: .17, JPY: .0085 };
export const RATE_CURRENCIES = ['MYR', 'USD', 'HKD', 'JPY'] as const;
/** HKD and JPY only matter once a share is priced in them. */
export const ratesInUse = () => asSystem(async (c): Promise<string[]> => [...new Set(['MYR', 'USD', ...(await c.query(`select distinct currency from assets where currency <> 'SGD'`)).rows.map((r) => r.currency)])]);
export const saveRate = (base: keyof typeof USUAL, date: string, rate: number) => asSystem(async (c) => {
  if (rate > USUAL[base] * 2 || rate < USUAL[base] / 2) throw new AppError(422, 'That rate looks wrong. Check that it is the right way round.');
  // Rates are not tied to a household, so one must not set them for another.
  if ((await c.query('select 1 from households limit 2')).rowCount! > 1) throw new AppError(403, 'Rates cannot be typed in when several households share this app.');
  const r = await c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ($1,$2,$3,'manual') on conflict (base, rate_date) do update set rate_to_sgd = excluded.rate_to_sgd, fetched_at = now() where fx_rate_cache.source = 'manual' returning id`, [base, date, rate.toFixed(8)]);
  if (!r.rowCount) throw new AppError(409, 'There is already a market rate for that day, so yours is not needed. To record what your bank gave you, enter it on the entry itself.');
  return { ok: true };
});
export const deleteRate = (id: string) => asSystem(async (c) => { if (!(await c.query(`delete from fx_rate_cache where id = $1 and source = 'manual'`, [id])).rowCount) throw new AppError(404, 'Not found.'); return { ok: true }; });

/** Shares in TradeGuard are left to it: there, units and price change together when a share splits. */
export async function refreshStockPrices() {
  if (!adapter) return;
  const { rows } = await asSystem((c) => c.query(`select distinct symbol from assets where kind = 'stock' and quantity > 0 and price_date < current_date and not exists (select 1 from tg_holdings h where h.asset_id = assets.id)`));
  for (const { symbol } of rows) {
    try {
      const q = await adapter.quote(symbol);
      await asSystem((c) => c.query(`update assets set unit_price = $2, price_date = $3 where symbol = $1 and kind = 'stock' and currency = $4 and price_date <= $3 and not exists (select 1 from tg_holdings h where h.asset_id = assets.id)`, [symbol, q.value, q.date, q.currency]));
    } catch (e) { console.warn(`Price refresh failed: ${(e as Error).message}`); }
  }
}
