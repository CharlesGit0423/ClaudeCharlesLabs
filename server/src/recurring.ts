import { asSystem, type Db } from './db.ts';
import { autoResolveReminders, postDueSlices } from './ledger.ts';
import { fxToSgd } from './market.ts';
import { localParts, monthsBetween, monthStart, nextOccurrence, round2 } from './util.ts';

export const monthlyContribution = (f: any, today: string) => {
  const left = Math.max(1, monthsBetween(today, f.due_date));
  return round2(Math.max(0, f.target_amount - f.saved_amount) / left);
};

/** Post everything due up to each owner's local today. Safe to run repeatedly. `only` limits it to one household. */
export async function runRecurring(now = new Date(), only?: string) {
  const rules = await asSystem(async (c) => (await c.query(`select r.*, u.timezone from recurring_rules r join users u on u.id = r.owner_id where r.active and ($1::uuid is null or r.household_id = $1)`, [only ?? null])).rows);
  let posted = 0;
  for (const r of rules) {
    const today = localParts(r.timezone, now).date;
    for (let due = r.next_due_date, i = 0; due <= today && i < 36; i++) {
      if (r.end_date && due > r.end_date) { await asSystem((c) => c.query('update recurring_rules set active = false where id = $1', [r.id])); break; }
      const next = nextOccurrence(r.anchor_date, r.interval_months, due);
      try {
        const fx = await fxToSgd(r.currency, due);
        await asSystem(async (c) => {
          const adv = await c.query('update recurring_rules set next_due_date = $2 where id = $1 and next_due_date = $3 and active', [r.id, next, due]);
          if (adv.rowCount) posted += await postOccurrence(c, r, due, fx.rate);
        });
      } catch (e) { console.warn(`Recurring rule ${r.id} is waiting: ${(e as Error).message}`); break; } // retried next hour
      due = next;
    }
  }
  const plans = await asSystem(async (c) => (await c.query(`select p.*, u.timezone from installment_plans p join users u on u.id = p.owner_id where ($1::uuid is null or p.household_id = $1)
      and (select count(*) from transactions t where t.installment_plan_id = p.id and not is_installment_parent) < p.months`, [only ?? null])).rows);
  for (const p of plans) await asSystem((c) => postDueSlices(c, p, localParts(p.timezone, now).date));

  const funds = await asSystem(async (c) => (await c.query('select f.*, u.timezone from sinking_funds f join users u on u.id = f.owner_id where auto_contribute and ($1::uuid is null or f.household_id = $1)', [only ?? null])).rows);
  for (const f of funds) {
    const today = localParts(f.timezone, now).date, m = monthStart(today);
    if (f.last_contributed_month && f.last_contributed_month >= m) continue;
    await asSystem((c) => c.query('update sinking_funds set saved_amount = least(target_amount, saved_amount + $2), last_contributed_month = $3 where id = $1 and (last_contributed_month is null or last_contributed_month < $3)', [f.id, monthlyContribution(f, today), m]));
  }
  return posted;
}

async function postOccurrence(c: Db, r: any, due: string, rate: number) {
  // Already recorded by hand or from a statement? Link it instead of posting a second one.
  const { rows: [same] } = await c.query(
    `select id from transactions where owner_id = $1 and recurring_rule_id is null and installment_plan_id is null and type = $2 and status = 'posted' and original_currency = $3
       and abs(txn_date - $4::date) <= 3 and account_id is not distinct from $5 and transfer_account_id is not distinct from $6 and category_id is not distinct from $7
       and ($8 = 'review' or original_amount = $9) and ($8 = 'auto' or merchant_key = $10)
     order by abs(txn_date - $4::date) limit 1`,
    [r.owner_id, r.type, r.currency, due, r.account_id, r.transfer_account_id, r.category_id, r.posting_mode, r.amount, r.merchant_key]);
  if (same) {
    const { rows: [t] } = await c.query('update transactions set recurring_rule_id = $2, occurrence_date = $3 where id = $1 and not exists (select 1 from transactions where recurring_rule_id = $2 and occurrence_date = $3) returning *', [same.id, r.id, due]);
    if (t) await autoResolveReminders(c, t);
    return 0;
  }
  let amount = r.amount;
  if (r.posting_mode === 'review') {
    const { rows: [last] } = await c.query(`select original_amount a from transactions where recurring_rule_id = $1 and status = 'posted' and original_amount > 0 order by txn_date desc limit 1`, [r.id]);
    if (last) amount = last.a;
  }
  const { rows: [t] } = await c.query(
    `insert into transactions (household_id, owner_id, visibility, account_id, transfer_account_id, category_id, property_id, sinking_fund_id, type, status, txn_date, description, merchant_key, country, original_amount, original_currency, fx_rate_to_sgd, converted_sgd_amount, origin, recurring_rule_id, occurrence_date, payment_method)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,0,'recurring',$18,$11,$19) on conflict (recurring_rule_id, occurrence_date) do nothing returning *`,
    [r.household_id, r.owner_id, r.visibility, r.account_id, r.transfer_account_id, r.category_id, r.property_id, r.sinking_fund_id, r.type, r.posting_mode === 'auto' ? 'posted' : 'pending_review', due, r.name, r.merchant_key,
      r.currency === 'MYR' ? 'MY' : 'SG', amount, r.currency, rate, r.id, r.payment_method]);
  if (t) await autoResolveReminders(c, t);
  return t ? 1 : 0;
}
