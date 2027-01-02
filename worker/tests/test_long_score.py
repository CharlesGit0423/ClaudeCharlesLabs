from dataclasses import replace
from datetime import date
import pytest
from conftest import bars
from tradeguard import indicators
from tradeguard.fetch import parse_figures
from tradeguard.long_score import Company, Figures, score_market

IND = indicators.compute(bars())
F = Figures(as_of=date(2026, 9, 30), currency='SGD', net_income=100., free_cash_flow=80., equity=1000., debt=500., revenue=900., revenue_before=800., earnings=100., earnings_before=90., shares=10.)
def co(f=F, sector='Tech', industry='Software', price=100., **k): return Company(figures=replace(f, **k), sector=sector, industry=industry, price=price, to_price_currency=1., ind=IND)
def market(n=6, **k): return {f'S{i}': co(net_income=100. + i, free_cash_flow=80. + i, equity=1000. + i) for i in range(n)} | ({'X': co(**k)})
def points(s, label): return next((l['points'] for p in s.parts for l in p['lines'] if label in l['label']), None)
def part(s, name): return next(p for p in s.parts if p['part'] == name)


def test_ranks_against_the_sector_with_5_peers_or_the_market_with_4():
    rich = {f'R{i}': co(sector='Energy', net_income=900.) for i in range(6)}
    five = {f'S{i}': co(net_income=10.) for i in range(5)} | rich | {'X': co()}
    four = {f'S{i}': co(net_income=10.) for i in range(4)} | rich | {'X': co()}
    assert points(score_market(five)['X'], 'Earnings yield') == 25
    assert points(score_market(four)['X'], 'Earnings yield') == pytest.approx(10)  # beats 4 of 10


def test_losses_and_negative_equity_never_look_cheap():
    worse = {f'S{i}': co(net_income=-900., equity=-900.) for i in range(6)}
    s = score_market(worse | {'X': co(net_income=-10., equity=-10.)})['X']
    assert points(s, 'Earnings yield') == points(s, 'Book value') == points(s, 'Return on equity') == points(s, 'Debt to equity') == 0
    assert s.valuation_label == 'Momentum Only'


@pytest.mark.parametrize('ni, pts', [(50., 0), (125., 5), (200., 10), (400., 10)])
def test_return_on_equity(ni, pts): assert points(score_market(market(net_income=ni))['X'], 'Return on equity') == pytest.approx(pts)
@pytest.mark.parametrize('debt, pts', [(2000., 0), (1250., 5), (500., 10), (0., 10)])
def test_debt(debt, pts): assert points(score_market(market(debt=debt))['X'], 'Debt to equity') == pytest.approx(pts)


@pytest.mark.parametrize('industry', ['Banks—Regional', 'Insurance—Life'])
def test_banks_skip_debt_and_still_total_30(industry):
    s = score_market(market(industry=industry, net_income=200., debt=None, free_cash_flow=None))['X']
    assert part(s, 'Business health')['points'] == part(s, 'Business health')['max'] == 30 and points(s, 'Debt') is None and not s.missing
    assert [l['max'] for l in part(s, 'Valuation')['lines']] == [30, 20]


@pytest.mark.parametrize('gone, ok', [(dict(net_income=None), False), (dict(debt=None, revenue=None), True), (dict(debt=None, revenue=None, earnings_before=None), False)])
def test_minimum_figures(gone, ok):
    s = score_market(market(**gone))['X']; assert (s.status == 'ok') is ok
    if ok: assert part(s, 'Business health')['max'] == 30 and len(s.missing) == 2
@pytest.mark.parametrize('gone, ok', [(dict(revenue=None), True), (dict(revenue=None, earnings_before=None), False)])
def test_minimum_figures_for_a_bank(gone, ok): assert (score_market(market(industry='Banks—Regional', **gone))['X'].status == 'ok') is ok


def test_labels():
    assert score_market(market(net_income=900., free_cash_flow=900., equity=5000.))['X'].valuation_label == 'Margin of Safety'
    assert score_market(market(net_income=1., free_cash_flow=1., equity=10.))['X'].valuation_label == 'Momentum Only'
    assert score_market(market(net_income=103., free_cash_flow=83., equity=1003.))['X'].valuation_label == 'Fair'


def test_converts_the_reporting_currency():
    m = market(); m['X'] = replace(co(net_income=90.), to_price_currency=1.2)  # 108 after conversion beats all six
    assert points(score_market(m)['X'], 'Earnings yield') == 25
    m['X'] = replace(co(), to_price_currency=None); assert score_market(m)['X'].status == 'not_enough_data'


def test_an_impossible_market_value_is_not_trusted(): assert score_market(market(shares=.01))['X'].status == 'not_enough_data'
def test_short_history(): assert score_market({'X': replace(co(), ind=indicators.compute(bars(150)))})['X'].status == 'not_enough_data'


def test_reads_yahoos_reply():
    def item(k, *v): return {'meta': {'type': [k]}, k: [{'asOfDate': d, 'currencyCode': 'CNY', 'reportedValue': {'raw': x}} for d, x in v]}
    f = parse_figures({'timeseries': {'result': [item('annualTotalRevenue'), item('annualOperatingRevenue', ('2024-12-31', 5), ('2025-12-31', 6)), item('annualNetIncome', ('2024-12-31', 1), ('2025-12-31', 2)), item('trailingNetIncome', ('2026-06-30', 3)),
        item('annualStockholdersEquity', ('2025-12-31', 9)), item('quarterlyStockholdersEquity', ('2026-06-30', 10)), item('quarterlyOrdinarySharesNumber', ('2026-06-30', 100)), item('annualTotalDebt')]}})
    assert f == Figures(as_of=date(2026, 6, 30), currency='CNY', net_income=3, free_cash_flow=None, equity=10, debt=None, revenue=6, revenue_before=5, earnings=2, earnings_before=1, shares=100)
