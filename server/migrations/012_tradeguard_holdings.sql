-- TradeGuard stage 2: the owner's own trades. Hong Kong dollars and yen are for shares and exchange rates only.
alter domain currency_code drop constraint currency_code_check;
alter domain currency_code add constraint currency_code_check check (value in ('SGD','MYR','USD','HKD','JPY'));
do $$
declare x record;
begin
  for x in select c.table_name t, c.column_name k from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
    where c.table_schema = 'public' and c.domain_name = 'currency_code' and b.table_type = 'BASE TABLE' and c.table_name not in ('assets','fx_rate_cache') loop
    execute format('alter table %I add constraint %I check (%I::text in (''SGD'',''MYR'',''USD''))', x.t, x.t || '_' || x.k || '_home', x.k);
  end loop;
end $$;
alter table assets add constraint assets_currency_shares check (currency::text in ('SGD','MYR','USD') or kind in ('stock','fund'));

-- A holding is an assets row with its trades. Units and cost in assets are always worked out from tg_events.
create table tg_holdings (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private' check (visibility = 'private'), -- keeps audit entries private too
  asset_id uuid not null unique references assets, -- no cascade: Wealth cannot delete a TradeGuard holding
  symbol text not null references tg_instruments,
  tag text not null check (tag in ('trade','long')),
  wrong_if text not null check (length(trim(wrong_if)) between 10 and 1000),
  cost_estimated boolean not null default false,
  created_at timestamptz not null default now(),
  unique (owner_id, symbol, tag)
);
create table tg_events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  visibility visibility_t not null default 'private' check (visibility = 'private'),
  holding_id uuid not null references tg_holdings on delete cascade,
  kind text not null check (kind in ('opening','bought','sold','dividend','split','adjustment','tag','fall')),
  event_date date not null,
  status text not null default 'applied' check (status in ('applied','pending','undone','dismissed')),
  units numeric(20,8) check (units >= 0),
  price numeric(18,6) check (price >= 0),
  fx_rate numeric(18,8) check (fx_rate > 0),
  fees_sgd numeric(14,2) check (fees_sgd >= 0),
  ratio numeric(20,10) check (ratio > 0),
  gross numeric(18,4) check (gross >= 0),
  tax_withheld numeric(18,4) check (tax_withheld >= 0 and tax_withheld <= gross),
  tag text check (tag in ('trade','long')),
  source text not null default 'owner' check (source in ('owner','yahoo')),
  note text check (length(note) <= 500),
  created_at timestamptz not null default now(),
  check (kind not in ('opening','bought','sold','adjustment') or (units is not null and price is not null and fx_rate is not null)),
  check (kind not in ('opening','bought','sold') or units > 0),
  check (kind <> 'split' or ratio is not null),
  check (kind <> 'dividend' or gross is not null),
  check (kind <> 'tag' or tag is not null)
);
create unique index on tg_events (holding_id, event_date) where kind = 'split';
create unique index on tg_events (holding_id, event_date) where kind = 'dividend' and source = 'yahoo';
create unique index on tg_events (holding_id, event_date) where kind = 'fall';
create index on tg_events (holding_id, event_date);

do $$
declare t text;
begin
  foreach t in array array['tg_holdings','tg_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to fwc_app', t);
    execute format('create policy sel on %I for select using (household_id = app_household() and (owner_id = app_user() or app_reads_all()))', t);
    execute format('create policy upd on %I for update using (household_id = app_household() and owner_id = app_user()) with check (household_id = app_household() and owner_id = app_user())', t);
    execute format('create policy del on %I for delete using (household_id = app_household() and owner_id = app_user())', t);
    execute format('create trigger freeze_owner before update on %I for each row execute function freeze_owner()', t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit_row()', t);
  end loop;
end $$;
create policy ins on tg_holdings for insert with check (household_id = app_household() and owner_id = app_user() and exists (select 1 from assets a where a.id = asset_id and a.owner_id = app_user()));
create policy ins on tg_events for insert with check (household_id = app_household() and owner_id = app_user() and exists (select 1 from tg_holdings h where h.id = holding_id and h.owner_id = app_user()));

alter table tg_settings
  add column risk_pct numeric(5,2) not null default 1.5 check (risk_pct > 0 and risk_pct <= 100),
  add column trades_per_day int not null default 3 check (trades_per_day between 1 and 1000),
  add column day_loss_sgd numeric(14,2) not null default 500 check (day_loss_sgd > 0),
  add column spare_cash_sgd numeric(14,2) check (spare_cash_sgd >= 0),
  add column fees jsonb not null default '{"US":{"pct":0.3,"min":5},"SG":{"pct":0.3,"min":5},"HK":{"pct":0.3,"min":5},"JP":{"pct":0.3,"min":5}}';

-- Splits and dividends from before the 420-day window are needed for trades that are older than it.
alter table tg_instruments add column full_history boolean not null default false;

-- Only TradeGuard changes the figures of a TradeGuard holding. Runs as the owner of the table, because an admin editing a shared one cannot see tg_holdings.
create function tg_guard_asset() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.tg_saving', true), '') <> 'on'
    and (new.kind, new.symbol, new.quantity, new.unit_cost, new.unit_price, new.price_date, new.currency::text) is distinct from (old.kind, old.symbol, old.quantity, old.unit_cost, old.unit_price, old.price_date, old.currency::text)
    and exists (select 1 from tg_holdings where asset_id = new.id) then
    raise exception 'Managed in TradeGuard' using errcode = 'TG001';
  end if;
  return new;
end $$;
create trigger tg_guard before update on assets for each row execute function tg_guard_asset();

-- A shared holding shows its value, not its trades, so the history of figures TradeGuard saves stays private.
create or replace function audit_row() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; r jsonb;
begin
  if TG_OP <> 'INSERT' then o := to_jsonb(old); end if;
  if TG_OP <> 'DELETE' then n := to_jsonb(new); end if;
  if o = n then return null; end if;
  r := coalesce(n, o);
  if not exists (select 1 from households where id = (r->>'household_id')::uuid) then return null; end if;
  insert into audit_logs (household_id, owner_id, visibility, actor_id, table_name, row_id, action, old_row, new_row)
  values ((r->>'household_id')::uuid, (r->>'owner_id')::uuid,
    case when coalesce(current_setting('app.tg_saving', true), '') <> 'on' and coalesce(o->>'visibility','shared_household') = 'shared_household' and coalesce(n->>'visibility','shared_household') = 'shared_household'
         then 'shared_household' else 'private' end,
    app_user(), TG_TABLE_NAME, (r->>'id')::uuid, TG_OP, o, n);
  return null;
end $$;
