import { describe, expect, it } from 'vitest';
import { assess, cpfMonthly, earliest, Inputs, project, type Case, type World } from '../src/retirement.ts';

const w: World = { today: '2027-01-10', fx: { SGD: 1, MYR: 0.3, USD: 1.3 } }, flat = { prices: 0, medical: 0, education: 0, pay: 0, invest: 0, cash: 0, medisave: 0, myr: 0 };
/** Born in January 1977, so 50 now, with no growth or price rises unless a test asks for them. */
const plan = (b: any = {}) => Inputs.parse({ rates: { cautious: flat, expected: flat, hopeful: flat }, ...b, family: { born: '1977-01-05', until: 80, ...b.family }, living: { sgMust: 1000, ...b.living } });
const run = (b: any, age = 60, k: Case = 'expected', o = {}) => project(plan(b), w, k, age, o), year = (r: any, y: number) => r.years.find((x: any) => x.year === y);

describe('retirement plan', () => {
  it('matches a plan worked out by hand', () => {
    // Works 10 years saving 12,000 a year on top of 100,000, then spends 12,000 a year for 20 years.
    const b = { money: { pay: 36000, cash: 100000 }, living: { nowMust: 1500, nowNice: 500, sgMust: 800, sgNice: 200 } }, r = run(b);
    expect(r.years).toHaveLength(30); expect(year(r, 2036)).toMatchObject({ age: 59, working: true, in: 36000, out: 24000, left: 220000 }); expect(year(r, 2037)).toMatchObject({ age: 60, working: false, in: 0, out: 12000, left: 208000 });
    expect(r.years.at(-1)).toMatchObject({ year: 2056, left: 0, short: 11280 }); // nice-to-have costs drop to 70% from 75
    expect(r.short!.year).toBe(2055);
    // Stopping at 61 leaves 232,000 for 19 years, which needs 228,000.
    expect(earliest(plan(b), w, 'expected')).toBe(61); expect(earliest(plan(b), w, 'expected', { mustOnly: true })).toBe(59);
  });
  it('takes dividends out of the investment return', () => {
    const y = run({ rates: { expected: { ...flat, invest: 5 } }, money: { investments: 300000, pay: 0, sources: [{ id: 'd', name: 'Dividends', kind: 'dividend', low: 6000, mid: 12000, high: 15000 }] }, living: { sgMust: 1 } }).years[0];
    expect(y).toMatchObject({ investments: 303000, cash: 12000 });
  });
  it('never spends CPF balances or a policy’s cash value, and starts CPF on time', () => {
    const base = { money: { cash: 500000 } }, same = (a: any, b: any) => expect(run(a).years).toEqual(run(b).years);
    same(base, { money: { cash: 500000, cpfBalance: 900000 } }); same(base, { money: { cash: 500000 }, policies: [{ id: 'p', name: 'WL', low: 90000 }] });
    const r = run({ money: { cash: 500000, cpfPayouts: [{ stopAge: 55, monthly: 1000 }, { stopAge: 65, monthly: 2000 }] } }); expect(year(r, 2041).in).toBe(0); expect(year(r, 2042)).toMatchObject({ age: 65, in: 18000 });
    const p = plan({ money: { cpfPayouts: [{ stopAge: 65, monthly: 2000 }, { stopAge: 55, monthly: 1000 }] } }); expect([50, 55, 60, 70].map((a) => cpfMonthly(p, a))).toEqual([1000, 1000, 1500, 2000]);
  });
  it('keeps trading out of the cautious and expected answers', () => {
    const b = { money: { pay: 24000, cash: 150000 }, living: { nowMust: 1000 } }, t = { ...b, money: { ...b.money, trading: { amount: 50000, mid: 9000, until: 70 } } }, a = assess(plan(b), w), c = assess(plan(t), w);
    if (!a.ready || !c.ready) throw new Error('not ready');
    expect(c.ages.cautious).toEqual(a.ages.cautious); expect(c.ages.expected).toEqual(a.ages.expected); expect(c.trading!).toBeLessThan(c.ages.expected.full!); expect(a.trading).toBeUndefined(); expect(c.ages.hopeful.full!).toBeLessThan(a.ages.hopeful.full!);
  });
  it('switches country by stage and pays for both homes throughout', () => {
    const r = run({ money: { cash: 1e6 }, living: { sgMust: 2000, myMust: 5000, homeSg: 100, homeMy: 1000, travelBetween: 600, stages: [{ years: 5, myPct: 0 }, { years: 5, myPct: 50 }, { years: null, myPct: 100 }] } }, 60);
    const homes = 12 * (100 + 300); expect(year(r, 2041).out).toBe(24000 + homes); expect(year(r, 2042).out).toBe(12000 + 9000 + 600 + homes); expect(year(r, 2047).out).toBe(18000 + homes); expect(year(r, 2042).costs['Keeping your homes']).toBe(homes);
  });
  it('ends loans and child support in the right month', () => {
    const r = run({ money: { cash: 1e6 }, loans: { items: [{ id: 'l', name: 'Home', monthly: 1000, monthsLeft: 18, cpfPct: 40 }] }, children: [{ id: 'c', name: 'Kid', born: '2010-07-01', monthly: 500, until: 23, eduCost: 40000, eduFrom: 19, eduYears: 4 }] });
    expect([2027, 2028, 2029].map((y) => year(r, y).costs.Loans ?? 0)).toEqual([7200, 3600, 0]); expect([2032, 2033, 2034].map((y) => year(r, y).costs.Children ?? 0)).toEqual([6000, 3000, 0]); expect([2028, 2029, 2030, 2033].map((y) => year(r, y).costs.Education ?? 0)).toEqual([0, 5000, 10000, 5000]);
    // After work stops there is no CPF going in, so the payment is all cash.
    expect(year(run({ loans: { items: [{ id: 'l', name: 'Home', monthly: 1000, monthsLeft: 36, cpfPct: 40 }] } }, 51), 2028).costs.Loans).toBe(12000);
  });
  it('waits for a loan rule', () => {
    const b = { money: { cash: 1e6 }, loans: { items: [{ id: 'l', name: 'Home', monthly: 1000, monthsLeft: 60 }], rule: 'free' } }; expect(earliest(plan(b), w, 'expected')).toBe(55); expect(earliest(plan({ ...b, loans: { ...b.loans, rule: 'any' } }), w, 'expected')).toBe(50); expect(earliest(plan({ ...b, loans: { ...b.loans, rule: 'max', max: 1200 } }), w, 'expected')).toBe(50);
    expect(assess(plan(b), w)).toMatchObject({ loanRuleDelays: 50 });
  });
  it('stops premiums and pays out once, at the right figure', () => {
    const pol = (x: any) => ({ money: { cash: 1e6 }, policies: [{ id: 'p', name: 'Plan', yearly: 1000, ...x }] }), pays = (x: any, k: Case = 'expected') => run(pol(x), 60, k).years.filter((y) => y.income['Plan payout']).map((y) => [y.age, y.income['Plan payout']]), prem = (x: any) => run(pol(x)).years.filter((y) => y.costs['Insurance premiums']).length;
    expect(prem({ pay: 'life' })).toBe(30); expect(prem({ pay: 'age', payUntil: 65 })).toBe(15); expect(prem({ pay: 'job' })).toBe(10); expect(prem({ pay: 'life', payout: 'cash', payoutAge: 60 })).toBe(10);
    const l = { payout: 'lump', payoutAge: 62, low: 100, mid: 150, high: 200 }; expect(pays(l, 'cautious')).toEqual([[62, 100]]); expect(pays(l)).toEqual([[62, 150]]); expect(pays(l, 'hopeful')).toEqual([[62, 200]]); expect(pays({ ...l, mid: null, high: null }, 'hopeful')).toEqual([[62, 100]]); expect(pays({ ...l, payout: 'income', payoutUntil: 65 })).toHaveLength(3);
    expect(run(pol({ payout: 'none', low: 5e5, kind: 'hospital' })).years).toEqual(run(pol({ payout: 'none', kind: 'hospital' })).years);
  });
  it('gives a death payout to the spouse only, and only if cover is still running', () => {
    const b = (x: any) => ({ family: { spouse: true, spouseBorn: '1979-01-01', spouseUntil: 85 }, money: { cash: 1e6 }, policies: [{ id: 'p', name: 'WL', kind: 'life', payout: 'death', low: 50000, ...x }] }), got = (x: any) => run(b(x)).years.filter((y) => y.income['WL death payout']).map((y) => y.year);
    expect(got({})).toEqual([2057]); expect(got({ ends: 'age', endsAt: 70 })).toEqual([]); expect(run(b({})).years.at(-1)!.costs['Living, must-have']).toBe(8400);
  });
  it('uses MediSave until it runs out', () => { const r = run({ money: { cash: 1e6, medisave: 1500 }, policies: [{ id: 'p', name: 'IP', yearly: 1000, medisavePct: 60 }] }); expect(r.years.slice(0, 4).map((y) => y.costs['Insurance premiums'])).toEqual([400, 400, 700, 1000]); });
  it('says when money runs short before work stops, and keeps the reserve for later', () => {
    const a = assess(plan({ money: { pay: 12000, cash: 5000 }, living: { nowMust: 2000 } }), w); expect(a).toMatchObject({ ready: true, earlyShort: { year: 2027 }, ages: { expected: { full: null } } }); expect((a as any).extra).toBeGreaterThan(0);
    // 20 years at 1,000 a month is 240,000. Invested at 5% for the 10 years before that, and while it is spent, much less is needed today.
    const need = (invest: number) => (assess(plan({ living: { sgMust: 1000 }, rates: { expected: { ...flat, invest } } }), w, { age: 60 }) as any).extra; expect(need(0)).toBe(240000); expect(need(5)).toBeGreaterThan(90000); expect(need(5)).toBeLessThan(105000);
    const r = run({ money: { pay: 36000, cash: 0 }, living: { nowMust: 1000 }, medical: { reserve: 100000 } }); expect(year(r, 2028).short).toBe(0); expect(earliest(plan({ money: { pay: 36000 }, living: { nowMust: 1000 }, medical: { reserve: 100000 } }), w, 'expected')).toBeGreaterThan(earliest(plan({ money: { pay: 36000 }, living: { nowMust: 1000 } }), w, 'expected')!);
  });
  it('orders the answers sensibly with the starting assumptions', () => {
    const p = Inputs.parse({ family: { born: '1984-05-01', spouse: true, spouseBorn: '1986-02-01', hope: 60 }, children: [{ id: 'a', name: 'A', born: '2014-01-01', monthly: 700, eduCost: 60000 }], living: { nowMust: 3000, nowNice: 1000, sgMust: 2500, sgNice: 1000, myMust: 5000, myNice: 2000, tripCost: 2500, tripsAYear: 2, stages: [{ years: 5, myPct: 0 }, { years: null, myPct: 80 }] }, money: { pay: 110000, cash: 60000, investments: 200000, investPct: 60, cpfPayouts: [{ stopAge: 65, monthly: 2200 }] }, policies: [{ id: 'p', name: 'IP', yearly: 900, rises: 'medical', kind: 'hospital' }] });
    const a = assess(p, w); if (!a.ready) throw new Error(); const { cautious: c, expected: e, hopeful: h } = a.ages; expect(h.full!).toBeLessThanOrEqual(e.full!); expect(e.full!).toBeLessThanOrEqual(c.full ?? 99); for (const x of [c, e, h]) expect(x.must ?? 99).toBeLessThanOrEqual(x.full ?? 99);
    expect(a.warnings.map((x) => x.code)).toEqual(expect.arrayContaining(['my_cover', 'cpf_age'])); expect(e.full).toBeGreaterThan(50);
  });
  it('copes with missing or odd answers', () => {
    expect(assess(Inputs.parse({}), w)).toEqual({ ready: false, missing: ['your date of birth', 'what living in Singapore will cost after you stop'] });
    // A move with no costs entered would look like free living.
    expect(assess(plan({ living: { stages: [{ years: 5, myPct: 0 }, { years: null, myPct: 80 }] } }), w)).toEqual({ ready: false, missing: ['what living in Malaysia will cost after you stop'] });
    expect(assess(plan({ family: { born: '1947-01-01', until: 95, hope: 60 }, money: { cash: 1e6 } }), w)).toMatchObject({ ready: true, now: 80, ages: { expected: { full: 80 } } });
    expect(() => run({ living: { myMust: 100, stages: [{ years: null, myPct: 100 }] } }, 60)).not.toThrow(); expect(() => project(plan({ living: { myMust: 100, stages: [{ years: null, myPct: 100 }] } }), { ...w, fx: {} }, 'expected', 60)).toThrow(/Settings/);
    expect(assess(plan({ family: { until: 60 } }), w).ready).toBe(true); expect(Inputs.safeParse({ money: { cash: -5 } }).success).toBe(false);
  });
});
