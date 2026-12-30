import type { Ctx, Db } from './db.ts';
import { loadBaseline, NICE_TO_HAVE } from './forecast.ts';
import { round2 } from './util.ts';

type Loaded = Awaited<ReturnType<typeof loadBaseline>>;
const ESSENTIAL = new Set(['Grocery', 'Transport', 'Petrol', 'Parking & Tolls', 'Utilities', 'Telco', 'Broadband', 'Repairs', 'Servicing']);

/** Average month of commitments over the next 12 full months, so yearly bills count for a twelfth each. */
export function commitments(l: Loaded) {
  const m0 = l.base.today.slice(0, 7), ev = l.base.events.filter((e) => e.date.slice(0, 7) > m0 && ['bill', 'loan', 'fund', 'installment'].includes(e.kind));
  const per = (f: (e: Loaded['base']['events'][number]) => boolean) => round2(-ev.filter(f).reduce((a, e) => a + e.amount, 0) / 12);
  const income = round2(l.rules.filter((r) => r.type === 'income').reduce((a, r) => a + l.monthly(r), 0) + l.base.otherIncome);
  return { fixedMonthly: per(() => true), essentialBills: per((e) => !e.optional), incomeMonthly: income };
}

export async function runway(c: Db, x: Ctx, loaded?: Loaded) {
  const l = loaded ?? await loadBaseline(c, x), { set } = l, k = commitments(l);
  const everyday = l.avg('expense', (h) => ESSENTIAL.has(h.cat) || h.is_fixed && !NICE_TO_HAVE.test(h.cat));
  const estimate = round2(k.essentialBills + everyday + l.family), burn = set.essentialMonthly ?? estimate;
  const funds = round2((await c.query('select * from assets where is_liquid')).rows.reduce((a, f) => a + l.sgd(f.quantity * f.unit_price, f.currency), 0));
  const liquid = round2(l.base.cash + funds - Math.max(0, l.cardsOwed)), [low, high] = set.soleBreadwinner ? [6, 12] : [3, 6];
  const months = burn > 0 ? Math.max(0, Math.round(liquid / burn * 10) / 10) : null;
  const status = months === null ? 'unknown' : months < low / 2 ? 'red' : months < low ? 'amber' : months < high ? 'ok' : 'strong';

  const isPay = (cat: string) => cat === 'Salary', salary = (l.rules.filter((r) => r.type === 'income' && isPay(r.cat)).reduce((a, r) => a + l.monthly(r), 0) + l.avg('income', (h) => isPay(h.cat))) * 12;
  const annualIncome = round2(set.annualIncome ?? (salary || k.incomeMonthly * 12));
  return { months, status, target: [low, high], essentialMonthly: round2(burn), essentialEstimate: estimate, essentialIsManual: set.essentialMonthly != null, liquid, cash: l.base.cash, moneyMarket: funds, cardsOwed: Math.max(0, l.cardsOwed),
    toReachMinimum: months === null ? null : round2(Math.max(0, burn * low - liquid)), annualIncome,
    settings: set, notes: l.notes.filter((n) => /income|history|rate/.test(n)) };
}

/** Monthly saving needed so that today's savings, growing at `return_pct`, meet the future cost. */
export function educationPlan(g: { cost_today: number; saved_amount: number; needed_by: string; cost_growth_pct: number; return_pct: number }, months: number) {
  const n = Math.max(0, months), i = g.return_pct / 1200, future = round2(g.cost_today * (1 + g.cost_growth_pct / 100) ** (n / 12)), have = g.saved_amount * (1 + i) ** n, gap = Math.max(0, future - have);
  return { futureCost: future, monthsLeft: n, monthly: round2(n === 0 ? gap : i ? gap * i / ((1 + i) ** n - 1) : gap / n), progress: Math.min(1, round2(have / future)) };
}
