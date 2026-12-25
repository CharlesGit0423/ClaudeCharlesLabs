import { outlook, project, scenarioEvents, type Baseline } from './forecast.ts';
import { addMonths, round2 } from './util.ts';
import { eirPct, instalment } from './wealth.ts';

// ── Personal loan: is it worth it? ──
export type PersonalLoan = { amount: number; months: number; ratePct: number; rateType: 'flat' | 'reducing'; fees: number; purpose: 'cover' | 'spend' | 'invest'; yieldPct: number; taxPct: number; settleMonth: number | null; settleFeePct: number };
export type Capacity = { base: Baseline; fixedMonthly: number; incomeMonthly: number; everyday: number; maxFixedPct: number };

/** Yearly effective rate for uneven repayments. */
export function eirOfFlows(received: number, payments: number[]): number | null {
  if (received <= 0) return null;
  const total = payments.reduce((a, b) => a + b, 0); if (total <= received) return total === received ? 0 : null;
  let lo = 0, hi = 1;
  for (let k = 0; k < 200; k++) { const i = (lo + hi) / 2, pv = payments.reduce((a, p, n) => a + p / (1 + i) ** (n + 1), 0); pv > received ? lo = i : hi = i; }
  return round2(((1 + lo) ** 12 - 1) * 100);
}
export function loanCost(p: Pick<PersonalLoan, 'amount' | 'months' | 'ratePct' | 'rateType' | 'fees' | 'settleMonth' | 'settleFeePct'>) {
  const payment = p.rateType === 'flat' ? p.amount * (1 + p.ratePct / 100 * p.months / 12) / p.months : instalment(p.amount, p.ratePct, p.months);
  const eir = eirPct(p.amount - p.fees, payment, p.months);
  let early = null;
  if (p.settleMonth && p.settleMonth < p.months) {
    // What is still owed uses the loan's own effective rate, before fees.
    let lo = 0, hi = 1; for (let k = 0; k < 200; k++) { const i = (lo + hi) / 2; payment * (i ? (1 - (1 + i) ** -p.months) / i : p.months) > p.amount ? lo = i : hi = i; }
    let owed = p.amount; for (let k = 0; k < p.settleMonth; k++) owed = owed * (1 + lo) - payment;
    const penalty = owed * p.settleFeePct / 100, flows = Array.from({ length: p.settleMonth }, (_, i) => payment + (i === p.settleMonth! - 1 ? owed + penalty : 0));
    early = { month: p.settleMonth, settlement: round2(owed), penalty: round2(penalty), eirPct: eirOfFlows(p.amount - p.fees, flows), totalCost: round2(flows.reduce((a, b) => a + b, 0) - p.amount + p.fees) };
  }
  return { monthlyPayment: round2(payment), eirPct: eir, interest: round2(payment * p.months - p.amount), totalCost: round2(payment * p.months - p.amount + p.fees), early };
}

export const BRIDGE_MONTHS = 12;
export function evaluatePersonalLoan(p: PersonalLoan, cap: Capacity) {
  const cost = loanCost(p), eir = cost.early?.eirPct ?? cost.eirPct, { base } = cap;
  const before = project(base), after = project({ ...base, events: [...base.events, ...scenarioEvents({ kind: 'loan', amount: p.amount, date: base.today, months: p.months, ratePct: p.ratePct, rateType: p.rateType, fees: p.fees, keepsCash: p.purpose === 'cover' }, cost.monthlyPayment)] });
  const b = outlook(before), a = outlook(after), full = before.slice(1), surplus = round2(full.reduce((s, m) => s + m.income - m.bills - m.everyday, 0) / full.length);
  const known = cap.incomeMonthly > 0, ratio = (extra: number) => known ? Math.round((cap.fixedMonthly + extra) / cap.incomeMonthly * 1000) / 10 : null, ratioAfter = ratio(cost.monthlyPayment);
  const fits = known && surplus >= cost.monthlyPayment && !a.shortfall;
  const afterTax = round2(p.yieldPct * (1 - p.taxPct / 100)), hurdle = eir === null ? null : round2(eir + 1), redWarning = p.purpose === 'invest' && (hurdle === null || afterTax < hurdle);
  const spare = round2(b.lowest.balance - base.floor), fee = eir === null ? 'It costs more than it lends' : `The true cost is ${eir}% a year`, trim = cap.everyday * 0.2 * 3;
  const S = (n: number) => `S$${Math.round(Math.abs(n)).toLocaleString('en-SG')}`;
  const [verdict, reason]: ['AVOID' | 'BRIDGE_ONLY' | 'NOT_WORTH_IT', string] =
    redWarning ? ['NOT_WORTH_IT', hurdle === null ? `${fee}.` : `You would need ${hurdle}% after tax to be safely ahead, and expect ${afterTax}%.`]
    : ratioAfter !== null && ratioAfter > cap.maxFixedPct ? ['NOT_WORTH_IT', `Fixed commitments would take ${ratioAfter}% of your income, above your ${cap.maxFixedPct}% limit.`]
    : p.purpose === 'cover' && known && !b.shortfall ? ['AVOID', `You are not projected to run short, so there is no gap to cover. Your lowest month still holds ${S(b.lowest.balance)}.`]
    : p.purpose === 'spend' && spare >= p.amount ? ['AVOID', `Paying from cash is cheaper. Your lowest month would still be ${S(spare - p.amount)} above your cash floor.`]
    : p.purpose !== 'invest' && trim >= p.amount ? ['AVOID', `Trimming everyday spending by 20% for 3 months would free about ${S(trim)}, with no interest.`]
    : !known ? ['AVOID', 'No regular income is recorded, so there is nothing to show you can repay it. Add your salary under Plans first.']
    : surplus < cost.monthlyPayment ? ['NOT_WORTH_IT', `The ${S(cost.monthlyPayment)} instalment does not fit your average monthly surplus of ${surplus < 0 ? 'minus ' : ''}${S(surplus)}. You would roll the debt over.`]
    : a.shortfall ? ['NOT_WORTH_IT', `Cash would fall below your floor in ${a.shortfall.month.slice(0, 7)}, so the loan moves the gap instead of closing it.`]
    : (cost.early?.month ?? p.months) > BRIDGE_MONTHS ? ['AVOID', `It fits, but ${p.months} months is too long for a bridge. Borrow less or repay within ${BRIDGE_MONTHS} months.`]
    : ['BRIDGE_ONLY', `It fits your surplus and ends in ${addMonths(base.today, cost.early?.month ?? p.months).slice(0, 7)}. Use it once, and do not roll it over.`];
  return { quotedRatePct: p.ratePct, rateType: p.rateType, ...cost, verdict, reason,
    cashflow: { fits, averageSurplus: surplus, surplusAfter: round2(surplus - cost.monthlyPayment), before: b, after: a, fixedRatioPct: ratio(0), fixedRatioAfterPct: ratioAfter },
    arbitrage: p.purpose === 'invest' ? { afterTaxYieldPct: afterTax, hurdlePct: hurdle, redWarning } : null, months: { before, after } };
}

// ── Home loan refinancing ──
export type Offer = { name: string; ratePct: number; lockInMonths: number; thereafterRatePct: number | null; tenureMonths: number | null; clawback: number; legal: number; valuation: number; cashRebate: number };
export type CurrentLoan = { balance: number; months: number; ratePct: number; interestOnlyMonths: number };
/** Month by month. The instalment is worked out again whenever the rate changes. `extra` returns any lump sum paid that month. */
export function schedule(l: { balance: number; months: number; interestOnlyMonths?: number; rateAt: (m: number) => number; extra?: (m: number) => number; keepPayment?: boolean }) {
  let b = l.balance, pay = 0, last = -1, interest = 0; const rows: { payment: number; interest: number; balance: number }[] = [];
  for (let m = 1; m <= l.months && b > 0.005; m++) {
    const r = l.rateAt(m), i = b * r / 1200, io = m <= (l.interestOnlyMonths ?? 0);
    if (io) pay = i; else if (r !== last || m === (l.interestOnlyMonths ?? 0) + 1) { pay = instalment(b, r, l.months - m + 1); last = r; }
    const paid = Math.min(b + i, m === l.months ? b + i : pay), extra = Math.min(b + i - paid, l.extra?.(m) ?? 0);
    b = b + i - paid - extra; interest += i; rows.push({ payment: paid + extra, interest: i, balance: b });
  }
  return { rows, payment: rows[0]?.payment ?? 0, interest: round2(interest), interestBy: (m: number) => rows.slice(0, m).reduce((a, r) => a + r.interest, 0) };
}
export function compareRefinance(cur: CurrentLoan, offers: Offer[], holdMonths: number) {
  const hold = Math.min(holdMonths, cur.months), now = schedule({ ...cur, rateAt: () => cur.ratePct });
  const out = offers.map((o) => {
    const months = o.tenureMonths ?? cur.months, after = o.thereafterRatePct ?? o.ratePct, lock = Math.min(o.lockInMonths, months);
    const s = schedule({ balance: cur.balance, months, interestOnlyMonths: Math.min(cur.interestOnlyMonths, months - 1), rateAt: (m) => o.lockInMonths && m > o.lockInMonths ? after : o.ratePct });
    const netCost = round2(o.legal + o.valuation + o.clawback - o.cashRebate), monthlySaving = round2(cur.balance * (cur.ratePct - o.ratePct) / 1200), delta = round2(s.payment - now.payment);
    const breakEven = netCost <= 0 ? 0 : monthlySaving > 0 ? Math.ceil(netCost / monthlySaving) : null, saved = (m: number) => round2(now.interestBy(m) - s.interestBy(m) - netCost);
    const full = round2(now.interest - s.interest - netCost), limit = Math.min(hold, o.lockInMonths || Infinity);
    return { name: o.name, ratePct: o.ratePct, months, monthlyPayment: round2(s.payment), monthlyPaymentDelta: delta, netSwitchingCost: netCost, monthlyInterestSaving: monthlySaving, breakEvenMonth: breakEven,
      lateBreakEven: breakEven === null || breakEven > limit, lateBecause: breakEven === null || breakEven <= limit ? null : limit === hold ? 'plan' : 'lock_in', lockInMonths: lock, totalCostLockIn: round2(s.interestBy(lock) + netCost), currentCostLockIn: round2(now.interestBy(lock)), savingLockIn: lock ? saved(lock) : null,
      totalCostFull: round2(s.interest + netCost), savingFull: full, savingHold: saved(hold), lowerPaymentButCostsMore: delta < 0 && full <= 0 };
  });
  // Ranked on interest and fees saved while you expect to keep the loan, never on the monthly payment.
  const best = [...out].sort((a, b) => b.savingHold - a.savingHold)[0];
  return { current: { ...cur, monthlyPayment: round2(now.payment), totalCostFull: now.interest }, holdMonths: hold, offers: out, best: best && best.savingHold > 0 && !best.lateBreakEven ? best.name : null };
}
export function prepay(cur: CurrentLoan, p: { amount: number; firstMonth: number; yearly: boolean }) {
  const base = schedule({ ...cur, rateAt: () => cur.ratePct });
  const s = schedule({ ...cur, rateAt: () => cur.ratePct, extra: (m) => m === p.firstMonth || p.yearly && m > p.firstMonth && (m - p.firstMonth) % 12 === 0 ? p.amount : 0 });
  return { monthlyPayment: round2(base.payment), monthsNow: base.rows.length, monthsWith: s.rows.length, monthsSaved: base.rows.length - s.rows.length, interestNow: base.interest, interestWith: s.interest, interestSaved: round2(base.interest - s.interest) };
}
