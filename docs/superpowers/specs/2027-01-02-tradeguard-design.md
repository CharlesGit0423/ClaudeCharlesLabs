# TradeGuard: design

Status: approved 2 January 2027. Based on *TradeGuard SG, BRD & Technical Specification v2.0* (1 January 2027). Where this document differs from that one, this one wins; the differences are listed at the end.

Items marked **(call)** were decided by the designer, not the owner. Change any of them.

## Why
One person invests in US, Singapore, Hong Kong and Japan shares. Some positions are held for weeks to months, others for years. TradeGuard is for staying disciplined: knowing why a share was bought, what would prove that wrong, and being walked through a calm review when it happens. Finding new setups comes second.

**Goals**
- A daily 0–100 score per share, with its full working, using different rules for "trade" and "long-term".
- One correct list of holdings, in SGD, that also feeds the net worth already in the app.
- A review when a trigger is hit. The owner always decides.
- News with its sources shown, and checked before it can trigger anything.

**Not included**
- Placing trades, connecting to a broker, or importing broker files. Trades are typed in.
- Intraday prices, options, short selling, crypto.
- Scoring Bursa (Malaysia) shares. They stay in net worth as they are today.
- Tax returns, and back-testing of the score.
- Use by the public. Offering this to other people needs legal advice first.

**This has failed if** it tells the owner to buy, sell or hold; shows a score it cannot explain or lacks the data for; raises a false review because of a share split; or lets the same holding be counted twice.

## Approaches considered
| Way | Trade-off |
|---|---|
| **Inside Family Wealth, with a small Python worker (chosen by the owner)** | One sign-in, one list of holdings, works on the phone. Drops the original document's Next.js and FastAPI, and would need separating out to become a product |
| Separate app, as the original document describes | Closest to that document and easiest to sell later. Two apps to run and back up, sign-in and phone support built again, holdings linked or entered twice |
| Inside Family Wealth, no Python | Simplest to run. Every indicator written and checked by hand, and no yfinance for company figures |

## What the owner sees
A new **TradeGuard** item in the menu, with five tabs. Every tab carries the disclaimer from section 1.3 of the original document in its footer, and it must be accepted once before first use.

```
TradeGuard     Holdings | Reviews (1) | Setups | Watchlists | News
------------------------------------------------------------------
Prices as of Thu 31 Dec (US), Thu 31 Dec (SG) ...

Holdings  S$84,200     Unrealised +S$6,150     Invested + spare S$100,000
  D05.SI   DBS Group         long-term   score 72   +S$2,310   review by 4 Mar
  NVDA     NVIDIA            trade       score 81   +S$1,940   4.1% above stop
! 0700.HK  Tencent           trade       score 38   -S$620     Exit review open
```

- **Holdings:** one row per holding. Opening one shows a price chart with the stop and moving averages, the score's working, the written reasons, past trades, news and reviews.
- **Reviews:** open ones first, then history.
- **Setups:** the top 10 for a market, switched between "trade" and "long-term".
- **Watchlists:** named lists. Each share can carry a note and a tag.
- **News:** cards for holdings and watchlists, short first, with a deeper view on tap.

Wording: no command to buy, sell or hold anywhere. Past trades are "Bought" and "Sold". News impact is Positive, Neutral or Negative. A test scans the screens' text and the API replies for forbidden wording.

## Holdings
**A TradeGuard holding is an existing `assets` row** of kind `stock`, with extra details attached. Net worth, retirement, insurance and the advisers already read that table, so nothing is counted twice. The same share can be held twice, once as a trade and once as long-term.

- Trades are kept in an event list: opening, bought, sold, dividend, split, adjustment. Units and average cost are always worked out from that list and written back to the `assets` row.
- Once a holding has events, its units and cost can no longer be edited under Wealth; that screen links to TradeGuard instead. It can be deleted only from TradeGuard, after a confirmation.
- Shares already under Wealth appear as "needs a tag". Choosing a tag creates an opening entry from the units and average cost already there. The opening date defaults to today, and the SGD cost is marked as estimated unless an exchange rate is entered. "What would prove me wrong?" is asked here too, and the stop starts from that day's close, because earlier highs may predate the purchase.
- A tag can be changed later. The new rules apply from that day, and the change is kept in the history.
- A wrong trade is deleted and re-entered. Every change is in the audit log. A change that would make units negative on any date is refused.

**The trade form:** share, tag, date, units, price, fees in SGD, exchange rate (filled in for that day, editable), and a note. A first purchase also requires **"What would prove me wrong?"** (at least 10 characters).

**Profit and loss:** average cost method. Cost uses the exchange rate of each purchase; today's value uses today's rate. Unrealised, realised and dividends are shown separately, and the currency part of the gain is shown on its own line. Each holding is also compared with its market's index over the same period (S&P 500, STI, Hang Seng, Nikkei 225). Holdings taken over from Wealth, or corrected by hand, have no real purchase dates, so they get no comparison.

**Dividends:** a dividend reported by Yahoo appears as a suggestion to confirm, with tax withheld filled in at 30% for the US, 15.315% for Japan and 0% for Singapore and Hong Kong **(call)**. All editable.

## Splits and odd prices
- The worker never adds single days to old history. Every run reloads the whole window (420 days) for each share and replaces it in one transaction, so Yahoo's rewritten past prices can never mix with older ones.
- A split reported by Yahoo is applied once per holding and date: units multiply, and average cost and the saved stop divide. Only shares owned before the split date are affected. Applied splits can be undone.
- A one-day fall of more than 25% with no split reported pauses price triggers for that share and asks: "Was this a split or a real fall?" The answer either records the split or resumes the triggers.
- A missing, zero or stale price never triggers anything. After 5 trading days without a new price the holding shows "price is out of date".

## The two rule sets
Each score is shown with every line that made it up. Less than 200 days of prices, or missing company figures as set out below, gives **"Not enough data"** and never a partial number. The point values are first choices, not proven to predict returns; the screen says so.

### Trade
Market type comes from ADX(14): 25 or more is trending, 20 or less is sideways, and in between keeps the previous type (sideways if none) **(call)**.

| Part | Trending | Sideways | How it is worked out, 0–100 **(call)** |
|---|---|---|---|
| Trend | 40 | 20 | 25 each: close above EMA 21; close above SMA 50; SMA 50 above SMA 200; SMA 50 higher than 20 days ago |
| Momentum | 30 | 50 | *Trending:* MACD histogram above 0 (40); RSI 50–70 (40), or 70–80 (20); RSI higher than 5 days ago (20). *Sideways:* RSI 35 or less (40), or 35–45 (20); Stochastic %K crossed above %D within 3 days from under 30 (30); close in the lowest quarter of the Bollinger Bands (30) |
| Volume | 20 | 20 | Average volume on up days above that on down days, over 20 days (60); 5-day average above 20-day average (40) |
| Volatility | 10 | 10 | 100 minus the percentile of today's ATR as a % of price within the last year |

**Price trigger:** the close is below the stop. The stop is the highest close since the first purchase minus 2 × ATR(14). It is saved daily, never moves down, and resets only when the owner chooses "Hold and re-anchor".

### Long-term
| Part | Points | How it is worked out **(call)** |
|---|---|---|
| Valuation | 50 | Percentile against the same sector in the same market (the whole market if there are fewer than 5 peers): earnings yield 25, free cash flow yield 15, book value to price 10. Banks and insurers: earnings yield 30, book value to price 20 |
| Business health | 30 | Return on equity, from 5% to 20% (10); debt to equity, from 200% down to 50% (10); revenue growing (5); earnings growing (5). Banks and insurers skip debt, and the rest scales up to 30 |
| Long-term trend | 20 | Close above SMA 200 (10); SMA 200 higher than 20 days ago (10) |

The earnings yield and at least four of the other company figures must be present (three for banks and insurers). Any that are missing are left out, the rest of that part scales up, and the gap is listed.

**Price trigger:** the close is 30% or more below its one-year high. **Time trigger:** one year since the last review.

**Valuation label:** "Margin of Safety" when valuation scores 70% or more of its points and earnings are positive; "Momentum Only" when 30% or less, or earnings are negative; otherwise "Fair". Shown with "compared with similar companies, not an estimate of true worth".

### Both
- Averages, momentum and ATR-based scores use prices adjusted for splits and dividends, with open, high and low scaled by the same factor as the close. The stop and the one-year high use split-adjusted prices, because those are the prices the owner sees.
- **News trigger:** see News.
- 2 × ATR, 30% and one year can be changed in TradeGuard settings, and overridden for one holding.

## Reviews
One open review at most per holding. New triggers are added to it. Four steps:

1. **What happened:** each trigger with its figures and date.
2. **Context:** the owner's own "what would prove me wrong", the score then and now, and news with its sources. An ex-dividend day is pointed out, because the price falls by itself.
3. **The money:** SGD proceeds and profit for a full exit, 50% and 25%, after estimated fees and at today's rate. Whole units and lots only.
4. **Decision:**
   - *Full exit plan* or *Partial trim (25% or 50%)* saves the plan and opens the trade form already filled in. Nothing is recorded as sold until the owner saves it. Until then the holding shows "planned, not recorded", and the plan can be cancelled. No new review opens while a plan is waiting.
   - *Hold and re-anchor* needs a reason of at least 10 characters and a re-review date within 90 days (one year for long-term) **(call)**. The stop restarts from the current price.

After a hold, the same trigger stays quiet until the re-review date, unless the new stop is broken or, for long-term, the price falls another 10% **(call)**. On that date a new review opens.

Nothing is ever blocked or sold automatically. New reviews join the existing once-a-day message from 08:00, by email or phone notification.

## Risk settings
| Setting | Starts at |
|---|---|
| Most to lose on one trade | 1.5% of capital |
| Trades a day | 3 |
| Most to lose in a day (realised) | S$500 |
| Spare cash for investing | The owner enters it |
| Estimated fees, per market | 0.3%, at least S$5 **(call)** |

**Capital** is the current value of TradeGuard holdings plus spare cash for investing **(call)**. The trade form shows how many units stay within the limit: capital × 1.5% ÷ (2 × ATR in SGD), rounded down to whole lots. Breaking a limit shows a warning and never stops the trade being recorded, because it has already happened at the broker. Long-term holdings show their share of capital instead.

Lots: US 1, Singapore 100, Japan 100. Hong Kong differs by company, so it comes with the share list and can be corrected.

## Shares covered
Setups come from the S&P 100, STI, Hang Seng and Nikkei 225 members, about 440 shares, plus anything on a watchlist or held **(call)**. The lists are files in the repository with the date they were taken; updating one is a small edit. Setups leave out shares trading under S$1 million a day **(call)**. Any other share from the four markets can be added by its Yahoo symbol; it is looked up first, and refused if its name or currency cannot be confirmed.

## News
1. The worker collects headlines from Google News RSS and yfinance for held and watched shares only, for the last 7 days.
2. Each source's tier comes from a fixed list of publishers in the code, never from Claude. Tier 1 is official filings (SEC, SGX, HKEX, TDnet, company announcements on those sites). Tier 2 is established newswires and newspapers. Everything else is Tier 3.
3. Claude groups headlines that make the same claim and writes the short and deep views from the supplied headlines and snippets only. Every point must name the article it came from. Points naming an unknown article are dropped.
4. Code then decides: **✓ Verified** with one Tier 1 source, or two Tier 2 sources from different publishers that are not the same wire story; **Conflicting** when sources disagree; otherwise **⚠ Unverified / single source**.
5. Claude also says whether a card touches the owner's "what would prove me wrong". Only a verified card that does can open a review, and the review quotes both.

Official filings seldom appear in Google News, so most cards will be verified by two Tier 2 sources or stay unverified **(known limit)**.

Without a Claude key, headlines are listed with their sources and tiers, with no cards and no news triggers.

**What leaves the app:** share symbols go to Yahoo, and symbols and company names to Google News. Headlines and the "what would prove me wrong" text go to Anthropic. Units, amounts and names never do. Article text is treated as untrusted: it is never obeyed, and is shown as plain text with http(s) links only.

## How it fits together
```
Hourly job in the existing app (Node)
  |- starts the Python worker once a market has closed
  |     yfinance, FX, RSS -> market tables (no personal data)
  `- then: splits -> stops -> reviews -> news cards -> daily message
                 |
        PostgreSQL (row-level security) -> existing API and sign-in -> React screens
```

- **Python worker** (`worker/`): Python 3.11+, yfinance, pandas-ta-classic, feedparser, psycopg. It runs, writes and exits, so there is no second program to keep open. It reads the list of shares and writes market facts: prices, splits, dividends, company figures, scores and headlines. Its database role can reach only those tables and the exchange rates.
- **Node:** holdings, profit and loss, stops, reviews, risk, Claude calls and API, in the style of the existing code.
- **Times (Singapore):** Asia at 18:30, US at 06:30, Tuesday to Saturday for the US. Company figures refresh weekly, spread over the week. If the computer was off or asleep, the missed run happens at the next hourly check. One run at a time. A "Refresh now" button has a 10-minute limit.
- **Failures:** one share failing does not stop the rest. Each run records what worked and failed, and the page shows each market's "as of" date. Yahoo requests are batched, paced and retried. If Python is not installed, the rest of the app works as today and TradeGuard says what to install.
- **Currencies:** HKD and JPY are added for shares and exchange rates only. Bank accounts, loans and spending stay SGD, MYR and USD. Everything that converts assets to SGD must handle them: net worth, forecast, insurance, retirement and the advisers. Frankfurter is the fallback for exchange rates.
- **Install:** `npm run setup:trade` prepares Python on the computer. The Docker image includes it.
- **API:** the original ten endpoints move under the app's existing `/api/v1/` with a `tradeguard/` prefix, plus ones for share look-up, price history, settings, events, and split answers. All of them, reads included, need the normal sign-in.

### Data
| Table | Holds | Who can read |
|---|---|---|
| `tg_instruments`, `tg_prices`, `tg_actions`, `tg_fundamentals`, `tg_scores`, `tg_headlines`, `tg_runs` | Market facts | Any signed-in member |
| `tg_holdings` | Asset, tag, "what would prove me wrong", saved stop, overrides, next review date | Owner; admin can view |
| `tg_events` | Trades, dividends, splits; one split per holding and date | Owner; admin can view |
| `tg_reviews` | Triggers, decision, reason, re-review date | Owner; admin can view |
| `tg_watchlists`, `tg_watchlist_items`, `tg_settings`, `tg_news_cards` | Personal lists, limits and cards | Owner; admin can view |

"Admin can view" follows the app's existing rule. Sharing a holding with the household shares its value in net worth, never its TradeGuard details. Personal tables are audited and added to the JSON export. The Ask page does not read TradeGuard in this version.

## Order of work
Each stage is usable by itself and is approved before the next.

1. **Prices and scores:** worker, share lists, Setups, Watchlists, share page with chart, disclaimer. **First step: check what Yahoo really returns** for company figures in all four markets. If coverage is poor for a market, the long-term rules come back to the owner before being built.
2. **Holdings:** events, tags, splits, dividends, profit and loss, HKD and JPY, risk settings, link with Wealth.
3. **Reviews:** stops, triggers, four-step review, daily message.
4. **News:** headlines, tiers, cards, news trigger.

## Testing
- Indicators and scores against saved price files with known answers, including a split, a dividend, a gap and too little history.
- Holdings: purchases, part sales, splits before and after a purchase, the same run twice, back-dated and deleted events, and a total that matches net worth to the cent.
- Reviews: each trigger, no duplicates, quiet period, a paused share, a 9-character reason refused.
- News: tier rules, syndicated copies, invented articles dropped, hostile text in a headline.
- Access: no sign-in, another member, and the worker's role trying to read personal tables.
- Tests never call Yahoo, Google or Claude. Live sources are checked once by hand in each stage.

## Differences from the original document
| Original | Here | Reason |
|---|---|---|
| Separate Next.js and FastAPI app | Section of Family Wealth | Owner's choice |
| API key on writes, public reads | Normal sign-in for everything | Holdings were readable by anyone who could reach the app |
| pandas-ta | pandas-ta-classic | pandas-ta is a beta needing Python 3.12 or later |
| `adj_close` only for indicators | Open, high, low and close all adjusted alike | ATR, Stochastic and ADX are wrong if only the close is adjusted |
| Prices added daily | Whole window reloaded | Yahoo rewrites past prices after a split |
| One score | One per tag, with points defined | No formula was given, and holding periods differ |
| Top 10 from an undefined list | Index members plus own lists | The scanner needs a starting list |
| Limits without a capital figure or saved stop | Both added | The limits could not be worked out |
| "What would prove me wrong" on watchlists | On holdings | It is needed when a holding is reviewed |
| Bullish / Bearish | Positive / Negative | Less like a recommendation |
| APScheduler | The app's existing hourly job | One program to run |
