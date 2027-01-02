"""One run: fetch, check, store, score."""
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime, time, timedelta, timezone
import csv
from pathlib import Path
from zoneinfo import ZoneInfo
import pandas as pd
from psycopg.types.json import Jsonb
from . import db, indicators, trade_score
from .long_score import Company, Figures, score_market

MARKETS = {'asia': ('SG', 'HK', 'JP'), 'us': ('US',)}
CLOSES = {'US': ('America/New_York', time(16, 15)), 'SG': ('Asia/Singapore', time(17, 30)), 'HK': ('Asia/Hong_Kong', time(16, 25)), 'JP': ('Asia/Tokyo', time(15, 45))}
CURRENCY = {'US': 'USD', 'SG': 'SGD', 'HK': 'HKD', 'JP': 'JPY'}
INDEX = {'US': '^GSPC', 'SG': '^STI', 'HK': '^HSI', 'JP': '^N225'}
LOT = {'US': 1, 'SG': 100, 'HK': 100, 'JP': 100}
WINDOW, EVER, INDEX_DAYS = 420, 366 * 45, 3660
LISTS = Path(__file__).resolve().parents[1] / 'universe'


class Busy(Exception): pass


@dataclass
class RunResult:
    ok: int = 0
    failed: dict = field(default_factory=dict)


@contextmanager
def only_one(conn):
    """Held by the connection, so a crash releases it."""
    if not conn.execute('select pg_try_advisory_lock(727011)').fetchone()[0]: raise Busy()
    try: yield
    finally: conn.execute('select pg_advisory_unlock(727011)')


def read_universe():
    out = []
    for market, currency in CURRENCY.items():
        f = LISTS / f'{market.lower()}.csv'
        if not f.exists(): continue
        with f.open(encoding='utf-8') as h:
            for r in csv.DictReader(x for x in h if not x.startswith('#')): out.append({'symbol': r['symbol'], 'name': r['name'], 'market': market, 'currency': r.get('currency') or currency, 'lot_size': int(r.get('lot_size') or LOT[market]), 'sector': r.get('sector') or None, 'industry': r.get('industry') or None})
    return out


def last_closed_day(market, now):
    zone, close = CLOSES[market]; local = now.astimezone(ZoneInfo(zone))
    return local.date() if local.time() >= close else local.date() - timedelta(days=1)


def clean(data, currency, newest, stored):
    """Usable days only. Raises when the reply should not replace what is saved."""
    if currency and data.currency != currency: raise ValueError(f'Yahoo prices it in {data.currency}, expected {currency}')
    b = data.bars.dropna(); b = b[(b[['open', 'high', 'low', 'close', 'adj_close']] > 0).all(axis=1)]
    b = b[[d <= newest for d in b.index]]; b = b[~b.index.duplicated(keep='last')].sort_index()
    if b.empty: raise ValueError('Yahoo returned no usable prices')
    if stored:
        if b.index[-1] < stored[-1]: raise ValueError(f'Yahoo returned prices only up to {b.index[-1]}')
        expected = [d for d in stored if d > newest - timedelta(days=410)]  # older days leave the window in the normal way
        if len(missing := set(expected) - set(b.index)) > len(expected) * .05: raise ValueError(f'Yahoo left out {len(missing)} of {len(expected)} saved days')
    return replace(data, bars=b)


def store_prices(conn, fetcher, symbols, now, out):
    """symbols: {symbol: (market, currency)}"""
    done = {s for (s,) in conn.execute('select symbol from tg_instruments where full_history and symbol = any(%s)', (list(symbols),))}
    # Old splits and dividends are needed for trades older than the window, so each share is asked for in full once.
    got = {**(fetcher.prices([s for s in symbols if s in done]) if done else {}), **(fetcher.prices(new, days=EVER, keep=WINDOW) if (new := [s for s in symbols if s not in done]) else {})}
    for s, data in got.items():
        try:
            if isinstance(data, Exception): raise data
            stored = [d for (d,) in conn.execute('select trade_date from tg_prices where symbol = %s order by 1', (s,))]
            db.replace_prices(conn, s, clean(data, symbols[s][1], last_closed_day(symbols[s][0], now), stored)); out.ok += 1
            if s not in done: conn.execute('update tg_instruments set full_history = true where symbol = %s', (s,))
        except Exception as e: out.failed[s] = str(e)[:200] or type(e).__name__


def store_benchmarks(conn, fetcher, markets, now):
    for s, data in fetcher.prices([INDEX[m] for m in markets], days=INDEX_DAYS).items():
        m = next(m for m in markets if INDEX[m] == s)
        try:
            if isinstance(data, Exception): raise data
            db.save_benchmark(conn, s, clean(data, None, last_closed_day(m, now), []))
        except Exception as e: print(f'Index {s}: {e}')


def store_fx(conn, fetcher):
    want = conn.execute("select currency from tg_instruments where active union select data->>'currency' from tg_fundamentals").fetchall()
    for (base,) in want:
        if not base or base == 'SGD': continue
        try: rates, source = _with_source(fetcher.fx(base, 30)); db.save_fx(conn, base, rates, source)
        except Exception as e: print(f'Exchange rate {base}: {e}')
def _with_source(r): return r if isinstance(r, tuple) else (r, 'yahoo')


def store_figures(conn, fetcher, symbols, out):
    for s, f in fetcher.figures(symbols).items():
        if isinstance(f, Exception): out.failed[s] = str(f)[:200]; continue
        conn.execute('insert into tg_fundamentals (symbol, as_of, data) values (%s, %s, %s) on conflict (symbol) do update set as_of = excluded.as_of, data = excluded.data, fetched_at = now()', (s, f.as_of, Jsonb({k: v.isoformat() if isinstance(v, date) else v for k, v in asdict(f).items()})))
        out.ok += 1


def due_figures(conn):
    """Everything never fetched, and the oldest fifth, so each share is refreshed about once a week."""
    all_ = conn.execute('select i.symbol, f.fetched_at from tg_instruments i left join tg_fundamentals f using (symbol) where i.active order by f.fetched_at nulls first, 1').fetchall()
    new = [s for s, at in all_ if at is None]
    return new + [s for s, at in all_ if at is not None][:-(-len(all_) // 5)]


def load_bars(conn, symbol):
    r = conn.execute(f"select trade_date, {', '.join(db.PRICE)} from tg_prices where symbol = %s order by 1", (symbol,)).fetchall()
    return pd.DataFrame([x[1:] for x in r], columns=db.PRICE, index=pd.Index([x[0] for x in r], name='date'))


def rate(conn, currency):
    if currency == 'SGD': return 1.0
    r = conn.execute('select rate_to_sgd from tg_fx where base = %s order by rate_date desc limit 1', (currency,)).fetchone()
    return r and r[0]


def read_figures(data):
    """Saved figures, skipping anything another version of this program wrote."""
    known = {k: v for k, v in (data or {}).items() if k in Figures.__dataclass_fields__}
    return Figures(**{**known, **{k: date.fromisoformat(known[k]) for k in ('as_of', 'counted_on') if known.get(k)}})


def score_all(conn, market):
    companies, days = {}, {}
    for s, currency, sector, industry, data in conn.execute('select i.symbol, i.currency, i.sector, i.industry, f.data from tg_instruments i left join tg_fundamentals f using (symbol) where i.active and i.market = %s', (market,)).fetchall():
        bars = load_bars(conn, s)
        if bars.empty: continue
        ind, days[s] = indicators.compute(bars), bars.index[-1]
        db.save_score(conn, s, days[s], 'trade', trade_score.score(ind))
        f = read_figures(data)
        if f.shares and f.counted_on:
            for (ratio,) in conn.execute("select value from tg_actions where symbol = %s and kind = 'split' and action_date > %s and action_date <= %s", (s, f.counted_on, days[s])): f = replace(f, shares=f.shares * ratio)
        a, b = rate(conn, f.currency) if f.currency else None, rate(conn, currency)
        companies[s] = Company(figures=f, sector=sector, industry=industry, price=float(bars['close'].iloc[-1]), to_price_currency=1.0 if f.currency == currency else a / b if a and b else None, ind=ind)
    for s, r in score_market(companies).items(): db.save_score(conn, s, days[s], 'long', r)


def add_share(conn, fetcher, symbol, now, out):
    p = fetcher.profile(symbol)
    conn.execute("insert into tg_instruments (symbol, name, market, currency, lot_size, sector, industry, listed_source) values (%s, %s, %s, %s, %s, %s, %s, 'added') on conflict (symbol) do update set active = true", (p.symbol, p.name, p.market, p.currency, LOT[p.market], p.sector, p.industry))
    store_prices(conn, fetcher, {symbol: (p.market, p.currency)}, now, out)
    if not out.ok:
        conn.execute("delete from tg_instruments i where symbol = %s and not in_universe and not exists (select 1 from tg_prices p where p.symbol = i.symbol)", (symbol,)); return p.market
    extra = RunResult(); store_figures(conn, fetcher, [symbol], extra); store_fx(conn, fetcher)
    return p.market


def run(conn, kind, fetcher, symbol=None, universe=None, now=None):
    now, out = now or datetime.now(timezone.utc), RunResult()
    with only_one(conn):
        id_ = conn.execute('insert into tg_runs (kind) values (%s) returning id', (kind,)).fetchone()[0]; error = None
        try:
            if kind == 'share': markets = [add_share(conn, fetcher, symbol, now, out)]
            else:
                lists = read_universe() if universe is None else universe
                if lists: db.save_universe(conn, lists)
                markets = MARKETS.get(kind, tuple(CLOSES))
                if kind == 'figures': store_figures(conn, fetcher, due_figures(conn), out)
                else:
                    store_prices(conn, fetcher, {s: (m, c) for s, m, c in conn.execute('select symbol, market, currency from tg_instruments where active and market = any(%s) order by 1', (list(markets),)).fetchall()}, now, out)
                    store_benchmarks(conn, fetcher, markets, now)
                store_fx(conn, fetcher)
            for m in markets: score_all(conn, m)
        except Exception as e: error = str(e)[:500] or type(e).__name__; raise
        finally: conn.execute('update tg_runs set finished_at = now(), ok = %s, failed = %s, error = %s where id = %s', (out.ok, Jsonb(out.failed), error, id_))
    return out
