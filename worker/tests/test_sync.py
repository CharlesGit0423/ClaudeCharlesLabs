from datetime import date, datetime, timedelta, timezone
import pytest
from conftest import bars
from tradeguard import sync
from tradeguard.fetch import Action, PriceData

NOW = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)  # 20:00 in Singapore: Asia has closed, the US has not opened


class Fake:
    """Stands in for fetch.py."""
    def __init__(self, prices): self.p, self.asked = prices, []
    def prices(self, symbols, days=420): self.asked += symbols; return {s: self.p.get(s, LookupError('no data')) for s in symbols}
    def fx(self, base, days): return [(date(2026, 12, 31), 0.17)]


def add(conn, symbol='D05.SI', market='SG', currency='SGD', **k):
    conn.execute('insert into tg_instruments (symbol, name, market, currency) values (%s, %s, %s, %s)', (symbol, symbol, market, currency))
def rows(conn, symbol='D05.SI'): return conn.execute('select trade_date, close, adj_close from tg_prices where symbol = %s order by 1', (symbol,)).fetchall()
def run(conn, prices, kind='asia', now=NOW): return sync.run(conn, kind, Fake(prices), universe=[], now=now)


def test_running_twice_gives_the_same_rows(conn):
    add(conn); p = {'D05.SI': PriceData(bars(), [Action(date(2026, 6, 1), 'dividend', .5)], 'SGD')}
    run(conn, p); first = rows(conn); run(conn, p)
    assert rows(conn) == first and len(first) == 300
    assert conn.execute('select count(*) from tg_actions').fetchone()[0] == 1
    assert conn.execute('select count(*) from tg_scores').fetchone()[0] == 2


def test_a_split_replaces_the_old_prices(conn):
    add(conn); b = bars()
    run(conn, {'D05.SI': PriceData(b, [], 'SGD')})
    after = bars(301, end=date(2027, 1, 1)); after[['open', 'high', 'low', 'close', 'adj_close']] /= 10
    run(conn, {'D05.SI': PriceData(after, [Action(date(2027, 1, 1), 'split', 10)], 'SGD')}, now=NOW + timedelta(days=1))
    c = [r[1] for r in rows(conn)]
    assert max(max(x / y, y / x) for x, y in zip(c, c[1:])) < 5


@pytest.mark.parametrize('bad', [LookupError('no data'), PriceData(bars(0), [], 'SGD'), PriceData(bars(149), [], 'SGD'), PriceData(bars(), [], 'USD')], ids=['error', 'empty', 'half', 'currency'])
def test_a_bad_reply_keeps_the_last_good_prices(conn, bad):
    add(conn); run(conn, {'D05.SI': PriceData(bars(), [], 'SGD')}); before = rows(conn)
    r = run(conn, {'D05.SI': bad})
    assert rows(conn) == before and list(r.failed) == ['D05.SI'] and r.ok == 0


def test_drops_future_zero_and_unfinished_days(conn):
    add(conn); add(conn, 'AAPL', 'US', 'USD')
    b = bars(300, end=date(2027, 1, 4)); b.iloc[10, b.columns.get_loc('close')] = 0
    run(conn, {'D05.SI': PriceData(b, [], 'SGD')}); got = [r[0] for r in rows(conn)]
    assert max(got) == date(2026, 12, 31) and b.index[10] not in got
    run(conn, {'AAPL': PriceData(bars(), [], 'USD')}, 'us')
    assert max(r[0] for r in rows(conn, 'AAPL')) == date(2026, 12, 30)  # 31 Dec is still trading in New York


def test_one_failure_does_not_stop_the_rest(conn):
    add(conn, 'A17U.SI'); add(conn)
    r = run(conn, {'D05.SI': PriceData(bars(), [], 'SGD')})
    assert r.ok == 1 and 'A17U.SI' in r.failed and len(rows(conn)) == 300
    k, fin, failed = conn.execute('select kind, finished_at, failed from tg_runs').fetchone()
    assert k == 'asia' and fin and 'A17U.SI' in failed


def test_a_holiday_leaves_the_last_trading_day(conn):
    add(conn); b = bars(end=date(2026, 12, 30))
    assert run(conn, {'D05.SI': PriceData(b, [], 'SGD')}).ok == 1
    assert conn.execute("select max(trade_date) from tg_scores").fetchone()[0] == date(2026, 12, 30)


def test_asks_only_for_the_right_markets(conn):
    add(conn); add(conn, 'AAPL', 'US', 'USD'); f = Fake({})
    sync.run(conn, 'us', f, universe=[], now=NOW); assert 'AAPL' in f.asked and 'D05.SI' not in f.asked


def test_share_lists_add_and_retire_members(conn):
    u = lambda s: dict(symbol=s, name=s, market='SG', currency='SGD', lot_size=100, sector='Banks', industry='Banks—Regional')
    sync.run(conn, 'asia', Fake({}), universe=[u('D05.SI'), u('O39.SI')], now=NOW)
    sync.run(conn, 'asia', Fake({}), universe=[u('D05.SI')], now=NOW)
    assert dict(conn.execute('select symbol, in_universe from tg_instruments').fetchall()) == {'D05.SI': True, 'O39.SI': False}


def test_two_runs_cannot_overlap(conn, _migrated):
    from conftest import URL; from tradeguard import db
    with db.connect(URL) as other, sync.only_one(other):
        with pytest.raises(sync.Busy): run(conn, {})


def test_exchange_rates_are_saved(conn):
    add(conn, '0700.HK', 'HK', 'HKD'); run(conn, {})
    assert conn.execute("select rate_to_sgd from tg_fx where base = 'HKD'").fetchone()[0] == .17


class Full(Fake):
    def __init__(self, prices, figures={}, profile=None): super().__init__(prices); self.f, self.pr = figures, profile
    def figures(self, symbols): return {s: self.f.get(s, LookupError('none')) for s in symbols}
    def profile(self, s):
        if not self.pr: raise LookupError('Not a share')
        return self.pr


def test_share_counts_follow_a_split_after_the_report(conn):
    from tradeguard.long_score import Figures
    add(conn); f = Figures(as_of=date(2026, 9, 30), currency='SGD', net_income=1500., free_cash_flow=1., equity=1., debt=0., revenue=2., revenue_before=1., earnings=2., earnings_before=1., shares=10.)
    run(conn, {'D05.SI': PriceData(bars(closes=[100.] * 299 + [101.]), [], 'SGD')})
    status = lambda: conn.execute("select status from tg_scores where rule = 'long'").fetchone()[0]
    sync.run(conn, 'figures', Full({}, {'D05.SI': f}), universe=[], now=NOW); assert status() == 'not_enough_data'  # earns more than it is worth: wrong share count
    run(conn, {'D05.SI': PriceData(bars(closes=[100.] * 299 + [101.]), [Action(date(2026, 11, 2), 'split', 5)], 'SGD')}); assert status() == 'ok'


def test_figures_are_refreshed_a_fifth_at_a_time(conn):
    for i in range(10): add(conn, f'S{i}.SI')
    assert len(sync.due_figures(conn)) == 10
    conn.execute("insert into tg_fundamentals (symbol, data, fetched_at) select symbol, '{}', now() from tg_instruments where symbol <> 'S3.SI'")
    assert sync.due_figures(conn)[0] == 'S3.SI' and len(sync.due_figures(conn)) == 3


def test_adding_a_share(conn):
    from tradeguard.fetch import Profile
    with pytest.raises(LookupError): sync.run(conn, 'share', Full({}), 'NOPE', now=NOW)
    p = Profile('ES3.SI', 'STI ETF', 'SG', 'SGD', None, None)
    assert sync.run(conn, 'share', Full({}, profile=p), 'ES3.SI', now=NOW).failed
    assert conn.execute('select count(*) from tg_instruments').fetchone()[0] == 0  # no prices, so nothing is kept
    sync.run(conn, 'share', Full({'ES3.SI': PriceData(bars(), [], 'SGD')}, profile=p), 'ES3.SI', now=NOW)
    assert dict(conn.execute('select rule, status from tg_scores').fetchall()) == {'trade': 'ok', 'long': 'not_enough_data'}


def test_lists_are_complete_and_priced_in_the_right_currency():
    rows = sync.read_universe(); count = lambda m: sum(r['market'] == m for r in rows)
    assert {m: count(m) for m in ('US', 'SG', 'HK', 'JP')} == {'US': 101, 'SG': 30, 'HK': 95, 'JP': 225}
    by = {r['symbol']: r for r in rows}; assert len(by) == len(rows)
    assert by['J36.SI']['currency'] == 'USD' and by['D05.SI']['currency'] == 'SGD' and by['0005.HK']['lot_size'] == 400
    assert [r['symbol'] for r in rows if not r['sector'] or not r['industry']] == []  # the long-term score compares within a sector
    assert by['D05.SI']['industry'].startswith('Banks') and by['8766.T']['industry'].startswith('Insurance')


def test_looks_up_a_singapore_share_priced_in_us_dollars(monkeypatch):
    from types import SimpleNamespace as N
    from tradeguard import fetch
    meta = {'longName': 'Hongkong Land', 'instrumentType': 'EQUITY', 'currency': 'USD'}
    monkeypatch.setattr(fetch, '_history', lambda s, d: (N(history_metadata=meta), None)); monkeypatch.setattr(fetch, 'YfData', lambda: N(get_raw_json=lambda *a, **k: {'quotes': []}))
    p = fetch.profile('H78.SI'); assert (p.market, p.currency) == ('SG', 'USD')
    meta['currency'] = 'MYR'
    with pytest.raises(LookupError): fetch.profile('1155.KL')
    meta['currency'] = 'USD'  # London also has shares priced in US dollars
    with pytest.raises(LookupError): fetch.profile('ABC.L')
