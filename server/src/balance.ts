import type { Db } from './db.ts';
import { AppError, round2 } from './util.ts';

/**
 * Makes an account agree with the bank on a date by changing its starting balance. No entries change.
 * For a card bill, purchases since the last cut-off that the bank has not listed (`since`) were settled later, so they stay out of the comparison.
 */
export async function matchBalance(c: Db, accountId: string, date: string, target: number, since?: string) {
  const { rows: [a] } = await c.query(
    `select a.opening_balance, a.balance_as_of, coalesce((select sum(m.sgn * case when m.arriving and m.received_currency = a.currency then m.received_amount when m.original_currency = a.currency then m.original_amount else m.converted_sgd_amount / fx_on(a.currency, m.txn_date) end) from (
        select t.*, case when type = 'income' then 1 else -1 end as sgn, false as arriving from transactions t where account_id = a.id
        union all select t.*, 1, true from transactions t where transfer_account_id = a.id) m
      where m.status = 'posted' and not m.is_installment_parent and m.txn_date <= $2 and not ($3::date is not null and m.txn_date > $3 and m.type <> 'transfer' and not m.bill_confirmed)), 0)::numeric(14,2) as moves
     from accounts a where a.id = $1 for update of a`, [accountId, date, since ?? null]);
  if (!a) throw new AppError(404, 'Account not found.');
  const by = round2(target - a.opening_balance - a.moves);
  const done = await c.query('update accounts set opening_balance = opening_balance + $2, balance_as_of = greatest(balance_as_of, $3) where id = $1', [accountId, by, date]);
  if (!done.rowCount) throw new AppError(403, 'Only the owner can change this account.');
  return { by, asOf: a.balance_as_of as string | null };
}
