"""Indicators on prices adjusted for splits and dividends."""
import numpy as np
import pandas as pd
import pandas_ta_classic as ta


def adjust(bars):
    """Scale open, high and low by the same factor as the close. Mixing adjusted closes with raw highs breaks ATR, ADX and Stochastic."""
    f, out = bars['adj_close'] / bars['close'], bars.copy()
    for k in ('open', 'high', 'low', 'close'): out[k] = bars[k] * f
    return out


def compute(bars):
    b = adjust(bars).astype(float); c, h, l = b['close'], b['high'], b['low']
    out = pd.DataFrame({'close': c, 'volume': b['volume']}, index=b.index)
    col = lambda df, prefix: df[next(k for k in df.columns if k.startswith(prefix))] if df is not None else np.nan
    # TA-Lib is switched off so results do not depend on whether it happens to be installed.
    out['ema21'], out['sma50'], out['sma200'] = ta.ema(c, 21, talib=False), ta.sma(c, 50, talib=False), ta.sma(c, 200, talib=False)
    out['rsi'], out['atr'] = ta.rsi(c, 14, talib=False), ta.atr(h, l, c, 14, talib=False)
    out['macd_hist'] = col(ta.macd(c, talib=False), 'MACDh')
    adx, stoch, bb = ta.adx(h, l, c, 14, talib=False), ta.stoch(h, l, c, 14, 3, 3, talib=False), ta.bbands(c, 20, 2, talib=False)
    out['adx'] = col(adx, 'ADX')
    out['stoch_k'], out['stoch_d'] = col(stoch, 'STOCHk'), col(stoch, 'STOCHd')
    out['bb_low'], out['bb_high'] = col(bb, 'BBL'), col(bb, 'BBU')
    return out
