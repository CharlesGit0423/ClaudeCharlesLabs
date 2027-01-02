# TradeGuard Stage 1 (prices and scores) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a TradeGuard page with daily trade and long-term scores for about 440 US, SG, HK and JP shares, the top 10 setups per market, watchlists, and a share page with a chart and the score's working.

**Architecture:** a one-shot Python worker writes market facts to PostgreSQL. The app's hourly job starts it. The existing Fastify API serves the facts to new React screens.

**Tech Stack:** Python 3.11+, yfinance 1.9.0, pandas-ta-classic 0.9.0, psycopg 3, pytest; the app's Node 22, Fastify, React; lightweight-charts (new).

**Spec:** `docs/superpowers/specs/2027-01-02-tradeguard-design.md`

**Not in this stage:** holdings, stops, reviews, risk limits, news, HKD/JPY in net worth.

## Global Constraints
- No command to buy, sell or hold in any screen text or API reply.
- Scores, indicators and money are worked out in code, never by Claude.
- Too little data gives `score: null` and `status: 'not_enough_data'`, never a partial number.
- Each run reloads the whole 420-day window per share, in one transaction per share.
- The worker's database role reaches market tables and `fx_rate_cache` only.
- Every route, reads included, needs the normal sign-in.
- Tests never call the internet. The repository is public: invented or public market data only.
- Point values and thresholds are exactly those in the spec's "The two rule sets".

## Review Focus
1. Yahoo returns an empty or partial reply for a share: keep the last good prices and record the failure. Never delete history. (Task 2)
2. A market is closed for a holiday: "as of" stays at the last trading day and nothing looks broken. (Tasks 2, 6)
3. A share with a flat price or zero volume: no division by zero; the score is a number or "not enough data", never NaN. (Task 3)
4. Loss-making company, or negative equity: not ranked as cheap. (Task 4)
5. The computer sleeps through a run, or the app restarts during one: it catches up once, without two runs together. (Task 5)

## Files
| File | Job |
|---|---|
| `server/migrations/011_tradeguard_market.sql` | Tables, `fwc_worker` role, access rules |
| `worker/requirements.txt`, `worker/universe/{us,sg,hk,jp}.csv` | Pinned libraries; share lists |
| `worker/tradeguard/db.py` | Connection, upserts, run log |
| `worker/tradeguard/fetch.py` | The only file that talks to Yahoo and Frankfurter |
| `worker/tradeguard/indicators.py`, `trade_score.py`, `long_score.py` | Pure calculations |
| `worker/tradeguard/sync.py`, `__main__.py` | One run, command line |
| `worker/tests/` | pytest, with saved price files |
| `server/src/tradeguard/worker.ts` | When to run, starting Python |
| `server/src/tradeguard/routes.ts` | API |
| `web/src/tradeguard.tsx` | Screens |

---

### Task 0: Check what Yahoo returns (gate)
**Files:** Create `docs/superpowers/specs/2027-01-02-tradeguard-coverage.md`

- [ ] For 10 shares in each market (at least 2 banks each), fetch 420 days of prices and the figures the long-term score needs: trailing EPS, free cash flow, book value, return on equity, debt to equity, revenue and earnings growth.
- [ ] Record per market the share of companies that meet the spec's minimum (earnings yield plus four others, or three for banks and insurers), and any difference between quote currency and reporting currency.
- [ ] **Pass: at least 70% of the sample in each market.** If a market fails, stop and take the long-term rules for it back to the owner. Tasks 1 to 3 can go on meanwhile.
- [ ] Commit.

### Task 1: Tables and access
**Files:** Create the migration. Test: `server/test/tradeguard.test.ts`

**Produces** (all `tg_` tables from the spec that this stage needs):
- `tg_instruments(symbol pk, name, market in US|SG|HK|JP, currency, lot_size > 0, sector, in_universe, active, listed_source)`
- `tg_prices(symbol, trade_date, open, high, low, close, adj_close, volume, pk(symbol, trade_date))`. Index symbols `^GSPC ^STI ^HSI ^N225` go in `tg_benchmarks`, same columns.
- `tg_actions(symbol, action_date, kind split|dividend, value > 0, pk of first three)`
- `tg_fundamentals(symbol pk, as_of, data jsonb)`
- `tg_scores(symbol, trade_date, rule trade|long, score 0..100 null, status ok|not_enough_data, regime, valuation_label, parts jsonb, pk(symbol, trade_date, rule))`
- `tg_runs(id, kind asia|us|figures, started_at, finished_at, ok int, failed jsonb, error)`
- `tg_watchlists(id, household_id, owner_id, name)`, `tg_watchlist_items(watchlist_id, symbol, rule, note)`, `tg_settings(user_id pk, household_id, accepted_at)`
- `parts` is `[{ part, points, max, lines: [{ label, value, points, max }] }]`
- `fx_rate_cache.base` also allows HKD and JPY; every other currency column is unchanged.

- [ ] Write failing tests: a member cannot read another member's watchlist; the admin can read but not change it; role `fwc_worker` gets "permission denied" on `users`, `assets` and `tg_watchlists`, and can write `tg_prices`; an account in HKD is still refused.
- [ ] Run `npx vitest run server/test/tradeguard.test.ts`; expect failure on missing tables.
- [ ] Write the migration, following the policies in `001` and `002`, with `freeze_owner` and audit triggers on personal tables. Add the personal tables to `EXPORT` in `server/src/app.ts`.
- [ ] Run `npm test`; expect all to pass. Commit.

### Task 2: Fetch and store prices
**Files:** Create `worker/` files except the score files. Test: `worker/tests/test_sync.py`

**Produces:**
- `fetch.prices(symbols: list[str], days: int = 420) -> dict[str, PriceData | Exception]`, where `PriceData(bars: DataFrame, actions: list[Action], currency: str)`; batches of 50, a pause between batches, 3 tries with growing waits
- `fetch.fx(base: str, days: int) -> list[tuple[date, float]]`, Frankfurter if Yahoo fails
- `db.replace_prices(conn, symbol, data)`, `sync.run(conn, kind, fetcher) -> RunResult(ok: int, failed: dict[str, str])`
- Command: `python -m tradeguard --kind asia|us|figures [--symbol X]`, exit code 0 unless every share failed

- [ ] Build the four lists: S&P 100, STI, Hang Seng, Nikkei 225, with symbol, name, sector and lot size. Write the source and date in each file's first line. Check every symbol's currency against Yahoo; list any mismatch for the owner.
- [ ] Write failing tests with a fake fetcher: running twice gives the same rows; after a 10-for-1 split the older rows are replaced, so no day-to-day ratio is above 5; an empty reply leaves old rows alone and is listed in `failed`; a reply less than half as long as the stored history is refused the same way; a wrong currency is refused; rows dated in the future or with a zero close are dropped; one failure does not stop the next share.
- [ ] Run `worker/.venv/bin/python -m pytest worker/tests`; expect failure. Implement. Expect a pass. Commit.

### Task 3: Indicators and trade score
**Files:** Create `indicators.py`, `trade_score.py`. Test: `worker/tests/test_trade_score.py`

**Produces:** `indicators.compute(bars) -> DataFrame`; `trade_score.score(ind, previous_regime: str | None) -> Score(score, status, regime, parts)`

- [ ] Write failing tests:
  - Open, high and low are scaled by `adj_close / close`: a day with close 100, high 102 and adjusted close 50 gives an adjusted high of 51.
  - SMA, RSI(14), ATR(14) and ADX(14) match values worked out separately in the test from Wilder's formulas, within 0.01, on a saved 300-day file.
  - ADX 25 is trending, 20 is sideways, 22 keeps the previous type, 22 with none is sideways.
  - Each line in the spec's trade table is tested at its boundary: RSI 50, 70, 80, 35 and 45; the 3-day Stochastic limit.
  - Parts always add up to the score; the maximum is 100 in both market types.
  - 199 days gives `not_enough_data`; 200 gives a score.
  - A flat price, and 20 days of zero volume, never give NaN.
- [ ] Implement with pandas-ta-classic; expect a pass. Commit.

### Task 4: Company figures and long-term score
**Files:** Create `long_score.py`; extend `fetch.py` and `sync.py`. Test: `worker/tests/test_long_score.py`

**Produces:** `fetch.figures(symbol) -> Figures`; `long_score.score_market(figures: dict[str, Figures], ind: dict[str, DataFrame]) -> dict[str, Score]`, with `valuation_label`

- [ ] Write failing tests: 5 peers use the sector and 4 use the whole market; negative earnings or book value get 0 points for that line; return on equity 5% is 0 points, 12.5% is 5 and 20% is 10; debt to equity 200% is 0 and 50% is 10; banks skip debt and the part still totals 30; missing earnings yield is `not_enough_data`; 3 other figures is not enough and 4 is, or 2 and 3 for a bank; labels at 70% and 30% of the valuation points; figures reported in another currency are converted before any ratio.
- [ ] Implement. `figures` refreshes a fifth of the shares on each weekday; scores are recalculated after each price run from saved figures. Expect a pass. Commit.

### Task 5: Run it from the app
**Files:** Create `server/src/tradeguard/worker.ts`, `scripts/setup-trade.ts`. Modify `server/src/main.ts`, `config.ts`, `package.json`, `.env.example`, `Dockerfile`. Test: `server/test/tradeguard.test.ts`

**Produces:** `dueRuns(now: Date, last: Record<Kind, Date | null>): Kind[]` (pure); `runWorker(kind: Kind, symbol?: string): Promise<void>`; `workerState(): 'ready' | 'not_installed' | 'running'`

- [ ] Write failing tests for `dueRuns` in Singapore time: Asia at 18:30 Monday to Friday; US at 06:30 Tuesday to Saturday; nothing at 18:29; off since Friday gives one catch-up, not several; a run already done today is not repeated. A failed run is retried at the next hourly check.
- [ ] Write failing tests for `runWorker` with a stub program: a second call while one is running is refused through a database lock; a run left unfinished for over an hour is marked failed; no Python gives `not_installed` and the other hourly jobs still run.
- [ ] Implement. Start Python with an argument list, never a shell. Pass it only `DATABASE_URL`, `PATH` and proxy settings. Do not hold up the other hourly jobs while it runs.
- [ ] `npm run setup:trade` finds Python 3.11+, creates `worker/.venv` and installs the pinned libraries, on Windows, Mac and Linux. Add Python and the worker to the Docker image; build it. Commit.

### Task 6: API
**Files:** Create `server/src/tradeguard/routes.ts`. Modify `app.ts`. Test: `server/test/tradeguard.test.ts`

**Produces**, under `/v1/tradeguard`:
| Route | Reply |
|---|---|
| `GET /status` | accepted, worker state, and per market: as-of date, last run, failures |
| `POST /accept` | records the disclaimer |
| `GET /markets/:market/top-setups?rule=&limit=10&min_score=` | as-of date, items, `disclaimer_tag: 'INFORMATIVE_ONLY'` |
| `GET /shares/:symbol`, `GET /shares/:symbol/prices` | details with both scores' parts; bars and averages |
| `POST /shares` | look up and add a share outside the lists |
| `GET, POST, PATCH, DELETE /watchlists`, `POST, DELETE /watchlists/:id/items` | lists |
| `POST /refresh` | starts a run; 429 within 10 minutes of the last |

- [ ] Write failing tests: 401 without sign-in on every route; 403 before the disclaimer is accepted, except `/status` and `/accept`; market `XX` is 422; results are sorted by score then symbol; shares under S$1 million a day or with no score are left out; a market whose last date is older than today still returns its latest day; an unknown symbol is 422 and nothing is saved; no reply contains the words buy, sell or hold as a command.
- [ ] Implement in the style of `app.ts`; `npm test` passes. Commit.

### Task 7: Screens
**Files:** Create `web/src/tradeguard.tsx`. Modify `main.tsx`, `ui.tsx` (icon), `style.css`, `package.json`.

- [ ] Menu item and `/tradeguard` page with Setups and Watchlists tabs, the disclaimer gate, and the footer with the exact text of section 1.3 of the original document. Holdings, Reviews and News tabs appear in later stages, not as empty tabs.
- [ ] Setups: market and rule switches; each row shows name, price in its own currency and SGD, score, market type or valuation label. States: first run in progress, Python not installed, no results, out of date.
- [ ] Share page: candlestick chart with EMA 21, SMA 50 and SMA 200; both scores with every line of working; missing figures listed; "not proven to predict returns"; add to a watchlist.
- [ ] Check with Playwright at 390 and 1280 pixels wide, light and dark, by keyboard, with seeded data. No sideways scrolling, no console errors. Commit.

### Task 8: Finish
- [ ] README: what it does, `setup:trade`, where data comes from, limits. Add invented TradeGuard data to `scripts/seed-demo.ts`.
- [ ] One real run per market. Record the time taken and failures. Compare the close, RSI(14) and SMA 200 of 3 shares per market with a public chart site by hand.
- [ ] `npm run typecheck`, `npm test`, pytest, `npm run build` and the Docker build all pass. Commit and push.
