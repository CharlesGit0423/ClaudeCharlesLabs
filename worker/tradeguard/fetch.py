"""The only file that talks to the outside: Yahoo Finance through yfinance, and Frankfurter for exchange rates."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
import time
import pandas as pd
import requests
import yfinance as yf
from yfinance.data import YfData
from .long_score import Figures

Q1 = 'https://query1.finance.yahoo.com'
SUFFIX = {'.SI': ('SG', 'SGD'), '.HK': ('HK', 'HKD'), '.T': ('JP', 'JPY')}


@dataclass(frozen=True)
class Action:
    on: date
    kind: str  # split | dividend
    value: float


@dataclass
class PriceData:
    bars: pd.DataFrame  # indexed by date: open high low close adj_close volume
    actions: list
    currency: str | None


@dataclass(frozen=True)
class Profile:
    symbol: str
    name: str
    market: str
    currency: str
    sector: str | None
    industry: str | None


def retry(fn, tries=3, wait=2):
    for i in range(tries):
        try: return fn()
        except Exception:
            if i == tries - 1: raise
            time.sleep(wait * 2 ** i)


def _each(fn, symbols):
    """A few at a time, so Yahoo is not flooded. A failure is returned, not raised."""
    def one(s):
        try: return retry(lambda: fn(s))
        except Exception as e: return e
    with ThreadPoolExecutor(4) as p: return dict(zip(symbols, p.map(one, symbols)))


def _history(symbol, days):
    t = yf.Ticker(symbol)
    h = t.history(start=(datetime.now(timezone.utc) - timedelta(days=days)).date().isoformat(), auto_adjust=False, actions=True)
    if h is None or h.empty: raise LookupError('Yahoo returned no prices')
    return t, h


def _prices(symbol, days, keep=None):
    t, h = _history(symbol, days)
    h.index = pd.Index([x.date() for x in h.index], name='date')
    bars = h.rename(columns={'Open': 'open', 'High': 'high', 'Low': 'low', 'Close': 'close', 'Adj Close': 'adj_close', 'Volume': 'volume'})[['open', 'high', 'low', 'close', 'adj_close', 'volume']]
    acts = [Action(d, kind, float(v)) for col, kind in (('Dividends', 'dividend'), ('Stock Splits', 'split')) if col in h for d, v in h[col].items() if v > 0]
    first = (datetime.now(timezone.utc) - timedelta(days=keep or days)).date()
    return PriceData(bars[[d >= first for d in bars.index]], acts, (t.history_metadata or {}).get('currency'))


def prices(symbols, days=420, keep=None):
    """Splits and dividends cover `days`. Prices cover the last `keep` of them, or all."""
    return _each(lambda s: _prices(s, days, keep), symbols)


def fx(base, days):
    """(date, SGD for 1 unit), and where it came from."""
    try:
        _, h = _history(f'{base}SGD=X', days)
        out = [(x.date(), float(v)) for x, v in h['Close'].items() if v > 0]
        if out: return out, 'yahoo'
    except Exception: pass
    start = (datetime.now(timezone.utc) - timedelta(days=days)).date()
    r = requests.get(f'https://api.frankfurter.dev/v1/{start}..', params={'base': base, 'symbols': 'SGD'}, timeout=15); r.raise_for_status()
    return [(date.fromisoformat(d), float(v['SGD'])) for d, v in r.json()['rates'].items()], 'frankfurter'


KEYS = ('NetIncome', 'FreeCashFlow', 'StockholdersEquity', 'TotalDebt', 'TotalRevenue', 'OperatingRevenue', 'OrdinarySharesNumber')


def parse_figures(reply):
    """Trailing 12 months where given, otherwise the last full year. Balance sheet items take the newest report."""
    got = {}
    for x in reply['timeseries']['result']:
        k = x['meta']['type'][0]; got[k] = sorted((date.fromisoformat(v['asOfDate']), v['reportedValue']['raw'], v.get('currencyCode')) for v in x.get(k) or [] if v)
    year = lambda k, back=1: (got.get('annual' + k) or [])[-back][1] if len(got.get('annual' + k) or []) >= back else None
    newest = lambda k, *kinds: max((v for kind in kinds for v in (got.get(kind + k) or [])[-1:]), default=None, key=lambda v: v[0])
    val = lambda v: v[1] if v else None
    revenue = 'TotalRevenue' if got.get('annualTotalRevenue') else 'OperatingRevenue'
    shares = newest('OrdinarySharesNumber', 'annual', 'quarterly')
    return Figures(as_of=shares[0] if shares else max((v[-1][0] for v in got.values() if v), default=None), currency=next((v[-1][2] for v in got.values() if v), None),
        net_income=val(newest('NetIncome', 'annual', 'trailing')), free_cash_flow=val(newest('FreeCashFlow', 'annual', 'trailing')), equity=val(newest('StockholdersEquity', 'annual', 'quarterly')), debt=val(newest('TotalDebt', 'annual', 'quarterly')),
        revenue=year(revenue), revenue_before=year(revenue, 2), earnings=year('NetIncome'), earnings_before=year('NetIncome', 2), shares=val(shares))


def _figures(symbol):
    now = int(time.time()); kinds = ','.join(p + k for k in KEYS for p in ('annual', 'quarterly', 'trailing'))
    f = parse_figures(YfData().get_raw_json(f'{Q1}/ws/fundamentals-timeseries/v1/finance/timeseries/{symbol}', params={'symbol': symbol, 'type': kinds, 'period1': now - 4 * 366 * 86400, 'period2': now}))
    if f.as_of is None: raise LookupError('Yahoo has no company figures')
    return f


def share_counts(symbols):
    """Shares that fit the quoted price. The reported count does not: an ADR can be several shares, and splits are sometimes in it and sometimes not."""
    out = {}
    for size in (100, 10, 10):  # a large reply sometimes leaves a few out
        left = [s for s in symbols if s not in out]
        if out and left: time.sleep(2)
        for i in range(0, len(left), size):
            r = retry(lambda: YfData().get_raw_json(f'{Q1}/v7/finance/quote', params={'symbols': ','.join(left[i:i + size])}))
            for q in r['quoteResponse']['result']:
                if q.get('marketCap') and q.get('regularMarketPrice'): out[q['symbol']] = q['marketCap'] / q['regularMarketPrice']
    return out


def figures(symbols):
    counts, today = share_counts(symbols), datetime.now(timezone.utc).date()
    def one(s):
        f = _figures(s)
        if s not in counts: raise LookupError('Yahoo has no market value')
        return replace(f, shares=counts[s], counted_on=today)
    return _each(one, symbols)


def profile(symbol):
    """Who this share is. Refuses anything that is not a share or fund on one of the four markets."""
    t, _ = retry(lambda: _history(symbol, 10)); m = t.history_metadata or {}
    market, usual = next((v for k, v in SUFFIX.items() if symbol.endswith(k)), ('US', 'USD')); currency = m.get('currency')
    name = m.get('longName') or m.get('shortName')
    if m.get('instrumentType') not in ('EQUITY', 'ETF') or currency not in (usual, 'USD') or (market == 'US' and '.' in symbol) or not name: raise LookupError('Not a share on the US, Singapore, Hong Kong or Japan market')
    hit = next((q for q in YfData().get_raw_json(f'{Q1}/v1/finance/search', params={'q': symbol, 'quotesCount': 10, 'newsCount': 0}).get('quotes', []) if q.get('symbol') == symbol), {})
    return Profile(symbol, name, market, currency, hit.get('sector'), hit.get('industry'))
