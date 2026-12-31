import type { Ctx, Db } from './db.ts';
import { loadBaseline, NICE_TO_HAVE } from './forecast.ts';
import { FREQ } from './insurance.ts';
import { Inputs, type Plan } from './retirement.ts';
import { addMonths, monthsBetween, monthStart, round2 } from './util.ts';

const isLoan = (cat: string) => /Loan$|^Balance Transfer$/.test(cat);
/** A plan filled in from the records this person owns or shares. Call it inside asUser, never asReader: a shared plan must not reveal another member's private figures. */
export async function prefill(c: Db, x: Ctx): Promise<Plan> {
  const l = await loadBaseline(c, x), q = async (s: string, p: unknown[] = []) => (await c.query(s, p)).rows as any[], m0 = monthStart(x.today), sgd = l.sgd;
  const members = await q('select * from household_members order by date_of_birth nulls last, display_name'), policies = await q('select * from insurance_policies order by name'), assets = await q('select * from assets'), goals = await q('select * from education_goals order by needed_by');
  const self = members.find((m) => m.relationship === 'self'), spouse = members.find((m) => m.relationship === 'spouse'), kids = members.filter((m) => m.relationship === 'child');
  // Up to 12 full months of spending. Fixed bills, loans, children and insurance have their own steps, so they are left out here.
  const first = (await q('select min(txn_date) d from v_ledger'))[0]?.d as string | null, from = first && first > addMonths(m0, -12) ? monthStart(first) : addMonths(m0, -12), months = Math.max(1, monthsBetween(from, m0));
  const all = first && from < m0 ? await q(`select v.category as cat, coalesce(k.group_name, '') as grp, v.amount_sgd as s, v.category_id from v_ledger v join transactions t on t.id = v.id left join categories k on k.id = v.category_id where v.type = 'expense' and not v.is_irregular and t.recurring_rule_id is null and v.txn_date >= $1 and v.txn_date < $2`, [from, m0]) : [];
  const linked = new Set(policies.map((p) => p.recurring_rule_id)), rules = l.rules.filter((r) => r.type === 'expense' && !linked.has(r.id));
  // Yearly bills are often kept as a sinking fund or a reminder. The forecast has already dropped the ones that repeat a rule, loan or policy, so its next 12 months are used.
  const soon = addMonths(x.today, 12), planned = [...l.funds.map((f) => ({ id: f.id, name: f.name, currency: f.currency, each: f.target_amount, monthly: f.target_amount / f.cadence_months, category: f.category_id })), ...l.reminders.map((r) => ({ id: r.id, name: r.title, currency: r.currency, each: r.expected_amount, monthly: r.expected_amount / (r.interval_months || 12), category: r.category_id }))]
    .filter((b) => l.base.events.some((e) => e.name === b.name && ['fund', 'bill'].includes(e.kind) && e.date <= soon) && !policies.some((p) => p.sinking_fund_id === b.id || p.name === b.name) && !rules.some((r) => r.name === b.name));
  // A yearly bill already paid once is not also everyday spending.
  const spent = all.filter((r) => !planned.some((b) => b.category === r.category_id && r.s >= sgd(b.each, b.currency) / 2));
  const per = (f: (r: any) => boolean) => round2(Math.max(0, spent.filter(f).reduce((a, r) => a + r.s, 0) / months)), kid = (r: any) => (r.grp ?? r.group_name) === 'Kid Spending' && kids.length > 0, own = (r: any) => !kid(r) && !isLoan(r.cat ?? '') && !((r.cat ?? '') === 'Insurance' && policies.length);
  const everyday = (cat: string) => /^(Grocery|Transport|Petrol|Parking|Utilities|Telco|Broadband|Repairs|Servicing|Medical|Insurance|Car Insurance|Road Tax)/.test(cat);
  const kidsMonthly = per(kid) + rules.filter(kid).reduce((a, r) => a + l.monthly(r), 0);
  const nowMust = per((r) => own(r) && everyday(r.cat)), nowNice = per((r) => own(r) && !everyday(r.cat)), worth = (f: (a: any) => boolean) => round2(assets.filter(f).reduce((a, s) => a + sgd(s.quantity * s.unit_price, s.currency), 0));
  const income = l.rules.filter((r) => r.type === 'income'), pay = income.filter((r) => r.cat === 'Salary').reduce((a, r) => a + l.monthly(r), 0) + l.avg('income', (h) => h.cat === 'Salary');
  return Inputs.parse({
    family: { born: self?.date_of_birth ?? null, spouse: !!spouse, spouseBorn: spouse?.date_of_birth ?? null },
    children: kids.map((k) => { const g = goals.filter((g) => g.child.trim().toLowerCase() === k.display_name.trim().toLowerCase()).at(-1); return { id: k.id, name: k.display_name, born: k.date_of_birth, until: l.set.independentAge, monthly: round2(kidsMonthly / kids.length), ...(g && k.date_of_birth ? { eduCost: round2(sgd(g.cost_today, g.currency)), eduFrom: Math.max(0, Math.min(40, Math.floor(monthsBetween(k.date_of_birth, g.needed_by) / 12))), eduYears: 1 } : {}) }; }),
    loans: { items: l.loans.filter((n) => n.remaining_months > 0 && n.monthly_payment > 0).map((n) => ({ id: n.id, name: n.name, currency: n.currency, monthly: n.monthly_payment, monthsLeft: Math.max(0, n.remaining_months - Math.max(0, monthsBetween(n.outstanding_as_of, x.today))) })) },
    living: { nowMust, nowNice, sgMust: nowMust, sgNice: nowNice },
    // A loan payment with no loan record is kept as a bill, so it is not lost.
    bills: [...rules.filter((r) => own(r) || isLoan(r.cat ?? '') && !l.loans.some((n) => n.currency === r.currency && (n.property_id && n.property_id === r.property_id || n.name === r.name || Math.abs(n.monthly_payment - r.amount) <= r.amount * 0.1))).map((r) => ({ id: r.id, name: r.name, currency: r.currency, monthly: round2(r.amount / r.interval_months), must: !NICE_TO_HAVE.test(r.cat ?? '') })), ...planned.map(({ category, each, ...b }) => ({ ...b, monthly: round2(b.monthly) })), ...(l.family > 0 ? [{ id: 'family', name: 'Money to family', monthly: l.family }] : [])],
    policies: policies.map((p) => {
      const mine = p.payment_rail !== 'employer_covered', ms = p.payment_rail === 'cpf_medisave' && p.premium_amount > 0, hospital = ['medishield_ip', 'medical_my'].includes(p.policy_category) || p.benefit === 'hospital', life = ['life_term', 'life_whole', 'mortgage'].includes(p.policy_category) || p.benefit === 'life', job = p.is_employer_covered && !p.is_portable;
      return { id: p.id, name: p.name, currency: p.currency, country: p.country, kind: hospital ? 'hospital' : life ? 'life' : 'other', yearly: mine ? round2((p.premium_amount ?? 0) * 12 / FREQ[p.billing_frequency as keyof typeof FREQ]) : 0, medisavePct: ms ? Math.round((1 - (p.cash_portion ?? 0) / p.premium_amount) * 100) : 0, rises: hospital ? 'medical' : 'level', pay: job ? 'job' : 'life', ends: job ? 'job' : 'never' };
    }),
    money: { pay: round2(pay * 12), cash: round2(Math.max(0, l.base.cash - Math.max(0, l.cardsOwed))), investments: worth((a) => a.kind === 'stock' || a.kind === 'fund'), cpfBalance: worth((a) => a.kind === 'cpf_oa' || a.kind === 'cpf_sa'), medisave: worth((a) => a.kind === 'cpf_ma'),
      sources: income.filter((r) => r.cat !== 'Salary').map((r) => { const v = round2(l.monthly(r) * 12); return { id: r.id, name: r.name, kind: /dividend/i.test(r.name) ? 'dividend' : /^Rental/.test(r.cat ?? '') ? 'rent' : 'other', low: v, mid: v, high: v }; }) },
  });
}

type Change = { label: string; from: number | string | null; to: number | string | null; money: boolean };
/** Only the figures that came from the records are compared. What the person typed, such as payouts, stages or ages, is never touched. */
export function latest(p: Plan, f: Plan): { inputs: Plan; changes: Change[] } {
  const n = structuredClone(p), changes: Change[] = [];
  const set = (o: any, k: string, to: any, label: string, money = true) => { if (to !== null && o[k] !== to) { changes.push({ label, from: o[k], to, money }); o[k] = to; } };
  set(n.family, 'born', f.family.born, 'Your date of birth', false); if (f.family.spouse) { n.family.spouse = true; set(n.family, 'spouseBorn', f.family.spouseBorn, 'Spouse’s date of birth', false); }
  set(n.living, 'nowMust', f.living.nowMust, 'Must-have spending a month'); set(n.living, 'nowNice', f.living.nowNice, 'Nice-to-have spending a month');
  for (const [k, l] of [['pay', 'Pay a year'], ['cash', 'Cash'], ['investments', 'Investments'], ['cpfBalance', 'CPF'], ['medisave', 'MediSave']] as const) set(n.money, k, f.money[k], l);
  const lists: [any[], any[], [string, string, boolean][]][] = [[n.children, f.children, [['born', 'date of birth', false], ['monthly', 'cost a month', true]]], [n.loans.items, f.loans.items, [['monthly', 'payment a month', true], ['monthsLeft', 'months left', false]]], [n.bills, f.bills, [['monthly', 'a month', true]]], [n.policies, f.policies, [['yearly', 'premium a year', true], ['medisavePct', 'paid by MediSave, %', false]]]];
  for (const [mine, fresh, keys] of lists) {
    for (const g of fresh) { const o = mine.find((o) => o.id === g.id); if (!o) { mine.push(g); changes.push({ label: g.name, from: null, to: 'Added', money: false }); continue; } for (const [k, l, m] of keys) set(o, k, g[k], `${g.name}: ${l}`, m); }
    // Entries typed into the plan have ids starting "own-". Others came from a record that has since been deleted.
    for (let i = mine.length - 1; i >= 0; i--) if (!mine[i].id.startsWith('own-') && !fresh.some((g) => g.id === mine[i].id)) { changes.push({ label: mine[i].name, from: 'In the plan', to: 'Removed', money: false }); mine.splice(i, 1); }
  }
  return { inputs: Inputs.parse(n), changes };
}
