-- Phase 2: cash-flow forecast, loan decisions, family protection and alerts.
create table insurance_policies (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'shared_household',
  name text not null check (length(name) between 1 and 120),
  policy_type text not null check (policy_type in ('life','critical_illness','hospital','mortgage','other')),
  insured text not null default 'main_earner' check (insured in ('main_earner','spouse','child','other')),
  insurer text,
  policy_number text,
  sum_assured numeric(14,2) not null default 0 check (sum_assured >= 0),
  currency currency_code not null default 'SGD',
  is_employer_tied boolean not null default false,
  renewal_date date,
  renewal_months int not null default 12 check (renewal_months between 1 and 60),
  renewal_premium numeric(14,2) check (renewal_premium > 0),
  nominee_notes text check (length(nominee_notes) <= 2000),
  created_at timestamptz not null default now()
);
create table emergency_vault_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'shared_household',
  kind text not null check (kind in ('first_steps','bank','lender','insurance','property','will','contact','other')),
  title text not null check (length(title) between 1 and 120),
  reference text check (length(reference) <= 200),
  contact text check (length(contact) <= 300),
  instructions text check (length(instructions) <= 4000),
  created_at timestamptz not null default now()
);
create table education_goals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'shared_household',
  child text not null check (length(child) between 1 and 80),
  milestone text not null check (length(milestone) between 1 and 120),
  currency currency_code not null default 'SGD',
  cost_today numeric(14,2) not null check (cost_today > 0),
  saved_amount numeric(14,2) not null default 0 check (saved_amount >= 0),
  needed_by date not null,
  cost_growth_pct numeric(6,3) not null default 3 check (cost_growth_pct between 0 and 20),
  return_pct numeric(6,3) not null default 2 check (return_pct between 0 and 20),
  created_at timestamptz not null default now()
);
-- Saved refinancing and personal-loan checks. Results are worked out again when opened.
create table loan_comparisons (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  kind text not null check (kind in ('refinance','personal')),
  name text not null check (length(name) between 1 and 120),
  input jsonb not null,
  headline text not null default '',
  created_at timestamptz not null default now()
);

do $$
declare t text; own text := 'household_id = app_household() and (owner_id = app_user() or (visibility = ''shared_household'' and app_is_admin()))';
begin
  -- Same rules as accounts and loans: see your own and shared rows; only the owner, or the admin for shared rows, can change them.
  foreach t in array array['insurance_policies','emergency_vault_items','education_goals','loan_comparisons'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy sel on %I for select using (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household'' or app_reads_all()))', t);
    execute format('create policy ins on %I for insert with check (household_id = app_household() and owner_id = app_user())', t);
    execute format('create policy upd on %I for update using (%s) with check (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household''))', t, own);
    execute format('create policy del on %I for delete using (%s)', t, own);
    execute format('create trigger freeze_owner before update on %I for each row execute function freeze_owner()', t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit_row()', t);
  end loop;
end $$;

-- Each person's latest projection, refreshed whenever it is worked out.
create table cashflow_forecasts (
  user_id uuid not null references users on delete cascade,
  month date not null check (extract(day from month) = 1),
  projected_balance numeric(16,2) not null,
  spike_flag boolean not null,
  projected_shortfall_amount numeric(16,2) not null default 0,
  computed_on date not null,
  primary key (user_id, month)
);
-- Which alerts a person was sent or has dismissed. The alerts themselves are always worked out live.
create table alert_log (
  user_id uuid not null references users on delete cascade,
  key text not null,
  sent_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
create table alert_settings (
  user_id uuid primary key references users on delete cascade,
  notify boolean not null default true,
  myr_per_sgd numeric(10,4) check (myr_per_sgd > 0)
);
do $$
declare t text;
begin
  foreach t in array array['cashflow_forecasts','alert_log','alert_settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy own on %I using (user_id = app_user()) with check (user_id = app_user())', t);
  end loop;
end $$;

-- Money-market and similar funds count towards the emergency buffer.
alter table assets add column is_liquid boolean not null default false;

-- Policy renewals use the reminder engine. Marking one paid moves the policy's own date too.
alter table reminder_policies add column insurance_policy_id uuid unique references insurance_policies on delete cascade;
drop trigger refs on reminder_policies;
create trigger refs before insert or update on reminder_policies for each row execute function check_visible_refs(
  'recurring_rule_id','recurring_rules','loan_id','loans','category_id','categories','account_id','accounts','insurance_policy_id','insurance_policies');
create function sync_policy_renewal() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update insurance_policies set renewal_date = new.next_due_date where id = new.insurance_policy_id and renewal_date is distinct from new.next_due_date;
  return null;
end $$;
create trigger sync_policy_renewal after update of next_due_date on reminder_policies for each row
  when (new.insurance_policy_id is not null and new.next_due_date is distinct from old.next_due_date) execute function sync_policy_renewal();
