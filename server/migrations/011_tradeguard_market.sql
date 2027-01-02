-- TradeGuard, stage 1. Market facts are written by the Python worker (worker/) and shared by everyone.
-- Watchlists and settings are personal.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'fwc_worker') then create role fwc_worker nologin; end if;
  execute format('grant fwc_worker to %I', current_user);
end $$;

create table tg_instruments (
  symbol text primary key check (symbol ~ '^[A-Z0-9.\-]{1,15}$'),
  name text not null,
  market text not null check (market in ('US','SG','HK','JP')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  lot_size int not null default 1 check (lot_size > 0),
  sector text,
  industry text,
  in_universe boolean not null default false, -- a member of the market's index list
  active boolean not null default true,
  listed_source text,
  created_at timestamptz not null default now()
);
create table tg_prices (
  symbol text not null references tg_instruments on delete cascade,
  trade_date date not null,
  open double precision not null, high double precision not null, low double precision not null,
  close double precision not null check (close > 0),         -- adjusted for splits only
  adj_close double precision not null check (adj_close > 0), -- adjusted for splits and dividends
  volume bigint not null default 0,
  primary key (symbol, trade_date)
);
create table tg_benchmarks (
  symbol text not null, trade_date date not null,
  open double precision not null, high double precision not null, low double precision not null,
  close double precision not null check (close > 0), adj_close double precision not null check (adj_close > 0),
  volume bigint not null default 0,
  primary key (symbol, trade_date)
);
create table tg_actions (
  symbol text not null references tg_instruments on delete cascade,
  action_date date not null,
  kind text not null check (kind in ('split','dividend')),
  value double precision not null check (value > 0), -- split ratio, or dividend per share
  primary key (symbol, action_date, kind)
);
create table tg_fundamentals (
  symbol text primary key references tg_instruments on delete cascade,
  as_of date,
  fetched_at timestamptz not null default now(),
  data jsonb not null
);
create table tg_scores (
  symbol text not null references tg_instruments on delete cascade,
  trade_date date not null,
  rule text not null check (rule in ('trade','long')),
  score int check (score between 0 and 100),
  status text not null check (status in ('ok','not_enough_data')),
  regime text check (regime in ('trending','sideways')),
  valuation_label text check (valuation_label in ('Margin of Safety','Fair','Momentum Only')),
  parts jsonb not null default '{}',
  primary key (symbol, trade_date, rule),
  check ((status = 'ok') = (score is not null))
);
create index on tg_scores (trade_date, rule, score desc);
-- Any reporting currency, so this is kept apart from fx_rate_cache.
create table tg_fx (
  base text not null check (base ~ '^[A-Z]{3}$'),
  rate_date date not null,
  rate_to_sgd double precision not null check (rate_to_sgd > 0),
  source text not null,
  primary key (base, rate_date)
);
create table tg_runs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('asia','us','figures','share')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok int not null default 0,
  failed jsonb not null default '{}',
  error text
);

create table tg_watchlists (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households on delete cascade,
  owner_id uuid not null references users,
  name text not null check (length(name) between 1 and 80),
  created_at timestamptz not null default now()
);
create table tg_watchlist_items (
  watchlist_id uuid not null references tg_watchlists on delete cascade,
  symbol text not null references tg_instruments,
  rule text not null default 'trade' check (rule in ('trade','long')),
  note text check (length(note) <= 500),
  added_at timestamptz not null default now(),
  primary key (watchlist_id, symbol)
);
create table tg_settings (
  user_id uuid primary key references users on delete cascade,
  household_id uuid not null references households on delete cascade,
  accepted_at timestamptz
);

grant usage on schema public to fwc_worker;
do $$
declare t text;
begin
  foreach t in array array['tg_instruments','tg_prices','tg_benchmarks','tg_actions','tg_fundamentals','tg_scores','tg_fx','tg_runs'] loop
    execute format('grant select, insert, update, delete on %I to fwc_worker', t);
    execute format('grant select on %I to fwc_app', t);
  end loop;
end $$;

alter table tg_watchlists enable row level security;
grant select, insert, update, delete on tg_watchlists, tg_watchlist_items, tg_settings to fwc_app;
create policy sel on tg_watchlists for select using (household_id = app_household() and (owner_id = app_user() or app_reads_all()));
create policy ins on tg_watchlists for insert with check (household_id = app_household() and owner_id = app_user());
create policy upd on tg_watchlists for update using (household_id = app_household() and owner_id = app_user()) with check (household_id = app_household() and owner_id = app_user());
create policy del on tg_watchlists for delete using (household_id = app_household() and owner_id = app_user());
create trigger freeze_owner before update on tg_watchlists for each row execute function freeze_owner();

-- Items follow their list.
alter table tg_watchlist_items enable row level security;
create policy sel on tg_watchlist_items for select using (exists (select 1 from tg_watchlists w where w.id = watchlist_id));
create policy ins on tg_watchlist_items for insert with check (exists (select 1 from tg_watchlists w where w.id = watchlist_id and w.owner_id = app_user()));
create policy upd on tg_watchlist_items for update using (exists (select 1 from tg_watchlists w where w.id = watchlist_id and w.owner_id = app_user()));
create policy del on tg_watchlist_items for delete using (exists (select 1 from tg_watchlists w where w.id = watchlist_id and w.owner_id = app_user()));

alter table tg_settings enable row level security;
create policy own on tg_settings using (user_id = app_user()) with check (user_id = app_user() and household_id = app_household());
