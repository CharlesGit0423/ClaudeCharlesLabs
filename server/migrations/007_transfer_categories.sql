-- Transfers can have a category too: moves between the user's own accounts, and money given to family.
-- Neither is spending. Money to family still leaves the accounts, so it is reported on its own as type 'family'.
alter table categories drop constraint categories_kind_check, add constraint categories_kind_check check (kind in ('expense','income','transfer'));
insert into categories (household_id, group_name, name, builtin_key, cadence, kind)
  select h.id, g, n, n, 'variable', 'transfer' from households h, (values ('Transfers', 'Internal Transfer'), ('Family Transfers', 'To Wife'), ('Family Transfers', 'To Son'), ('Family Transfers', 'To Daughter')) v(g, n)
  on conflict do nothing;

create or replace view v_ledger with (security_invoker = true) as
select t.id, t.txn_date, date_trunc('month', t.txn_date)::date as month, case when t.type = 'transfer' then 'family' else t.type end as type, t.description, t.merchant_key,
  t.country, t.original_amount, t.original_currency, t.converted_sgd_amount as amount_sgd,
  coalesce(c.group_name, 'Uncategorised') as category_group, coalesce(c.name, 'Uncategorised') as category,
  coalesce(c.is_fixed, false) as is_fixed, t.is_irregular, t.property_id, t.sinking_fund_id, t.account_id,
  coalesce(a.name, 'Unassigned') as account, t.visibility, t.category_id
from transactions t
left join categories c on c.id = t.category_id
left join accounts a on a.id = t.account_id
where t.status = 'posted' and not t.is_installment_parent and (t.type in ('expense','income')
  -- A transfer into an account kept in the app has not left the household.
  or t.type = 'transfer' and t.transfer_account_id is null and c.kind = 'transfer' and c.builtin_key is distinct from 'Internal Transfer');
