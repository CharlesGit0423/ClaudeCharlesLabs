"""The "trade" score: trend, momentum, volume and volatility. Points are fixed in the design document."""
import math
from .scoring import Score, part, total

WEIGHTS = {'trending': (40, 30, 20, 10), 'sideways': (20, 50, 20, 10)}
DAYS = 200


def regime(adx):
    """ADX 25 or more is trending, 20 or less is sideways. In between, whatever it was before."""
    now = 'sideways'
    for x in adx:
        if x >= 25: now = 'trending'
        elif x <= 20: now = 'sideways'
    return now


def score(ind):
    if len(ind) < DAYS: return Score(missing=[f'{len(ind)} of {DAYS} days of prices'])
    t, r = ind.iloc[-1], regime(ind['adx'])
    if any(math.isnan(t[k]) for k in ('ema21', 'sma50', 'sma200', 'rsi', 'atr', 'macd_hist', 'bb_low')): return Score(missing=['prices that move enough to measure'])
    w, rsi, n = WEIGHTS[r], t.rsi, lambda x: round(float(x), 2)
    yes = lambda b: 1.0 if b else 0.0
    trend = [('Close above EMA 21', n(t.ema21), 25, yes(t.close > t.ema21)), ('Close above SMA 50', n(t.sma50), 25, yes(t.close > t.sma50)),
             ('SMA 50 above SMA 200', n(t.sma200), 25, yes(t.sma50 > t.sma200)), ('SMA 50 higher than 20 days ago', n(ind['sma50'].iloc[-21]), 25, yes(t.sma50 > ind['sma50'].iloc[-21]))]
    if r == 'trending':
        momentum = [('MACD histogram above 0', n(t.macd_hist), 40, yes(t.macd_hist > 0)), ('RSI(14) between 50 and 70', n(rsi), 40, 1.0 if 50 <= rsi <= 70 else .5 if 70 < rsi <= 80 else 0.0),
                    ('RSI(14) higher than 5 days ago', n(ind['rsi'].iloc[-6]), 20, yes(rsi > ind['rsi'].iloc[-6]))]
    else:
        k, d = ind['stoch_k'].to_numpy(), ind['stoch_d'].to_numpy()
        turned = any(k[-i] > d[-i] and k[-i - 1] <= d[-i - 1] and k[-i - 1] < 30 for i in (1, 2, 3))
        width = t.bb_high - t.bb_low
        momentum = [('RSI(14) low', n(rsi), 40, 1.0 if rsi <= 35 else .5 if rsi <= 45 else 0.0), ('Stochastic turned up from under 30 within 3 days', None if math.isnan(k[-1]) else n(k[-1]), 30, yes(turned)),
                    ('Close in the lowest quarter of the Bollinger Bands', n(t.bb_low), 30, yes(width > 0 and (t.close - t.bb_low) / width <= .25))]
    last, move = ind.iloc[-20:], ind['close'].diff().iloc[-20:]
    mean = lambda s: float(s.mean()) if len(s) else 0.0
    up, down, v5, v20 = mean(last['volume'][move > 0]), mean(last['volume'][move < 0]), mean(ind['volume'].iloc[-5:]), mean(last['volume'])
    volume = [('More volume on up days than down days', round(up / down, 2) if down else None, 60, yes(up > down)), ('5-day volume above its 20-day average', round(v5 / v20, 2) if v20 else None, 40, yes(v5 > v20))]
    size = (ind['atr'] / ind['close']).dropna().iloc[-252:]; rank = float((size < size.iloc[-1]).mean())
    calm = [('Daily movement (ATR as % of price) against the past year', round(float(size.iloc[-1]) * 100, 2), 100, 1 - rank)]
    parts = [part(name, most, rows) for name, most, rows in zip(('Trend', 'Momentum', 'Volume', 'Volatility'), w, (trend, momentum, volume, calm))]
    return Score(score=total(parts), status='ok', regime=r, parts=parts)
