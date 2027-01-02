"""The "long-term" score: valuation against similar companies, business health and long-term trend. Points are fixed in the design document."""
from dataclasses import dataclass
from datetime import date
import math
import pandas as pd
from .scoring import Score, part, total


@dataclass(frozen=True)
class Figures:
    as_of: date | None = None
    currency: str | None = None
    net_income: float | None = None      # latest 12 months
    free_cash_flow: float | None = None  # latest 12 months
    equity: float | None = None
    debt: float | None = None
    revenue: float | None = None         # latest full year, and the one before
    revenue_before: float | None = None
    earnings: float | None = None
    earnings_before: float | None = None
    shares: float | None = None          # market value over price, so it always fits the price
    counted_on: date | None = None       # a later split still has to be applied


@dataclass(frozen=True)
class Company:
    figures: Figures
    sector: str | None
    industry: str | None
    price: float
    to_price_currency: float | None      # multiply reported money by this
    ind: pd.DataFrame


def is_bank(c): return (c.industry or '').startswith(('Banks', 'Insurance'))


def ratios(c):
    f, out = c.figures, {}
    if f.shares and c.to_price_currency and c.price:
        worth = f.shares * c.price / c.to_price_currency
        # Yahoo's share count is wrong for some companies (Berkshire B, for one). Earning its whole value in a year gives it away.
        if f.net_income is None or abs(f.net_income) <= worth:
            out = {'earnings': f.net_income, 'cash': f.free_cash_flow, 'book': f.equity}
            out = {k: v / worth for k, v in out.items() if v is not None}
    return out


def slope(x, none, full): return max(0.0, min(1.0, (x - none) / (full - none)))


def score_market(companies):
    """Companies of one market, scored against each other."""
    rs = {s: ratios(c) for s, c in companies.items()}

    def rank(symbol, key):
        mine, peers = rs[symbol][key], [s for s in companies if s != symbol and key in rs[s]]
        same = [s for s in peers if companies[s].sector and companies[s].sector == companies[symbol].sector]
        group = same if len(same) >= 5 else peers
        if mine <= 0 or not group: return 0.0
        return sum(1.0 if rs[s][key] < mine else .5 if rs[s][key] == mine else 0.0 for s in group) / len(group)

    return {s: score(c, rs[s], lambda key, s=s: rank(s, key)) for s, c in companies.items()}


def score(c, r, rank):
    f, bank, missing = c.figures, is_bank(c), []
    if len(c.ind) < 200: return Score(missing=[f'{len(c.ind)} of 200 days of prices'])
    pc = lambda x: round(x * 100, 1)
    value, health = [], []
    for key, label, share in (('earnings', 'Earnings yield', 30 if bank else 25), ('cash', 'Free cash flow yield', 0 if bank else 15), ('book', 'Book value to price', 20 if bank else 10)):
        if not share: continue
        value.append((f'{label} against similar companies', pc(r[key]), share, rank(key))) if key in r else missing.append(label)
    if f.net_income is not None and f.equity: roe = f.net_income / f.equity; health.append(('Return on equity', pc(roe), 10, slope(roe, .05, .20) if f.equity > 0 else 0.0))
    else: missing.append('Return on equity')
    if not bank:
        if f.debt is not None and f.equity: health.append(('Debt to equity', pc(f.debt / f.equity), 10, slope(f.debt / f.equity, 2.0, .5) if f.equity > 0 else 0.0))
        else: missing.append('Debt to equity')
    for label, now, before in (('Revenue growing', f.revenue, f.revenue_before), ('Earnings growing', f.earnings, f.earnings_before)):
        if now is None or before is None: missing.append(label)
        else: health.append((label, pc((now - before) / abs(before)) if before else None, 5, 1.0 if now > before and (now > 0) else 0.0))
    others = len(value) + len(health) - ('earnings' in r)
    if 'earnings' not in r or others < (3 if bank else 4): return Score(missing=missing)
    t, before = c.ind.iloc[-1], c.ind['sma200'].iloc[-21] if len(c.ind) >= 220 else math.nan
    trend = [('Close above SMA 200', round(float(t.sma200), 2), 10, 1.0 if t.close > t.sma200 else 0.0)]
    if math.isnan(before): missing.append('SMA 200 of 20 days ago')
    else: trend.append(('SMA 200 higher than 20 days ago', round(float(before), 2), 10, 1.0 if t.sma200 > before else 0.0))
    parts = [part('Valuation', 50, value), part('Business health', 30, health), part('Long-term trend', 20, trend)]
    v = parts[0]['points'] / 50
    label = 'Momentum Only' if v <= .3 or f.net_income <= 0 else 'Margin of Safety' if v >= .7 else 'Fair'
    return Score(score=total(parts), status='ok', valuation_label=label, parts=parts, missing=missing)
