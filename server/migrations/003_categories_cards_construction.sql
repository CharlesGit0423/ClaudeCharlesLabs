-- Categories the household can manage. builtin_key keeps keyword matching, CPF and property
-- maths working after a built-in category is renamed.
alter table categories add column builtin_key text, add column archived boolean not null default false;
update categories set builtin_key = name where id in (select distinct on (household_id, name) id from categories order by household_id, name, id);
insert into categories (household_id, group_name, name, builtin_key, cadence, is_fixed)
  select h.id, 'Loans & Debt', n, n, 'monthly', f from households h, (values ('Personal Loan', true), ('Balance Transfer', true), ('Card Fees & Interest', false)) v(n, f)
  where not exists (select 1 from categories c where c.household_id = h.id and c.name = n)
  on conflict do nothing;
create unique index on categories (household_id, builtin_key);
-- A category used by a reminder is "in use" too, so it cannot be deleted from under it.
alter table reminder_policies drop constraint reminder_policies_category_id_fkey, add foreign key (category_id) references categories;

-- Tell cards apart, and record how something is paid.
alter table accounts add column last4 text check (last4 ~ '^[0-9]{4}$');
create domain payment_method_t as text check (value in ('card','giro','transfer','cash','cheque','other'));
alter table transactions add column payment_method payment_method_t;
alter table recurring_rules add column payment_method payment_method_t;
alter table reminder_policies add column payment_method payment_method_t, add column account_id uuid references accounts on delete set null;
drop trigger refs on reminder_policies;
create trigger refs before insert or update on reminder_policies for each row execute function check_visible_refs(
  'recurring_rule_id','recurring_rules','loan_id','loans','category_id','categories','account_id','accounts');

-- Homes still being built: interest-only until keys, with the developer not yet fully paid.
alter table loans add column interest_only_until date, add column loan_limit numeric(14,2) check (loan_limit > 0);
alter table properties add column completion_date date, add column unpaid_balance numeric(14,2) not null default 0 check (unpaid_balance >= 0);
