import { cardBills } from './bills.ts';
import type { Ctx, Db } from './db.ts';
import { SHARE_CURRENCIES, sliceAmount } from './ledger.ts';
import { monthlyContribution } from './recurring.ts';
import { addMonths, daysInMonth, diffDays, keysMatch, merchantKey, monthsBetween, monthStart, round2 } from './util.ts';
import { fullPayment, loanAdvice, settings } from './wealth.ts';

/** Money moving on a date, in SGD. Positive comes in. `periodic` = not every month, so an average hides it. */
export type Event = { date: string; name: string; amount: number; periodic: boolean; kind: 'income' | 'bill' | 'loan' | 'installment' | 'draft' | 'card' | 'fund' | 'scenario'; optional?: boolean };
export type Baseline = { today: string; cash: number; floor: number; everyday: number; otherIncome: number; otherIncomeReceived?: number; events: Event[] };
export type ForecastMonth = { month: string; partial: boolean; opening: number; income: number; bills: number; everyday: number; closing: number; periodic: number; spike: boolean; belowFloor: boolean; shortfall: number; items: Event[] };
export const HORIZON = 12;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return !s.length ? 0 : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Closing cash = opening cash + income - bills on their due month - usual everyday spending.
 * Covers the rest of this month plus the 12 after it, so every yearly bill appears at least once.
 */
export function project(b: Baseline): ForecastMonth[] {
  const m0 = monthStart(b.today), left = (daysInMonth(b.today) - Number(b.today.slice(8))) / daysInMonth(b.today);
  let cash = b.cash;
  const out = Array.from({ length: HORIZON + 1 }, (_, i): ForecastMonth => {
    const month = addMonths(m0, i), items = b.events.filter((e) => (monthStart(e.date) < m0 ? m0 : monthStart(e.date)) === month).sort((x, y) => x.date < y.date ? -1 : x.date > y.date ? 1 : x.amount - y.amount);
    const everyday = round2(i ? b.everyday : b.everyday * left), usual = i ? b.otherIncome : Math.max(0, b.otherIncome - (b.otherIncomeReceived ?? 0));
    const income = round2(usual + items.reduce((a, e) => a + Math.max(0, e.amount), 0)), bills = round2(-items.reduce((a, e) => a + Math.min(0, e.amount), 0));
    const opening = cash; cash = round2(cash + income - bills - everyday);
    return { month, partial: !i, opening, income, bills, everyday, closing: cash, periodic: round2(-items.reduce((a, e) => a + (e.periodic ? Math.min(0, e.amount) : 0), 0)), spike: false, belowFloor: cash < b.floor || cash < 0, shortfall: round2(Math.max(0, Math.max(0, b.floor) - cash)), items };
  });
  const typical = median(out.slice(1).map((m) => m.bills + m.everyday));
  for (const m of out) m.spike = m.periodic > 0 && m.bills + m.everyday > typical * 1.1;
  return out;
}

export const everyOccurrence = (first: string, interval: number | null, until: string, end?: string | null) => {
  const out: string[] = [];
  for (let k = 0; k < 400; k++) { const d = addMonths(first, k * (interval ?? 0)); if (d > until || end && d > end) break; out.push(d); if (!interval) break; }
  return out;
};

export type FundWarning = { id: string; name: string; currency: string; dueDate: string; days: number; level: 30 | 60; target: number; reserved: number; missing: number; monthlyTopUp: number; hasFund: boolean };
/** Bills a household could drop within a month or so. */
export const NICE_TO_HAVE = /^(Streaming|Cloud|Software|Memberships|Gym|Enrichment Classes)$/;
const LOAN_CATS = /Home Loan$|^Personal Loan$/;

/** Reads the caller's visible records and turns them into dated cash movements. Changes nothing. */
export async function loadBaseline(c: Db, x: Ctx) {
  const today = x.today, m0 = monthStart(today), until = addMonths(m0, HORIZON + 1), set = await settings(c), notes: string[] = [], events: Event[] = [];
  const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
  const fx = Object.fromEntries((await q(`select x as c, fx_on(x::currency_code, current_date) r from unnest($1::text[]) x`, [SHARE_CURRENCIES])).map((r) => [r.c, r.r])) as Record<string, number | null>, missing = new Set<string>();
  const sgd = (v: number, cur: string) => { const r = fx[cur]; if (r == null) { if (v) missing.add(cur); return 0; } return v * r; };
  const add = (date: string, name: string, amount: number, cur: string, kind: Event['kind'], periodic = false, optional = false) => { if (date < until) events.push({ date: date < today ? today : date, name, amount: round2(sgd(amount, cur)), kind, periodic, optional }); };

  let cash = 0, owed = 0, later = 0;
  const bills = await cardBills(c, x);
  for (const a of await q('select * from v_account_balances where not archived')) {
    if (a.kind !== 'credit_card') { cash += sgd(a.balance, a.currency); continue; }
    owed -= sgd(a.balance, a.currency); let left = -a.balance;
    // With cut-off dates set, what is owed falls on each bill's due date. The rest is paid next month.
    for (const b of bills.find((k) => k.card.id === a.id)?.bills ?? []) { const part = round2(Math.min(b.remaining, left)); if (part > 0) { add(b.due, `${a.name} bill`, -part, a.currency, 'card'); left -= part; } }
    later += sgd(left, a.currency);
  }
  if (later > 0) add(addMonths(m0, 1), 'Card balances owed now', -later, 'SGD', 'card');

  const rules = await q(`select r.*, coalesce(k.builtin_key, k.name) as cat, k.group_name from recurring_rules r left join categories k on k.id = r.category_id where r.active and r.type <> 'transfer'`);
  const funds = await q('select * from sinking_funds order by due_date');
  const reminders = await q('select r.* from reminder_policies r where active and recurring_rule_id is null and loan_id is null and expected_amount is not null and not exists (select 1 from insurance_policies p where p.id = r.insurance_policy_id and (p.sinking_fund_id is not null or p.recurring_rule_id is not null))');
  const loans = await q('select * from loans');
  for (const r of rules) for (const d of everyOccurrence(r.next_due_date, r.interval_months, until, r.end_date)) add(d, r.name, r.type === 'income' ? r.amount : -r.amount, r.currency, r.type === 'income' ? 'income' : 'bill', r.interval_months > 1, NICE_TO_HAVE.test(r.cat ?? ''));

  // The same bill is often set up twice (a fund and a rule, or a reminder and a fund). Count it once.
  const near = (a: string, b: string) => Math.abs(diffDays(a, b)) <= 45, alike = (f: any, name: string, cat: string | null, due: string) => near(f.due_date, due) && (keysMatch(merchantKey(f.name), merchantKey(name)) || !!cat && f.category_id === cat);
  const unfunded: any[] = [];
  for (const f of funds) {
    const rule = rules.find((r) => r.type === 'expense' && (r.sinking_fund_id === f.id || r.interval_months > 1 && alike(f, r.name, r.category_id, r.next_due_date)));
    if (!rule) for (const d of everyOccurrence(f.due_date, f.cadence_months, until)) add(d, f.name, -f.target_amount, f.currency, 'fund', f.cadence_months > 1);
  }
  for (const p of reminders) {
    if (funds.some((f) => alike(f, p.title, p.category_id, p.next_due_date)) || rules.some((r) => r.type === 'expense' && r.interval_months === p.interval_months && near(r.next_due_date, p.next_due_date) && (keysMatch(merchantKey(r.name), merchantKey(p.title)) || !!p.category_id && r.category_id === p.category_id))) continue;
    for (const d of everyOccurrence(p.next_due_date, p.interval_months, until)) add(d, p.title, -p.expected_amount, p.currency, 'bill', p.interval_months !== 1);
    if (!p.interval_months || p.interval_months >= 6) unfunded.push({ id: p.id, name: p.title, due_date: p.next_due_date, target_amount: p.expected_amount, currency: p.currency });
  }
  for (const r of rules) if (r.type === 'expense' && r.interval_months >= 6 && !funds.some((f) => r.sinking_fund_id === f.id || alike(f, r.name, r.category_id, r.next_due_date))) unfunded.push({ id: r.id, name: r.name, due_date: r.next_due_date, target_amount: r.amount, currency: r.currency });

  for (const l of loans) {
    const a = loanAdvice(l, today, {}); if (a.balance <= 0 || a.monthsLeft <= 0) continue;
    const rule = rules.find((r) => r.type === 'expense' && r.currency === l.currency && (l.property_id && r.property_id === l.property_id && /Home Loan$/.test(r.cat ?? '') || keysMatch(merchantKey(r.name), merchantKey(l.name)) || LOAN_CATS.test(r.cat ?? '') && Math.abs(r.amount - a.currentPayment) <= a.currentPayment * 0.1));
    if (!rule && a.currentPayment > 0) notes.push(`${l.name} is not in your recurring bills, so its payment is taken from the loan record.`);
    for (let k = 1; k <= Math.min(HORIZON, a.monthsLeft); k++) {
      const d = addMonths(m0, k), io = !!l.interest_only_until && d <= l.interest_only_until, due = io ? a.currentPayment : fullPayment(l);
      if (!rule) add(d, `${l.name} payment`, -due, l.currency, 'loan');
      else if (a.interestOnly && !io && due > rule.amount) add(d, `${l.name}: higher instalment after keys`, rule.amount - due, l.currency, 'loan');
    }
  }
  for (const p of await q(`select p.*, (select coalesce(max(installment_no), 0) from transactions t where t.installment_plan_id = p.id and not is_installment_parent and txn_date <= $1) as done from installment_plans p`, [today]))
    for (let n = p.done + 1; n <= p.months; n++) add(addMonths(p.start_date, n - 1), `${p.description} (${n}/${p.months})`, -sliceAmount(p, n), p.currency, 'installment');
  // Entries not in today's balances yet: drafts waiting for you, and anything dated later.
  for (const t of await q(`select * from transactions where type <> 'transfer' and not is_installment_parent and installment_plan_id is null and (status = 'pending_review' or txn_date > $1)`, [today])) add(t.txn_date, t.description, t.type === 'income' ? t.original_amount : -t.original_amount, t.original_currency, 'draft');

  // Everyday spending: what is left of the last 3 full months after everything planned above.
  // Recurring bills link to their entries; funds and reminders do not, so their categories are left out.
  const planned = [...new Set([...funds, ...reminders].map((r) => r.category_id).filter(Boolean))], keys = rules.map((r) => r.merchant_key).filter(Boolean), plannedIncome = rules.filter((r) => r.type === 'income').map((r) => r.category_id);
  const hist = await q(`select date_trunc('month', t.txn_date)::date as month, t.type, coalesce(k.builtin_key, k.name) as cat, k.is_fixed, sum(t.converted_sgd_amount) s from transactions t join categories k on k.id = t.category_id
     where t.status = 'posted' and not t.is_installment_parent and t.recurring_rule_id is null and t.installment_plan_id is null and t.sinking_fund_id is null and not t.is_irregular and t.txn_date >= $1 and t.txn_date <= $2
       and case when t.type = 'income' then not t.category_id = any($4) else not (t.category_id = any($3) and (k.is_fixed or k.sinking_eligible)) and not t.merchant_key = any($5) and not ($6 and coalesce(k.builtin_key, k.name) ~ 'Loan$') end
     group by 1,2,3,4`, [addMonths(m0, -3), today, planned, plannedIncome, keys, loans.length > 0]);
  const first = (await q(`select min(txn_date) d from transactions where status = 'posted'`))[0].d as string | null, full = first ? Math.min(3, monthsBetween(first, m0) - (first.slice(8) > '07' ? 1 : 0)) : 0;
  const of = (type: string, now: boolean, f = (_: any) => true) => hist.filter((h) => h.type === type && (h.month === m0) === now && (now || h.month >= addMonths(m0, -Math.max(1, full))) && f(h)).reduce((a, h) => a + h.s, 0);
  const day = Number(today.slice(8)), scaled = !full && day >= 7, avg = (type: string, f?: (r: any) => boolean) => round2(Math.max(0, full ? of(type, false, f) / full : scaled && type === 'expense' ? of(type, true, f) / day * daysInMonth(today) : 0));
  // Money to family is not spending, but it leaves the accounts, so cash has to cover it.
  for (const r of await q(`select month, category as cat, sum(amount_sgd) s from v_ledger where type = 'family' and not is_irregular and txn_date >= $1 and txn_date <= $2 group by 1,2`, [addMonths(m0, -3), today])) hist.push({ ...r, type: 'family', is_fixed: false });
  const family = full ? avg('family') : round2(Math.max(0, of('family', true))), everyday = round2(avg('expense') + family), otherIncome = avg('income'), otherIncomeReceived = of('income', true);
  if (scaled) notes.push('Everyday spending is estimated from this month so far. It gets steadier after a full month of entries.');
  else if (!full) notes.push('There is not enough history yet to estimate everyday spending, so the real balance will be lower than shown.');
  if (!rules.some((r) => r.type === 'income') && !otherIncome) notes.push('No regular income is recorded. Add your salary under Plans > Recurring bills and income.');
  if (missing.size) notes.push(`There is no exchange rate for ${[...missing].join(' and ')} yet, so those amounts are left out.`);

  const top = (f: any, hasFund: boolean): FundWarning | null => {
    const days = diffDays(f.due_date, today), reserved = f.saved_amount ?? 0, gap = round2(f.target_amount - reserved);
    return days > 60 || days < 0 || gap <= 0 ? null : { id: f.id, name: f.name, currency: f.currency, dueDate: f.due_date, days, level: days <= 30 ? 30 : 60, target: f.target_amount, reserved, missing: gap, monthlyTopUp: monthlyContribution({ ...f, saved_amount: reserved }, today), hasFund };
  };
  const fundWarnings = [...funds.map((f) => top(f, true)), ...unfunded.map((f) => top(f, false))].filter((f) => f !== null).sort((a, b) => a.days - b.days);
  const reserved = round2(funds.reduce((a, f) => a + sgd(f.saved_amount, f.currency), 0));
  const base: Baseline = { today, cash: round2(cash), floor: set.cashFloor, everyday, otherIncome, otherIncomeReceived, events };
  // Monthly equivalents, used for affordability and the emergency buffer.
  const monthly = (e: { amount: number; currency: string; interval_months?: number; cadence_months?: number }) => sgd(e.amount, e.currency) / (e.interval_months ?? e.cadence_months ?? 1);
  return { base, notes, fundWarnings, reserved, cardsOwed: round2(owed), rules, funds, reminders, loans, monthly, sgd, avg, family, set };
}
type Loaded = Awaited<ReturnType<typeof loadBaseline>>;

export function outlook(months: ForecastMonth[]) {
  const low = months.reduce((a, m) => m.closing < a.closing ? m : a), short = months.find((m) => m.belowFloor) ?? null;
  return { lowest: { month: low.month, balance: low.closing }, shortfall: short && { month: short.month, balance: short.closing, amount: short.shortfall }, end: months.at(-1)!.closing };
}
export async function forecast(c: Db, x: Ctx, loaded?: Loaded) {
  const l = loaded ?? await loadBaseline(c, x), months = project(l.base);
  await c.query('delete from cashflow_forecasts where user_id = $1', [x.userId]);
  for (const m of months) await c.query('insert into cashflow_forecasts (user_id, month, projected_balance, spike_flag, projected_shortfall_amount, computed_on) values ($1,$2,$3,$4,$5,$6)', [x.userId, m.month, m.closing, m.spike, m.shortfall, x.today]);
  return { asOf: x.today, cash: l.base.cash, reserved: l.reserved, floor: l.base.floor, everyday: l.base.everyday, months, ...outlook(months), fundWarnings: l.fundWarnings, notes: l.notes };
}

export type Scenario = { kind: 'purchase' | 'ipp' | 'loan'; amount: number; date: string; months: number; ratePct: number; rateType: 'flat' | 'reducing'; fees: number; keepsCash: boolean };
export function scenarioEvents(s: Scenario, payment: number): Event[] {
  const e = (date: string, name: string, amount: number): Event => ({ date, name, amount: round2(amount), periodic: false, kind: 'scenario' });
  if (s.kind === 'purchase') return [e(s.date, 'This purchase', -s.amount)];
  // An installment plan starts straight away; a loan is repaid from the month after.
  if (s.kind === 'ipp') return Array.from({ length: s.months }, (_, i) => e(addMonths(s.date, i), `This plan (${i + 1}/${s.months})`, -(s.amount / s.months + (i ? 0 : s.fees))));
  return [...(s.keepsCash ? [e(s.date, 'Loan money received', s.amount - s.fees)] : []), ...Array.from({ length: s.months }, (_, i) => e(addMonths(s.date, i + 1), `Loan repayment (${i + 1}/${s.months})`, -payment))];
}
