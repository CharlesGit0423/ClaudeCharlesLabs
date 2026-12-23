-- Family Spend & Wealth Copilot: core schema.
-- Every request runs as role fwc_app (or fwc_copilot, read-only) with app.user_id,
-- app.household_id and app.role set for the transaction, so RLS decides what is visible.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'fwc_app') then create role fwc_app nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'fwc_copilot') then create role fwc_copilot nologin; end if;
end $$;
grant fwc_app to current_user;
grant fwc_copilot to current_user;

create function app_user() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create function app_household() returns uuid language sql stable as
  $$ select nullif(current_setting('app.household_id', true), '')::uuid $$;
create function app_is_admin() returns boolean language sql stable as
  $$ select coalesce(current_setting('app.role', true), '') = 'admin' $$;

create domain currency_code as text check (value in ('SGD','MYR','USD'));
create domain visibility_t as text check (value in ('private','shared_household'));

-- ───────────── Identity & security ─────────────
create table households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  email text not null check (email = lower(email) and email like '%_@_%'),
  display_name text not null,
  role text not null check (role in ('admin','member')),
  password_hash text,
  pin_hash text,
  pin_failed_attempts int not null default 0 check (pin_failed_attempts between 0 and 5),
  timezone text not null default 'Asia/Singapore',
  created_at timestamptz not null default now(),
  unique (email)
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  token_hash text not null unique,
  unlocked_until timestamptz,
  webauthn_challenge text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  purpose text not null check (purpose in ('invite','password_reset','pin_reset')),
  token_hash text not null unique,
  otp_hash text,
  otp_attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table webauthn_credentials (
  id text primary key,
  user_id uuid not null references users on delete cascade,
  public_key bytea not null,
  counter bigint not null default 0,
  transports text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null,
  visibility visibility_t not null,
  actor_id uuid,
  table_name text not null,
  row_id uuid not null,
  action text not null check (action in ('INSERT','UPDATE','DELETE')),
  old_row jsonb,
  new_row jsonb,
  at timestamptz not null default now()
);
create index on audit_logs (household_id, at desc);

create table ai_chat_query_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  question text not null,
  plan jsonb,
  sql text,
  row_count int,
  planner text not null check (planner in ('claude','rules')),
  error text,
  duration_ms int,
  at timestamptz not null default now()
);

-- ───────────── Accounts & taxonomy ─────────────
create table categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  group_name text not null,
  name text not null,
  kind text not null default 'expense' check (kind in ('expense','income')),
  default_country text not null default 'SG' check (default_country in ('SG','MY')),
  cadence text not null default 'monthly',
  is_fixed boolean not null default false,
  sinking_eligible boolean not null default false,
  unique (household_id, group_name, name)
);

create table accounts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  name text not null check (length(name) between 1 and 80),
  kind text not null check (kind in ('bank','cash','credit_card','deposit','ewallet')),
  currency currency_code not null default 'SGD',
  opening_balance numeric(14,2) not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table fx_rate_cache (
  id uuid primary key default gen_random_uuid(),
  base currency_code not null check (base <> 'SGD'),
  rate_date date not null,
  rate_to_sgd numeric(18,8) not null check (rate_to_sgd > 0),
  source text not null,
  fetched_at timestamptz not null default now(),
  unique (base, rate_date)
);

create table merchant_mappings (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  merchant_key text not null,
  category_id uuid not null references categories on delete cascade,
  hits int not null default 1,
  updated_at timestamptz not null default now(),
  unique (owner_id, merchant_key)
);

-- ───────────── Wealth & debt ─────────────
create table properties (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  name text not null,
  country text not null check (country in ('SG','MY')),
  currency currency_code not null,
  usage text not null default 'own_stay' check (usage in ('own_stay','rental')),
  purchase_price numeric(14,2) check (purchase_price >= 0),
  purchase_date date,
  market_value numeric(14,2) not null check (market_value >= 0),
  valued_on date not null default current_date,
  expected_growth_pct numeric(6,3),
  imputed_monthly_rent numeric(14,2) not null default 0 check (imputed_monthly_rent >= 0),
  selling_cost_pct numeric(6,3) not null default 2.5 check (selling_cost_pct between 0 and 50),
  exit_tax_amount numeric(14,2) not null default 0 check (exit_tax_amount >= 0),
  created_at timestamptz not null default now()
);

create table property_valuation_history (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties on delete cascade,
  valued_on date not null,
  market_value numeric(14,2) not null check (market_value >= 0),
  source text not null default 'manual',
  unique (property_id, valued_on)
);

create table loans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  property_id uuid references properties on delete set null,
  name text not null,
  kind text not null default 'mortgage' check (kind in ('mortgage','car','personal','other')),
  currency currency_code not null default 'SGD',
  outstanding numeric(14,2) not null check (outstanding >= 0),
  outstanding_as_of date not null default current_date,
  annual_rate_pct numeric(6,3) not null check (annual_rate_pct between 0 and 100),
  monthly_payment numeric(14,2) not null check (monthly_payment >= 0),
  remaining_months int not null check (remaining_months between 0 and 600),
  benchmark text not null default 'none' check (benchmark in ('SORA_3M','OPR','none')),
  lock_in_end date,
  clawback_amount numeric(14,2) not null default 0 check (clawback_amount >= 0),
  switching_fees numeric(14,2) not null default 0 check (switching_fees >= 0),
  offer_rate_pct numeric(6,3) check (offer_rate_pct between 0 and 100),
  created_at timestamptz not null default now()
);

create table assets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  name text not null,
  kind text not null check (kind in ('stock','cpf_oa','cpf_sa','cpf_ma','fund','other')),
  symbol text check (symbol ~ '^[A-Z0-9.\-]{1,15}$'),
  quantity numeric(18,6) not null default 1 check (quantity >= 0),
  unit_cost numeric(18,6),
  unit_price numeric(18,6) not null default 0 check (unit_price >= 0),
  price_date date not null default current_date,
  currency currency_code not null default 'SGD',
  created_at timestamptz not null default now(),
  check (kind <> 'stock' or symbol is not null)
);

-- ───────────── Automation & obligations ─────────────
create table sinking_funds (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  category_id uuid references categories,
  name text not null,
  currency currency_code not null default 'SGD',
  target_amount numeric(14,2) not null check (target_amount > 0),
  saved_amount numeric(14,2) not null default 0 check (saved_amount >= 0),
  due_date date not null,
  cadence_months int not null default 12 check (cadence_months between 1 and 60),
  auto_contribute boolean not null default true,
  last_contributed_month date,
  created_at timestamptz not null default now()
);

create table recurring_rules (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  name text not null,
  type text not null default 'expense' check (type in ('expense','income','transfer')),
  posting_mode text not null default 'auto' check (posting_mode in ('auto','review')),
  account_id uuid references accounts,
  transfer_account_id uuid references accounts,
  category_id uuid references categories,
  property_id uuid references properties on delete set null,
  sinking_fund_id uuid references sinking_funds on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  currency currency_code not null default 'SGD',
  merchant_key text not null default '',
  interval_months int not null default 1 check (interval_months between 1 and 60),
  anchor_date date not null,
  next_due_date date not null,
  end_date date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (type = 'transfer' or category_id is not null),
  check (type <> 'transfer' or (account_id is not null and transfer_account_id is not null))
);

create table installment_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  account_id uuid references accounts,
  category_id uuid references categories,
  description text not null,
  merchant_key text not null,
  months int not null check (months between 2 and 60),
  total_amount numeric(14,2) not null check (total_amount > 0),
  fee_amount numeric(14,2) not null default 0 check (fee_amount >= 0),
  currency currency_code not null,
  fx_rate_to_sgd numeric(18,8) not null check (fx_rate_to_sgd > 0),
  start_date date not null,
  created_at timestamptz not null default now()
);

create table statement_imports (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  account_id uuid not null references accounts,
  file_name text not null,
  file_kind text not null check (file_kind in ('pdf','csv','xlsx')),
  file_sha256 text not null,
  parser text not null,
  status text not null default 'staged' check (status in ('staged','committed','rolled_back')),
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  rolled_back_at timestamptz
);

-- ───────────── Ledger ─────────────
-- Sign convention: income adds to account_id, expense subtracts, transfer moves
-- original_amount from account_id to transfer_account_id. Negative expense = refund.
create table transactions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  account_id uuid references accounts,
  transfer_account_id uuid references accounts,
  category_id uuid references categories,
  property_id uuid references properties on delete set null,
  sinking_fund_id uuid references sinking_funds on delete set null,
  type text not null check (type in ('expense','income','transfer')),
  status text not null default 'posted' check (status in ('posted','pending_review')),
  txn_date date not null,
  description text not null check (length(description) between 1 and 300),
  merchant_key text not null default '',
  country text not null default 'SG' check (country in ('SG','MY','OTHER')),
  original_amount numeric(14,2) not null check (original_amount <> 0),
  original_currency currency_code not null,
  fx_rate_to_sgd numeric(18,8) not null check (fx_rate_to_sgd > 0),
  fx_source text not null default 'market' check (fx_source in ('market','manual')),
  converted_sgd_amount numeric(14,2) not null,
  is_irregular boolean not null default false,
  origin text not null default 'manual' check (origin in ('manual','quick_add','recurring','import','installment')),
  recurring_rule_id uuid references recurring_rules on delete set null,
  occurrence_date date,
  installment_plan_id uuid references installment_plans on delete cascade,
  installment_no int,
  is_installment_parent boolean not null default false,
  statement_import_id uuid references statement_imports on delete set null,
  import_fingerprint text,
  reconciled_at timestamptz,
  created_at timestamptz not null default now(),
  check (type = 'transfer' or category_id is not null or status = 'pending_review'),
  check (original_currency <> 'SGD' or fx_rate_to_sgd = 1),
  check (converted_sgd_amount = round(original_amount * fx_rate_to_sgd, 2)),
  check (transfer_account_id is null or type = 'transfer'),
  unique (recurring_rule_id, occurrence_date),
  unique (installment_plan_id, installment_no),
  unique (account_id, import_fingerprint)
);
create index on transactions (household_id, txn_date desc);
create index on transactions (account_id, txn_date);

create table salary_records (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null unique references transactions on delete cascade,
  gross numeric(14,2) not null check (gross >= 0),
  employee_cpf numeric(14,2) not null default 0 check (employee_cpf >= 0),
  employer_cpf numeric(14,2) not null default 0 check (employer_cpf >= 0),
  is_bonus boolean not null default false
);

create table staging_transactions (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references statement_imports on delete cascade,
  line_no int not null,
  txn_date date not null,
  description text not null,
  merchant_key text not null,
  amount numeric(14,2) not null check (amount <> 0), -- account currency; positive = charge
  foreign_amount numeric(14,2),
  foreign_currency currency_code,
  type text not null check (type in ('expense','income','transfer')),
  category_id uuid references categories on delete set null,
  tier int check (tier between 1 and 4),
  confidence numeric(4,3) not null default 0 check (confidence between 0 and 1),
  action text not null check (action in ('create','merge','skip')),
  reason text not null default '',
  match_transaction_id uuid references transactions on delete set null,
  recurring_rule_id uuid references recurring_rules on delete set null,
  occurrence_date date,
  installment_plan_id uuid references installment_plans on delete set null,
  installment_no int,
  needs_review boolean not null default true,
  ipp_months int check (ipp_months between 2 and 60),
  ipp_fee numeric(14,2) not null default 0,
  fingerprint text not null,
  committed_transaction_id uuid,
  prior_state jsonb,
  unique (import_id, line_no)
);

create table reminder_policies (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  title text not null,
  recurring_rule_id uuid references recurring_rules on delete cascade,
  loan_id uuid references loans on delete cascade,
  category_id uuid references categories on delete set null,
  expected_amount numeric(14,2),
  currency currency_code not null default 'SGD',
  next_due_date date not null,
  anchor_date date not null,
  interval_months int check (interval_months between 1 and 60), -- null = one-off
  lead_days int[] not null default '{14,3,0}' check (cardinality(lead_days) between 1 and 8 and 0 <= all (lead_days) and 120 >= all (lead_days)),
  channels text[] not null default '{email,web_push}' check (channels <@ array['email','web_push'] and cardinality(channels) > 0),
  overdue_escalation boolean not null default true,
  snoozed_until date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (recurring_rule_id), unique (loan_id)
);

create table reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  policy_id uuid not null references reminder_policies on delete cascade,
  occurrence_date date not null,
  offset_days int not null,             -- days before due; negative = overdue
  channel text not null check (channel in ('email','web_push')),
  status text not null default 'pending' check (status in ('pending','sent','failed','resolved')),
  attempts int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (policy_id, occurrence_date, offset_days, channel)
);

create table monthly_health_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  month date not null check (extract(day from month) = 1),
  score int not null check (score between 0 and 100),
  status text not null check (status in ('green','amber','red')),
  net_worth_sgd numeric(16,2) not null,
  metrics jsonb not null,
  unique (user_id, month)
);

-- ───────────── Triggers ─────────────
-- FKs are checked without RLS, so confirm a referenced row is visible to the writer.
create function check_visible_refs() returns trigger language plpgsql as $$
declare i int := 0; col text; v uuid; ov uuid; ok boolean;
begin
  while i < TG_NARGS loop
    col := TG_ARGV[i];
    v := (to_jsonb(new) ->> col)::uuid;
    ov := case when TG_OP = 'UPDATE' then (to_jsonb(old) ->> col)::uuid end;
    if v is not null and v is distinct from ov then
      execute format('select exists(select 1 from %I where id = $1)', TG_ARGV[i+1]) into ok using v;
      if not ok then raise exception 'Referenced % not found', col using errcode = '23503'; end if;
    end if;
    i := i + 2;
  end loop;
  return new;
end $$;

create trigger refs before insert or update on transactions for each row execute function check_visible_refs(
  'account_id','accounts','transfer_account_id','accounts','category_id','categories','property_id','properties',
  'sinking_fund_id','sinking_funds','recurring_rule_id','recurring_rules','installment_plan_id','installment_plans','statement_import_id','statement_imports');
create trigger refs before insert or update on recurring_rules for each row execute function check_visible_refs(
  'account_id','accounts','transfer_account_id','accounts','category_id','categories','property_id','properties','sinking_fund_id','sinking_funds');
create trigger refs before insert or update on installment_plans for each row execute function check_visible_refs('account_id','accounts','category_id','categories');
create trigger refs before insert or update on statement_imports for each row execute function check_visible_refs('account_id','accounts');
create trigger refs before insert or update on staging_transactions for each row execute function check_visible_refs(
  'category_id','categories','match_transaction_id','transactions','recurring_rule_id','recurring_rules','installment_plan_id','installment_plans');
create trigger refs before insert or update on loans for each row execute function check_visible_refs('property_id','properties');
create trigger refs before insert or update on sinking_funds for each row execute function check_visible_refs('category_id','categories');
create trigger refs before insert or update on merchant_mappings for each row execute function check_visible_refs('category_id','categories');
create trigger refs before insert or update on reminder_policies for each row execute function check_visible_refs(
  'recurring_rule_id','recurring_rules','loan_id','loans','category_id','categories');

-- FX lock: the SGD value is computed once. It only moves if the money itself is
-- edited, or the user explicitly sets a manual rate.
create function lock_fx() returns trigger language plpgsql as $$
begin
  new.converted_sgd_amount := round(new.original_amount * new.fx_rate_to_sgd, 2);
  if TG_OP = 'UPDATE' and new.fx_rate_to_sgd is distinct from old.fx_rate_to_sgd
     and new.fx_source <> 'manual'
     and (new.original_amount, new.original_currency::text, new.txn_date) is not distinct from (old.original_amount, old.original_currency::text, old.txn_date)
     and coalesce(current_setting('app.fx_restore', true), '') <> 'on' then
    raise exception 'FX rate is locked for this transaction' using errcode = '23514';
  end if;
  -- A shared account's balance must be the same for everyone who sees it.
  if exists (select 1 from accounts a where a.id in (new.account_id, new.transfer_account_id) and a.visibility = 'shared_household') then
    new.visibility := 'shared_household';
  end if;
  return new;
end $$;
create trigger lock_fx before insert or update on transactions for each row execute function lock_fx();

create function freeze_owner() returns trigger language plpgsql as $$
begin
  if new.owner_id <> old.owner_id or new.household_id <> old.household_id then
    raise exception 'Ownership cannot change' using errcode = '42501';
  end if;
  return new;
end $$;

create function audit_row() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; r jsonb;
begin
  if TG_OP <> 'INSERT' then o := to_jsonb(old); end if;
  if TG_OP <> 'DELETE' then n := to_jsonb(new); end if;
  if o = n then return null; end if;
  r := coalesce(n, o);
  if not exists (select 1 from households where id = (r->>'household_id')::uuid) then return null; end if;
  insert into audit_logs (household_id, owner_id, visibility, actor_id, table_name, row_id, action, old_row, new_row)
  values ((r->>'household_id')::uuid, (r->>'owner_id')::uuid,
    case when coalesce(o->>'visibility','shared_household') = 'shared_household' and coalesce(n->>'visibility','shared_household') = 'shared_household'
         then 'shared_household' else 'private' end,
    app_user(), TG_TABLE_NAME, (r->>'id')::uuid, TG_OP, o, n);
  return null;
end $$;

-- ───────────── Row-level security ─────────────
grant usage on schema public to fwc_app, fwc_copilot;

do $$
declare t text;
begin
  -- Owner-scoped tables: see your own rows and anything shared; write your own.
  foreach t in array array['accounts','transactions','assets','properties','loans','sinking_funds','recurring_rules','installment_plans','reminder_policies'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy sel on %I for select using (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household''))', t);
    execute format('create policy ins on %I for insert with check (household_id = app_household() and owner_id = app_user())', t);
    execute format('create trigger freeze_owner before update on %I for each row execute function freeze_owner()', t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit_row()', t);
    if t in ('transactions','installment_plans','recurring_rules','reminder_policies','sinking_funds') then
      -- Shared day-to-day items: any household member may maintain them. Only the owner can make one private.
      execute format('create policy upd on %I for update using (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household'')) with check (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household''))', t);
    else
      execute format('create policy upd on %I for update using (household_id = app_household() and (owner_id = app_user() or (visibility = ''shared_household'' and app_is_admin()))) with check (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household''))', t);
    end if;
    execute format('create policy del on %I for delete using (household_id = app_household() and (owner_id = app_user() or (visibility = ''shared_household'' and app_is_admin())))', t);
  end loop;

  -- Strictly personal tables.
  foreach t in array array['push_subscriptions','ai_chat_query_logs','monthly_health_snapshots'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy own on %I using (user_id = app_user()) with check (user_id = app_user())', t);
  end loop;
  foreach t in array array['merchant_mappings','statement_imports'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy own on %I using (owner_id = app_user() and household_id = app_household()) with check (owner_id = app_user() and household_id = app_household())', t);
  end loop;
end $$;

alter table households enable row level security;
grant select, update on households to fwc_app;
create policy sel on households for select using (id = app_household());
create policy upd on households for update using (id = app_household() and app_is_admin());

alter table users enable row level security;
grant select (id, household_id, email, display_name, role, timezone, created_at) on users to fwc_app;
grant update (display_name, timezone) on users to fwc_app;
create policy sel on users for select using (household_id = app_household());
create policy upd on users for update using (id = app_user());

-- Secrets: RLS on, no policy and no grant. Only the auth service (table owner) touches them.
alter table sessions enable row level security;
alter table auth_tokens enable row level security;
alter table webauthn_credentials enable row level security;

alter table categories enable row level security;
grant select, insert, update, delete on categories to fwc_app;
create policy sel on categories for select using (household_id = app_household());
create policy wr on categories using (household_id = app_household() and app_is_admin()) with check (household_id = app_household() and app_is_admin());

alter table fx_rate_cache enable row level security;
grant select on fx_rate_cache to fwc_app, fwc_copilot;
create policy sel on fx_rate_cache for select using (true);

alter table audit_logs enable row level security;
grant select on audit_logs to fwc_app;
create policy sel on audit_logs for select using (household_id = app_household() and (owner_id = app_user() or visibility = 'shared_household'));

alter table property_valuation_history enable row level security;
grant select, insert, update, delete on property_valuation_history to fwc_app;
create policy via_property on property_valuation_history using (exists (select 1 from properties p where p.id = property_id));
alter table salary_records enable row level security;
grant select, insert, update, delete on salary_records to fwc_app;
create policy via_txn on salary_records using (exists (select 1 from transactions t where t.id = transaction_id));
alter table staging_transactions enable row level security;
grant select, insert, update, delete on staging_transactions to fwc_app;
create policy via_import on staging_transactions using (exists (select 1 from statement_imports i where i.id = import_id));
alter table reminder_deliveries enable row level security;
grant select, update on reminder_deliveries to fwc_app;
create policy via_policy on reminder_deliveries using (exists (select 1 from reminder_policies p where p.id = policy_id));

-- ───────────── Reporting views (security_invoker: RLS of the caller applies) ─────────────
create function fx_on(c currency_code, d date) returns numeric language sql stable as $$
  select case when c = 'SGD' then 1 else coalesce(
    (select rate_to_sgd from fx_rate_cache where base = c and rate_date <= d order by rate_date desc limit 1),
    (select rate_to_sgd from fx_rate_cache where base = c order by rate_date limit 1)) end
$$;

create view v_ledger with (security_invoker = true) as
select t.id, t.txn_date, date_trunc('month', t.txn_date)::date as month, t.type, t.description, t.merchant_key,
  t.country, t.original_amount, t.original_currency, t.converted_sgd_amount as amount_sgd,
  coalesce(c.group_name, 'Uncategorised') as category_group, coalesce(c.name, 'Uncategorised') as category,
  coalesce(c.is_fixed, false) as is_fixed, t.is_irregular, t.property_id, t.sinking_fund_id, t.account_id,
  coalesce(a.name, 'Unassigned') as account, t.visibility, t.category_id
from transactions t
left join categories c on c.id = t.category_id
left join accounts a on a.id = t.account_id
where t.status = 'posted' and not t.is_installment_parent and t.type in ('expense','income');

create view v_account_balances with (security_invoker = true) as
with moves as (
  select account_id as aid, t.*, case when type = 'income' then 1 else -1 end as sgn from transactions t where account_id is not null
  union all
  select transfer_account_id, t.*, 1 from transactions t where transfer_account_id is not null
)
select a.id, a.name, a.kind, a.currency, a.owner_id, a.visibility, a.archived,
  (a.opening_balance + coalesce(sum(m.sgn * case when m.original_currency = a.currency then m.original_amount
     else m.converted_sgd_amount / fx_on(a.currency, m.txn_date) end), 0))::numeric(14,2) as balance,
  fx_on(a.currency, current_date) as fx_now
from accounts a
left join moves m on m.aid = a.id and m.status = 'posted' and not m.is_installment_parent and m.txn_date <= current_date
group by a.id;

create view v_installments with (security_invoker = true) as
select p.id, p.description, p.months, p.total_amount, p.fee_amount, p.currency, p.start_date, p.account_id, p.category_id, p.visibility, p.owner_id, p.fx_rate_to_sgd,
  count(t.id)::int as posted_count,
  (p.total_amount + p.fee_amount - coalesce(sum(t.original_amount), 0))::numeric(14,2) as remaining
from installment_plans p
left join transactions t on t.installment_plan_id = p.id and not t.is_installment_parent and t.txn_date <= current_date
group by p.id;

grant select on v_ledger, v_account_balances, v_installments to fwc_app, fwc_copilot;
grant select on transactions, categories, accounts, installment_plans to fwc_copilot;
