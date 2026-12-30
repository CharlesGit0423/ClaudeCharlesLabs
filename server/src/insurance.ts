import type { Ctx, Db } from './db.ts';
import { loadBaseline } from './forecast.ts';
import { educationPlan, commitments, runway } from './protection.ts';
import { AppError, monthsBetween, round2 } from './util.ts';
import { loanBalanceNow } from './wealth.ts';

export const FREQ = { monthly: 1, quarterly: 3, semi_annual: 6, annual: 12 } as const;
export const RAILS = ['cash_sgd', 'cash_myr', 'cpf_medisave', 'cpf_oa', 'employer_covered', 'credit_card_ipp'] as const;
export const CASH_RAILS = ['cash_sgd', 'cash_myr', 'credit_card_ipp'];
export const CATEGORIES = ['medishield_ip', 'life_term', 'life_whole', 'critical_illness', 'disability', 'employer_group', 'medical_my', 'mortgage', 'other'] as const;
export const VERDICTS = ['ADEQUATE', 'OVER_INSURED_TRIM_CANDIDATE', 'UNDER_INSURED_GAP', 'REVIEW_AT_RENEWAL'] as const;
export type Verdict = typeof VERDICTS[number];
export type Kind = 'life' | 'critical_illness' | 'hospital' | 'disability' | 'mortgage' | 'other';

/** What a policy pays out for. */
export const kindOf = (p: { policy_category: string; benefit?: string | null }): Kind => ({ life_term: 'life', life_whole: 'life', medishield_ip: 'hospital', medical_my: 'hospital', critical_illness: 'critical_illness', disability: 'disability', mortgage: 'mortgage' } as Record<string, Kind>)[p.policy_category] ?? (p.benefit as Kind) ?? 'other';
/** The part of one premium that leaves your bank account or card. MediSave, CPF and employer money is not cash. */
export const cashDue = (p: { premium_amount: number | null; payment_rail: string; cash_portion: number | null }) => !p.premium_amount ? 0 : CASH_RAILS.includes(p.payment_rail) ? p.premium_amount : p.cash_portion ?? 0;

/** Yearly premiums in SGD, split by who really pays. */
export function rollup(policies: any[], sgd: (n: number, cur: string) => number) {
  const t = { cash: 0, medisave: 0, cpfOa: 0, employer: 0, savings: 0, cashValue: 0 };
  for (const p of policies) {
    const times = 12 / FREQ[p.billing_frequency as keyof typeof FREQ], cash = cashDue(p), rest = (p.premium_amount ?? 0) - cash, y = (n: number) => sgd(n, p.currency) * times;
    t.cash += y(cash); t[p.payment_rail === 'cpf_medisave' ? 'medisave' : p.payment_rail === 'cpf_oa' ? 'cpfOa' : 'employer'] += CASH_RAILS.includes(p.payment_rail) ? 0 : y(rest);
    if (p.payment_rail !== 'employer_covered') t.savings += y(p.savings_portion ?? 0);
    t.cashValue += sgd(p.cash_value ?? 0, p.currency);
  }
  for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] = round2(t[k]);
  return { ...t, household: round2(t.cash + t.medisave + t.cpfOa), protection: round2(t.cash + t.medisave + t.cpfOa - t.savings), cashMonthly: round2(t.cash / 12) };
}

// ── The adequacy check. Rules only, so it gives the same answer every time and works without AI. ──
export type Money4Check = { annualIncome: number; livingMonthly: number; loanMonthly: number; surplusMonthly: number; mortgages: number; otherDebts: number; liquid: number; cpf: number; investments: number; education: number; runwayMonths: number | null; runwayTarget: number; independentAge: number; replacementYears: number; ciYears: number; lifeMultiple: number };
export type Finding = { code: string; verdict: Verdict; area: 'gap' | 'overlap' | 'employer' | 'cost' | 'data'; title: string; detail: string; tradeoff: string; verify: string[]; next: string; policyIds: string[] };
export type AuditOptions = { excludeEmployer: boolean; maxPremiumPct: number };
const S = (n: number) => `S$${Math.round(Math.abs(n)).toLocaleString('en-SG')}`;
export const ageOn = (dob: string | null, today: string) => dob ? Math.max(0, Math.floor(monthsBetween(dob, today) / 12) - (monthsBetween(dob, today) % 12 === 0 && dob.slice(8) > today.slice(8) ? 1 : 0)) : null;
const OVER = 1.25, NEAR = 0.9;

export function auditInsurance(i: { today: string; members: any[]; policies: any[]; money: Money4Check; sgd: (n: number, cur: string) => number }, o: AuditOptions) {
  const { money: m, members, policies, sgd } = i, out: Finding[] = [], add = (f: Omit<Finding, 'policyIds'> & { policyIds?: string[] }) => { out.push({ policyIds: [], ...f }); };
  const self = members.find((x) => x.relationship === 'self'), kids = members.filter((x) => x.relationship === 'child'), spouse = members.find((x) => x.relationship === 'spouse'), ids = (ps: any[]) => ps.map((p) => p.id as string);
  // Cover that ends with the job. A group plan you can take with you still counts.
  const tied = (p: any) => p.is_employer_covered && !p.is_portable, of = (who: any, kind: Kind) => policies.filter((p) => p.member_id === who?.id && kindOf(p) === kind), sum = (ps: any[]) => ps.reduce((a, p) => a + sgd(p.sum_assured, p.currency), 0);

  // How much the family would need: clear debts, replace living costs until the children are independent, finish education, less what is already there.
  const ages = kids.map((k) => ageOn(k.date_of_birth, i.today)), known = ages.filter((a) => a !== null);
  const years = known.length ? Math.max(0, ...known.map((a) => m.independentAge - a)) : m.replacementYears, debts = m.mortgages + m.otherDebts, living = m.livingMonthly * 12 * years, offsets = m.liquid + m.cpf;
  const lifeNeed = round2(Math.max(0, debts + living + m.education - offsets)), ciNeed = round2((m.livingMonthly + m.loanMonthly) * 12 * m.ciYears);
  const why = `Clears ${S(debts)} of loans, replaces ${S(m.livingMonthly)} a month of living costs for ${years} years${m.education > 0 ? `, and finishes ${S(m.education)} of education goals` : ''}, less ${S(offsets)} in cash and CPF.`;
  const size = (code: string, kind: 'life' | 'critical_illness', label: string, need: number, basis: string, guide: number) => {
    // A mortgage policy pays off the home loan, so it counts towards life cover, up to what is owed.
    const mine = of(self, kind), mort = kind === 'life' ? of(self, 'mortgage') : [], cover = (f: (p: any) => boolean) => round2(sum(mine.filter(f)) + Math.min(m.mortgages, sum(mort.filter(f))));
    const all = cover(() => true), own = cover((p) => !tied(p)), have = o.excludeEmployer ? own : all, gap = Math.max(0, need - have), extra = own - need, ps = ids([...mine, ...mort]);
    const line = { need, all, own, counted: have, gap: round2(gap), guide };
    if (m.livingMonthly + m.loanMonthly <= 0 && debts <= 0) return line; // the missing-figures finding explains why
    const rule = guide > 0 ? ` For comparison, the common rule of thumb suggests ${S(guide)}.` : '';
    if (have < need * NEAR) add({ code, verdict: 'UNDER_INSURED_GAP', area: 'gap', title: `${label}: about ${S(gap)} short`, detail: `Estimated need ${S(need)}. Cover counted ${S(have)}${o.excludeEmployer && all > own ? `, leaving out ${S(all - own)} that ends with the job` : ''}. ${basis}${rule}`, tradeoff: 'Term cover usually closes a gap for the lowest premium, but builds no cash value. Relying on savings instead is free until the day it is needed.', verify: ['Does each policy pay in full on top of the others?', 'When does each policy end, and is that after the youngest child is independent?'], next: `Get quotes for around ${S(Math.ceil(gap / 5e4) * 5e4)} of ${kind === 'life' ? 'term life' : 'critical illness'} cover, and compare them with lowering the loans.`, policyIds: ps });
    else if (need > 0 && own > need * OVER && extra > 5e4) add({ code: `${code}_over`, verdict: 'OVER_INSURED_TRIM_CANDIDATE', area: 'overlap', title: `${label}: about ${S(extra)} more than the estimated need`, detail: `Your own policies pay ${S(own)}, against an estimated need of ${S(need)}. ${basis}${rule}`, tradeoff: 'Trimming frees cash for savings. Buying the cover back later costs more and depends on your health at that time.', verify: ['Can the sum assured be reduced without ending the policy?', 'Is there a surrender charge or loss of bonus?', 'Would your health allow you to buy it again?'], next: 'Ask the insurer for the premium at a lower sum assured. Keep as is until you have that in writing.', policyIds: ps });
    else add({ code, verdict: 'ADEQUATE', area: 'gap', title: `${label}: roughly matches the need`, detail: `Cover counted ${S(have)}, against an estimated need of ${S(need)}. ${basis}${rule}`, tradeoff: 'The need falls each year as loans shrink and children grow, so cover that fits today can become too much later.', verify: ['Has income, a loan or the family changed since you bought it?'], next: 'Check again at the next renewal.', policyIds: ps });
    return line;
  };
  const life = size('life', 'life', 'Life cover', lifeNeed, why, m.annualIncome * m.lifeMultiple), ci = size('ci', 'critical_illness', 'Critical illness cover', ciNeed, `Keeps bills and loans paid for ${m.ciYears} years without the main income.`, m.annualIncome * 4);
  if (self && !of(self, 'disability').some((p) => !o.excludeEmployer || !tied(p))) add({ code: 'disability', verdict: 'REVIEW_AT_RENEWAL', area: 'gap', title: 'No disability income cover is recorded for the main earner', detail: 'Being alive but unable to work can cost a one-income family more than a death claim, because the income stops and care costs start.', tradeoff: 'Disability income cover can be costly. A long waiting period before it pays makes it cheaper, if your cash buffer can carry you that far.', verify: ['Does your life policy include total and permanent disability?', 'Are you covered by CareShield Life or ElderShield, and how much does it pay a month?'], next: 'Record any cover you already have, then see what is missing.' });

  // Hospital cover is needed by each person, not only the earner.
  const family = policies.filter((p) => p.shared_with_family && kindOf(p) === 'hospital');
  for (const who of members) {
    const direct = of(who, 'hospital'), all = [...direct, ...family.filter((p) => p.member_id !== who.id)], own = all.filter((p) => !tied(p)), main = own.filter((p) => p.hospital_tier !== 'rider' && p.hospital_tier !== 'basic'), riders = own.filter((p) => p.hospital_tier === 'rider'), job = all.filter(tied), name = who.display_name;
    if (!all.length) add({ code: `hospital:${who.id}`, verdict: 'UNDER_INSURED_GAP', area: 'gap', title: `${name}: no hospital cover recorded`, detail: who.residency_country === 'SG' ? 'Singapore citizens and permanent residents are covered by MediShield Life automatically, for subsidised wards. Record it if that applies.' : 'Private hospital bills in Malaysia are paid out of pocket without a medical policy.', tradeoff: 'Public hospitals cost far less, with longer waits and less choice.', verify: [`Is ${name} already on a government or employer plan that is not recorded here?`], next: `Record ${name}’s existing cover, or get a quote for a basic plan.` });
    else if (!own.length) add({ code: `hospital:${who.id}`, verdict: o.excludeEmployer ? 'UNDER_INSURED_GAP' : 'REVIEW_AT_RENEWAL', area: 'employer', title: `${name}: hospital cover depends on the job`, detail: 'If the job ends, this cover ends too. A new policy can then exclude any illness that started in the meantime.', tradeoff: 'A basic personal plan overlaps with work cover today, but it is what stays when the job goes.', verify: ['Can the group plan be converted to a personal one, and within how many days?'], next: 'Price a basic personal plan now, while in good health.', policyIds: ids(job) });
    const places = new Set(main.map((p) => p.country)), twin = [...places].map((k) => main.filter((p) => p.country === k)).find((x) => x.length > 1);
    if (twin) add({ code: `double:${who.id}`, verdict: 'OVER_INSURED_TRIM_CANDIDATE', area: 'overlap', title: `${name}: ${twin.length} hospital plans in ${twin[0].country === 'SG' ? 'Singapore' : 'Malaysia'}`, detail: `${twin.map((p) => p.name).join(' and ')} both cover hospital bills. Hospital plans repay what you spent, so two plans rarely pay twice.`, tradeoff: 'A second plan can fill the first one’s limits, but you pay two premiums for one bill.', verify: ['Which plan pays first, and does the second pay anything after that?', 'Would ending one lose cover for an existing illness?'], next: 'Before the next renewal, ask both insurers what each would pay on the same bill.', policyIds: ids(twin) });
    if (places.size > 1) add({ code: `border:${who.id}`, verdict: 'REVIEW_AT_RENEWAL', area: 'overlap', title: `${name}: medical cover in both Singapore and Malaysia`, detail: `${main.map((p) => p.name).join(' and ')} may cover the same treatment. ${name} lives in ${who.residency_country === 'SG' ? 'Singapore' : 'Malaysia'}.`, tradeoff: 'Keeping both gives a choice of where to be treated. Dropping one saves its premium, but may be hard to reverse.', verify: ['Does either plan pay for planned treatment across the border, or only emergencies?', 'Where would you really go for a major operation?'], next: 'Decide where major treatment would happen, then keep the plan that fits.', policyIds: ids(main) });
    if (riders.length > 1) add({ code: `riders:${who.id}`, verdict: 'OVER_INSURED_TRIM_CANDIDATE', area: 'overlap', title: `${name}: ${riders.length} hospital riders`, detail: `${riders.map((p) => p.name).join(' and ')} may cover the same deductible or co-insurance.`, tradeoff: 'Riders lower the bill you pay yourself, and their premiums rise sharply with age.', verify: ['Which costs does each rider cover that the other does not?'], next: 'Keep the one that covers the larger share, once the insurer confirms the wording.', policyIds: ids(riders) });
    if (riders.length && job.length) add({ code: `rider_job:${who.id}`, verdict: 'REVIEW_AT_RENEWAL', area: 'overlap', title: `${name}: a rider on top of employer hospital cover`, detail: 'While employed, the company plan may already pay the deductible that the rider covers.', tradeoff: 'Dropping the rider saves cash now. Adding it back later may need a health check.', verify: ['Does the company plan pay the deductible and co-insurance of a personal plan?'], next: 'Consider a cheaper rider at renewal, not dropping the main plan.', policyIds: ids([...riders, ...job]) });
  }
  for (const k of kids) {
    const l = of(k, 'life').filter((p) => !tied(p)); if (!l.length) continue;
    const whole = l.some((p) => p.policy_category === 'life_whole');
    add({ code: `child_life:${k.id}`, verdict: 'OVER_INSURED_TRIM_CANDIDATE', area: 'overlap', title: `${k.display_name}: ${S(sum(l))} of life cover on a child`, detail: 'Life cover replaces income, and the family does not depend on a child’s income. Hospital and critical illness cover for the child, and enough cover on the main earner, usually matter more.', tradeoff: `${whole ? 'Ending a whole life policy early often returns less than was paid in. ' : ''}Keeping it does lock in cover while the child is healthy.`, verify: [whole ? 'What is the surrender value now, and when does it break even?' : 'What would reducing it save each year?', 'Can the premium be stopped while keeping a smaller paid-up policy?'], next: 'Do not add more. Compare keeping it, making it paid-up, and moving the premium to the main earner’s gap.', policyIds: ids(l) });
  }
  if (spouse && kids.length && !of(spouse, 'critical_illness').length) add({ code: 'spouse_ci', verdict: 'REVIEW_AT_RENEWAL', area: 'gap', title: `${spouse.display_name}: no critical illness cover recorded`, detail: 'A parent who earns little or nothing still provides childcare. If they fell seriously ill, you may need to pay for help or take unpaid leave.', tradeoff: 'A small amount for a few years of help costs much less than full income replacement.', verify: ['What would childcare and help at home cost for a year?'], next: 'Price cover for one to two years of help, after the main earner’s gaps are closed.' });

  const job = policies.filter(tied), jobSum = sum(job.filter((p) => ['life', 'critical_illness'].includes(kindOf(p))));
  if (job.length) add({ code: 'employer', verdict: m.runwayMonths !== null && m.runwayMonths < m.runwayTarget ? 'UNDER_INSURED_GAP' : 'REVIEW_AT_RENEWAL', area: 'employer', title: `${job.length} ${job.length === 1 ? 'policy ends' : 'policies end'} when the job does`, detail: `${job.map((p) => p.name).join(', ')}${jobSum > 0 ? `, worth ${S(jobSum)} of life and critical illness cover` : ''}. Income stops on the same day${m.runwayMonths === null ? '.' : `, and cash covers ${m.runwayMonths} months against a target of at least ${m.runwayTarget}.`}`, tradeoff: 'Work cover is free, so use it. Just do not cut personal cover because of it.', verify: ['What is the last day of cover after resigning or being let go?', 'Is there an option to convert it to a personal policy?'], next: 'Ask HR for the group policy summary and the conversion terms.', policyIds: ids(job) });

  const year = rollup(policies, sgd), pct = m.annualIncome > 0 ? round2(year.household / m.annualIncome * 100) : null, paid = policies.filter((p) => p.premium_amount && p.payment_rail !== 'employer_covered').map((p) => ({ p, y: sgd(p.premium_amount, p.currency) * 12 / FREQ[p.billing_frequency as keyof typeof FREQ] })).sort((a, b) => b.y - a.y);
  if (pct !== null && pct > o.maxPremiumPct) add({ code: 'premium_share', verdict: 'OVER_INSURED_TRIM_CANDIDATE', area: 'cost', title: `Premiums take ${pct}% of income, above your ${o.maxPremiumPct}% limit`, detail: `${S(year.household)} a year: ${S(year.cash)} cash and ${S(year.medisave + year.cpfOa)} from CPF. The largest ${paid.length > 1 ? 'are' : 'is'} ${paid.slice(0, 2).map((x) => `${x.p.name} (${S(x.y)})`).join(' and ')}.`, tradeoff: 'Cutting the largest premium helps most, but may also be the cover you need most.', verify: ['How much of each premium is protection and how much is savings?'], next: 'Look at savings-type policies and rider levels first, and protection last.', policyIds: ids(paid.slice(0, 2).map((x) => x.p)) });
  else if (pct !== null && year.household > 0) add({ code: 'premium_share', verdict: 'ADEQUATE', area: 'cost', title: `Premiums take ${pct}% of income`, detail: `${S(year.household)} a year, within your ${o.maxPremiumPct}% limit: ${S(year.cash)} cash and ${S(year.medisave + year.cpfOa)} from CPF.`, tradeoff: 'Affordable does not mean needed. Each policy should still answer a real risk.', verify: ['How fast do the premiums rise with age?'], next: 'Check the share again when income or premiums change.' });
  const wl = policies.filter((p) => (p.savings_portion ?? 0) > 0), surplus = m.surplusMonthly * 12;
  if (year.savings > 0 && (surplus <= 0 || year.savings > (surplus + year.savings) * 0.25)) add({ code: 'locked', verdict: life.gap > 0 || ci.gap > 0 ? 'OVER_INSURED_TRIM_CANDIDATE' : 'REVIEW_AT_RENEWAL', area: 'cost', title: `${S(year.savings)} a year is locked into policy savings`, detail: `${surplus > 0 ? `That is ${Math.round(year.savings / (surplus + year.savings) * 100)}% of what you could save.` : 'You have little or no monthly surplus at present.'} It is hard to reach in an emergency.${life.gap > 0 || ci.gap > 0 ? ' There is also a protection gap that the same money could close.' : ''}`, tradeoff: 'Policy savings enforce discipline and may include guarantees. They are slow to access, and leaving early often costs money.', verify: ['What is the guaranteed return, not the illustrated one?', 'What is the surrender value today?'], next: 'Do not surrender yet. Ask for a paid-up quote, and compare the guaranteed return with paying down loans.', policyIds: ids(wl) });
  for (const p of policies.filter((p) => p.payment_rail === 'cpf_medisave' && p.medisave_limit !== null && p.premium_amount)) {
    const y = p.premium_amount * 12 / FREQ[p.billing_frequency as keyof typeof FREQ], fromMs = y - cashDue(p) * 12 / FREQ[p.billing_frequency as keyof typeof FREQ];
    if (fromMs > p.medisave_limit + 0.01) add({ code: `medisave:${p.id}`, verdict: 'REVIEW_AT_RENEWAL', area: 'cost', title: `${p.name}: part of the premium must be paid in cash`, detail: `The yearly MediSave limit you entered is ${S(sgd(p.medisave_limit, p.currency))}, but ${S(sgd(fromMs, p.currency))} is recorded as paid from MediSave.`, tradeoff: 'A lower ward class may fit within the limit, with less choice of hospital.', verify: ['What are the current withdrawal limits for this age?'], next: `Enter about ${S(sgd((fromMs - p.medisave_limit) * FREQ[p.billing_frequency as keyof typeof FREQ] / 12, p.currency))} as the cash part of each premium.`, policyIds: [p.id] });
  }
  if (policies.length && !out.some((f) => f.area === 'overlap')) add({ code: 'no_overlap', verdict: 'ADEQUATE', area: 'overlap', title: 'No overlap found', detail: `Checked ${policies.length} ${policies.length === 1 ? 'policy' : 'policies'} for doubled hospital plans, repeated riders, cover in both countries, life cover on children and cover well above the need.`, tradeoff: 'This compares what you recorded. Overlaps hidden in policy wording will not show.', verify: ['Do any policies include riders that are not recorded here?'], next: 'Add any missing riders, then run the check again.' });
  if (policies.length && !job.length) add({ code: 'no_employer', verdict: 'ADEQUATE', area: 'employer', title: 'No recorded cover depends on a job', detail: 'Losing the job would stop the income but not the cover.', tradeoff: 'If your employer does provide cover, recording it shows where you may be paying twice.', verify: ['Does your employer provide any group insurance?'], next: 'Record group cover from work, if there is any.' });
  const missing = [!self && 'who the main earner is', ages.includes(null) && 'a child’s date of birth', m.livingMonthly <= 0 && 'monthly living costs', m.annualIncome <= 0 && 'yearly income', policies.some((p) => !p.premium_amount && p.payment_rail !== 'employer_covered') && 'the premium for some policies', policies.some((p) => p.policy_category === 'life_whole' && p.savings_portion === null) && 'how much of a whole life premium is savings', policies.some((p) => p.policy_category === 'employer_group' && !p.benefit) && 'what an employer policy covers', !policies.length && 'any policies'].filter(Boolean) as string[];
  if (missing.length) add({ code: 'data', verdict: 'REVIEW_AT_RENEWAL', area: 'data', title: 'Some figures are missing', detail: `Not recorded yet: ${missing.join(', ')}. The result is less reliable without them.`, tradeoff: 'A rough answer now is useful, but do not change a policy because of it.', verify: [], next: 'Fill these in, then run the check again.' });

  const rank: Verdict[] = ['UNDER_INSURED_GAP', 'OVER_INSURED_TRIM_CANDIDATE', 'REVIEW_AT_RENEWAL', 'ADEQUATE'];
  out.sort((a, b) => rank.indexOf(a.verdict) - rank.indexOf(b.verdict));
  const n = (v: Verdict) => out.filter((f) => f.verdict === v).length, gaps = n('UNDER_INSURED_GAP'), trims = n('OVER_INSURED_TRIM_CANDIDATE');
  return { overall: out[0]?.verdict ?? 'REVIEW_AT_RENEWAL' as Verdict, findings: out, sizing: { life, ci, years, debts: round2(debts), living: round2(living), education: m.education, offsets: round2(offsets) }, premiums: { ...year, pctOfIncome: pct },
    summary: `${gaps ? `${gaps} possible gap${gaps > 1 ? 's' : ''}` : 'No clear gap'} and ${trims ? `${trims} place${trims > 1 ? 's' : ''} you may be paying too much` : 'no clear excess'}. ${o.excludeEmployer ? 'Employer cover is left out, as if the job had ended.' : 'Employer cover is counted, as if the job continues.'}` };
}

/** Everything the check and the page need, limited to what this person may see. */
export async function loadInsurance(c: Db, x: Ctx) {
  const l = await loadBaseline(c, x), run = await runway(c, x, l), k = commitments(l), rows = async (sql: string) => (await c.query(sql)).rows, owed = (f: (n: any) => boolean) => round2(l.loans.filter(f).reduce((a, n) => a + l.sgd(Math.max(loanBalanceNow(n, x.today), n.loan_limit ?? 0), n.currency), 0));
  const members = await rows(`select * from household_members order by array_position(array['self','spouse','child','other'], relationship), date_of_birth nulls last, display_name`), policies = await rows('select * from insurance_policies order by policy_category, name');
  const loanMonthly = round2(l.rules.filter((r) => r.type === 'expense' && /Loan$/.test(r.cat ?? '')).reduce((a, r) => a + l.monthly(r), 0) - l.base.events.filter((e) => e.kind === 'loan').reduce((a, e) => a + e.amount, 0) / 12);
  const assets = await rows('select * from assets'), worth = (f: (a: any) => boolean) => round2(assets.filter(f).reduce((a, s) => a + l.sgd(s.quantity * s.unit_price, s.currency), 0));
  const education = round2((await rows('select * from education_goals')).reduce((a, g) => a + l.sgd(Math.max(0, educationPlan(g, monthsBetween(x.today, g.needed_by)).futureCost - g.saved_amount), g.currency), 0));
  const money: Money4Check = { annualIncome: run.annualIncome, livingMonthly: round2(Math.max(0, run.essentialMonthly - loanMonthly)), loanMonthly, surplusMonthly: round2(k.incomeMonthly - k.fixedMonthly - l.base.everyday), mortgages: owed((n) => n.kind === 'mortgage'), otherDebts: round2(owed((n) => n.kind !== 'mortgage')), liquid: Math.max(0, run.liquid), cpf: worth((a) => a.kind.startsWith('cpf')), investments: worth((a) => a.kind === 'stock' || a.kind === 'fund' && !a.is_liquid), education, runwayMonths: run.months, runwayTarget: run.target[0], independentAge: l.set.independentAge, replacementYears: l.set.replacementYears, ciYears: l.set.ciMultiple, lifeMultiple: l.set.lifeMultiple };
  return { today: x.today, members, policies, money, sgd: l.sgd, run, notes: l.notes, set: l.set, loaded: l };
}

// ── Saving a policy ──
export async function beforePolicy(c: Db, x: Ctx, b: any, old?: any) {
  // Not a column. Kept off the list of values to save, but passed on to afterPolicy.
  const aside = b.set_aside; delete b.set_aside; Object.defineProperty(b, 'setAside', { value: aside, enumerable: false });
  if (!old && !b.member_id) {
    b.member_id = (await c.query(`select id from household_members where relationship = 'self'`)).rows[0]?.id;
    if (!b.member_id) throw new AppError(422, 'Add the main earner under Insurance > Family first.');
  }
  const n = { policy_category: 'life_term', payment_rail: 'cash_sgd', ...old, ...b }, work = n.policy_category === 'employer_group' || n.payment_rail === 'employer_covered';
  if (n.policy_category === 'employer_group' && !n.benefit) throw new AppError(422, 'Choose what the employer policy covers.');
  if (n.policy_category === 'employer_group' && !old && !b.payment_rail) b.payment_rail = 'employer_covered';
  b.is_employer_covered = work;
  if (!work) b.is_portable = true; else if (b.is_portable === undefined && !old?.is_employer_covered) b.is_portable = false;
  if ((n.cash_portion ?? 0) > (n.premium_amount ?? 0) || (n.savings_portion ?? 0) > (n.premium_amount ?? 0)) throw new AppError(422, 'The cash or savings part cannot be more than the premium.');
}
export async function linkFund(c: Db, x: Ctx, p: any) {
  const due = cashDue(p), cadence = FREQ[p.billing_frequency as keyof typeof FREQ];
  if (!p.renewal_date) throw new AppError(422, 'Enter the next premium date first.');
  if (due <= 0) throw new AppError(422, 'There is no cash to set aside: this premium is not paid in cash.');
  if (cadence === 1) throw new AppError(422, 'Monthly premiums do not need a sinking fund.');
  if (p.recurring_rule_id) throw new AppError(422, 'This premium is already a recurring bill. Link the fund to that bill under Plans.');
  const { rows: [f] } = p.sinking_fund_id
    ? await c.query('update sinking_funds set name = $2, currency = $3, target_amount = $4, due_date = $5, cadence_months = $6, visibility = $7 where id = $1 returning *', [p.sinking_fund_id, p.name, p.currency, due, p.renewal_date, cadence, p.visibility])
    : await c.query('insert into sinking_funds (household_id, owner_id, visibility, name, currency, target_amount, due_date, cadence_months) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *', [x.householdId, x.userId, p.visibility, p.name, p.currency, due, p.renewal_date, cadence]);
  if (!f) throw new AppError(403, 'You can view this sinking fund but not change it.');
  if (!p.sinking_fund_id) await c.query('update insurance_policies set sinking_fund_id = $2 where id = $1', [p.id, f.id]);
  return f;
}
export async function afterPolicy(c: Db, x: Ctx, p: any, b: any, old?: any) {
  const due = cashDue(p), cadence = FREQ[p.billing_frequency as keyof typeof FREQ], can = !!p.renewal_date && due > 0 && cadence > 1 && !p.recurring_rule_id;
  // Half-yearly and yearly premiums get a sinking fund unless you say no. An existing one follows the policy.
  const want = can && (b.setAside ?? (old ? !!p.sinking_fund_id : cadence >= 6));
  if (want) p.sinking_fund_id = (await linkFund(c, x, p)).id;
  else if (p.sinking_fund_id) { await c.query('delete from sinking_funds where id = $1', [p.sinking_fund_id]); p.sinking_fund_id = null; }
  if (!p.renewal_date) return void await c.query('delete from reminder_policies where insurance_policy_id = $1', [p.id]);
  // Only the cash part is an expected amount, so MediSave and employer premiums remind you without touching the forecast.
  await c.query(`insert into reminder_policies (household_id, owner_id, visibility, title, insurance_policy_id, next_due_date, anchor_date, interval_months, lead_days, expected_amount, currency) values ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10)
    on conflict (insurance_policy_id) do update set title = excluded.title, visibility = excluded.visibility, expected_amount = excluded.expected_amount, currency = excluded.currency, active = true,
      lead_days = case when reminder_policies.interval_months = excluded.interval_months then reminder_policies.lead_days else excluded.lead_days end, interval_months = excluded.interval_months,
      anchor_date = case when reminder_policies.next_due_date = excluded.next_due_date then reminder_policies.anchor_date else excluded.anchor_date end, next_due_date = excluded.next_due_date`,
    [x.householdId, p.owner_id === x.userId ? p.owner_id : x.userId, p.visibility, `${p.name}: renewal`, p.id, p.renewal_date, cadence, cadence === 1 ? [3, 0] : [30, 14, 0], due > 0 ? due : null, p.currency]);
}
