-- Runs at every start. Roles are not part of a database backup, so a restore onto a new server loses these.
do $$
declare t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'fwc_worker') then create role fwc_worker nologin; end if;
  if not pg_has_role(current_user, 'fwc_worker', 'member') then execute format('grant fwc_worker to %I', current_user); end if;
  if not has_schema_privilege('fwc_worker', 'public', 'usage') then grant usage on schema public to fwc_worker; end if;
  foreach t in array array['tg_instruments','tg_prices','tg_benchmarks','tg_actions','tg_fundamentals','tg_scores','tg_fx','tg_runs'] loop
    if not has_table_privilege('fwc_worker', t, 'insert') then execute format('grant select, insert, update, delete on %I to fwc_worker', t); end if;
    if not has_table_privilege('fwc_app', t, 'select') then execute format('grant select on %I to fwc_app', t); end if;
  end loop;
end $$;
