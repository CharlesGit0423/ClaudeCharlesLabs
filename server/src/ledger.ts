import { z } from 'zod';
import { asUser, type Ctx, type Db } from './db.ts';
import { fxToSgd } from './market.ts';
import { KEYWORDS } from './taxonomy.ts';
import { addDays, addMonths, AppError, isDate, keysMatch, merchantKey, round2 } from './util.ts';

export const DateStr = z.string().refine(isDate, 'Use a valid YYYY-MM-DD date');
export const Currency = z.enum(['SGD', 'MYR', 'USD']);
/** What a share can be priced in. Everything else stays in Currency. */
export const SHARE_CURRENCIES = ['SGD', 'MYR', 'USD', 'HKD', 'JPY'] as const, ShareCurrency = z.enum(SHARE_CURRENCIES);
export const Vis = z.enum(['private', 'shared_household']);
export const PayMethod = z.enum(['card', 'giro', 'transfer', 'cash', 'cheque', 'other']);
export const Money = z.number().finite().refine((n) => Math.abs(n) < 1e10 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-4, 'Use at most 2 decimals');
const id = z.uuid();

export const TxnInput = z.object({
  id: id.optional(), type: z.enum(['expense', 'income', 'transfer']).default('expense'),
  date: DateStr, description: z.string().trim().min(1).max(300),
  amount: Money.refine((n) => n !== 0, 'Amount cannot be zero'), currency: Currency.default('SGD'),
  accountId: id.nullish(), transferAccountId: id.nullish(), categoryId: id.nullish(), propertyId: id.nullish(), sinkingFundId: id.nullish(),
  country: z.enum(['SG', 'MY', 'OTHER']).optional(), visibility: Vis.optional(), irregular: z.boolean().default(false), paymentMethod: PayMethod.nullish(),
  /** Override: what the bank actually charged in SGD, or the rate used. */
  sgdAmount: Money.optional(), fxRate: z.number().positive().optional(),
  /** For a transfer to an account in another currency: what arrived there. */
  receivedAmount: Money.positive().nullish(),
  salary: z.object({ gross: Money.min(0), employeeCpf: Money.min(0), employerCpf: Money.min(0), isBonus: z.boolean().default(false) }).optional(),
  origin: z.enum(['manual', 'quick_add']).default('manual'),
});
export type TxnInput = z.infer<typeof TxnInput>;

export async function resolveFx(m: { amount: number; currency: string; date: string; sgdAmount?: number; fxRate?: number }) {
  if (m.currency === 'SGD') return { rate: 1, source: 'market' };
  if (m.sgdAmount !== undefined) {
    if (m.sgdAmount === 0 || Math.sign(m.sgdAmount) !== Math.sign(m.amount)) throw new AppError(422, 'SGD amount must have the same sign as the amount.');
    return { rate: manualRate(m.amount, m.sgdAmount), source: 'manual' };
  }
  if (m.fxRate) return { rate: Number(m.fxRate.toFixed(8)), source: 'manual' };
  return { rate: (await fxToSgd(m.currency, m.date)).rate, source: 'market' };
}
export type Fx = { rate: number; source: string; received?: number | null; receivedCurrency?: string | null };
/** What a transfer brings into an account of another currency. Null when the currencies match, or it is left to the market rate. */
export async function landing(x: Ctx, m: { amount: number; currency: string; date: string; transferAccountId?: string | null; receivedAmount?: number | null }) {
  const to = m.transferAccountId ? await asUser(x, async (c) => (await c.query('select currency from accounts where id = $1', [m.transferAccountId])).rows[0]?.currency as string | undefined) : undefined;
  if (!to || to === m.currency) return { received: null, receivedCurrency: null };
  if (m.amount < 0) throw new AppError(422, 'Enter a transfer as a positive amount.');
  if (m.receivedAmount) return { received: m.receivedAmount, receivedCurrency: to };
  await fxToSgd(to, m.date).catch(() => { throw new AppError(422, `No ${to} market rate is available for ${m.date}. Enter the exchange rate or the amount received, or add a rate under Settings.`, 'fx_unavailable'); });
  return { received: null, receivedCurrency: null };
}
export async function resolveTransaction(x: Ctx, t: TxnInput): Promise<Fx> {
  const l = await landing(x, t);
  // What arrived in SGD is also what the money was worth in SGD.
  return { ...await resolveFx(l.receivedCurrency === 'SGD' ? { ...t, sgdAmount: l.received! } : t), ...l };
}
export const manualRate = (orig: number, sgd: number) => Number((sgd / orig).toFixed(8));

/** Resolve FX first (it may call out), then insert inside the caller's transaction. */
export async function createTransaction(c: Db, x: Ctx, t: TxnInput, fx: Fx) {
  t = { ...t, ...await typeAndCategory(c, t.type, t.categoryId) };
  if (t.type === 'transfer' && !t.accountId) throw new AppError(422, 'Choose the account the transfer comes from.');
  if (t.type !== 'transfer' && !t.categoryId) throw new AppError(422, 'Choose a category.');
  const acct = t.accountId ? (await c.query('select visibility, kind from accounts where id = $1', [t.accountId])).rows[0] : null;
  const vis = t.visibility ?? acct?.visibility, method = t.paymentMethod ?? ({ credit_card: 'card', cash: 'cash' } as Record<string, string>)[t.type === 'expense' ? acct?.kind : ''] ?? null;
  const { rows: [r] } = await c.query(
    `insert into transactions (id, household_id, owner_id, visibility, account_id, transfer_account_id, category_id, property_id, sinking_fund_id, type, txn_date, description, merchant_key, country, original_amount, original_currency, fx_rate_to_sgd, fx_source, converted_sgd_amount, is_irregular, origin, payment_method, received_amount, received_currency)
     values (coalesce($1, gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,0,$19,$20,$21,$22,$23) on conflict (id) do nothing returning *`,
    [t.id ?? null, x.householdId, x.userId, vis ?? 'private', t.accountId ?? null, t.type === 'transfer' ? t.transferAccountId ?? null : null, t.categoryId ?? null, t.propertyId ?? null, t.sinkingFundId ?? null,
      t.type, t.date, t.description, merchantKey(t.description), t.country ?? (t.currency === 'MYR' ? 'MY' : 'SG'), t.amount, t.currency, fx.rate, fx.source, t.irregular || !!t.salary?.isBonus, t.origin, method, t.type === 'transfer' ? fx.received ?? null : null, t.type === 'transfer' ? fx.receivedCurrency ?? null : null]);
  if (!r) { // same client id sent twice (offline retry)
    const { rows: [old] } = await c.query('select * from transactions where id = $1 and owner_id = $2', [t.id, x.userId]);
    if (!old) throw new AppError(409, 'That id is already used.');
    return old;
  }
  if (t.salary) await c.query('insert into salary_records (transaction_id, gross, employee_cpf, employer_cpf, is_bonus) values ($1,$2,$3,$4,$5)', [r.id, t.salary.gross, t.salary.employeeCpf, t.salary.employerCpf, t.salary.isBonus]);
  await autoResolveReminders(c, r);
  return r;
}

/** A transfer category makes an entry a transfer, and a transfer keeps only a transfer category. */
export async function typeAndCategory(c: Db, type: TxnInput['type'], categoryId?: string | null) {
  const kind = categoryId ? (await c.query('select kind from categories where id = $1', [categoryId])).rows[0]?.kind : null;
  return kind === 'transfer' ? { type: 'transfer' as const, categoryId } : { type, categoryId: type === 'transfer' ? null : categoryId };
}
export async function learnMerchant(c: Db, x: Ctx, key: string, categoryId: string) {
  if (!key) return;
  await c.query(`insert into merchant_mappings (household_id, owner_id, merchant_key, category_id) values ($1,$2,$3,$4)
    on conflict (owner_id, merchant_key) do update set category_id = excluded.category_id, hits = merchant_mappings.hits + 1, updated_at = now()`, [x.householdId, x.userId, key, categoryId]);
}

export type Cat = { id: string; name: string; group_name: string; kind: string; builtin_key?: string | null };
export type Guess = { categoryId: string | null; tier: 1 | 2 | 3 | 4 | null; confidence: number };
/** Tier 1 (learned merchants) then tier 3 (keywords). Tiers 2 and 4 run in the statement importer. */
export function classify(description: string, cats: Cat[], learned: Map<string, string>): Guess {
  const key = merchantKey(description);
  const known = learned.get(key) ?? [...learned].find(([k]) => keysMatch(k, key))?.[1];
  if (known) return { categoryId: known, tier: 1, confidence: learned.has(key) ? 0.98 : 0.9 };
  const up = description.toUpperCase().replace(/[’']/g, '');
  for (const [re, name] of KEYWORDS) if (re.test(up)) {
    const cat = cats.find((c) => (c.builtin_key ?? c.name) === name);
    if (cat) return { categoryId: cat.id, tier: 3, confidence: 0.85 };
  }
  return { categoryId: null, tier: null, confidence: 0 };
}
export async function classifierData(c: Db) {
  const cats = (await c.query('select id, name, group_name, kind, builtin_key from categories where not archived order by group_name, name')).rows as Cat[];
  const learned = new Map<string, string>((await c.query('select merchant_key, category_id from merchant_mappings m join categories k on k.id = m.category_id where not k.archived')).rows.map((r) => [r.merchant_key, r.category_id]));
  return { cats, learned };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "JB Lotus 245 myr", "yesterday lunch 12.50", "rm80 petronas 21 dec" */
export function parseQuickAdd(text: string, today: string) {
  let s = ` ${text.trim()} `, date = today;
  const take = (re: RegExp) => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
  if (take(/\byesterday\b/i)) date = addDays(today, -1);
  else take(/\btoday\b/i);
  const past = (d: string) => { const v = isDate(d) ? d : today; return v > today ? addMonths(v, -12) : v; };
  let m: RegExpMatchArray | null;
  if ((m = take(/\b(\d{4}-\d{2}-\d{2})\b/))) date = isDate(m[1]) ? m[1] : today;
  else if ((m = take(new RegExp(`\\b(\\d{1,2})\\s*(${MONTHS.join('|')})[a-z]*\\b`, 'i')))) date = past(`${today.slice(0, 4)}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`);
  else if ((m = take(/\b(\d{1,2})\/(\d{1,2})\b/))) date = past(`${today.slice(0, 4)}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
  const num = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)';
  const cur = '(myr|rm|sgd|s\\$|usd|us\\$|\\$)';
  let amount = 0, currency: 'SGD' | 'MYR' | 'USD' = 'SGD';
  const norm = (k: string) => /myr|rm/i.test(k) ? 'MYR' as const : /us/i.test(k) ? 'USD' as const : 'SGD' as const;
  if ((m = take(new RegExp(`(?<=\\s)${cur}\\s*${num}(?=\\s)`, 'i')))) { currency = norm(m[1]); amount = Number(m[2].replace(/,/g, '')); }
  else if ((m = take(new RegExp(`(?<=\\s)${num}\\s*${cur}(?=\\s)`, 'i')))) { currency = norm(m[2]); amount = Number(m[1].replace(/,/g, '')); }
  else { // bare number: the last one is the amount
    const all = [...s.matchAll(new RegExp(`(?<=\\s)${num}(?=\\s)`, 'g'))].at(-1);
    if (all) { amount = Number(all[1].replace(/,/g, '')); s = s.slice(0, all.index) + ' ' + s.slice(all.index! + all[1].length); }
  }
  if (!amount) throw new AppError(422, 'Include an amount, for example “JB Lotus 245 myr”.');
  const refund = /\brefund\b/i.test(s);
  const description = s.replace(/\s+/g, ' ').trim() || 'Expense';
  return { date, amount: refund ? -amount : amount, currency, description, country: currency === 'MYR' || /\b(JB|KL|Johor|Malaysia|Penang|Melaka)\b/i.test(description) ? 'MY' as const : 'SG' as const };
}

// ── Reminders clear themselves when the bill is paid ──
export async function advancePolicy(c: Db, policyId: string, occurrence: string) {
  await c.query(`update reminder_deliveries set status = 'resolved' where policy_id = $1 and occurrence_date <= $2 and status in ('pending','failed','sent')`, [policyId, occurrence]);
  const { rows: [p] } = await c.query('select * from reminder_policies where id = $1 for update', [policyId]);
  if (!p || p.next_due_date > occurrence) return;
  if (!p.interval_months) await c.query('update reminder_policies set active = false, snoozed_until = null where id = $1', [policyId]);
  else {
    let k = 0; while (addMonths(p.anchor_date, k * p.interval_months) <= occurrence) k++;
    await c.query('update reminder_policies set next_due_date = $2, snoozed_until = null where id = $1', [policyId, addMonths(p.anchor_date, k * p.interval_months)]);
  }
}
export async function autoResolveReminders(c: Db, t: any) {
  if (t.status !== 'posted' || t.is_installment_parent) return;
  if (t.recurring_rule_id) {
    const { rows } = await c.query('select id from reminder_policies where recurring_rule_id = $1 and active and next_due_date <= $2', [t.recurring_rule_id, t.occurrence_date]);
    for (const p of rows) await advancePolicy(c, p.id, t.occurrence_date);
  } else if (t.type === 'expense' && t.category_id && t.original_amount > 0) {
    // Stand-alone reminders: same category, paid around the due date, and about the expected amount.
    const { rows: [p] } = await c.query(
      `select id, next_due_date from reminder_policies where active and recurring_rule_id is null and category_id = $1 and household_id = $6
         and next_due_date between $2::date - 14 and $2::date + 14
         and (expected_amount is null or (currency = $3 and abs(expected_amount - $4::numeric) <= expected_amount * 0.2))
         and (owner_id = $5 or visibility = 'shared_household') and (account_id is null or $7::uuid is null or account_id = $7)
       order by (account_id is not null and account_id = $7) desc nulls last, abs(next_due_date - $2::date) limit 1`, [t.category_id, t.txn_date, t.original_currency, t.original_amount, t.owner_id, t.household_id, t.account_id]);
    if (p) await advancePolicy(c, p.id, p.next_due_date);
  }
}

// ── Installments ──
/** Slice n of N. The fee goes on the first slice; rounding goes on the last, so slices always add up. */
export function sliceAmount(p: { total_amount: number; fee_amount: number; months: number }, n: number) {
  const base = Math.floor(p.total_amount / p.months * 100 + 1e-6) / 100;
  return round2((n === p.months ? p.total_amount - base * (p.months - 1) : base) + (n === 1 ? p.fee_amount : 0));
}
export async function postSlice(c: Db, p: any, n: number, extra: { importId?: string; fingerprint?: string; date?: string } = {}) {
  const { rows: [r] } = await c.query(
    `insert into transactions (household_id, owner_id, visibility, account_id, category_id, type, txn_date, description, merchant_key, original_amount, original_currency, fx_rate_to_sgd, fx_source, converted_sgd_amount, origin, country, installment_plan_id, installment_no, statement_import_id, import_fingerprint, reconciled_at)
     values ($1,$2,$3,$4,$5,'expense',$6,$7,$8,$9,$10,$11,'manual',0,'installment',$12,$13,$14,$15,$16,case when $15::uuid is null then null else now() end)
     on conflict (installment_plan_id, installment_no) do nothing returning *`,
    [p.household_id, p.owner_id, p.visibility, p.account_id, p.category_id, extra.date ?? addMonths(p.start_date, n - 1), `${p.description} (${n}/${p.months})`.slice(0, 300), p.merchant_key,
      sliceAmount(p, n), p.currency, p.fx_rate_to_sgd, p.currency === 'MYR' ? 'MY' : 'SG', p.id, n, extra.importId ?? null, extra.fingerprint ?? null]);
  return r;
}
export async function postDueSlices(c: Db, p: any, today: string) {
  for (let n = 1; n <= p.months && addMonths(p.start_date, n - 1) <= today; n++) await postSlice(c, p, n);
}
export async function convertToPlan(c: Db, x: Ctx, txnId: string, months: number, fee: number) {
  const { rows: [t] } = await c.query('select * from transactions where id = $1 for update', [txnId]);
  if (!t) throw new AppError(404, 'Transaction not found.');
  if (t.type !== 'expense' || t.original_amount <= 0 || t.installment_plan_id) throw new AppError(422, 'Only a normal expense can be split into installments.');
  if (t.status !== 'posted') throw new AppError(422, 'Confirm this transaction first.');
  if (t.owner_id !== x.userId) throw new AppError(403, 'Only the person who recorded this can split it.');
  const { rows: [p] } = await c.query(
    `insert into installment_plans (household_id, owner_id, visibility, account_id, category_id, description, merchant_key, months, total_amount, fee_amount, currency, fx_rate_to_sgd, start_date)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`,
    [x.householdId, x.userId, t.visibility, t.account_id, t.category_id, t.description, t.merchant_key, months, t.original_amount, fee, t.original_currency, t.fx_rate_to_sgd, t.txn_date]);
  await c.query('update transactions set is_installment_parent = true, installment_plan_id = $2 where id = $1', [txnId, p.id]);
  await postDueSlices(c, p, x.today);
  return p;
}
export async function cancelPlan(c: Db, planId: string) {
  const { rows: [bad] } = await c.query('select 1 from transactions where installment_plan_id = $1 and not is_installment_parent and reconciled_at is not null limit 1', [planId]);
  if (bad) throw new AppError(409, 'Some installments are already matched to a statement. Roll back that statement first.');
  await c.query('update transactions set is_installment_parent = false, installment_plan_id = null where installment_plan_id = $1 and is_installment_parent', [planId]);
  const r = await c.query('delete from installment_plans where id = $1', [planId]);
  if (!r.rowCount) throw new AppError(404, 'Plan not found.');
}
