# TradeGuard Stage 2 (holdings) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** a Holdings tab where the owner types in trades and sees units, average cost, profit and loss in SGD, dividends and risk warnings, feeding the net worth already in the app.

**Architecture:** each holding is an existing `assets` row plus a list of events. One pure function replays the events into units, cost and profit; the result is written back to `assets`, so every other page keeps working. Splits, prices and dividend suggestions are applied by the app after each worker run.

**Tech Stack:** as stage 1. No new libraries.

**Spec:** `docs/superpowers/specs/2027-01-02-tradeguard-design.md`, sections Holdings, Splits and odd prices, Risk settings, Currencies, Data.

**Not in this stage:** stops, reviews, time triggers, the news, sale planning. The 25% fall question is asked here; pausing triggers comes with stage 3.

## What Yahoo really returns (checked 2 January 2027)
| Finding | What the plan does |
|---|---|
| `JPYSGD=X` has one day of history; HKD has ten years | Past yen rates come from Frankfurter (Task 1) |
| Past dividends are restated after a split: NVIDIA's March 2024 dividend of US$0.04 is now 0.004 | The dividend suggestion multiplies units by every later split (Task 3) |
| Singapore bonus shares arrive as splits: DBS, 22 April 2024, 1.1 | Same path as a split; the owner can correct the units if the broker rounded (Tasks 2, 4) |
| Prices and splits are stored for 420 days only, but a typed trade can be older | Splits and dividends are loaded in full for a share when it is first held (Task 3) |

## Global Constraints
- No command to buy, sell or hold in any screen text or API reply. Past trades are "Bought" and "Sold".
- Units, cost and profit are worked out in code from the event list, never typed or stored by hand.
- HKD and JPY are for shares and exchange rates only. Accounts, loans and spending stay SGD, MYR, USD.
- A limit that is broken shows a warning and never stops a trade being recorded.
- A change that would make units negative on any date is refused.
- The worker's role still reaches shared market tables only. Units and amounts never leave the app.
- Every route needs sign-in and the accepted disclaimer. Tests never call the internet. Invented data only.

## Review Focus
1. A split arrives overnight: units and price must change together, so net worth never shows a tenfold jump. (Task 3)
2. An old trade is typed in today's units, as some brokers show it, and the split is then applied again. (Tasks 3, 6)
3. The owner records a split by hand and Yahoo reports it days later: it must count once. (Task 3)
4. Someone edits or deletes a TradeGuard holding through Wealth, including an admin on a shared one. (Task 4)
5. No exchange rate for a date, or today: show what is missing, never count the holding as zero without saying so. (Tasks 1, 5)

## Files
| File | Job |
|---|---|
| `server/migrations/012_tradeguard_holdings.sql` | Currencies, `tg_holdings`, `tg_events`, settings columns, access |
| `server/src/tradeguard/ledger.ts` | Pure: events to units, cost and profit |
| `server/src/tradeguard/sync.ts` | After a run: splits, prices, dividend and fall questions |
| `server/src/tradeguard/holdings.ts` | Holdings routes and risk check |
| `server/src/market.ts` | HKD and JPY rates, Frankfurter |
| `worker/tradeguard/{fetch,sync,db}.py` | Full split and dividend history; 10 years of the four indexes |
| `web/src/holdings.tsx` | Holdings tab, holding page, forms |

---

### Task 1: Hong Kong dollars and yen
**Files:** Create the migration. Modify `market.ts`, `ledger.ts` (shared lists), `wealth.ts`, `forecast.ts`, `app.ts`, `main.ts`, `web/src/more.tsx`. Test: `server/test/tradeguard-holdings.test.ts`

**Produces:** `SHARE_CURRENCIES = ['SGD','MYR','USD','HKD','JPY']` and `ShareCurrency` in `server/src/ledger.ts`; `fxToSgd(base, date)` working for all of them

- [x] Failing tests: an `assets` row in HKD or JPY saves; an account, loan, property, policy or transaction in HKD is still refused by the API and by the database; HK$1,000 at 0.17 adds S$170 to net worth, forecast, protection, insurance and retirement totals alike; a missing JPY rate lists JPY in `missingFx`; when Yahoo gives nothing for the date asked, Frankfurter is used; a typed HKD rate of 5.9 (wrong way round) is refused.
- [x] Migration: widen the `currency_code` domain, and in the same file add `check (currency in ('SGD','MYR','USD'))` to every column using it except `assets.currency` and `fx_rate_cache.base`, by looping over `information_schema.columns`.
- [x] Replace the three `array['SGD','MYR','USD']` rate look-ups with the shared list. Usual rates for the sanity check: HKD 0.17, JPY 0.0085. The hourly job refreshes HKD and JPY only when an asset uses them. Rates under Settings show them only then too.
- [x] `npm test` passes, including every existing test. Commit.

### Task 2: The sums
**Files:** Create `server/src/tradeguard/ledger.ts`. Test: `server/test/tradeguard-ledger.test.ts`

**Produces:**
- `type Ev = { id: string; kind: 'opening'|'bought'|'sold'|'dividend'|'split'|'adjustment'; date: string; units?: number; price?: number; fx?: number; fees?: number; ratio?: number; gross?: number; tax?: number }`
- `replay(events: Ev[]): { units; avgPrice; costNative; costSgd; feesSgd; realisedSgd; dividendsSgd; sales: { id; date; profitSgd }[] }`, throws `NegativeUnits(date)`
- `unitsBefore(events, date): number`
- `valueNow(p: Position, close: number, fxNow: number): { valueSgd; unrealisedSgd; priceSgd; currencySgd; feesSgd }`
- `againstIndex(events, closes: Map<string, number>, close: number): { share: number; index: number } | null`

Rules:
- Order within a day: split, opening, bought, sold, adjustment, dividend. Buying and selling on one day is never refused because of typing order.
- `price` and `fx` are as on the day. A split multiplies units and divides the average price; cost in SGD is unchanged.
- Cost includes fees. Selling removes cost in proportion to units. Profit on a sale is units × price × rate − fees − the cost removed.
- An adjustment sets new total units and average price from that date, and is not a profit or a loss.
- Gain splits exactly: price part (value − cost, in the share's currency, at today's rate), currency part (cost × (today's rate − average rate)), fees.
- Index comparison: each purchase puts the same money into the index at that day's close; each sale takes out the same share of it. Price only, and the screen says dividends are left out. `null` if the index lacks a needed day.

- [x] Failing tests, each with figures worked by hand in the test:
  - 100 at US$10, rate 1.30, fee S$5: cost S$1,305. Then 100 at US$14, rate 1.35, fee S$5: cost S$3,200, average price US$12.
  - Selling 50 of those at US$15, rate 1.32, fee S$5: profit 990 − 5 − 800 = S$185; 150 left costing S$2,400.
  - Value at US$13, rate 1.28: S$2,496; unrealised S$96; the three parts add up to it to the cent.
  - A 10-for-1 split before, between and after purchases; a 1.1 bonus issue; a 1-for-10 consolidation.
  - Selling more than owned is refused, with the date; so is a back-dated sale that breaks a later one, and deleting a purchase that a later sale needs.
  - Everything sold then bought again: cost starts afresh and the earlier profit stays.
  - Any order of the input list gives the same answer.
- [x] Implement; pass; commit.

### Task 3: Splits, prices, dividends
**Files:** Create `server/src/tradeguard/sync.ts`. Modify the migration, `worker.ts`, `market.ts`, `worker/tradeguard/*.py`. Tests: `server/test/tradeguard-holdings.test.ts`, `worker/tests/test_sync.py`

**Produces:**
- `tg_holdings(id, household_id, owner_id, asset_id unique, symbol, tag trade|long, wrong_if text, cost_estimated bool, created_at)`. The link to `assets` has no cascade, so the database itself refuses to delete a holding from Wealth. One holding per owner, share and tag.
- `tg_events(id, household_id, owner_id, holding_id, kind, event_date, status applied|pending|undone|dismissed, units, price, fx_rate, fees_sgd, ratio, gross, tax_withheld, tag, source owner|yahoo, note, created_at)`, kinds as in `Ev` plus `tag` and `fall`. One split per holding and date.
- `syncHoldings(symbol?: string): Promise<void>` and `saveHolding(c: Db, holdingId: string): Promise<Position>` (locks the asset row, replays, writes quantity, `unit_cost`, `unit_price`, `price_date`)
- Worker: `--kind share` loads every split and dividend ever for the share; each index keeps 10 years.

Rules:
- `saveHolding` is the only thing that writes units or prices for a TradeGuard holding. Splits up to the latest price date and that price are saved in one transaction. `refreshStockPrices` skips these rows.
- A Yahoo split after the first event is added as applied. If applying it would make units negative, it is saved as `pending` and the owner is asked. An undone split never comes back. One within 7 days of a hand-typed split with the same ratio counts as the same split.
- Dividend suggestion: units owned before the ex-date × every later Yahoo split × Yahoo's amount. Tax starts at 30% US, 15.315% Japan, 0% Singapore and Hong Kong, by market. Not added to totals until confirmed.
- A fall of more than 25% in a day while held, with no split recorded, asks "Was this a split or a real fall?". Either answer ends the question for that date.

- [x] Failing tests: a 10-for-1 split arriving with the new price leaves net worth unchanged, and an hourly price refresh beforehand does not touch the row; the same run twice changes nothing; shares bought after the split date are untouched; undone stays undone; hand-typed then reported counts once; the consolidation case is `pending`; 10 shares held in March 2024 with a stored dividend of 0.004 and a later 10-for-1 split suggests US$0.40; a dividend on the purchase date suggests nothing; a 26% fall asks and a 24% fall does not.
- [x] Failing worker tests: a share run keeps splits older than 420 days; a short index reply keeps the longer saved history; the worker's role is refused on both new tables.
- [x] Access tests: another member sees neither table, even for a shared asset; the admin can view and not change; both tables are audited and in the JSON export.
- [x] Implement; run `syncHoldings` after each worker run, also when the run partly failed. `npm test` and pytest pass. Commit.

### Task 4: Trades and the link with Wealth
**Files:** Create `server/src/tradeguard/holdings.ts`. Modify `routes.ts`, `app.ts`. Test: `server/test/tradeguard-holdings.test.ts`

**Produces**, under `/v1/tradeguard`:
| Route | Job |
|---|---|
| `GET /holdings`, `GET /holdings/:id` | rows and totals; one holding with events, questions, index comparison |
| `GET /holdings/untagged`; `POST /holdings/adopt { asset_id, tag, wrong_if, date?, fx_rate? }` | shares already in Wealth |
| `POST /trades { symbol, tag, side: 'bought'\|'sold', date, units, price, fees_sgd, fx_rate, note?, wrong_if? }` | adds to the matching holding or starts one |
| `POST /trades/preview` (same body) | units today after later splits, limits, warnings; saves nothing |
| `POST /holdings/:id/events` | dividend, split, adjustment |
| `PATCH /events/:id { status }`, `DELETE /events/:id` | confirm, dismiss, undo; remove |
| `PATCH /holdings/:id { tag?, wrong_if? }`, `DELETE /holdings/:id` | change; delete with its asset |
| `GET, PUT /settings` | risk settings |

- [x] Failing tests:
  - A first purchase needs `wrong_if` of 10 characters or more after trimming; 9 is 422. A second one does not.
  - A date in the future, zero units, or an unknown share is 422. A missing rate is filled in for that day; if none exists, 422 asks for one.
  - Buying the same share under the other tag makes a second holding. Changing a tag onto one that exists is 409. A tag change is kept as an event with its date.
  - Adopting keeps units and cost, dates it today, and marks the SGD cost as estimated unless a rate is given. Malaysian shares and funds are never offered. A second adoption is 409.
  - Through `/assets`: changing units, cost, price, symbol, currency or type, and deleting, are 409 with "Change this in TradeGuard"; name and sharing still work. The same for an admin on a shared one.
  - Two trades sent at once both count.
  - Selling everything keeps the holding, at zero, out of net worth.
  - 401, 403 before the disclaimer, and 404 for another member's holding, on every route.
- [x] Implement; pass; commit.

### Task 5: Totals and risk warnings
**Files:** Modify the migration (`tg_settings` columns), `holdings.ts`. Test: `server/test/tradeguard-holdings.test.ts`

**Produces:** settings `risk_pct 1.5`, `trades_per_day 3`, `day_loss_sgd 500`, `spare_cash_sgd null`, `fee_pct 0.3`, `fee_min_sgd 5` (the last two per market, in one `fees jsonb`); `sizeLimit({ capital, riskPct, atr, fx, lot }): number`

- Capital is the value of TradeGuard holdings plus spare cash. Spare cash is for the sums only and is never added to net worth, because it is probably in a bank account already.
- Trade: capital × risk% ÷ (2 × ATR in SGD), rounded down to whole lots. Long-term: its share of capital instead. ATR(14) comes from stored prices.
- Trades a day counts entries dated that day. Loss a day is realised loss dated that day.

- [x] Failing tests: S$100,000, 1.5%, ATR US$5, rate 1.30 gives 115 units, and 100 with lots of 100; no spare cash entered uses holdings alone and says so; less than one lot says "below one lot"; a 4th trade and a S$501 loss each warn and still save; no ATR shows no limit rather than zero; the Holdings total equals the same rows in net worth to the cent, in all four currencies.
- [x] Implement; pass; commit.

### Task 6: Screens
**Files:** Create `web/src/holdings.tsx`. Modify `tradeguard.tsx`, `more.tsx`, `style.css`, `scripts/seed-demo.ts`, `README.md`.

- [x] Holdings becomes the first tab: totals, one row per holding (share, tag, score for its tag, value, gain), questions to answer at the top, "needs a tag" below. Empty, out-of-date price (5 trading days) and missing-rate states.
- [x] Holding page: the stage 1 chart with purchases and sales marked; value, unrealised with its price, currency and fee parts, realised and dividends, all separate; index comparison; "What would prove me wrong?"; the event list with remove and undo.
- [x] Trade form: fees and rate filled in, editable. Before saving it shows the preview. If a split happened after the date typed, it says so with the resulting units. If the typed price is more than 25% away from that day's price but close to the restated one, it asks whether the trade was typed in today's units.
- [x] Wealth: a TradeGuard holding shows "Managed in TradeGuard" with a link in place of Edit.
- [x] Settings dialog for the limits. Demo data: one holding of each tag, invented.
- [x] Extend the forbidden-wording test to the new screens and replies.
- [x] Playwright at 390 and 1280 wide, light and dark, by keyboard: add a trade, split, sale, dividend, delete. No sideways scrolling, no console errors. Commit.

### Finish
- [x] `npm test`, pytest, type check and build pass. Restore a backup onto an empty server and check the new tables still work.
- [x] One real run by hand: one share from each market, with a past date for the yen rate. Record the result here.
- [x] One fresh reviewer on the whole branch; fix what matters, each with a failing test first.

## Additions to the design (calls made here)
| Call | Why |
|---|---|
| One holding per share and tag | A second purchase adds to it; otherwise the trade form could not tell where it goes |
| An adjustment sets new units and average price, with no profit or loss | Covers rights issues, broker rounding and corrections |
| The index comparison leaves dividends out on both sides | The four index figures do too |
| TradeGuard holdings use the worker's daily price, not the hourly one | Keeps units and price in step on a split day |
| Saved stops are left to stage 3 | Nothing uses them yet |

## Results

**Real run (2 Jan 2027), trades dated 1 Mar 2024:** NVDA 10 units became 100 (10-for-1), first dividend US$0.40 less US$0.12 tax. D05.SI 100 became 110 (bonus issue). 0700.HK at 0.171929. 7203.T at 0.0089442, a yen rate Yahoo no longer has. The holdings total and net worth were both S$33,877.96.

**Changed while building:**
- `PATCH /settings` instead of `PUT`, so one limit can change alone.
- Correcting units keeps the fees already paid in the cost.
- Every share is loaded in full once, not only when an old trade is typed.
- No index comparison for holdings with an opening entry or a correction: there are no real purchase dates and prices to compare.
- A first trade in a share that is under Wealth without a tag is refused, because it could count twice.
- Trades older than the 420 days of saved prices cannot have their price checked. The app asks whether they are in today's units when a large split followed.

**Left as it is:** a share with no saved prices at all shows the last typed price, which is not restated by a split typed by hand.
