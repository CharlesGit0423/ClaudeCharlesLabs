import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { currentAlerts, dismissed } from './alerts.ts';
import authRoutes, { requireAdmin, requireUnlocked } from './auth.ts';
import { billDetail, cardBills, moveToBill, saveBill, withBills } from './bills.ts';
import { config } from './config.ts';
import { ask } from './copilot.ts';
import { dashboard, fundReadiness, saveSnapshot } from './dashboard.ts';
import { compareRefinance, evaluatePersonalLoan, prepay, type CurrentLoan } from './decisions.ts';
import { asReader, asSystem, asUser, type Ctx, type Db } from './db.ts';
import { forecast, loadBaseline, outlook, project, scenarioEvents } from './forecast.ts';
import { matchBalance } from './balance.ts';
import { commitImport, rollbackImport, stageStatement } from './imports.ts';
import { advancePolicy, autoResolveReminders, cancelPlan, classifierData, classify, convertToPlan, createTransaction, Currency, DateStr, learnMerchant, Money, parseQuickAdd, PayMethod, landing, resolveFx, resolveTransaction, ShareCurrency, TxnInput, typeAndCategory, Vis } from './ledger.ts';
import { assess, CASES, Inputs } from './retirement.ts';
import { latest, prefill } from './retirement-data.ts';
import { deleteRate, fxToSgd, listRates, RATE_CURRENCIES, ratesInUse, saveRate } from './market.ts';
import { runRecurring } from './recurring.ts';
import { commitments, educationPlan } from './protection.ts';
import { auditPolicies, challenge } from './advisor.ts';
import { afterPolicy, beforePolicy, CASH_RAILS, CATEGORIES, FREQ, linkFund, loadInsurance, RAILS, rollup } from './insurance.ts';
import { llmEnabled } from './llm.ts';
import { linkAction, markPaid, snooze, validPushEndpoint } from './reminders.ts';
import { tradeguardRoutes } from './tradeguard/routes.ts';
import { addMonths, AppError, merchantKey, monthsBetween, monthStart, nextOccurrence, round2 } from './util.ts';
import { arbitrage, instalment, loanAdvice, netWorth, propertyReport, settings } from './wealth.ts';

const Id = z.uuid(), Name = z.string().trim().min(1).max(120), Pos = Money.min(0), Pct = z.number().min(0).max(100);
const Params = z.object({ id: Id });
const BillMonth = DateStr.refine((d) => d.endsWith('-01'), 'Use the first day of the month'), BillParams = z.object({ id: Id, month: BillMonth });
const months = z.number().int().min(1).max(60);
const Text = (n: number) => z.string().trim().max(n).nullable();

/** Tables edited through the generic CRUD routes. Keys are column names, so schemas double as the column allow-list. */
const Country = z.enum(['SG', 'MY']);
const CRUD: Record<string, { schema: z.ZodObject; order: string; path?: string; filters?: z.ZodObject }> = {
  accounts: { order: 'created_at', schema: z.object({ name: Name, kind: z.enum(['bank', 'cash', 'credit_card', 'deposit', 'ewallet']), currency: Currency, last4: z.string().regex(/^\d{4}$/, 'Enter the last 4 digits only').nullable(), opening_balance: Money, statement_day: z.number().int().min(1).max(31).nullable(), due_day: z.number().int().min(1).max(31).nullable(), visibility: Vis, archived: z.boolean() }).partial() },
  assets: { order: 'kind, name', schema: z.object({ name: Name, kind: z.enum(['stock', 'cpf_oa', 'cpf_sa', 'cpf_ma', 'fund', 'other']), symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9.\-]{1,15}$/).nullable(), quantity: z.number().min(0), unit_cost: z.number().min(0).nullable(), unit_price: z.number().min(0), price_date: DateStr, is_liquid: z.boolean(), currency: ShareCurrency, visibility: Vis }).partial() },
  properties: { order: 'created_at', schema: z.object({ name: Name, country: z.enum(['SG', 'MY']), currency: Currency, usage: z.enum(['own_stay', 'rental']), purchase_price: Pos.nullable(), purchase_date: DateStr.nullable(), market_value: Pos, valued_on: DateStr, completion_date: DateStr.nullable(), unpaid_balance: Pos, expected_growth_pct: z.number().min(-50).max(50).nullable(), imputed_monthly_rent: Pos, selling_cost_pct: z.number().min(0).max(50), exit_tax_amount: Pos, visibility: Vis }).partial() },
  loans: { order: 'created_at', schema: z.object({ name: Name, kind: z.enum(['mortgage', 'car', 'personal', 'other']), property_id: Id.nullable(), currency: Currency, outstanding: Pos, outstanding_as_of: DateStr, annual_rate_pct: Pct, monthly_payment: Pos, remaining_months: z.number().int().min(0).max(600), benchmark: z.enum(['SORA_3M', 'OPR', 'none']), lock_in_end: DateStr.nullable(), interest_only_until: DateStr.nullable(), loan_limit: Money.positive().nullable(), clawback_amount: Pos, switching_fees: Pos, offer_rate_pct: Pct.nullable(), visibility: Vis }).partial() },
  sinking_funds: { order: 'due_date', schema: z.object({ name: Name, category_id: Id.nullable(), currency: Currency, target_amount: Money.positive(), saved_amount: Pos, due_date: DateStr, cadence_months: months, auto_contribute: z.boolean(), visibility: Vis }).partial() },
  recurring_rules: { order: 'next_due_date', schema: z.object({ name: Name, type: z.enum(['expense', 'income', 'transfer']), posting_mode: z.enum(['auto', 'review']), account_id: Id.nullable(), transfer_account_id: Id.nullable(), category_id: Id.nullable(), property_id: Id.nullable(), sinking_fund_id: Id.nullable(), amount: Money.positive(), currency: Currency, interval_months: months, anchor_date: DateStr, end_date: DateStr.nullable(), active: z.boolean(), payment_method: PayMethod.nullable(), visibility: Vis, merchant_text: z.string().max(100) }).partial() },
  reminder_policies: { order: 'next_due_date', schema: z.object({ title: Name, recurring_rule_id: Id.nullable(), account_id: Id.nullable(), payment_method: PayMethod.nullable(), category_id: Id.nullable(), expected_amount: Money.positive().nullable(), currency: Currency, next_due_date: DateStr, interval_months: months.nullable(), lead_days: z.array(z.number().int().min(0).max(120)).min(1).max(8), channels: z.array(z.enum(['email', 'web_push'])).min(1), overdue_escalation: z.boolean(), active: z.boolean(), visibility: Vis }).partial() },
  household_members: { order: `array_position(array['self','spouse','child','other'], relationship), date_of_birth nulls last, display_name`, schema: z.object({ display_name: z.string().trim().min(1).max(80), relationship: z.enum(['self', 'spouse', 'child', 'other']), residency_country: Country, date_of_birth: DateStr.nullable(), user_id: Id.nullable(), visibility: Vis }).partial() },
  insurance_policies: {
    order: 'policy_category, name', path: '/v1/insurance/policies', filters: z.object({ member_id: Id, country: Country, payment_rail: z.enum([...RAILS, 'cash', 'employer']) }).partial(),
    schema: z.object({ name: Name, member_id: Id, country: Country, policy_category: z.enum(CATEGORIES), benefit: z.enum(['life', 'critical_illness', 'hospital', 'disability', 'other']).nullable(), insurer: Text(120), policy_number: Text(80), sum_assured: Pos, currency: Currency, premium_amount: Money.positive().nullable(), billing_frequency: z.enum(Object.keys(FREQ) as (keyof typeof FREQ)[]), payment_rail: z.enum(RAILS), cash_portion: Pos.nullable(), savings_portion: Pos.nullable(), cash_value: Pos,
      hospital_tier: z.enum(['basic', 'ward_b1', 'ward_a', 'private', 'rider']).nullable(), medisave_limit: Pos.nullable(), coverage_notes: Text(2000), is_portable: z.boolean(), shared_with_family: z.boolean(), recurring_rule_id: Id.nullable(), renewal_date: DateStr.nullable(), nominee_notes: Text(2000), visibility: Vis, set_aside: z.boolean() }).partial(),
  },
  education_goals: { order: 'needed_by', schema: z.object({ child: z.string().trim().min(1).max(80), milestone: Name, currency: Currency, cost_today: Money.positive(), saved_amount: Pos, needed_by: DateStr, cost_growth_pct: z.number().min(0).max(20), return_pct: z.number().min(0).max(20), visibility: Vis }).partial() },
};
/** What you type into the loan checks. Saved comparisons keep only this, and are worked out again when opened. */
const PersonalInput = z.object({ amount: Money.positive(), months: z.number().int().min(1).max(120), ratePct: Pct, rateType: z.enum(['flat', 'reducing']), fees: Pos.default(0), purpose: z.enum(['cover', 'spend', 'invest']).default('spend'), yieldPct: z.number().min(-100).max(100).default(0), taxPct: Pct.default(0), settleMonth: z.number().int().min(1).max(119).nullable().default(null), settleFeePct: Pct.default(0) })
  .refine((v) => v.fees < v.amount, 'Fees must be less than the loan amount').refine((v) => v.settleMonth === null || v.settleMonth < v.months, 'Settle before the last month, or leave it blank');
const LoanRef = z.object({ loanId: Id.nullish(), balance: Money.positive().nullish(), months: z.number().int().min(1).max(600).nullish(), ratePct: Pct.nullish() });
const OfferInput = z.object({ name: Name, ratePct: Pct.nullish(), benchmark: z.enum(['SORA_3M', 'OPR']).nullish(), spreadPct: z.number().min(-10).max(20).default(0), lockInMonths: z.number().int().min(0).max(120).default(0), thereafterRatePct: Pct.nullable().default(null), tenureMonths: z.number().int().min(1).max(600).nullable().default(null), clawback: Pos.nullish(), legal: Pos.default(0), valuation: Pos.default(0), cashRebate: Pos.default(0) });
const RefinanceInput = LoanRef.extend({ holdMonths: z.number().int().min(1).max(600).default(36), offers: z.array(OfferInput).min(1).max(5) });
async function currentLoan(c: Db, x: Ctx, b: z.infer<typeof LoanRef>): Promise<{ cur: CurrentLoan; clawback: number; currency: string; notes: string[] }> {
  if (!b.loanId) {
    if (!b.balance || !b.months || b.ratePct == null) throw new AppError(422, 'Choose a loan, or enter its balance, months left and rate.');
    return { cur: { balance: b.balance, months: b.months, ratePct: b.ratePct, interestOnlyMonths: 0 }, clawback: 0, currency: 'SGD', notes: [] };
  }
  const { rows: [l] } = await c.query('select * from loans where id = $1', [b.loanId]); if (!l) throw new AppError(404, 'Loan not found.');
  const a = loanAdvice(l, x.today, {}), cur = { balance: b.balance ?? a.balance, months: b.months ?? a.monthsLeft, ratePct: b.ratePct ?? l.annual_rate_pct, interestOnlyMonths: a.interestOnlyMonthsLeft }, notes: string[] = [];
  if (cur.balance <= 0 || cur.months <= 0) throw new AppError(422, 'This loan is already paid off. Update it under Wealth.');
  if (a.locked) notes.push(`You are locked in for ${a.daysToLockEnd} more days. ${l.clawback_amount > 0 ? `Waiting until ${l.lock_in_end} avoids the ${l.currency} ${l.clawback_amount.toLocaleString('en-SG')} clawback, so compare again with a penalty of 0.` : 'Leaving or paying extra now may cost a penalty.'}`);
  const due = instalment(cur.balance, cur.ratePct, cur.months - cur.interestOnlyMonths);
  if (!a.interestOnly && l.monthly_payment > 0 && Math.abs(due - l.monthly_payment) > l.monthly_payment * 0.03) notes.push(`This balance, rate and term work out to ${l.currency} ${due.toFixed(2)} a month, but the loan says ${l.monthly_payment.toFixed(2)}. Check the loan’s figures under Wealth.`);
  return { cur, clawback: a.locked ? l.clawback_amount : 0, currency: l.currency, notes };
}
async function refinance(c: Db, x: Ctx, b: z.infer<typeof RefinanceInput>) {
  const { cur, clawback, currency, notes } = await currentLoan(c, x, b), s = await settings(c), peg = { SORA_3M: s.sora3mPct, OPR: s.oprPct };
  const offers = b.offers.map((o) => {
    const ref = o.benchmark ? peg[o.benchmark] : undefined;
    if (o.benchmark && ref === undefined) throw new AppError(422, `Set the ${o.benchmark === 'OPR' ? 'OPR' : '3M SORA'} rate under Wealth > Benchmarks first.`);
    if (!o.benchmark && o.ratePct == null) throw new AppError(422, `Enter a rate for ${o.name}.`);
    return { name: o.name, ratePct: o.benchmark ? round2(ref! + o.spreadPct) : o.ratePct!, lockInMonths: o.lockInMonths, thereafterRatePct: o.thereafterRatePct, tenureMonths: o.tenureMonths, clawback: o.clawback ?? clawback, legal: o.legal, valuation: o.valuation, cashRebate: o.cashRebate };
  });
  return { currency, notes, ...compareRefinance(cur, offers, b.holdMonths) };
}
async function personalLoan(c: Db, x: Ctx, b: z.infer<typeof PersonalInput>) {
  const l = await loadBaseline(c, x), k = commitments(l);
  return { ...evaluatePersonalLoan(b, { base: l.base, fixedMonthly: k.fixedMonthly, incomeMonthly: k.incomeMonthly, everyday: l.base.everyday, maxFixedPct: l.set.maxFixedPct }), notes: l.notes };
}

async function beforeSave(c: Db, x: Ctx, table: string, b: any, old?: any) {
  if (table === 'recurring_rules') {
    if (b.merchant_text !== undefined || b.name !== undefined) b.merchant_key = merchantKey(b.merchant_text || b.name || old?.name || '');
    delete b.merchant_text;
    if (b.anchor_date && b.anchor_date !== old?.anchor_date) b.next_due_date = b.anchor_date;
    else if (b.interval_months && old && b.interval_months !== old.interval_months) b.next_due_date = nextOccurrence(old.anchor_date, b.interval_months, x.today);
    // Turning a paused rule back on must not back-fill the months it was paused.
    if (b.active === true && old && !old.active && old.next_due_date < x.today && !b.next_due_date) b.next_due_date = nextOccurrence(old.anchor_date, b.interval_months ?? old.interval_months, x.today);
  }
  if (table === 'assets' && ['HKD', 'JPY'].includes(b.currency ?? old?.currency) && !['stock', 'fund'].includes(b.kind ?? old?.kind)) throw new AppError(422, 'Hong Kong dollars and yen are for shares and funds only.');
  if (table === 'insurance_policies') await beforePolicy(c, x, b, old);
  if (table === 'reminder_policies' && b.next_due_date) { b.anchor_date = b.next_due_date; b.snoozed_until = null; }
}
async function afterSave(c: Db, x: Ctx, table: string, r: any, b: any, old?: any) {
  if (table === 'properties' && (b.market_value !== undefined || b.valued_on)) await c.query(`insert into property_valuation_history (property_id, valued_on, market_value) values ($1,$2,$3) on conflict (property_id, valued_on) do update set market_value = excluded.market_value`, [r.id, r.valued_on, r.market_value]);
  if (table === 'accounts' && old && b.visibility && b.visibility !== old.visibility) {
    if (old.owner_id !== x.userId) throw new AppError(403, 'Only the owner can change who sees an account.');
    // An account and its history share one privacy setting, so balances agree for everyone who can see it.
    await c.query('update transactions set visibility = $2 where account_id = $1 and owner_id = $3', [r.id, b.visibility, x.userId]);
  }
  if (table === 'insurance_policies') await afterPolicy(c, x, r, b, old);
  if (table === 'loans') {
    if (r.lock_in_end && r.lock_in_end >= x.today) await c.query(`insert into reminder_policies (household_id, owner_id, visibility, title, loan_id, next_due_date, anchor_date, lead_days, overdue_escalation) values ($1,$2,$3,$4,$5,$6,$6,'{90,30,7}',false)
      on conflict (loan_id) do update set next_due_date = excluded.next_due_date, anchor_date = excluded.anchor_date, title = excluded.title, active = true`, [x.householdId, r.owner_id === x.userId ? r.owner_id : x.userId, r.visibility, `${r.name}: lock-in ends`, r.id, r.lock_in_end]);
    else await c.query('delete from reminder_policies where loan_id = $1', [r.id]);
  }
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? (v instanceof Date ? v.toISOString() : JSON.stringify(v)) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: any[]) => rows.length ? [Object.keys(rows[0]).join(','), ...rows.map((r) => Object.values(r).map(csvCell).join(','))].join('\r\n') : '';
const EXPORT = ['accounts', 'card_bills', 'categories', 'transactions', 'salary_records', 'recurring_rules', 'installment_plans', 'sinking_funds', 'reminder_policies', 'properties', 'property_valuation_history', 'loans', 'assets', 'household_members', 'insurance_policies', 'insurance_adequacy_reviews', 'emergency_vault_items', 'education_goals', 'retirement_plans', 'loan_comparisons', 'merchant_mappings', 'statement_imports', 'monthly_health_snapshots', 'fx_rate_cache', 'tg_holdings', 'tg_events', 'tg_watchlists', 'tg_watchlist_items', 'tg_settings'];

async function api(app: FastifyInstance) {
  await app.register(authRoutes);
  app.post('/reminder-link', async (req) => { const b = z.object({ token: z.string().max(2000), confirm: z.boolean().default(false) }).parse(req.body); return linkAction(b.token, b.confirm); });
  app.get('/health', async () => { await asSystem((c) => c.query('select 1')); return { ok: true }; });

  await app.register(async (r) => {
    r.addHook('preHandler', requireUnlocked);
    await r.register(tradeguardRoutes, { prefix: '/v1/tradeguard' });

    for (const [table, def] of Object.entries(CRUD)) {
      const path = def.path ?? `/${table.replace(/_/g, '-')}`;
      r.get(path, async (req) => {
        const f = Object.entries((def.filters ?? z.object({})).parse(req.query)), rail = (v: unknown) => v === 'cash' ? CASH_RAILS : v === 'employer' ? ['employer_covered'] : [v];
        return asReader(req.ctx, async (c) => (await c.query(`select * from ${table} ${f.length ? `where ${f.map(([k], i) => `${k}::text = any($${i + 1})`).join(' and ')}` : ''} order by ${def.order}`, f.map(([, v]) => rail(v)))).rows);
      });
      r.post(path, async (req) => {
        const b: any = def.schema.parse(req.body);
        const row = await asUser(req.ctx, async (c) => {
          await beforeSave(c, req.ctx, table, b);
          const cols = Object.keys(b), vals = Object.values(b);
          const { rows: [row] } = await c.query(`insert into ${table} (household_id, owner_id${cols.map((k) => `, ${k}`).join('')}) values ($1,$2${cols.map((_, i) => `,$${i + 3}`).join('')}) returning *`, [req.ctx.householdId, req.ctx.userId, ...vals]);
          await afterSave(c, req.ctx, table, row, b);
          return row;
        });
        if (table === 'recurring_rules') await runRecurring(new Date(), req.ctx.householdId);
        return row;
      });
      r.patch(`${path}/:id`, async (req) => {
        const { id } = Params.parse(req.params), b: any = def.schema.parse(req.body);
        const row = await asUser(req.ctx, async (c) => {
          const { rows: [old] } = await c.query(`select * from ${table} where id = $1`, [id]);
          if (!old) throw new AppError(404, 'Not found.');
          await beforeSave(c, req.ctx, table, b, old);
          const cols = Object.keys(b);
          if (!cols.length) return old;
          const { rows: [row] } = await c.query(`update ${table} set ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1 returning *`, [id, ...Object.values(b)]);
          if (!row) throw new AppError(403, 'You can view this but not change it.');
          await afterSave(c, req.ctx, table, row, b, old);
          return row;
        });
        if (table === 'recurring_rules') await runRecurring(new Date(), req.ctx.householdId);
        return row;
      });
      r.delete(`${path}/:id`, async (req) => asUser(req.ctx, async (c) => {
        const x = await c.query(`delete from ${table} where id = $1 returning *`, [Params.parse(req.params).id]);
        if (!x.rowCount) throw new AppError(404, 'Not found, or you cannot delete it.');
        if (table === 'insurance_policies') await c.query('delete from sinking_funds where id = $1', [x.rows[0].sinking_fund_id]);
        return { ok: true };
      }));
    }

    r.get('/categories', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from categories order by kind, group_name, name')).rows));
    r.post('/categories', { preHandler: requireAdmin }, async (req) => {
      const b = z.object({ group_name: Name, name: Name, kind: z.enum(['expense', 'income', 'transfer']).default('expense'), default_country: z.enum(['SG', 'MY']).default('SG'), is_fixed: z.boolean().default(false), sinking_eligible: z.boolean().default(false) }).parse(req.body);
      return asUser(req.ctx, async (c) => (await c.query('insert into categories (household_id, group_name, name, kind, default_country, is_fixed, sinking_eligible) values ($1,$2,$3,$4,$5,$6,$7) returning *', [req.ctx.householdId, b.group_name, b.name, b.kind, b.default_country, b.is_fixed, b.sinking_eligible])).rows[0]);
    });
    r.patch('/categories/:id', { preHandler: requireAdmin }, async (req) => {
      const b = z.object({ group_name: Name, name: Name, default_country: z.enum(['SG', 'MY']), is_fixed: z.boolean(), sinking_eligible: z.boolean(), archived: z.boolean() }).partial().parse(req.body), cols = Object.keys(b);
      if (!cols.length) throw new AppError(422, 'Nothing to change.');
      return asUser(req.ctx, async (c) => { const { rows: [k] } = await c.query(`update categories set ${cols.map((n, i) => `${n} = $${i + 2}`).join(', ')} where id = $1 returning *`, [Params.parse(req.params).id, ...Object.values(b)]); if (!k) throw new AppError(404, 'Category not found.'); return k; });
    });
    r.delete('/categories/:id', { preHandler: requireAdmin }, async (req) => asUser(req.ctx, async (c) => {
      const x = await c.query('delete from categories where id = $1', [Params.parse(req.params).id]).catch((e) => { throw e.code === '23503' ? new AppError(409, 'This category is in use. Hide it instead, and past entries keep it.') : e; });
      if (!x.rowCount) throw new AppError(404, 'Category not found.');
      return { ok: true };
    }));
    /** Correct an account to what the bank shows. For a card, give what is owed as a negative number. */
    r.post('/accounts/:id/balance', async (req) => {
      const b = z.object({ balance: Money, date: DateStr }).parse(req.body), { id } = Params.parse(req.params); if (b.date > req.ctx.today) throw new AppError(422, 'Choose today or an earlier date.');
      return asUser(req.ctx, async (c) => { await matchBalance(c, id, b.date, b.balance); return (await c.query('select * from accounts where id = $1', [id])).rows[0]; });
    });
    r.get('/balances', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from v_account_balances order by kind, name')).rows));

    // ── Transactions ──
    r.get('/transactions', async (req) => {
      const q = z.object({ status: z.enum(['posted', 'pending_review']).optional(), month: DateStr.optional(), q: z.string().max(100).optional(), account: Id.optional(), kind: z.enum(['account', 'card']).optional(), offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(5000).default(200) }).parse(req.query);
      return asReader(req.ctx, async (c) => withBills(c, (await c.query(
        `select t.*, k.name as category, k.group_name, a.name || coalesce(' ••' || a.last4, '') as account, b.name || coalesce(' ••' || b.last4, '') as transfer_account, b.currency as transfer_currency, u.display_name as owner, p.months as plan_months
         from transactions t left join categories k on k.id = t.category_id left join accounts a on a.id = t.account_id left join accounts b on b.id = t.transfer_account_id join users u on u.id = t.owner_id left join installment_plans p on p.id = t.installment_plan_id
         where ($1::text is null or t.status = $1) and ($2::date is null or date_trunc('month', t.txn_date) = date_trunc('month', $2::date)) and ($3::text is null or strpos(lower(t.description), lower($3)) > 0) and ($4::uuid is null or t.account_id = $4 or t.transfer_account_id = $4)
           and ($6::text is null or (a.kind = 'credit_card') = ($6 = 'card') or (b.kind = 'credit_card') = ($6 = 'card'))
         order by t.status, t.txn_date desc, t.created_at desc, t.id limit $7 offset $5`, [q.status ?? null, q.month ?? null, q.q || null, q.account ?? null, q.offset, q.kind ?? null, q.limit])).rows as any[]));
    });
    r.post('/transactions', async (req) => { const b = TxnInput.parse(req.body), fx = await resolveTransaction(req.ctx, b); return asUser(req.ctx, (c) => createTransaction(c, req.ctx, b, fx)); });
    /** Market rate for one unit of `from`, in `to`. */
    r.get('/fx', async (req) => { const q = z.object({ from: Currency, to: Currency, date: DateStr }).parse(req.query), a = await fxToSgd(q.from, q.date), b = await fxToSgd(q.to, q.date); return { rate: a.rate / b.rate, date: a.date < b.date ? a.date : b.date }; });
    r.get('/v1/fx/rates', async (req) => ({ ...await listRates(req.ctx.today), inUse: await ratesInUse() }));
    r.post('/v1/fx/rates', async (req) => {
      await requireAdmin(req); const b = z.object({ currency: z.enum(RATE_CURRENCIES), date: DateStr, rate_to_sgd: z.number().positive() }).parse(req.body);
      if (b.date > req.ctx.today) throw new AppError(422, 'The date cannot be in the future.');
      return saveRate(b.currency, b.date, b.rate_to_sgd);
    });
    r.delete('/v1/fx/rates/:id', async (req) => { await requireAdmin(req); return deleteRate(z.object({ id: Id }).parse(req.params).id); });
    r.patch('/transactions/:id', async (req) => {
      const { id } = Params.parse(req.params);
      const b = TxnInput.omit({ id: true, origin: true, salary: true }).extend({ status: z.literal('posted'), irregular: z.boolean(), type: z.enum(['expense', 'income', 'transfer']), currency: Currency }).partial().parse(req.body);
      const old = await asUser(req.ctx, async (c) => (await c.query('select * from transactions where id = $1', [id])).rows[0]);
      if (!old) throw new AppError(404, 'Transaction not found.');
      const m = { amount: b.amount ?? old.original_amount, currency: b.currency ?? old.original_currency, date: b.date ?? old.txn_date };
      const moved = m.amount !== old.original_amount || m.currency !== old.original_currency || m.date !== old.txn_date;
      if (old.installment_plan_id && (moved || b.type)) throw new AppError(409, 'This belongs to an installment plan. Cancel the plan first.');
      let fx = { rate: old.fx_rate_to_sgd, source: old.fx_source };
      // A new amount, currency or destination makes the old received amount wrong, unless a new one is given.
      const to = b.transferAccountId === undefined ? old.transfer_account_id : b.transferAccountId, kept = m.amount === old.original_amount && m.currency === old.original_currency && to === old.transfer_account_id;
      const land = await landing(req.ctx, { ...m, transferAccountId: (b.type ?? old.type) === 'transfer' || b.categoryId ? to : null, receivedAmount: b.receivedAmount === undefined && kept ? old.received_amount : b.receivedAmount });
      if (land.receivedCurrency === 'SGD') b.sgdAmount = land.received!;
      const cleared = !land.received && old.received_currency === 'SGD' && b.sgdAmount === undefined && b.fxRate === undefined;
      if (cleared) fx = await resolveFx(m); // the rate came from the amount received, so it goes back to the market rate
      if (b.sgdAmount !== undefined || b.fxRate !== undefined || m.currency !== old.original_currency || (m.date !== old.txn_date && old.fx_source !== 'manual')) fx = await resolveFx({ ...m, sgdAmount: b.sgdAmount, fxRate: b.fxRate });
      return asUser(req.ctx, async (c) => {
        if (cleared) await c.query(`select set_config('app.fx_restore', 'on', true)`);
        const pick = (k: keyof typeof b, col: string) => b[k] === undefined ? old[col] : b[k];
        // Changing only the type drops a category that no longer fits.
        const { type, categoryId: cat } = await typeAndCategory(c, b.type ?? old.type, b.categoryId === undefined && b.type && b.type !== old.type ? null : pick('categoryId', 'category_id'));
        if (type !== 'transfer' && !cat) throw new AppError(422, 'Choose a category.');
        if (type === 'transfer' && !pick('accountId', 'account_id')) throw new AppError(422, 'Choose the account the transfer comes from.');
        const { rows: [t] } = await c.query(`update transactions set type=$2, txn_date=$3, description=$4, original_amount=$5, original_currency=$6, fx_rate_to_sgd=$7, fx_source=$8, account_id=$9, transfer_account_id=$10, category_id=$11, property_id=$12, sinking_fund_id=$13, country=$14, visibility=$15, is_irregular=$16, status=$17, merchant_key=$18, payment_method=$19, received_amount=$20, received_currency=$21,
          bill_month = case when account_id is distinct from $9 or txn_date <> $3 then null else bill_month end, bill_confirmed = bill_confirmed and account_id is not distinct from $9 and txn_date = $3 where id=$1 returning *`,
          [id, type, m.date, pick('description', 'description'), m.amount, m.currency, fx.rate, fx.source, pick('accountId', 'account_id'), type === 'transfer' ? pick('transferAccountId', 'transfer_account_id') : null, cat, pick('propertyId', 'property_id'), pick('sinkingFundId', 'sinking_fund_id'), pick('country', 'country'), pick('visibility', 'visibility'), pick('irregular', 'is_irregular'), b.status ?? old.status, b.description ? merchantKey(b.description) : old.merchant_key, pick('paymentMethod', 'payment_method'), ...(type === 'transfer' ? [land.received, land.receivedCurrency] : [null, null])]);
        if (!t) throw new AppError(403, 'You can view this but not change it.');
        if (b.categoryId && b.categoryId !== old.category_id) await learnMerchant(c, req.ctx, t.merchant_key, b.categoryId);
        if (t.status === 'posted' && old.status !== 'posted') await autoResolveReminders(c, t);
        return t;
      });
    });
    r.delete('/transactions/:id', async (req) => asUser(req.ctx, async (c) => {
      const { id } = Params.parse(req.params);
      const { rows: [t] } = await c.query('select installment_plan_id from transactions where id = $1', [id]);
      if (t?.installment_plan_id) throw new AppError(409, 'This belongs to an installment plan. Cancel the plan first.');
      const x = await c.query('delete from transactions where id = $1', [id]);
      if (!x.rowCount) throw new AppError(404, 'Not found, or you cannot delete it.');
      return { ok: true };
    }));
    r.post('/quick-add/parse', async (req) => {
      // `on` is the capture date of an entry typed while offline.
      const { text, on } = z.object({ text: z.string().trim().min(1).max(200), on: DateStr.optional() }).parse(req.body), p = parseQuickAdd(text, on ?? req.ctx.today);
      const guess = await asUser(req.ctx, async (c) => { const { cats, learned } = await classifierData(c); return classify(p.description, cats, learned); });
      const fx = await fxToSgd(p.currency, p.date).catch(() => null);
      return { ...p, ...guess, sgd: fx && round2(p.amount * fx.rate), fxRate: fx?.rate ?? null };
    });
    /** Weekend MY presets: your most frequent recent MYR merchants with their last amount. */
    r.get('/quick-add/presets', async (req) => asReader(req.ctx, async (c) => (await c.query(
      `select description, original_amount as amount, original_currency as currency, category_id, account_id from (
         select distinct on (merchant_key) *, count(*) over (partition by merchant_key) n from transactions where owner_id = app_user() and original_currency = 'MYR' and type = 'expense' and status = 'posted' and original_amount > 0 and recurring_rule_id is null and installment_plan_id is null and category_id is not null and txn_date > current_date - 180 order by merchant_key, txn_date desc) z order by n desc limit 4`)).rows));
    r.post('/transactions/:id/installments', async (req) => { const b = z.object({ months: z.number().int().min(2).max(60), fee: Pos.default(0) }).parse(req.body); return asUser(req.ctx, (c) => convertToPlan(c, req.ctx, Params.parse(req.params).id, b.months, b.fee)); });
    r.get('/installments', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from v_installments order by start_date desc')).rows));
    r.delete('/installments/:id', async (req) => asUser(req.ctx, async (c) => { await cancelPlan(c, Params.parse(req.params).id); return { ok: true }; }));
    r.post('/sinking-funds/:id/paid', async (req) => {
      const { amount } = z.object({ amount: Money.positive() }).parse(req.body);
      return asUser(req.ctx, async (c) => { const { rows: [f] } = await c.query(`update sinking_funds set saved_amount = greatest(0, saved_amount - $2), due_date = (due_date + make_interval(months => cadence_months))::date where id = $1 returning *`, [Params.parse(req.params).id, amount]); if (!f) throw new AppError(404, 'Fund not found.'); return f; });
    });
    r.get('/sinking-funds/status', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from sinking_funds order by due_date')).rows.map((f) => ({ ...f, ...fundReadiness(f, req.ctx.today) }))));

    // ── Statements ──
    r.post('/imports', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      let file: Buffer | undefined, name = '', accountId = '', password: string | undefined, bill: string | undefined;
      for await (const p of req.parts()) {
        if (p.type === 'file') { file = await p.toBuffer(); name = p.filename; }
        else if (p.fieldname === 'accountId') accountId = String(p.value);
        else if (p.fieldname === 'billMonth') bill = String(p.value) || undefined;
        else if (p.fieldname === 'password') password = String(p.value) || undefined; // used once to open the PDF, never stored or logged
      }
      if (!file) throw new AppError(422, 'Choose a statement file.');
      return { id: await stageStatement(req.ctx, Id.parse(accountId), file, name, password, bill ? BillMonth.parse(bill) : undefined) };
    });
    r.get('/imports', async (req) => asReader(req.ctx, async (c) => (await c.query(`select i.*, a.name || coalesce(' ••' || a.last4, '') as account, (select count(*)::int from staging_transactions s where s.import_id = i.id) as lines from statement_imports i join accounts a on a.id = i.account_id order by i.created_at desc limit 50`)).rows));
    r.get('/imports/:id', async (req) => asReader(req.ctx, async (c) => {
      const { id } = Params.parse(req.params), { rows: [i] } = await c.query('select i.*, a.name as account, a.currency, a.kind as account_kind, a.visibility as account_visibility from statement_imports i join accounts a on a.id = i.account_id where i.id = $1', [id]);
      if (!i) throw new AppError(404, 'Import not found.');
      const lines = (await c.query(`select s.*, t.description as match_description, t.txn_date as match_date, t.converted_sgd_amount as match_sgd from staging_transactions s left join transactions t on t.id = s.match_transaction_id where s.import_id = $1 order by s.line_no`, [id])).rows;
      return { ...i, lines };
    }));
    r.patch('/imports/:id/lines', async (req) => {
      const { id } = Params.parse(req.params);
      const b = z.object({ ids: z.array(Id).min(1).max(2000), category_id: Id.optional(), type: z.enum(['expense', 'income', 'transfer']).optional(), action: z.enum(['create', 'skip']).optional(), approve: z.boolean().optional(), ipp_months: z.number().int().min(2).max(60).nullable().optional(), ipp_fee: Pos.optional() }).parse(req.body);
      return asUser(req.ctx, async (c) => {
        const { rows: [i] } = await c.query('select status from statement_imports where id = $1 for update', [id]);
        if (i?.status !== 'staged') throw new AppError(409, 'This statement can no longer be edited.');
        // Changing a matched line to "create" drops the match; a line without a category cannot be approved.
        const x = await c.query(`update staging_transactions set category_id = coalesce($3, category_id), tier = case when $3::uuid is null then tier end, type = coalesce($4, type), action = coalesce($5, action),
            match_transaction_id = case when $5 = 'create' then null else match_transaction_id end, installment_plan_id = case when $5 = 'create' then null else installment_plan_id end, recurring_rule_id = case when $5 = 'create' then null else recurring_rule_id end, occurrence_date = case when $5 = 'create' then null else occurrence_date end,
            ipp_months = case when $6 then $7 else ipp_months end, ipp_fee = coalesce($8, ipp_fee),
            needs_review = case when $9 or $3::uuid is not null or $5 = 'skip' then coalesce($5, action) = 'create' and coalesce($4, type) <> 'transfer' and coalesce($3, category_id) is null else needs_review end
          where import_id = $1 and id = any($2)`, [id, b.ids, b.category_id ?? null, b.type ?? null, b.action ?? null, b.ipp_months !== undefined, b.ipp_months ?? null, b.ipp_fee ?? null, !!b.approve]);
        return { updated: x.rowCount };
      });
    });
    r.post('/imports/:id/commit', async (req) => commitImport(req.ctx, Params.parse(req.params).id, z.object({ matchBalance: z.boolean().default(true) }).parse(req.body ?? {}).matchBalance));
    r.post('/imports/:id/rollback', async (req) => rollbackImport(req.ctx, Params.parse(req.params).id));

    // ── Card bills ──
    r.get('/card-bills', async (req) => asReader(req.ctx, async (c) => (await cardBills(c, req.ctx)).map(({ card, open, bills }) => ({ card, open, bills: bills.map(({ items, payments, ...b }) => ({ ...b, count: items.length, drafts: items.filter((i) => i.draft).length })) }))));
    r.get('/card-bills/:id/:month', async (req) => { const p = BillParams.parse(req.params); return asReader(req.ctx, (c) => billDetail(c, req.ctx, p.id, p.month)); });
    r.patch('/card-bills/:id/:month', async (req) => {
      const p = BillParams.parse(req.params), b = z.object({ cut_off: DateStr.nullable(), due_date: DateStr.nullable(), bank_amount: Money.nullable() }).partial().parse(req.body);
      return asUser(req.ctx, async (c) => { await saveBill(c, req.ctx, p.id, p.month, b); return billDetail(c, req.ctx, p.id, p.month); });
    });
    /** Put purchases on another bill, for example when the bank settled them after the cut-off. */
    r.post('/card-bills/:id/:month/move', async (req) => { const p = BillParams.parse(req.params), { ids } = z.object({ ids: z.array(Id).min(1).max(500) }).parse(req.body); return asUser(req.ctx, (c) => moveToBill(c, req.ctx, p.id, ids, p.month)); });
    r.post('/card-bills/:id/:month/pay', async (req) => {
      const p = BillParams.parse(req.params), b = z.object({ amount: Money.positive(), date: DateStr, fromAccountId: Id, /** In the paying account's currency, when it differs from the card's. */ takenAmount: Money.positive().nullish() }).parse(req.body);
      if (b.date > req.ctx.today) throw new AppError(422, 'Record the payment once it has been made.');
      if (b.fromAccountId === p.id) throw new AppError(422, 'Choose the account you paid from.');
      const bill = await asUser(req.ctx, (c) => billDetail(c, req.ctx, p.id, p.month));
      const from = b.takenAmount ? await asUser(req.ctx, async (c) => (await c.query('select currency from accounts where id = $1', [b.fromAccountId])).rows[0]?.currency) : null, cross = from && from !== bill.card.currency;
      const t = TxnInput.parse({ type: 'transfer', date: b.date, description: `${bill.card.name} bill payment`, amount: cross ? b.takenAmount : b.amount, currency: cross ? from : bill.card.currency, receivedAmount: cross ? b.amount : null, accountId: b.fromAccountId, transferAccountId: p.id }), fx = await resolveTransaction(req.ctx, t);
      return asUser(req.ctx, async (c) => { const row = await createTransaction(c, req.ctx, t, fx); return (await c.query('update transactions set bill_month = $2 where id = $1 returning *', [row.id, p.month])).rows[0]; });
    });

    // ── Reminders ──
    r.post('/reminder-policies/:id/paid', async (req) => asUser(req.ctx, async (c) => {
      const { id } = Params.parse(req.params), { rows: [p] } = await c.query('select next_due_date from reminder_policies where id = $1', [id]);
      if (!p) throw new AppError(404, 'Reminder not found.');
      await markPaid(c, id, p.next_due_date); return { ok: true };
    }));
    r.post('/reminder-policies/:id/snooze', async (req) => asUser(req.ctx, async (c) => { await snooze(c, Params.parse(req.params).id, req.ctx.today); return { ok: true }; }));
    r.get('/reminder-deliveries', async (req) => asReader(req.ctx, async (c) => (await c.query('select d.*, p.title from reminder_deliveries d join reminder_policies p on p.id = d.policy_id order by d.created_at desc limit 50')).rows));
    r.post('/push-subscriptions', async (req) => {
      const b = z.object({ endpoint: z.string().max(1000).refine(validPushEndpoint, 'Unsupported push service'), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).parse(req.body);
      // A browser belongs to whoever subscribed last, so a shared laptop does not leak another person's reminders.
      await asSystem((c) => c.query('insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1,$2,$3,$4) on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth', [req.ctx.userId, b.endpoint, b.keys.p256dh, b.keys.auth]));
      return { ok: true };
    });

    // ── Wealth ──
    r.get('/dashboard', async (req) => { const { month } = z.object({ month: DateStr.optional() }).parse(req.query); return asReader(req.ctx, async (c) => { const d = await dashboard(c, req.ctx, month); await saveSnapshot(c, req.ctx, d); return d; }); });
    r.get('/snapshots', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from monthly_health_snapshots order by month desc limit 24')).rows));
    r.get('/wealth', async (req) => asReader(req.ctx, async (c) => {
      const s = await settings(c), loans = (await c.query('select * from loans order by created_at')).rows.map((l) => ({ ...l, advice: loanAdvice(l, req.ctx.today, { SORA_3M: s.sora3mPct, OPR: s.oprPct }) }));
      return { netWorth: await netWorth(c, req.ctx.today), properties: await propertyReport(c, req.ctx.today), loans, settings: s, tradeguard: (await c.query('select id, asset_id from tg_holdings')).rows };
    }));
    r.post('/arbitrage', async (req) => arbitrage(z.object({ amount: Money.positive(), months: z.number().int().min(1).max(480), ratePct: Pct, rateType: z.enum(['flat', 'reducing']), fees: Pos.default(0), yieldPct: z.number().min(-100).max(100), taxPct: Pct.default(0) }).parse(req.body)));
    r.patch('/settings', { preHandler: requireAdmin }, async (req) => {
      const b = z.object({ opportunityCostPct: Pct, myrDriftPct: z.number().min(-20).max(20), sora3mPct: Pct, oprPct: Pct, cashFloor: Pos, maxFixedPct: z.number().min(10).max(100), soleBreadwinner: z.boolean(), essentialMonthly: Money.positive().nullable(), annualIncome: Money.positive().nullable(), lifeMultiple: z.number().min(0).max(30), ciMultiple: z.number().min(0).max(30), independentAge: z.number().int().min(10).max(40), replacementYears: z.number().int().min(0).max(50), maxPremiumPct: z.number().min(1).max(100) }).partial().parse(req.body);
      return asUser(req.ctx, async (c) => (await c.query('update households set settings = settings || $1::jsonb where id = app_household() returning settings', [b])).rows[0].settings);
    });

    // ── Forecast, loan decisions, insurance ──
    r.get('/v1/forecast/12m', async (req) => asReader(req.ctx, (c) => forecast(c, req.ctx)));
    /** "Can I afford this?" Works on a copy of the projection and saves nothing. */
    r.post('/v1/forecast/simulate', async (req) => {
      const b = z.object({ kind: z.enum(['purchase', 'ipp', 'loan']), amount: Money.positive(), currency: Currency.default('SGD'), date: DateStr.optional(), months: z.number().int().min(1).max(120).default(1), ratePct: Pct.default(0), rateType: z.enum(['flat', 'reducing']).default('flat'), fees: Pos.default(0), keepsCash: z.boolean().default(false) }).parse(req.body);
      const date = b.date && b.date > req.ctx.today ? b.date : req.ctx.today;
      await fxToSgd(b.currency, req.ctx.today).catch(() => {}); // the check below explains if there is still no rate
      return asReader(req.ctx, async (c) => {
        const l = await loadBaseline(c, req.ctx), rate = l.sgd(1, b.currency); if (!rate) throw new AppError(503, `There is no ${b.currency} exchange rate yet. Try again later.`);
        const s = { ...b, date, amount: b.amount * rate, fees: b.fees * rate }, payment = b.kind === 'loan' ? (b.rateType === 'flat' ? s.amount * (1 + b.ratePct / 100 * b.months / 12) / b.months : instalment(s.amount, b.ratePct, b.months)) : b.kind === 'ipp' ? s.amount / b.months : 0;
        const before = project(l.base), after = project({ ...l.base, events: [...l.base.events, ...scenarioEvents(s, payment)] }), a = outlook(after);
        return { floor: l.base.floor, monthlyPayment: round2(payment), before: { months: before, ...outlook(before) }, after: { months: after, ...a }, affordable: !a.shortfall, notes: l.notes };
      });
    });
    r.post('/v1/loans/personal/evaluate', async (req) => { const b = PersonalInput.parse(req.body); return asReader(req.ctx, (c) => personalLoan(c, req.ctx, b)); });
    r.post('/v1/loans/refinance/compare', async (req) => { const b = RefinanceInput.parse(req.body); return asReader(req.ctx, (c) => refinance(c, req.ctx, b)); });
    r.post('/v1/loans/prepay', async (req) => {
      const b = LoanRef.extend({ amount: Money.positive(), firstMonth: z.number().int().min(1).max(600).default(1), yearly: z.boolean().default(true) }).parse(req.body);
      return asReader(req.ctx, async (c) => { const { cur, currency, notes } = await currentLoan(c, req.ctx, b); return { currency, notes, ...prepay(cur, b) }; });
    });
    r.get('/v1/loans/comparisons', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from loan_comparisons order by created_at desc limit 100')).rows));
    r.post('/v1/loans/comparisons', async (req) => {
      const b = z.discriminatedUnion('kind', [z.object({ kind: z.literal('refinance'), name: Name, input: RefinanceInput }), z.object({ kind: z.literal('personal'), name: Name, input: PersonalInput })]).parse(req.body);
      return asUser(req.ctx, async (c) => {
        const headline = b.kind === 'personal' ? await personalLoan(c, req.ctx, b.input).then((p) => `EIR ${p.eirPct ?? '–'}%, ${{ AVOID: 'avoid', BRIDGE_ONLY: 'bridge only', NOT_WORTH_IT: 'not worth it' }[p.verdict]}`) : await refinance(c, req.ctx, b.input).then((p) => p.best ? `${p.best} saves the most` : 'No offer worth switching to');
        return (await c.query('insert into loan_comparisons (household_id, owner_id, kind, name, input, headline) values ($1,$2,$3,$4,$5,$6) returning *', [req.ctx.householdId, req.ctx.userId, b.kind, b.name, b.input, headline])).rows[0];
      });
    });
    r.delete('/v1/loans/comparisons/:id', async (req) => asUser(req.ctx, async (c) => { const d = await c.query('delete from loan_comparisons where id = $1', [Params.parse(req.params).id]); if (!d.rowCount) throw new AppError(404, 'Not found, or you cannot delete it.'); return { ok: true }; }));
    r.get('/v1/insurance/summary', async (req) => asReader(req.ctx, async (c) => {
      const d = await loadInsurance(c, req.ctx), { rows: [last] } = await c.query('select * from insurance_adequacy_reviews where owner_id = app_user() order by generated_at desc limit 1');
      const { settings, ...runway } = d.run;
      return { members: d.members, policies: d.policies, premiums: rollup(d.policies, d.sgd), runway, settings, last: last ?? null, ai: llmEnabled(), ratesNow: { MYR: d.sgd(1, 'MYR'), USD: d.sgd(1, 'USD') } };
    }));
    r.post('/v1/insurance/advisor/audit', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => auditPolicies(req.ctx, z.object({ exclude_employer_cover: z.boolean().default(true), max_premium_pct_of_income: z.number().min(1).max(100).optional() }).parse(req.body ?? {})));
    r.get('/v1/insurance/advisor/reviews', async (req) => asUser(req.ctx, async (c) => (await c.query('select * from insurance_adequacy_reviews order by generated_at desc limit 20')).rows));
    r.post('/v1/insurance/policies/:id/link-sinking-fund', async (req) => asUser(req.ctx, async (c) => {
      const { rows: [p] } = await c.query('select * from insurance_policies where id = $1', [Params.parse(req.params).id]); if (!p) throw new AppError(404, 'Policy not found.');
      if (p.owner_id !== req.ctx.userId && req.ctx.role !== 'admin') throw new AppError(403, 'You can view this but not change it.');
      return linkFund(c, req.ctx, p);
    }));
    r.get('/v1/education/plan', async (req) => asReader(req.ctx, async (c) => {
      const goals = (await c.query('select * from education_goals order by needed_by')).rows.map((g) => ({ ...g, plan: educationPlan(g, monthsBetween(req.ctx.today, g.needed_by)) })), m0 = monthStart(req.ctx.today);
      const spend = (await c.query(`select l.category, round(sum(l.amount_sgd) / 3, 2) as monthly from v_ledger l where l.type = 'expense' and l.category_group = 'Kid Spending' and l.txn_date >= $1 and l.txn_date < $2 group by 1 order by 2 desc`, [addMonths(m0, -3), m0])).rows;
      return { goals, spend };
    }));

    // ── Alerts ──
    r.get('/alerts', async (req) => asReader(req.ctx, async (c) => { const gone = await dismissed(c); return (await currentAlerts(c, req.ctx)).filter((a) => !gone.has(a.key)); }));
    r.post('/alerts/dismiss', async (req) => { const { key } = z.object({ key: z.string().min(1).max(200) }).parse(req.body); return asUser(req.ctx, async (c) => { await c.query('insert into alert_log (user_id, key, dismissed_at) values ($1,$2,now()) on conflict (user_id, key) do update set dismissed_at = now()', [req.ctx.userId, key]); return { ok: true }; }); });
    r.get('/alerts/settings', async (req) => asUser(req.ctx, async (c) => { const { rows: [s] } = await c.query('select notify, myr_per_sgd, (select 1 / fx_on(\'MYR\', current_date)) as rate_now from (select 1) z left join alert_settings on user_id = app_user()'); return { ...s, notify: s.notify ?? true }; }));
    // ── Retirement ──
    const PlanId = z.object({ id: Id }), StepsIn = z.object({ name: Name.max(80).optional(), visibility: z.enum(['private', 'shared_household']).optional(), inputs: z.record(z.string(), z.unknown()).default({}) });
    const ownPlan = async (c: Db, x: Ctx, id: string) => { const p = (await c.query('select * from retirement_plans where id = $1 and owner_id = $2 for update', [id, x.userId])).rows[0]; if (!p) throw new AppError(404, 'Not found.'); return p; };
    r.get('/v1/retirement/plans', async (req) => asReader(req.ctx, async (c) => (await c.query('select p.*, u.display_name as owner from retirement_plans p join users u on u.id = p.owner_id order by (p.owner_id = $1) desc, p.created_at', [req.ctx.userId])).rows.map((p: any) => ({ ...p, inputs: Inputs.parse(p.inputs) }))));
    r.post('/v1/retirement/plans', async (req) => asUser(req.ctx, async (c) => {
      if ((await c.query('select 1 from retirement_plans where owner_id = $1', [req.ctx.userId])).rowCount) throw new AppError(409, 'You already have a plan.');
      return (await c.query('insert into retirement_plans (household_id, owner_id, inputs, as_of) values ($1,$2,$3,$4) returning *', [req.ctx.householdId, req.ctx.userId, await prefill(c, req.ctx), req.ctx.today])).rows[0];
    }));
    /** Saves one or more steps. Steps that are not sent stay as they are. */
    r.patch('/v1/retirement/plans/:id', async (req) => { const { id } = PlanId.parse(req.params), b = StepsIn.parse(req.body); return asUser(req.ctx, async (c) => { const p = await ownPlan(c, req.ctx, id); return (await c.query('update retirement_plans set inputs = $2, name = $3, visibility = $4 where id = $1 returning *', [id, Inputs.parse({ ...p.inputs, ...b.inputs }), b.name ?? p.name, b.visibility ?? p.visibility])).rows[0]; }); });
    r.delete('/v1/retirement/plans/:id', async (req) => { const { id } = PlanId.parse(req.params); return asUser(req.ctx, async (c) => { await ownPlan(c, req.ctx, id); await c.query('delete from retirement_plans where id = $1', [id]); return { ok: true }; }); });
    r.get('/v1/retirement/plans/:id/result', async (req) => {
      const { id } = PlanId.parse(req.params), o = z.object({ age: z.coerce.number().int().min(0).max(110).optional(), case: z.enum(CASES).optional() }).parse(req.query);
      return asReader(req.ctx, async (c) => {
        const p = (await c.query('select * from retirement_plans where id = $1', [id])).rows[0]; if (!p) throw new AppError(404, 'Not found.');
        const fx = Object.fromEntries((await c.query(`select x as c, fx_on(x::currency_code, $1) r from unnest(array['SGD','MYR','USD']) x`, [req.ctx.today])).rows.map((r: any) => [r.c, r.r]));
        return assess(Inputs.parse(p.inputs), { today: req.ctx.today, fx }, { age: o.age, kase: o.case, asOf: p.as_of });
      });
    });
    const fresh = async (c: Db, x: Ctx, id: string) => latest(Inputs.parse((await ownPlan(c, x, id)).inputs), await prefill(c, x));
    r.get('/v1/retirement/plans/:id/latest', async (req) => { const { id } = PlanId.parse(req.params); return asUser(req.ctx, async (c) => ({ changes: (await fresh(c, req.ctx, id)).changes })); });
    r.post('/v1/retirement/plans/:id/latest', async (req) => { const { id } = PlanId.parse(req.params); return asUser(req.ctx, async (c) => { const n = await fresh(c, req.ctx, id); await c.query('update retirement_plans set inputs = $2, as_of = $3 where id = $1', [id, n.inputs, req.ctx.today]); return { changes: n.changes }; }); });

    r.patch('/alerts/settings', async (req) => {
      const b = z.object({ notify: z.boolean(), myr_per_sgd: z.number().min(0.5).max(20).nullable() }).parse(req.body);
      return asUser(req.ctx, async (c) => (await c.query('insert into alert_settings (user_id, notify, myr_per_sgd) values ($1,$2,$3) on conflict (user_id) do update set notify = excluded.notify, myr_per_sgd = excluded.myr_per_sgd returning notify, myr_per_sgd', [req.ctx.userId, b.notify, b.myr_per_sgd])).rows[0]);
    });

    // ── Copilot, audit, export ──
    r.post('/v1/ai/query', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => ask(req.ctx, z.object({ question: z.string().trim().min(2).max(500) }).parse(req.body).question));
    /** Argues against a plan instead of looking something up. Changes nothing except your own question history. */
    r.post('/v1/ai/challenge', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => challenge(req.ctx, z.object({ proposal: z.string().trim().min(10, 'Describe the plan in a sentence or two.').max(2000), history: z.array(z.object({ proposal: z.string().max(2000), answer: z.string().max(3000) })).max(4).default([]) }).parse(req.body)));
    r.get('/v1/ai/status', async () => ({ ai: llmEnabled() }));
    r.get('/audit', async (req) => asReader(req.ctx, async (c) => (await c.query('select l.*, u.display_name as actor from audit_logs l left join users u on u.id = l.actor_id order by at desc limit 100')).rows));
    r.get('/export', async (req, reply) => {
      const q = z.object({ format: z.enum(['json', 'csv']).default('json'), table: z.enum(EXPORT as [string, ...string[]]).default('transactions') }).parse(req.query);
      const data = await asReader(req.ctx, async (c) => { const out: Record<string, any[]> = {}; for (const t of q.format === 'csv' ? [q.table] : EXPORT) out[t] = (await c.query(`select * from ${t}`)).rows; return out; });
      reply.header('content-disposition', `attachment; filename="${q.format === 'csv' ? q.table : 'family-wealth'}-${req.ctx.today}.${q.format}"`);
      return reply.type(q.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json').send(q.format === 'csv' ? '\uFEFF' + toCsv(data[q.table]) : JSON.stringify({ exportedAt: new Date().toISOString(), ...data }, null, 1));
    });
  });
}

const PG: Record<string, [number, string]> = { '23505': [409, 'That already exists.'], '23503': [422, 'A linked record was not found, or this is still in use.'], '23514': [422, 'Some values are not allowed.'], '23502': [422, 'A required field is missing.'], '42501': [403, 'You do not have access to do that.'], '22003': [422, 'That number is too large.'] };

export async function buildApp() {
  const app = Fastify({ logger: process.env.VITEST ? false : { level: 'warn' }, trustProxy: process.env.TRUST_PROXY === 'true', bodyLimit: 1e6 });
  await app.register(helmet, { contentSecurityPolicy: { directives: { 'style-src': ["'self'", "'unsafe-inline'"], 'connect-src': ["'self'"], 'upgrade-insecure-requests': config.appUrl.startsWith('https:') ? [] : null } } });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15e6, files: 1, fields: 5 } });
  await app.register(rateLimit, { max: process.env.VITEST ? 1e5 : 300, timeWindow: '1 minute' });
  app.addHook('onRequest', async (req) => {
    const o = req.headers.origin;
    if (o && !['GET', 'HEAD'].includes(req.method) && o !== new URL(config.appUrl).origin) throw new AppError(403, `Request blocked: open the app at ${config.appUrl}.`);
  });
  app.setErrorHandler((e: any, req, reply) => {
    if (e instanceof z.ZodError) { const i = e.issues[0]; return reply.code(400).send({ error: `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`, code: 'invalid' }); }
    if (e instanceof AppError) return reply.code(e.status).send({ error: e.message, code: e.code });
    if (e.code === 'TG001' || e.constraint === 'tg_holdings_asset_id_fkey') return reply.code(409).send({ error: 'Change this in TradeGuard. It works out the units and price from your trades.', code: 'tradeguard' });
    if (PG[e.code]) return reply.code(PG[e.code][0]).send({ error: PG[e.code][1], code: 'invalid' });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.message, code: 'invalid' });
    console.error(`${req.method} ${req.routeOptions.url}:`, e);
    return reply.code(500).send({ error: 'Something went wrong. Try again.', code: 'error' });
  });
  await app.register(api, { prefix: '/api' });
  const dist = fileURLToPath(new URL('../../dist', import.meta.url));
  if (existsSync(dist)) await app.register(fastifyStatic, { root: dist, setHeaders: (r, p) => { r.header('cache-control', /assets/.test(p) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
  app.setNotFoundHandler((req, reply) => req.method === 'GET' && !req.url.startsWith('/api') && existsSync(dist) ? reply.header('cache-control', 'no-cache').sendFile('index.html') : reply.code(404).send({ error: 'Not found.', code: 'not_found' }));
  return app;
}
