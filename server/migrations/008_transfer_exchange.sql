-- A transfer between currencies can record what arrived. Blank means it is estimated at that day's market rate.
-- The currency is kept too, so the amount is ignored if the account's currency is ever changed.
alter table transactions add column received_amount numeric(14,2) check (received_amount > 0), add column received_currency currency_code,
  add check ((received_amount is null) = (received_currency is null) and (received_amount is null or transfer_account_id is not null));

create or replace view v_account_balances with (security_invoker = true) as
with moves as (
  select account_id as aid, t.*, case when type = 'income' then 1 else -1 end as sgn, false as arriving from transactions t where account_id is not null
  union all
  select transfer_account_id, t.*, 1, true from transactions t where transfer_account_id is not null
)
select a.id, a.name, a.kind, a.currency, a.owner_id, a.visibility, a.archived,
  (a.opening_balance + coalesce(sum(m.sgn * case when m.arriving and m.received_currency = a.currency then m.received_amount when m.original_currency = a.currency then m.original_amount
     else m.converted_sgd_amount / fx_on(a.currency, m.txn_date) end), 0))::numeric(14,2) as balance,
  fx_on(a.currency, current_date) as fx_now
from accounts a
left join moves m on m.aid = a.id and m.status = 'posted' and not m.is_installment_parent and m.txn_date <= current_date
group by a.id;
