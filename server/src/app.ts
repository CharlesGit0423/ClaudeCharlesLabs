import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import authRoutes, { requireAdmin, requireUnlocked } from './auth.ts';
import { config } from './config.ts';
import { ask } from './copilot.ts';
import { dashboard, fundReadiness, saveSnapshot } from './dashboard.ts';
import { asReader, asSystem, asUser, type Ctx, type Db } from './db.ts';
import { commitImport, rollbackImport, stageStatement } from './imports.ts';
import { advancePolicy, autoResolveReminders, cancelPlan, classifierData, classify, convertToPlan, createTransaction, Currency, DateStr, learnMerchant, Money, parseQuickAdd, PayMethod, resolveFx, TxnInput, Vis } from './ledger.ts';
import { fxToSgd } from './market.ts';
import { runRecurring } from './recurring.ts';
import { linkAction, markPaid, snooze, validPushEndpoint } from './reminders.ts';
import { addMonths, AppError, merchantKey, monthStart, nextOccurrence, round2 } from './util.ts';
import { arbitrage, loanAdvice, netWorth, propertyReport, settings } from './wealth.ts';

const Id = z.uuid(), Name = z.string().trim().min(1).max(120), Pos = Money.min(0), Pct = z.number().min(0).max(100);
const Params = z.object({ id: Id });
const months = z.number().int().min(1).max(60);

/** Tables edited through the generic CRUD routes. Keys are column names, so schemas double as the column allow-list. */
const CRUD: Record<string, { schema: z.ZodObject; order: string }> = {
  accounts: { order: 'created_at', schema: z.object({ name: Name, kind: z.enum(['bank', 'cash', 'credit_card', 'deposit', 'ewallet']), currency: Currency, last4: z.string().regex(/^\d{4}$/, 'Enter the last 4 digits only').nullable(), opening_balance: Money, visibility: Vis, archived: z.boolean() }).partial() },
  assets: { order: 'kind, name', schema: z.object({ name: Name, kind: z.enum(['stock', 'cpf_oa', 'cpf_sa', 'cpf_ma', 'fund', 'other']), symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9.\-]{1,15}$/).nullable(), quantity: z.number().min(0), unit_cost: z.number().min(0).nullable(), unit_price: z.number().min(0), price_date: DateStr, currency: Currency, visibility: Vis }).partial() },
  properties: { order: 'created_at', schema: z.object({ name: Name, country: z.enum(['SG', 'MY']), currency: Currency, usage: z.enum(['own_stay', 'rental']), purchase_price: Pos.nullable(), purchase_date: DateStr.nullable(), market_value: Pos, valued_on: DateStr, completion_date: DateStr.nullable(), unpaid_balance: Pos, expected_growth_pct: z.number().min(-50).max(50).nullable(), imputed_monthly_rent: Pos, selling_cost_pct: z.number().min(0).max(50), exit_tax_amount: Pos, visibility: Vis }).partial() },
  loans: { order: 'created_at', schema: z.object({ name: Name, kind: z.enum(['mortgage', 'car', 'personal', 'other']), property_id: Id.nullable(), currency: Currency, outstanding: Pos, outstanding_as_of: DateStr, annual_rate_pct: Pct, monthly_payment: Pos, remaining_months: z.number().int().min(0).max(600), benchmark: z.enum(['SORA_3M', 'OPR', 'none']), lock_in_end: DateStr.nullable(), interest_only_until: DateStr.nullable(), loan_limit: Money.positive().nullable(), clawback_amount: Pos, switching_fees: Pos, offer_rate_pct: Pct.nullable(), visibility: Vis }).partial() },
  sinking_funds: { order: 'due_date', schema: z.object({ name: Name, category_id: Id.nullable(), currency: Currency, target_amount: Money.positive(), saved_amount: Pos, due_date: DateStr, cadence_months: months, auto_contribute: z.boolean(), visibility: Vis }).partial() },
  recurring_rules: { order: 'next_due_date', schema: z.object({ name: Name, type: z.enum(['expense', 'income', 'transfer']), posting_mode: z.enum(['auto', 'review']), account_id: Id.nullable(), transfer_account_id: Id.nullable(), category_id: Id.nullable(), property_id: Id.nullable(), sinking_fund_id: Id.nullable(), amount: Money.positive(), currency: Currency, interval_months: months, anchor_date: DateStr, end_date: DateStr.nullable(), active: z.boolean(), payment_method: PayMethod.nullable(), visibility: Vis, merchant_text: z.string().max(100) }).partial() },
  reminder_policies: { order: 'next_due_date', schema: z.object({ title: Name, recurring_rule_id: Id.nullable(), account_id: Id.nullable(), payment_method: PayMethod.nullable(), category_id: Id.nullable(), expected_amount: Money.positive().nullable(), currency: Currency, next_due_date: DateStr, interval_months: months.nullable(), lead_days: z.array(z.number().int().min(0).max(120)).min(1).max(8), channels: z.array(z.enum(['email', 'web_push'])).min(1), overdue_escalation: z.boolean(), active: z.boolean(), visibility: Vis }).partial() },
};

async function beforeSave(c: Db, x: Ctx, table: string, b: any, old?: any) {
  if (table === 'recurring_rules') {
    if (b.merchant_text !== undefined || b.name !== undefined) b.merchant_key = merchantKey(b.merchant_text || b.name || old?.name || '');
    delete b.merchant_text;
    if (b.anchor_date && b.anchor_date !== old?.anchor_date) b.next_due_date = b.anchor_date;
    else if (b.interval_months && old && b.interval_months !== old.interval_months) b.next_due_date = nextOccurrence(old.anchor_date, b.interval_months, x.today);
    // Turning a paused rule back on must not back-fill the months it was paused.
    if (b.active === true && old && !old.active && old.next_due_date < x.today && !b.next_due_date) b.next_due_date = nextOccurrence(old.anchor_date, b.interval_months ?? old.interval_months, x.today);
  }
  if (table === 'reminder_policies' && b.next_due_date) { b.anchor_date = b.next_due_date; b.snoozed_until = null; }
}
async function afterSave(c: Db, x: Ctx, table: string, r: any, b: any, old?: any) {
  if (table === 'properties' && (b.market_value !== undefined || b.valued_on)) await c.query(`insert into property_valuation_history (property_id, valued_on, market_value) values ($1,$2,$3) on conflict (property_id, valued_on) do update set market_value = excluded.market_value`, [r.id, r.valued_on, r.market_value]);
  if (table === 'accounts' && old && b.visibility && b.visibility !== old.visibility) {
    if (old.owner_id !== x.userId) throw new AppError(403, 'Only the owner can change who sees an account.');
    // An account and its history share one privacy setting, so balances agree for everyone who can see it.
    await c.query('update transactions set visibility = $2 where account_id = $1 and owner_id = $3', [r.id, b.visibility, x.userId]);
  }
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
const EXPORT = ['accounts', 'categories', 'transactions', 'salary_records', 'recurring_rules', 'installment_plans', 'sinking_funds', 'reminder_policies', 'properties', 'property_valuation_history', 'loans', 'assets', 'merchant_mappings', 'statement_imports', 'monthly_health_snapshots', 'fx_rate_cache'];

async function api(app: FastifyInstance) {
  await app.register(authRoutes);
  app.post('/reminder-link', async (req) => { const b = z.object({ token: z.string().max(2000), confirm: z.boolean().default(false) }).parse(req.body); return linkAction(b.token, b.confirm); });
  app.get('/health', async () => { await asSystem((c) => c.query('select 1')); return { ok: true }; });

  await app.register(async (r) => {
    r.addHook('preHandler', requireUnlocked);

    for (const [table, def] of Object.entries(CRUD)) {
      const path = `/${table.replace(/_/g, '-')}`;
      r.get(path, async (req) => asReader(req.ctx, async (c) => (await c.query(`select * from ${table} order by ${def.order}`)).rows));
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
        const x = await c.query(`delete from ${table} where id = $1`, [Params.parse(req.params).id]);
        if (!x.rowCount) throw new AppError(404, 'Not found, or you cannot delete it.');
        return { ok: true };
      }));
    }

    r.get('/categories', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from categories order by kind, group_name, name')).rows));
    r.post('/categories', { preHandler: requireAdmin }, async (req) => {
      const b = z.object({ group_name: Name, name: Name, kind: z.enum(['expense', 'income']).default('expense'), default_country: z.enum(['SG', 'MY']).default('SG'), is_fixed: z.boolean().default(false), sinking_eligible: z.boolean().default(false) }).parse(req.body);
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
    r.get('/balances', async (req) => asReader(req.ctx, async (c) => (await c.query('select * from v_account_balances order by kind, name')).rows));

    // ── Transactions ──
    r.get('/transactions', async (req) => {
      const q = z.object({ status: z.enum(['posted', 'pending_review']).optional(), month: DateStr.optional(), q: z.string().max(100).optional(), account: Id.optional(), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
      return asReader(req.ctx, async (c) => (await c.query(
        `select t.*, k.name as category, k.group_name, a.name || coalesce(' ••' || a.last4, '') as account, b.name || coalesce(' ••' || b.last4, '') as transfer_account, u.display_name as owner, p.months as plan_months
         from transactions t left join categories k on k.id = t.category_id left join accounts a on a.id = t.account_id left join accounts b on b.id = t.transfer_account_id join users u on u.id = t.owner_id left join installment_plans p on p.id = t.installment_plan_id
         where ($1::text is null or t.status = $1) and ($2::date is null or date_trunc('month', t.txn_date) = date_trunc('month', $2::date)) and ($3::text is null or strpos(lower(t.description), lower($3)) > 0) and ($4::uuid is null or t.account_id = $4 or t.transfer_account_id = $4)
         order by t.status, t.txn_date desc, t.created_at desc limit 200 offset $5`, [q.status ?? null, q.month ?? null, q.q || null, q.account ?? null, q.offset])).rows);
    });
    r.post('/transactions', async (req) => { const b = TxnInput.parse(req.body), fx = await resolveFx(b); return asUser(req.ctx, (c) => createTransaction(c, req.ctx, b, fx)); });
    r.patch('/transactions/:id', async (req) => {
      const { id } = Params.parse(req.params);
      const b = TxnInput.omit({ id: true, origin: true, salary: true }).extend({ status: z.literal('posted'), irregular: z.boolean(), type: z.enum(['expense', 'income', 'transfer']), currency: Currency }).partial().parse(req.body);
      const old = await asUser(req.ctx, async (c) => (await c.query('select * from transactions where id = $1', [id])).rows[0]);
      if (!old) throw new AppError(404, 'Transaction not found.');
      const m = { amount: b.amount ?? old.original_amount, currency: b.currency ?? old.original_currency, date: b.date ?? old.txn_date };
      const moved = m.amount !== old.original_amount || m.currency !== old.original_currency || m.date !== old.txn_date;
      if (old.installment_plan_id && (moved || b.type)) throw new AppError(409, 'This belongs to an installment plan. Cancel the plan first.');
      let fx = { rate: old.fx_rate_to_sgd, source: old.fx_source };
      if (b.sgdAmount !== undefined || b.fxRate !== undefined || m.currency !== old.original_currency || (m.date !== old.txn_date && old.fx_source !== 'manual')) fx = await resolveFx({ ...m, sgdAmount: b.sgdAmount, fxRate: b.fxRate });
      return asUser(req.ctx, async (c) => {
        const type = b.type ?? old.type, pick = (k: keyof typeof b, col: string) => b[k] === undefined ? old[col] : b[k];
        const cat = type === 'transfer' ? null : pick('categoryId', 'category_id');
        if (type !== 'transfer' && !cat) throw new AppError(422, 'Choose a category.');
        const { rows: [t] } = await c.query(`update transactions set type=$2, txn_date=$3, description=$4, original_amount=$5, original_currency=$6, fx_rate_to_sgd=$7, fx_source=$8, account_id=$9, transfer_account_id=$10, category_id=$11, property_id=$12, sinking_fund_id=$13, country=$14, visibility=$15, is_irregular=$16, status=$17, merchant_key=$18, payment_method=$19 where id=$1 returning *`,
          [id, type, m.date, pick('description', 'description'), m.amount, m.currency, fx.rate, fx.source, pick('accountId', 'account_id'), type === 'transfer' ? pick('transferAccountId', 'transfer_account_id') : null, cat, pick('propertyId', 'property_id'), pick('sinkingFundId', 'sinking_fund_id'), pick('country', 'country'), pick('visibility', 'visibility'), pick('irregular', 'is_irregular'), b.status ?? old.status, b.description ? merchantKey(b.description) : old.merchant_key, pick('paymentMethod', 'payment_method')]);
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
      let file: Buffer | undefined, name = '', accountId = '', password: string | undefined;
      for await (const p of req.parts()) {
        if (p.type === 'file') { file = await p.toBuffer(); name = p.filename; }
        else if (p.fieldname === 'accountId') accountId = String(p.value);
        else if (p.fieldname === 'password') password = String(p.value) || undefined; // used once to open the PDF, never stored or logged
      }
      if (!file) throw new AppError(422, 'Choose a statement file.');
      return { id: await stageStatement(req.ctx, Id.parse(accountId), file, name, password) };
    });
    r.get('/imports', async (req) => asReader(req.ctx, async (c) => (await c.query(`select i.*, a.name || coalesce(' ••' || a.last4, '') as account, (select count(*)::int from staging_transactions s where s.import_id = i.id) as lines from statement_imports i join accounts a on a.id = i.account_id order by i.created_at desc limit 50`)).rows));
    r.get('/imports/:id', async (req) => asReader(req.ctx, async (c) => {
      const { id } = Params.parse(req.params), { rows: [i] } = await c.query('select i.*, a.name as account, a.currency from statement_imports i join accounts a on a.id = i.account_id where i.id = $1', [id]);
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
    r.post('/imports/:id/commit', async (req) => commitImport(req.ctx, Params.parse(req.params).id));
    r.post('/imports/:id/rollback', async (req) => rollbackImport(req.ctx, Params.parse(req.params).id));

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
      return { netWorth: await netWorth(c, req.ctx.today), properties: await propertyReport(c, req.ctx.today), loans, settings: s };
    }));
    r.post('/arbitrage', async (req) => arbitrage(z.object({ amount: Money.positive(), months: z.number().int().min(1).max(480), ratePct: Pct, rateType: z.enum(['flat', 'reducing']), fees: Pos.default(0), yieldPct: z.number().min(-100).max(100), taxPct: Pct.default(0) }).parse(req.body)));
    r.patch('/settings', { preHandler: requireAdmin }, async (req) => {
      const b = z.object({ opportunityCostPct: Pct, myrDriftPct: z.number().min(-20).max(20), sora3mPct: Pct, oprPct: Pct }).partial().parse(req.body);
      return asUser(req.ctx, async (c) => (await c.query('update households set settings = settings || $1::jsonb where id = app_household() returning settings', [b])).rows[0].settings);
    });

    // ── Copilot, audit, export ──
    r.post('/v1/ai/query', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => ask(req.ctx, z.object({ question: z.string().trim().min(2).max(500) }).parse(req.body).question));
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
