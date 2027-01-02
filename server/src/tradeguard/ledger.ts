import { diffDays, round2 } from '../util.ts';

/** Turns the owner's trades into units, cost and profit. Nothing here is stored by hand. */
export type Ev = { id: string; kind: 'opening' | 'bought' | 'sold' | 'dividend' | 'split' | 'adjustment'; date: string; units?: number; price?: number; fx?: number; fees?: number; ratio?: number; gross?: number; tax?: number };
export type Position = { units: number; avgPrice: number; costNative: number; costSgd: number; feesSgd: number; realisedSgd: number; dividendsSgd: number; sales: { id: string; date: string; profitSgd: number }[] };
export class NegativeUnits extends Error { constructor(public date: string) { super(`More units sold than owned on ${date}`); } }

// A split applies before the day's trades. Purchases come before sales, so the order of typing does not matter.
const ORDER = { split: 0, opening: 1, bought: 2, sold: 3, adjustment: 4, dividend: 5 };
const sorted = (l: Ev[]) => [...l].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : ORDER[a.kind] - ORDER[b.kind] || (a.id < b.id ? -1 : 1));
/** Smaller than any real holding: what is left of 0.3 − 0.1 − 0.2. */
const NONE = 1e-7;

export function replay(events: Ev[]): Position {
  let units = 0, costNative = 0, paid = 0, fees = 0, realisedSgd = 0, dividendsSgd = 0; // paid: SGD without fees
  const sales: Position['sales'] = [];
  for (const e of sorted(events)) {
    const q = e.units ?? 0, p = e.price ?? 0, fx = e.fx ?? 1, fee = e.fees ?? 0;
    if (e.kind === 'split') units *= e.ratio!;
    else if (e.kind === 'opening' || e.kind === 'bought') { units += q; costNative += q * p; paid += q * p * fx; fees += fee; }
    else if (e.kind === 'adjustment') { units = q; costNative = q * p; paid = q * p * fx; }
    else if (e.kind === 'dividend') dividendsSgd += round2(((e.gross ?? 0) - (e.tax ?? 0)) * fx);
    else {
      if (q > units + NONE) throw new NegativeUnits(e.date);
      const part = Math.min(1, q / units), profitSgd = round2(q * p * fx - fee - (paid + fees) * part);
      realisedSgd += profitSgd; sales.push({ id: e.id, date: e.date, profitSgd });
      units -= q; costNative *= 1 - part; paid *= 1 - part; fees *= 1 - part;
    }
    if (units < NONE) units = costNative = paid = fees = 0;
  }
  const tidy = (n: number) => Number(n.toFixed(6)); // as saved
  return { units: tidy(units), avgPrice: units ? tidy(costNative / units) : 0, costNative: tidy(costNative), costSgd: round2(paid + fees), feesSgd: round2(fees), realisedSgd: round2(realisedSgd), dividendsSgd: round2(dividendsSgd), sales };
}

export const unitsBefore = (events: Ev[], date: string) => replay(events.filter((e) => e.date < date)).units;

/** Price part: today's rate on what the price did. Currency part: what the rate did to the cost. They add up to the whole, with the fees. */
export function valueNow(p: Position, close: number, fxNow: number) {
  const valueSgd = round2(p.units * close * fxNow), unrealisedSgd = round2(valueSgd - p.costSgd), priceSgd = round2((p.units * close - p.costNative) * fxNow), feesSgd = -p.feesSgd || 0;
  return { valueSgd, unrealisedSgd, priceSgd, feesSgd, currencySgd: round2(unrealisedSgd - priceSgd - feesSgd) };
}

/** The gain in the share's currency, and what the same money would have gained in the index. Price only: neither counts dividends or fees.
 *  Opening entries and corrections have no real purchase dates and prices, so there is nothing fair to compare. */
export function againstIndex(events: Ev[], closes: Map<string, number>, close: number, indexNow: number): { share: number; index: number } | null {
  if (events.some((e) => e.kind === 'opening' || e.kind === 'adjustment')) return null;
  const days = [...closes.keys()].sort();
  let units = 0, idx = 0, put = 0, outShare = 0, outIndex = 0;
  for (const e of sorted(events)) {
    const q = e.units ?? 0, p = e.price ?? 0;
    if (e.kind === 'split') { units *= e.ratio!; continue; }
    if (e.kind === 'dividend') continue;
    const d = days.findLast((d) => d <= e.date), at = d && diffDays(e.date, d) <= 10 ? closes.get(d)! : null;
    if (at === null) return null;
    if (e.kind === 'sold') { const part = Math.min(1, q / units); outShare += q * p; outIndex += idx * part * at; idx *= 1 - part; units -= q; }
    else { units += q; put += q * p; idx += q * p / at; }
  }
  return put ? { share: round2(units * close + outShare - put), index: round2(idx * indexNow + outIndex - put) } : null;
}
