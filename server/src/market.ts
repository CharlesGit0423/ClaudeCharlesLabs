import { config } from './config.ts';
import { asSystem } from './db.ts';
import { addDays, AppError } from './util.ts';

export type Point = { date: string; value: number };
/** Swap this to change data provider. */
export interface MarketDataAdapter {
  name: string;
  fxToSgd(base: 'MYR' | 'USD', from: string, to: string): Promise<Point[]>;
  quote(symbol: string): Promise<Point & { currency: string }>;
}

export const yahoo: MarketDataAdapter = {
  name: 'yahoo',
  async fxToSgd(base, from, to) {
    const r = await chart(`${base}SGD=X`, from, to);
    return r.points;
  },
  async quote(symbol) {
    const to = new Date().toISOString().slice(0, 10);
    const r = await chart(symbol, addDays(to, -10), to);
    const p = r.points.at(-1);
    if (!p) throw new Error(`No price for ${symbol}`);
    return { ...p, currency: r.currency };
  },
};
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

/** SGD value of 1 unit of `base` on `date` (or the last trading day before it), cached daily. */
export async function fxToSgd(base: string, date: string): Promise<{ rate: number; date: string }> {
  if (base === 'SGD') return { rate: 1, date };
  const cached = async (days: number) => (await asSystem((c) => c.query(
    `select rate_to_sgd as rate, rate_date as date from fx_rate_cache where base = $1 and rate_date <= $2::date and rate_date >= $2::date - $3::int order by rate_date desc limit 1`, [base, date, days]))).rows[0];
  const exact = await cached(0);
  if (exact) return exact;
  const key = `${base}:${date}`;
  if (adapter && Date.now() - (lastTry.get(key) ?? 0) > 3600e3) {
    lastTry.set(key, Date.now());
    try {
      const pts = await adapter.fxToSgd(base as 'MYR', addDays(date, -7), date);
      await asSystem(async (c) => {
        for (const p of pts) await c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ($1,$2,$3,$4) on conflict do nothing`, [base, p.date, p.value.toFixed(8), adapter!.name]);
      });
    } catch (e) { console.warn(`FX lookup failed: ${(e as Error).message}`); }
  }
  const near = await cached(10);
  if (near) return near;
  throw new AppError(422, `No ${base}/SGD rate is available for ${date}. Enter the SGD amount or rate yourself.`, 'fx_unavailable');
}

export async function refreshStockPrices() {
  if (!adapter) return;
  const { rows } = await asSystem((c) => c.query(`select distinct symbol from assets where kind = 'stock' and quantity > 0 and price_date < current_date`));
  for (const { symbol } of rows) {
    try {
      const q = await adapter.quote(symbol);
      await asSystem((c) => c.query(`update assets set unit_price = $2, price_date = $3 where symbol = $1 and kind = 'stock' and currency = $4 and price_date <= $3`, [symbol, q.value, q.date, q.currency]));
    } catch (e) { console.warn(`Price refresh failed: ${(e as Error).message}`); }
  }
}
