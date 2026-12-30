-- Insurance tracker: who is covered, how each premium is paid, and saved adequacy checks.
-- The Protection and In an emergency pages are gone. emergency_vault_items is kept so nobody loses notes; it is still in the JSON export.
create table household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'shared_household',
  user_id uuid references users,
  display_name text not null check (length(display_name) between 1 and 80),
  relationship text not null check (relationship in ('self','spouse','child','other')),
  residency_country text not null default 'SG' check (residency_country in ('SG','MY')),
  date_of_birth date check (date_of_birth > '1900-01-01'),
  created_at timestamptz not null default now()
);
-- "self" is the main earner, whose income the family relies on.
create unique index household_members_self on household_members (household_id) where relationship = 'self';

create table insurance_adequacy_reviews (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private' check (visibility = 'private'),
  generated_at timestamptz not null default now(),
  assumptions_json jsonb not null,
  findings_json jsonb not null,
  overall_verdict text not null check (overall_verdict in ('ADEQUATE','OVER_INSURED_TRIM_CANDIDATE','UNDER_INSURED_GAP','REVIEW_AT_RENEWAL')),
  model_reasoning_summary text not null default ''
);

insert into household_members (household_id, owner_id, user_id, display_name, relationship)
  select distinct on (household_id) household_id, id, id, left(display_name, 80), 'self' from users where role = 'admin' order by household_id, created_at;
-- People existing policies already mention. Rename them under Insurance.
insert into household_members (household_id, owner_id, display_name, relationship)
  select distinct p.household_id, m.owner_id, initcap(p.insured), p.insured from insurance_policies p join household_members m on m.household_id = p.household_id and m.relationship = 'self' where p.insured <> 'main_earner';

do $$
declare t text; own text := 'household_id = app_household() and (owner_id = app_user() or (visibility = ''shared_household'' and app_is_admin()))';
begin
  foreach t in array array['household_members','insurance_adequacy_reviews'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy sel on %I for select using (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household'' or app_reads_all()))', t);
    execute format('create policy ins on %I for insert with check (household_id = app_household() and owner_id = app_user())', t);
    execute format('create policy upd on %I for update using (%s) with check (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household''))', t, own);
    execute format('create policy del on %I for delete using (%s)', t, own);
    execute format('create trigger freeze_owner before update on %I for each row execute function freeze_owner()', t);
  end loop;
end $$;
create trigger audit after insert or update or delete on household_members for each row execute function audit_row();
create trigger refs before insert or update on household_members for each row execute function check_visible_refs('user_id','users');

alter table insurance_policies drop constraint insurance_policies_policy_type_check;
alter table insurance_policies rename column policy_type to policy_category;
alter table insurance_policies rename column is_employer_tied to is_employer_covered;
alter table insurance_policies rename column renewal_premium to premium_amount;
alter table insurance_policies
  add column member_id uuid references household_members on delete restrict,
  add column country text not null default 'SG' check (country in ('SG','MY')),
  -- What an employer or "other" policy pays for. The other categories say it themselves.
  add column benefit text check (benefit in ('life','critical_illness','hospital','disability','other')),
  add column billing_frequency text not null default 'annual' check (billing_frequency in ('monthly','quarterly','semi_annual','annual')),
  add column payment_rail text not null default 'cash_sgd' check (payment_rail in ('cash_sgd','cash_myr','cpf_medisave','cpf_oa','employer_covered','credit_card_ipp')),
  add column cash_portion numeric(14,2) check (cash_portion >= 0),
  add column savings_portion numeric(14,2) check (savings_portion >= 0),
  add column cash_value numeric(14,2) not null default 0 check (cash_value >= 0),
  add column hospital_tier text check (hospital_tier in ('basic','ward_b1','ward_a','private','rider')),
  add column medisave_limit numeric(14,2) check (medisave_limit >= 0),
  add column coverage_notes text check (length(coverage_notes) <= 2000),
  add column is_portable boolean not null default true,
  add column shared_with_family boolean not null default false,
  add column recurring_rule_id uuid references recurring_rules on delete set null,
  add column sinking_fund_id uuid references sinking_funds on delete set null;
update insurance_policies set country = case currency when 'MYR' then 'MY' else 'SG' end, payment_rail = case when is_employer_covered then 'employer_covered' when currency = 'MYR' then 'cash_myr' else 'cash_sgd' end, is_portable = not is_employer_covered,
  billing_frequency = case renewal_months when 1 then 'monthly' when 3 then 'quarterly' when 6 then 'semi_annual' else 'annual' end,
  benefit = case when is_employer_covered then case policy_category when 'mortgage' then 'life' else policy_category end when policy_category = 'other' then 'other' end,
  policy_category = case when is_employer_covered then 'employer_group' when policy_category = 'life' then 'life_term' when policy_category = 'hospital' then case currency when 'MYR' then 'medical_my' else 'medishield_ip' end else policy_category end;
update insurance_policies p set member_id = (select m.id from household_members m where m.household_id = p.household_id and m.relationship = case p.insured when 'main_earner' then 'self' else p.insured end limit 1);
alter table insurance_policies alter column member_id set not null, drop column insured, drop column renewal_months,
  add constraint insurance_policies_category_check check (policy_category in ('medishield_ip','life_term','life_whole','critical_illness','disability','employer_group','medical_my','mortgage','other')),
  add constraint insurance_policies_parts_check check (coalesce(cash_portion, 0) <= coalesce(premium_amount, 0) and coalesce(savings_portion, 0) <= coalesce(premium_amount, 0));
create trigger refs before insert or update on insurance_policies for each row execute function check_visible_refs(
  'member_id','household_members','recurring_rule_id','recurring_rules','sinking_fund_id','sinking_funds');
-- What an employer pays is not your cash.
update reminder_policies r set expected_amount = null from insurance_policies p where p.id = r.insurance_policy_id and p.payment_rail = 'employer_covered';

-- Marking a premium paid moves the policy date, and starts the linked sinking fund's next cycle.
create or replace function sync_policy_renewal() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare fund uuid;
begin
  update insurance_policies set renewal_date = new.next_due_date where id = new.insurance_policy_id and renewal_date is distinct from new.next_due_date returning sinking_fund_id into fund;
  update sinking_funds set saved_amount = greatest(0, saved_amount - target_amount), due_date = new.next_due_date where id = fund and due_date < new.next_due_date;
  return null;
end $$;
