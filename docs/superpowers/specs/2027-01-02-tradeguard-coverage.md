# TradeGuard: what Yahoo returns

Checked 2 January 2027: 10 large shares in each market, 10 banks and insurers among them. Fetched straight from Yahoo's chart and company-figure addresses, not yet through yfinance.

| Market | Meets the long-term minimum | Price days in 420 | Dividends, splits | Figures reported in |
|---|---|---|---|---|
| US | 10 of 10 | 287 | Yes | USD |
| Singapore | 10 of 10 | 288 | Yes | SGD; USD for 1 |
| Hong Kong | 10 of 10 | 283 | Yes | CNY for 6, USD for 2, HKD for 2 |
| Japan | 10 of 10 | 278 | Yes, 4 splits seen | JPY |

**Result: pass in all four markets.** No missing closes. Google News also answered.

## What this changes
- **Currencies:** most Hong Kong companies report in a different currency from their share price, so figures must be converted before any ratio. Rates are needed for CNY and any other reporting currency.
- **Revenue:** `TotalRevenue` came back empty for the 4 shares checked directly and for all 40 in the sample. `OperatingRevenue` has the figures for those 4, so use it when the first is empty.
- **Debt:** 3 Japanese companies (6861, 7974, 8035) report liabilities but no debt figure. The approved rule applies: that line is left out, listed as missing, and the rest scales up.
- **Age:** the newest figures were 2 to 12 months old. The share page shows their date.

**Limits of this check:** large companies only. Smaller index members may have gaps, which the first full run will show.
