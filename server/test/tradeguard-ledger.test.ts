import { describe, expect, it } from 'vitest';
import { againstIndex, NegativeUnits, replay, unitsBefore, valueNow, type Ev } from '../src/tradeguard/ledger.ts';
import { round2 } from '../src/util.ts';

let n = 0;
const ev = (kind: Ev['kind'], date: string, o: Partial<Ev> = {}): Ev => ({ id: String(++n), kind, date, ...o });
const buy = (date: string, units: number, price: number, fx = 1, fees = 0) => ev('bought', date, { units, price, fx, fees }), sell = (date: string, units: number, price: number, fx = 1, fees = 0) => ev('sold', date, { units, price, fx, fees });
const split = (date: string, ratio: number) => ev('split', date, { ratio });
const two = [buy('2026-01-05', 100, 10, 1.3, 5), buy('2026-02-05', 100, 14, 1.35, 5)];

describe('average cost', () => {
  it('adds fees and uses the rate of each purchase', () => {
    expect(replay(two.slice(0, 1))).toMatchObject({ units: 100, costSgd: 1305, avgPrice: 10, costNative: 1000, feesSgd: 5 }); // 100 × 10 × 1.30 + 5
    expect(replay(two)).toMatchObject({ units: 200, costSgd: 3200, avgPrice: 12, costNative: 2400, feesSgd: 10 });            // + 100 × 14 × 1.35 + 5
  });
  it('takes cost out in proportion when some are sold', () => {
    const p = replay([...two, sell('2026-03-05', 50, 15, 1.32, 5)]); // 50 × 15 × 1.32 − 5 − 3200 / 4
    expect(p).toMatchObject({ units: 150, costSgd: 2400, avgPrice: 12, realisedSgd: 185 }); expect(p.sales).toMatchObject([{ date: '2026-03-05', profitSgd: 185 }]);
  });
  it('splits the gain into price, currency and fees exactly', () => {
    const v = valueNow(replay([...two, sell('2026-03-05', 50, 15, 1.32, 5)]), 13, 1.28);
    expect(v).toMatchObject({ valueSgd: 2496, unrealisedSgd: 96, priceSgd: 192, feesSgd: -7.5 }); // (13 − 12) × 150 × 1.28; 150 of 200 units keep three quarters of the S$10 fees
    expect(round2(v.priceSgd + v.currencySgd + v.feesSgd)).toBe(96);
    const odd = valueNow(replay([buy('2026-01-05', 3, 1.337, 1.2345, 1.11)]), 1.4441, 1.2877); expect(round2(odd.priceSgd + odd.currencySgd + odd.feesSgd)).toBe(odd.unrealisedSgd);
  });
  it('starts afresh after everything is sold, and keeps the earlier profit', () => {
    const p = replay([buy('2026-01-05', 3, 10), sell('2026-02-05', 3, 12), buy('2026-03-05', 1, 20)]);
    expect(p).toMatchObject({ units: 1, costSgd: 20, avgPrice: 20, realisedSgd: 6 });
    expect(replay([buy('2026-01-05', .3, 10), sell('2026-02-05', .1, 12), sell('2026-02-06', .2, 12)])).toMatchObject({ units: 0, costSgd: 0, costNative: 0 });
  });
  it('adds dividends after tax, separately', () => { expect(replay([...two, ev('dividend', '2026-03-05', { gross: 100, tax: 30, fx: 1.3 })])).toMatchObject({ dividendsSgd: 91, realisedSgd: 0, costSgd: 3200 }); });
  it('corrects units and price without a profit or a loss', () => { expect(replay([...two, ev('adjustment', '2026-03-05', { units: 205, price: 11.5, fx: 1.3 })])).toMatchObject({ units: 205, avgPrice: 11.5, costSgd: 3074.75, feesSgd: 10, realisedSgd: 0 }); });
  it('does not depend on the order of the list', () => { const all = [...two, split('2026-02-20', 2), sell('2026-03-05', 50, 7, 1.3, 1)], { sales, ...a } = replay(all), { sales: s2, ...b } = replay([...all].reverse()); expect(a).toEqual(b); expect(sales).toEqual(s2); });
});

describe('splits', () => {
  it('multiplies only what was owned before it', () => {
    expect(replay([split('2026-01-01', 10), ...two])).toMatchObject({ units: 200, costSgd: 3200 });
    expect(replay([...two, split('2026-01-20', 10)])).toMatchObject({ units: 1100, costSgd: 3200 });
    expect(replay([...two, split('2026-03-01', 10)])).toMatchObject({ units: 2000, avgPrice: 1.2, costSgd: 3200 });
    expect(replay([buy('2026-01-05', 10, 100), split('2026-01-05', 10)]).units).toBe(10); // bought on the day, at the new price
  });
  it('handles a bonus issue and a consolidation', () => {
    expect(replay([buy('2024-01-05', 100, 33), split('2024-04-22', 1.1)])).toMatchObject({ units: 110, avgPrice: 30 });
    expect(replay([buy('2024-01-05', 100, 1), split('2024-04-22', .1)])).toMatchObject({ units: 10, avgPrice: 10 });
  });
});

describe('what cannot be true', () => {
  it('refuses more units sold than owned, and says when', () => {
    const e = (() => { try { replay([buy('2026-01-05', 10, 1), sell('2026-02-05', 11, 1)]); } catch (e) { return e as NegativeUnits; } })();
    expect(e).toBeInstanceOf(NegativeUnits); expect(e!.date).toBe('2026-02-05');
  });
  it('refuses a back-dated sale that breaks a later one, and losing a purchase that was needed', () => {
    const b = buy('2026-01-05', 10, 1), s = sell('2026-03-05', 10, 1); replay([b, s]);
    expect(() => replay([b, s, sell('2026-02-05', 1, 1)])).toThrow(NegativeUnits); expect(() => replay([s])).toThrow(NegativeUnits);
  });
  it('accepts a purchase and a sale on one day in either order', () => { const s = sell('2026-01-05', 10, 1), b = buy('2026-01-05', 10, 1); expect(replay([s, b]).units).toBe(0); });
});

it('counts units at the start of a day', () => { const l = [...two, split('2026-02-05', 2)]; expect(unitsBefore(l, '2026-01-05')).toBe(0); expect(unitsBefore(l, '2026-02-05')).toBe(100); expect(unitsBefore(l, '2026-02-06')).toBe(300); });

describe('against the index', () => {
  const closes = new Map([['2026-01-05', 1000], ['2026-02-05', 2000], ['2026-03-05', 2000]]);
  it('puts the same money in and takes the same share out', () => {
    // Index: 1000 → 1 unit, 2000 → 1 unit, then half sold, 1 left at 2200. Share: 1000 + 2000 in, half sold, 100 left at 20.
    const l = [buy('2026-01-05', 100, 10), buy('2026-02-05', 100, 20), sell('2026-03-05', 100, 20)];
    expect(againstIndex(l, closes, 20, 2200)).toEqual({ share: 1000, index: 1200 }); // (100 × 20 + 2000) − 3000, and (1 × 2200 + 1 × 2000) − 3000
  });
  it('makes no comparison without the real purchases', () => {
    const o = { units: 10, price: 100, fx: 1 }; for (const e of [ev('opening', '2026-01-05', o), ev('adjustment', '2026-02-05', o)]) expect(againstIndex([buy('2026-01-05', 1, 100), e], closes, 100, 2000)).toBeNull();
  });
  it('uses the last index day before a holiday, and nothing when it has none', () => {
    expect(againstIndex([buy('2026-01-07', 1, 1000)], closes, 1100, 1100)).toEqual({ share: 100, index: 100 });
    expect(againstIndex([buy('2025-01-07', 1, 1000)], closes, 1100, 1100)).toBeNull();
  });
});
