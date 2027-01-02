"""Everything the worker writes. It runs as fwc_worker, which reaches the shared market tables only."""
from contextlib import contextmanager
import psycopg
from psycopg.types.json import Jsonb

PRICE = ('open', 'high', 'low', 'close', 'adj_close', 'volume')


@contextmanager
def connect(url):
    with psycopg.connect(url, autocommit=True) as c:
        c.execute('set role fwc_worker')
        yield c


def _rows(symbol, data): return [(symbol, d, *(float(r[k]) for k in PRICE[:5]), int(r['volume'])) for d, r in data.bars.iterrows()]


def replace_prices(conn, symbol, data):
    """Swap the whole history in one go, so prices from before and after a split never mix."""
    with conn.transaction(), conn.cursor() as c:
        c.execute('delete from tg_prices where symbol = %s', (symbol,))
        c.executemany(f'insert into tg_prices (symbol, trade_date, {", ".join(PRICE)}) values (%s, %s, %s, %s, %s, %s, %s, %s)', _rows(symbol, data))
        if data.actions:
            c.executemany('insert into tg_actions (symbol, action_date, kind, value) values (%s, %s, %s, %s) on conflict (symbol, action_date, kind) do update set value = excluded.value', [(symbol, a.on, a.kind, a.value) for a in data.actions])


def save_benchmark(conn, symbol, data):
    """An index has no splits, so days are added or corrected and none is removed."""
    with conn.transaction(), conn.cursor() as c:
        c.executemany(f'insert into tg_benchmarks (symbol, trade_date, {", ".join(PRICE)}) values (%s, %s, %s, %s, %s, %s, %s, %s) on conflict (symbol, trade_date) do update set {", ".join(f"{k} = excluded.{k}" for k in PRICE)}', _rows(symbol, data))


def save_universe(conn, shares):
    with conn.transaction(), conn.cursor() as c:
        c.execute('update tg_instruments set in_universe = false where in_universe and not symbol = any(%s)', ([s['symbol'] for s in shares],))
        c.executemany("""insert into tg_instruments (symbol, name, market, currency, lot_size, sector, industry, in_universe, listed_source) values (%(symbol)s, %(name)s, %(market)s, %(currency)s, %(lot_size)s, %(sector)s, %(industry)s, true, 'index')
            on conflict (symbol) do update set name = excluded.name, sector = excluded.sector, industry = excluded.industry, in_universe = true, active = true""", shares)


def save_fx(conn, base, rates, source):
    with conn.cursor() as c:
        c.executemany('insert into tg_fx (base, rate_date, rate_to_sgd, source) values (%s, %s, %s, %s) on conflict (base, rate_date) do update set rate_to_sgd = excluded.rate_to_sgd, source = excluded.source', [(base, d, r, source) for d, r in rates])


def save_score(conn, symbol, day, rule, s):
    conn.execute("""insert into tg_scores (symbol, trade_date, rule, score, status, regime, valuation_label, parts) values (%s, %s, %s, %s, %s, %s, %s, %s)
        on conflict (symbol, trade_date, rule) do update set score = excluded.score, status = excluded.status, regime = excluded.regime, valuation_label = excluded.valuation_label, parts = excluded.parts""",
        (symbol, day, rule, s.score, s.status, s.regime, s.valuation_label, Jsonb({'parts': s.parts, 'missing': s.missing})))
