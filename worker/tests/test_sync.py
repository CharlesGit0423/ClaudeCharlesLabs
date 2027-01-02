from datetime import date, datetime, timedelta, timezone
import pytest
from conftest import bars
from tradeguard import sync
from tradeguard.fetch import Action, PriceData

NOW = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)  # 20:00 in Singapore: Asia has closed, the US has not opened


class Fake:
    """Stands in for fetch.py."""
    def __init__(self, prices): self.p, self.asked = prices, []
    def prices(self, symbols, days=420, keep=None): self.asked += symbols; return {s: self.p.get(s, LookupError('no data')) for s in symbols}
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


def test_share_counts_follow_a_split_only_after_the_day_they_were_counted(conn):
    from tradeguard.long_score import Figures
    add(conn); f = Figures(as_of=date(2026, 9, 30), currency='SGD', net_income=100., free_cash_flow=1., equity=1., debt=0., revenue=2., revenue_before=1., earnings=2., earnings_before=1., shares=10., counted_on=date(2026, 12, 30))
    flat = bars(closes=[100.] * 299 + [101.])
    def earnings_yield(split_on):
        conn.execute('delete from tg_actions'); run(conn, {'D05.SI': PriceData(flat, [Action(split_on, 'split', 5)], 'SGD')}); sync.run(conn, 'figures', Full({}, {'D05.SI': f}), universe=[], now=NOW)
        return next(l['value'] for p in conn.execute("select parts->'parts' from tg_scores where rule = 'long'").fetchone()[0] for l in p['lines'] if 'Earnings yield' in l['label'])
    assert earnings_yield(date(2026, 11, 2)) == 9.9   # after the report but before the count: already included
    assert earnings_yield(date(2026, 12, 31)) == 2.0


def test_missing_days_never_replace_saved_ones(conn):
    add(conn); full = bars(); run(conn, {'D05.SI': PriceData(full, [], 'SGD')}); first = rows(conn)
    for part in (full.iloc[:200], full.iloc[:-1], full.iloc[140:], full.drop(full.index[100:150])):
        r = run(conn, {'D05.SI': PriceData(part, [], 'SGD')}); assert 'D05.SI' in r.failed and rows(conn) == first
    later = bars(300, end=date(2027, 3, 31)); r = run(conn, {'D05.SI': PriceData(later, [], 'SGD')}, now=NOW + timedelta(days=91)); assert r.ok == 1  # three months away is not a gap


def test_figures_saved_by_another_version_do_not_stop_the_run(conn):
    add(conn); conn.execute("""insert into tg_fundamentals (symbol, data) values ('D05.SI', '{"retired_field": 1}')""")
    run(conn, {'D05.SI': PriceData(bars(), [], 'SGD')}); assert conn.execute('select count(*) from tg_scores').fetchone()[0] == 2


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


def test_share_count_comes_from_the_market_value(monkeypatch):
    """One ADR can be five shares, and Yahoo's reported counts miss or repeat splits. Market value over price is the count that fits the price."""
    from types import SimpleNamespace as N
    from tradeguard import fetch
    seen = []
    def reply(url, params):
        seen.append(params['symbols']); return {'quoteResponse': {'result': [{'symbol': 'TSM', 'marketCap': 1700., 'regularMarketPrice': 340.}, {'symbol': 'ODD'}]}}
    monkeypatch.setattr(fetch, 'YfData', lambda: N(get_raw_json=reply)); monkeypatch.setattr(fetch, '_figures', lambda s: fetch.Figures(as_of=date(2026, 9, 30), shares=25.)); monkeypatch.setattr(fetch.time, 'sleep', lambda s: None)
    r = fetch.figures(['TSM', 'ODD']); assert r['TSM'].shares == 5 and r['TSM'].counted_on and isinstance(r['ODD'], LookupError) and seen[0] == 'TSM,ODD'


def test_asks_again_for_market_values_left_out_of_a_group_reply(monkeypatch):
    from types import SimpleNamespace as N
    from tradeguard import fetch
    q = lambda s: {'symbol': s, 'marketCap': 10., 'regularMarketPrice': 2.}; replies = [[q('A'), {'symbol': 'B'}], [q('B')]]
    monkeypatch.setattr(fetch, 'YfData', lambda: N(get_raw_json=lambda url, params: {'quoteResponse': {'result': replies.pop(0)}})); monkeypatch.setattr(fetch.time, 'sleep', lambda s: None)
    assert fetch.share_counts(['A', 'B']) == {'A': 5, 'B': 5}


class Spy(Fake):
    """Remembers how far back each share was asked for."""
    def __init__(self, prices): super().__init__(prices); self.days = {}
    def prices(self, symbols, days=420, keep=None): self.days.update({s: days for s in symbols}); return super().prices(symbols)


def test_old_splits_are_loaded_once_and_kept(conn):
    add(conn); f = Spy({'D05.SI': PriceData(bars(), [Action(date(2014, 5, 15), 'split', 5)], 'SGD')})
    sync.run(conn, 'asia', f, universe=[], now=NOW); assert f.days['D05.SI'] > 365 * 30
    f.p['D05.SI'] = PriceData(bars(), [], 'SGD'); sync.run(conn, 'asia', f, universe=[], now=NOW); assert f.days['D05.SI'] == 420
    assert conn.execute("select value from tg_actions where action_date = '2014-05-15'").fetchone()[0] == 5


def test_a_failed_first_load_is_asked_for_in_full_again(conn):
    add(conn); f = Spy({}); sync.run(conn, 'asia', f, universe=[], now=NOW); f.days = {}
    sync.run(conn, 'asia', f, universe=[], now=NOW); assert f.days['D05.SI'] > 365 * 30


def test_an_index_keeps_its_longer_history(conn):
    f = Spy({'^STI': PriceData(bars(2000), [], 'SGD')}); sync.run(conn, 'asia', f, universe=[], now=NOW); assert f.days['^STI'] > 3650
    f.p['^STI'] = PriceData(bars(50), [], 'SGD'); sync.run(conn, 'asia', f, universe=[], now=NOW)
    assert conn.execute("select count(*) from tg_benchmarks where symbol = '^STI'").fetchone()[0] == 2000


def test_the_worker_cannot_reach_trades(conn):
    for t in ('tg_holdings', 'tg_events'):
        with pytest.raises(Exception, match='permission denied'): conn.execute(f'select * from {t}')
