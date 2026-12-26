-- Credit card bills: which purchases fall into which bill, how much to pay and by when.
alter table accounts add column statement_day int check (statement_day between 1 and 31), add column due_day int check (due_day between 1 and 31);

-- One row only where a month differs from the card's usual dates, or the bank's amount is known.
create table card_bills (
  account_id uuid not null references accounts on delete cascade,
  month date not null check (extract(day from month) = 1), -- the month the bill is cut in
  cut_off date,
  due_date date,
  bank_amount numeric(14,2),
  updated_at timestamptz not null default now(),
  primary key (account_id, month)
);
alter table card_bills enable row level security;
grant select, insert, update, delete on card_bills to fwc_app;
-- Whoever can see the card can see its bills. Writes run without the admin's read-all, so private cards stay their owner's.
create policy card on card_bills using (exists (select 1 from accounts a where a.id = account_id)) with check (exists (select 1 from accounts a where a.id = account_id));

-- Normally the date decides the bill. bill_month overrides it, for purchases the bank settled after the cut-off.
alter table transactions add column bill_month date check (extract(day from bill_month) = 1), add column bill_confirmed boolean not null default false;
alter table statement_imports add column bill_month date check (extract(day from bill_month) = 1);
