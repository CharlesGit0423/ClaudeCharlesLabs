import { SHARE_CURRENCIES } from './ledger.ts';
import type { Db } from './db.ts';
import { addMonths, diffDays, monthsBetween, round2 } from './util.ts';

// ── Loan maths ──
/** Balance after `months` more payments. */
export function balanceAfter(outstanding: number, ratePct: number, payment: number, months: number) {
  let b = outstanding; const i = ratePct / 1200;
  for (let k = 0; k < months && b > 0; k++) b = Math.max(0, b * (1 + i) - payment);
  return round2(b);
}
export const loanBalanceNow = (l: any, today: string) => {
  const m = wholeMonths(l.outstanding_as_of, today);
  // Interest-only months (home still being built) do not reduce the balance.
  return balanceAfter(l.outstanding, l.annual_rate_pct, fullPayment(l), m - Math.min(m, interestOnlyMonths(l, l.outstanding_as_of)));
};
const wholeMonths = (from: string, to: string) => { const m = Math.max(0, monthsBetween(from, to)); return m && to.slice(8) < from.slice(8) ? m - 1 : m; };
export const interestOnlyMonths = (l: any, from: string) => l.interest_only_until && l.interest_only_until > from ? wholeMonths(from, l.interest_only_until) : 0;
/** The instalment once principal repayment starts. Estimated from the full loan if the bank has not confirmed it yet. */
export function fullPayment(l: any): number {
  if (l.monthly_payment > 0 || !l.interest_only_until) return l.monthly_payment;
  const n = l.remaining_months - interestOnlyMonths(l, l.outstanding_as_of);
  return n > 0 ? round2(instalment(l.loan_limit ?? l.outstanding, l.annual_rate_pct, n)) : 0;
}
/** Yearly effective rate that equates cash received with the payments made. */
export function eirPct(netReceived: number, payment: number, months: number): number | null {
  if (netReceived <= 0 || payment * months <= netReceived) return payment * months === netReceived ? 0 : null;
  let lo = 0, hi = 1;
  for (let k = 0; k < 200; k++) { const i = (lo + hi) / 2, pv = payment * (1 - (1 + i) ** -months) / i; pv > netReceived ? lo = i : hi = i; }
  return round2(((1 + lo) ** 12 - 1) * 100);
}
export const instalment = (p: number, ratePct: number, months: number) => { const i = ratePct / 1200; return i ? p * i / (1 - (1 + i) ** -months) : p / months; };

export function arbitrage(a: { amount: number; months: number; ratePct: number; rateType: 'flat' | 'reducing'; fees: number; yieldPct: number; taxPct: number }) {
  const payment = a.rateType === 'flat' ? a.amount * (1 + a.ratePct / 100 * a.months / 12) / a.months : instalment(a.amount, a.ratePct, a.months);
  const eir = eirPct(a.amount - a.fees, payment, a.months); // fees are inside the EIR
  const afterTax = round2(a.yieldPct * (1 - a.taxPct / 100));
  const hurdle = eir === null ? null : round2(eir + 1);
  return { monthlyPayment: round2(payment), eirPct: eir, afterTaxYieldPct: afterTax, hurdlePct: hurdle, spreadPct: eir === null ? null : round2(afterTax - eir), redWarning: hurdle === null || afterTax < hurdle };
}

export function loanAdvice(l: any, today: string, benchmarks: Record<string, number | undefined>) {
  const balance = loanBalanceNow(l, today), elapsed = Math.max(0, monthsBetween(l.outstanding_as_of, today)), left = Math.max(0, l.remaining_months - elapsed);
  const daysToLockEnd = l.lock_in_end ? diffDays(l.lock_in_end, today) : null, locked = daysToLockEnd !== null && daysToLockEnd > 0;
  const bench = benchmarks[l.benchmark];
  const eir = round2(((1 + l.annual_rate_pct / 1200) ** 12 - 1) * 100);
  const interestOnly = !!l.interest_only_until && l.interest_only_until > today, ioLeft = Math.min(left, interestOnlyMonths(l, today));
  const interest = (pct: number) => balance * pct / 1200, payment = fullPayment(l);
  let refi = null;
  if (l.offer_rate_pct !== null && left > 0 && balance > 0) {
    const saving = interestOnly ? round2(interest(l.annual_rate_pct) - interest(l.offer_rate_pct)) : round2(instalment(balance, l.annual_rate_pct, left) - instalment(balance, l.offer_rate_pct, left));
    const cost = round2(l.switching_fees + (locked ? l.clawback_amount : 0));
    refi = { offerRatePct: l.offer_rate_pct, monthlySaving: saving, switchingCost: cost, breakEvenMonths: saving > 0 ? Math.ceil(cost / saving) : null, worthIt: saving > 0 && cost / saving < Math.min(left, 24) };
  }
  return { balance, interestOnly, interestOnlyMonthsLeft: ioLeft, currentPayment: interestOnly ? round2(interest(l.annual_rate_pct)) : payment, fullPayment: payment, paymentEstimated: !!l.interest_only_until && !(l.monthly_payment > 0),
    undrawn: interestOnly && l.loan_limit ? round2(Math.max(0, l.loan_limit - balance)) : 0,
    // Keys are due but the figures still describe the building period.
    needsUpdate: !!l.interest_only_until && !interestOnly && l.outstanding_as_of < l.interest_only_until, monthsLeft: left, eirPct: eir, benchmarkPct: bench ?? null, spreadOverBenchmarkPct: bench === undefined ? null : round2(l.annual_rate_pct - bench), daysToLockEnd, locked, reviewNow: daysToLockEnd !== null && daysToLockEnd <= 90, refi };
}

// ── Hold vs. sell ──
export type RoeInput = { value: number; loanBalance: number; sellingCostPct: number; exitTax: number; clawback: number; netRentalCashflow: number; principalPaydown: number; growth: number; benchmarkPct: number };
export function holdVsSell(i: RoeInput) {
  const equity = round2(i.value * (1 - i.sellingCostPct / 100) - i.exitTax - i.clawback - i.loanBalance);
  const gain = round2(i.netRentalCashflow + i.principalPaydown + i.growth);
  const roe = equity > 0 ? round2(gain / equity * 100) : null;
  const verdict = roe === null ? 'REVIEW' : roe >= i.benchmarkPct ? 'HOLD' : roe >= i.benchmarkPct - 1 ? 'REVIEW' : 'CONSIDER SELLING';
  return { netRealizableEquity: equity, annualGain: gain, roePct: roe, verdict: verdict as 'HOLD' | 'REVIEW' | 'CONSIDER SELLING' };
}
/** Annualised growth from valuations at least ~6 months apart. */
export function growthFromHistory(h: { valued_on: string; market_value: number }[]): number | null {
  const s = [...h].sort((a, b) => a.valued_on < b.valued_on ? -1 : 1), a = s[0], b = s.at(-1);
  if (!a || !b || a.market_value <= 0) return null;
  const days = diffDays(b.valued_on, a.valued_on);
  return days < 180 ? null : round2(((b.market_value / a.market_value) ** (365 / days) - 1) * 100);
}

export const DEFAULTS = { opportunityCostPct: 4, myrDriftPct: 0, sora3mPct: undefined as number | undefined, oprPct: undefined as number | undefined,
  // Forecast and insurance
  cashFloor: 0, maxFixedPct: 60, soleBreadwinner: true, essentialMonthly: null as number | null, annualIncome: null as number | null, lifeMultiple: 9, ciMultiple: 4, independentAge: 23, replacementYears: 10, maxPremiumPct: 15 };
export async function settings(c: Db) { return { ...DEFAULTS, ...(await c.query('select settings from households')).rows[0]?.settings } as typeof DEFAULTS; }

export async function propertyReport(c: Db, today: string) {
  const set = await settings(c), from = addMonths(today, -12);
  const props = (await c.query('select * from properties order by created_at')).rows, loans = (await c.query('select * from loans')).rows;
  const hist = (await c.query('select property_id, valued_on, market_value from property_valuation_history order by valued_on')).rows;
  // Everything is measured in the property's own currency, so FX noise does not look like return.
  const flows = (await c.query(`select l.property_id, l.type, coalesce(k.builtin_key, l.category) as category, sum(case when l.original_currency = p.currency then l.original_amount else l.amount_sgd / fx_on(p.currency, l.txn_date) end) as amt, min(l.txn_date) as first
     from v_ledger l join properties p on p.id = l.property_id left join categories k on k.id = l.category_id where l.txn_date > $1 and l.txn_date <= $2 group by 1,2,3`, [from, today])).rows;
  return props.map((p) => {
    const f = flows.filter((q) => q.property_id === p.id), isLoan = (q: any) => /Home Loan$/.test(q.category);
    const total = (fn: (q: any) => boolean) => round2(f.filter(fn).reduce((a, q) => a + q.amt, 0));
    // With under a year of records, compare like with like: scale rent and costs to 12 months once there are 3+ months.
    const first = f.reduce((a, q) => q.first < a ? q.first : a, today), dataMonths = f.length ? Math.min(12, monthsBetween(first, today) + 1) : 0, scale = dataMonths >= 3 ? 12 / dataMonths : 1;
    const rent = round2(total((q) => q.type === 'income') * scale), costs = round2(total((q) => q.type === 'expense' && !isLoan(q)) * scale), loanPaid = total((q) => q.type === 'expense' && isLoan(q));
    const building = !!p.completion_date && p.completion_date > today, imputed = !building && p.usage === 'own_stay' ? round2(p.imputed_monthly_rent * 12) : 0;
    const mine = loans.filter((l) => l.property_id === p.id && l.currency === p.currency);
    let balance = 0, paydown = 0, payments = 0, clawback = 0;
    for (const l of mine) {
      const b = loanBalanceNow(l, today); balance += b; const io = Math.min(12, l.interest_only_until && l.interest_only_until > today ? Math.max(1, interestOnlyMonths(l, today)) : 0), after = balanceAfter(b, l.annual_rate_pct, fullPayment(l), 12 - io); paydown += b - after;
      payments += io * b * l.annual_rate_pct / 1200 + Math.max(0, Math.min(12, l.remaining_months) - io) * fullPayment(l); if (l.lock_in_end && l.lock_in_end > today) clawback += l.clawback_amount;
    }
    // Until a year of loan payments is recorded, use the contractual amount.
    const debtService = round2(Math.max(loanPaid, payments));
    const mineHist = hist.filter((h) => h.property_id === p.id), histG = growthFromHistory(mineHist), growthPct = p.expected_growth_pct ?? histG ?? 0;
    const cashflow = round2(rent + imputed - costs - debtService);
    const benchmark = round2(set.opportunityCostPct - (p.currency === 'MYR' ? set.myrDriftPct : 0));
    const r = holdVsSell({ value: p.market_value, loanBalance: balance + p.unpaid_balance, sellingCostPct: p.selling_cost_pct, exitTax: p.exit_tax_amount, clawback, netRentalCashflow: cashflow, principalPaydown: paydown, growth: p.market_value * growthPct / 100, benchmarkPct: benchmark });
    // Not finished yet, or too little rental history for a verdict.
    if (building || p.usage === 'rental' && dataMonths < 3) r.verdict = 'REVIEW';
    return { ...p, underConstruction: building, history: mineHist, dataMonths, loanBalance: round2(balance), rent, imputedRent: imputed, costs, debtService, netRentalCashflow: cashflow, principalPaydown: round2(paydown), growthPct, growthSource: p.expected_growth_pct !== null ? 'your estimate' : histG !== null ? 'valuation history' : 'none yet (0%)',
      netYieldPct: p.market_value ? round2((rent + imputed - costs) / p.market_value * 100) : 0, benchmarkPct: benchmark, valuationStale: diffDays(today, p.valued_on) > 92, ...r };
  });
}

export async function netWorth(c: Db, today: string) {
  const fx = Object.fromEntries((await c.query(`select x as c, fx_on(x::currency_code, current_date) as r from unnest($1::text[]) x`, [SHARE_CURRENCIES])).rows.map((r) => [r.c, r.r])) as Record<string, number | null>;
  const missing = new Set<string>();
  const sgd = (v: number, cur: string) => { const r = fx[cur]; if (r == null) { if (v) missing.add(cur); return 0; } return v * r; };
  const items: { group: string; name: string; amount: number; currency: string; sgd: number; side: 'asset' | 'liability' }[] = [];
  const add = (side: 'asset' | 'liability', group: string, name: string, amount: number, currency: string) => { if (amount) items.push({ side, group, name, amount: round2(amount), currency, sgd: round2(sgd(amount, currency)) }); };
  for (const a of (await c.query('select * from v_account_balances where not archived')).rows)
    a.balance >= 0 ? add('asset', 'Cash & deposits', a.name, a.balance, a.currency) : add('liability', a.kind === 'credit_card' ? 'Credit cards' : 'Overdrafts', a.name, -a.balance, a.currency);
  for (const a of (await c.query('select * from assets')).rows) add('asset', a.kind.startsWith('cpf') ? 'CPF' : a.kind === 'stock' || a.kind === 'fund' ? 'Investments' : 'Other', a.name, a.quantity * a.unit_price, a.currency);
  for (const p of (await c.query('select name, cash_value, currency from insurance_policies where cash_value > 0')).rows) add('asset', 'Insurance cash value', p.name, p.cash_value, p.currency);
  for (const p of (await c.query('select * from properties')).rows) { add('asset', 'Property', p.name, p.market_value, p.currency); add('liability', 'Still to pay developers', p.name, p.unpaid_balance, p.currency); }
  for (const l of (await c.query('select * from loans')).rows) add('liability', l.kind === 'mortgage' ? 'Mortgages' : 'Other loans', l.name, loanBalanceNow(l, today), l.currency);
  for (const p of (await c.query('select * from v_installments where remaining > 0')).rows) items.push({ side: 'liability', group: 'Installments', name: p.description, amount: p.remaining, currency: p.currency, sgd: round2(p.remaining * p.fx_rate_to_sgd) });
  const tot = (s: string) => round2(items.filter((i) => i.side === s).reduce((a, i) => a + i.sgd, 0));
  return { assets: tot('asset'), liabilities: tot('liability'), net: round2(tot('asset') - tot('liability')), items, fx, missingFx: [...missing] };
}
