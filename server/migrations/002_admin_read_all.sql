-- The household admin can read members' private records, but never change them.
-- app.read_all is set only for reads (see asReader / asCopilot in db.ts). Writes, statement
-- matching and reference checks run without it, so for them "visible" still means own or shared.
create function app_reads_all() returns boolean language sql stable as
  $$ select app_is_admin() and coalesce(current_setting('app.read_all', true), '') = 'on' $$;

do $$
declare t text;
begin
  foreach t in array array['accounts','transactions','assets','properties','loans','sinking_funds','recurring_rules','installment_plans','reminder_policies','audit_logs'] loop
    execute format('alter policy sel on %I using (household_id = app_household() and (owner_id = app_user() or visibility = ''shared_household'' or app_reads_all()))', t);
  end loop;
end $$;
