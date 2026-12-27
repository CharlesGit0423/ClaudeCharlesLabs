import type { Ctx, Db } from './db.ts';
import { loadBaseline, NICE_TO_HAVE } from './forecast.ts';
import { round2 } from './util.ts';
import { loanBalanceNow } from './wealth.ts';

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

  const policies = (await c.query('select * from insurance_policies order by policy_type, name')).rows, mine = policies.filter((p) => p.insured === 'main_earner');
  const isPay = (cat: string) => cat === 'Salary', salary = (l.rules.filter((r) => r.type === 'income' && isPay(r.cat)).reduce((a, r) => a + l.monthly(r), 0) + l.avg('income', (h) => isPay(h.cat))) * 12;
  const annualIncome = round2(set.annualIncome ?? (salary || k.incomeMonthly * 12));
  const mortgages = round2(l.loans.filter((n) => n.kind === 'mortgage').reduce((a, n) => a + l.sgd(Math.max(loanBalanceNow(n, x.today), n.loan_limit ?? 0), n.currency), 0));
  const cover = (type: string, tied?: boolean) => round2(mine.filter((p) => p.policy_type === type && (tied === undefined || p.is_employer_tied === tied)).reduce((a, p) => a + l.sgd(p.sum_assured, p.currency), 0));
  const line = (type: string, label: string, need: number, why: string) => { const now = cover(type), portable = cover(type, false); return { type, label, need: round2(need), why, now, employerTied: cover(type, true), portable, gapNow: round2(Math.max(0, need - now)), gapIfJobEnds: round2(Math.max(0, need - portable)) }; };
  const hosp = mine.filter((p) => p.policy_type === 'hospital');
  const coverage = [line('life', 'Life', annualIncome * set.lifeMultiple, `${set.lifeMultiple} times yearly income`), line('critical_illness', 'Critical illness', annualIncome * set.ciMultiple, `${set.ciMultiple} times yearly income`), ...(mortgages ? [line('mortgage', 'Mortgage cover', mortgages, 'home loans still owed')] : [])];
  return { months, status, target: [low, high], essentialMonthly: round2(burn), essentialEstimate: estimate, essentialIsManual: set.essentialMonthly != null, liquid, cash: l.base.cash, moneyMarket: funds, cardsOwed: Math.max(0, l.cardsOwed),
    toReachMinimum: months === null ? null : round2(Math.max(0, burn * low - liquid)), annualIncome, coverage, hospital: { any: hosp.length > 0, portable: hosp.some((p) => !p.is_employer_tied) },
    policies: policies.map((p) => ({ id: p.id, name: p.name, policy_type: p.policy_type, sum_assured: p.sum_assured, currency: p.currency, is_employer_tied: p.is_employer_tied, renewal_date: p.renewal_date, insured: p.insured })), settings: set, notes: l.notes.filter((n) => /income|history|rate/.test(n)) };
}

/** What the family sees if the main earner cannot help. Only shared records, whoever asks. */
export async function emergency(c: Db, x: Ctx) {
  const shared = async (sql: string) => (await c.query(sql)).rows, S = `visibility = 'shared_household'`;
  const { rows: [hidden] } = await c.query(`select ${['accounts', 'loans', 'insurance_policies', 'properties', 'emergency_vault_items', 'recurring_rules'].map((t) => `(select count(*) from ${t} where owner_id = $1 and visibility = 'private'${t === 'accounts' ? ' and not archived' : t === 'recurring_rules' ? ' and active' : ''})::int as ${t}`).join(', ')}`, [x.userId]);
  return {
    asOf: x.today, hidden,
    items: await shared(`select i.*, u.display_name as owner from emergency_vault_items i join users u on u.id = i.owner_id where i.${S} order by array_position(array['first_steps','contact','will','bank','lender','insurance','property','other'], kind), title`),
    accounts: await shared(`select id, name, kind, last4, currency from accounts where ${S} and not archived order by kind, name`),
    loans: (await shared(`select * from loans where ${S} order by name`)).map((l) => ({ id: l.id, name: l.name, kind: l.kind, currency: l.currency, balance: loanBalanceNow(l, x.today) })),
    policies: await shared(`select id, name, policy_type, insured, insurer, policy_number, sum_assured, currency, is_employer_tied, renewal_date, nominee_notes from insurance_policies where ${S} order by policy_type, name`),
    properties: await shared(`select id, name, country from properties where ${S} order by name`),
    bills: await shared(`select r.id, r.name, r.amount, r.currency, r.interval_months, r.next_due_date as due, r.payment_method, case when a.${S} then a.name || coalesce(' ••' || a.last4, '') end as paid_from from recurring_rules r left join accounts a on a.id = r.account_id where r.${S} and r.active and r.type = 'expense'
       union all select p.id, p.title, p.expected_amount, p.currency, p.interval_months, p.next_due_date, p.payment_method, case when a.${S} then a.name || coalesce(' ••' || a.last4, '') end from reminder_policies p left join accounts a on a.id = p.account_id where p.${S} and p.active and p.recurring_rule_id is null and p.loan_id is null order by due`),
  };
}

/** Monthly saving needed so that today's savings, growing at `return_pct`, meet the future cost. */
export function educationPlan(g: { cost_today: number; saved_amount: number; needed_by: string; cost_growth_pct: number; return_pct: number }, months: number) {
  const n = Math.max(0, months), i = g.return_pct / 1200, future = round2(g.cost_today * (1 + g.cost_growth_pct / 100) ** (n / 12)), have = g.saved_amount * (1 + i) ** n, gap = Math.max(0, future - have);
  return { futureCost: future, monthsLeft: n, monthly: round2(n === 0 ? gap : i ? gap * i / ((1 + i) ** n - 1) : gap / n), progress: Math.min(1, round2(have / future)) };
}
