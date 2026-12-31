-- Retirement plans. `inputs` is checked by the app (server/src/retirement.ts) each time it is saved or read.
create table retirement_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private',
  name text not null default 'Retirement plan' check (length(name) between 1 and 80),
  inputs jsonb not null,
  as_of date not null default current_date,
  created_at timestamptz not null default now()
);
alter table retirement_plans enable row level security;
grant select, insert, update, delete on retirement_plans to fwc_app;
create policy sel on retirement_plans for select using (household_id = app_household() and (owner_id = app_user() or visibility = 'shared_household' or app_reads_all()));
create policy ins on retirement_plans for insert with check (household_id = app_household() and owner_id = app_user());
-- A plan holds its owner's pay and savings, so only the owner changes it, even when it is shared.
create policy upd on retirement_plans for update using (household_id = app_household() and owner_id = app_user()) with check (household_id = app_household() and owner_id = app_user());
create policy del on retirement_plans for delete using (household_id = app_household() and owner_id = app_user());
create trigger freeze_owner before update on retirement_plans for each row execute function freeze_owner();
create trigger audit after insert or update or delete on retirement_plans for each row execute function audit_row();
