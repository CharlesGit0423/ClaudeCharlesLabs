import math
import numpy as np, pandas as pd, pytest
from conftest import bars
from tradeguard import indicators, trade_score


def wilder(xs, n):
    out, a = [], None
    for i, x in enumerate(xs):
        if i + 1 == n: a = sum(xs[:n]) / n
        elif i + 1 > n: a = (a * (n - 1) + x) / n
        out.append(a)
    return out


def test_adjusts_every_price_by_the_same_factor():
    b = bars(); b.iloc[-1] = [99, 102, 98, 100, 50, 1e6]
    assert indicators.adjust(b).iloc[-1]['high'] == 51


def test_indicators_match_wilders_formulas():
    b = bars(400); i = indicators.compute(b).iloc[-1]; c, h, l = (b[k].tolist() for k in ('close', 'high', 'low'))
    d = [y - x for x, y in zip(c, c[1:])]
    up, dn = wilder([max(x, 0) for x in d], 14)[-1], wilder([max(-x, 0) for x in d], 14)[-1]
    tr = [max(h[k] - l[k], abs(h[k] - c[k-1]), abs(l[k] - c[k-1])) for k in range(1, len(c))]
    pu = [max(h[k] - h[k-1], 0) if h[k] - h[k-1] > l[k-1] - l[k] else 0 for k in range(1, len(c))]
    pd_ = [max(l[k-1] - l[k], 0) if l[k-1] - l[k] > h[k] - h[k-1] else 0 for k in range(1, len(c))]
    T, U, D = wilder(tr, 14), wilder(pu, 14), wilder(pd_, 14)
    dx = [100 * abs(u - v) / (u + v) for t, u, v in zip(T, U, D) if t]
    assert i.sma50 == pytest.approx(sum(c[-50:]) / 50); assert i.sma200 == pytest.approx(sum(c[-200:]) / 200)
    assert i.rsi == pytest.approx(100 - 100 / (1 + up / dn), abs=.01)
    assert i.atr == pytest.approx(T[-1], abs=.01)
    assert i.adx == pytest.approx(wilder(dx, 14)[-1], abs=.01)


@pytest.mark.parametrize('adx, want', [([25], 'trending'), ([20], 'sideways'), ([30, 22], 'trending'), ([15, 22], 'sideways'), ([22], 'sideways'), ([math.nan, 22], 'sideways')])
def test_market_type(adx, want): assert trade_score.regime(pd.Series(adx)) == want


def frame(**last):
    """A calm row where every line scores nothing, changed by `last`."""
    base = dict(close=90., ema21=100., sma50=100., sma200=110., macd_hist=-1., rsi=55., stoch_k=50., stoch_d=50., bb_low=50., bb_high=100., atr=1., adx=30., volume=100.)
    f = pd.DataFrame([base] * 260); f['rsi'] = 90.; f['close'] = np.linspace(91, 90, 260); f['volume'] = 100.
    for k, v in last.items(): f.iloc[-1, f.columns.get_loc(k)] = v
    return f
def line(s, part, label): return next(l['points'] for p in s.parts if p['part'] == part for l in p['lines'] if label in l['label'])


@pytest.mark.parametrize('rsi, pts', [(49.9, 0), (50, 12), (70, 12), (70.1, 6), (80, 6), (80.1, 0)])
def test_rsi_when_trending(rsi, pts): assert line(trade_score.score(frame(rsi=rsi)), 'Momentum', 'RSI(14) between') == pytest.approx(pts)
@pytest.mark.parametrize('rsi, pts', [(35, 20), (35.1, 10), (45, 10), (45.1, 0)])
def test_rsi_when_sideways(rsi, pts):
    f = frame(rsi=rsi); f['adx'] = 15.; assert line(trade_score.score(f), 'Momentum', 'RSI(14) low') == pytest.approx(pts)
@pytest.mark.parametrize('ago, pts', [(0, 15), (2, 15), (3, 0)])
def test_stochastic_turn_within_three_days(ago, pts):
    f = frame(); f['adx'] = 15.; n = len(f) - 1 - ago
    f.loc[:n - 1, 'stoch_k'], f.loc[:n - 1, 'stoch_d'] = 20., 25.; f.loc[n:, 'stoch_k'], f.loc[n:, 'stoch_d'] = 30., 26.
    assert line(trade_score.score(f), 'Momentum', 'Stochastic') == pytest.approx(pts)
def test_trend_lines():
    s = trade_score.score(frame(close=120., ema21=119., sma50=115., sma200=110.)); assert next(p for p in s.parts if p['part'] == 'Trend')['points'] == 40


@pytest.mark.parametrize('adx', [30., 15.])
def test_parts_add_up(adx):
    i = indicators.compute(bars()); i['adx'] = adx; s = trade_score.score(i)
    assert sum(p['max'] for p in s.parts) == 100 and abs(sum(p['points'] for p in s.parts) - s.score) <= .5 + 1e-9
    for p in s.parts: assert sum(l['points'] for l in p['lines']) == pytest.approx(p['points'], abs=.06) and sum(l['max'] for l in p['lines']) == pytest.approx(p['max'])


def test_needs_200_days():
    assert trade_score.score(indicators.compute(bars(199))).status == 'not_enough_data'
    assert trade_score.score(indicators.compute(bars(200))).status == 'ok'
@pytest.mark.parametrize('b', [bars(closes=[5.] * 300, spread=0), bars(volume=0)], ids=['flat', 'no volume'])
def test_never_nan(b):
    s = trade_score.score(indicators.compute(b)); assert s.status == 'not_enough_data' and s.score is None or isinstance(s.score, int)
    assert 'nan' not in str(s.parts).lower()
