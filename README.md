# Family Wealth Copilot (SG / MY)

A private family spending and net-worth app for a Singapore–Malaysia household: recurring bills, card statement reconciliation, SGD/MYR/USD with locked FX, installments, sinking funds, property hold-or-sell, bill reminders and a read-only Copilot. Installable as a PWA.

## Run it

You need Node 22+ and PostgreSQL 15+. The database user must be able to create roles (the app uses two restricted ones for row-level security).

```bash
sudo -u postgres psql -c "create role fwc login password 'fwc' createrole" -c "create database fwc_dev owner fwc"
npm install
npm run setup        # writes .env with fresh secrets and push keys
npm run seed:demo    # optional, made-up data; empty database only
npm run build && npm start
```

Open http://localhost:3000. The first person to sign up becomes the admin, then sign-up closes. Demo login: `demo@example.com` / `demo-password-123`.

For UI work run `npm run dev` and `npm run dev:web` together, and set `APP_URL=http://localhost:5173`.

## Share it at home

Run the app on one computer that stays on. Family members on the same Wi-Fi open it in their browser, each with their own sign-in, and all use the one database. Nobody else installs anything.

1. Find that computer's network address (for example `192.168.1.20`) and reserve it in your router so it does not change.
2. In `.env`, set `APP_URL=http://192.168.1.20:3000`, then restart the app. Everyone, including you on that computer, must use this exact address; `localhost` can no longer save changes.
3. Allow incoming connections to port 3000 in the computer's firewall, for private networks only. Do not forward the port on your router, and do not open PostgreSQL's port 5432.
4. Sign up first (you become the admin), then use Settings > Invite. Without `SMTP_URL`, the invitation link prints in the app's terminal window; send it to that person. It works once, for 7 days.

Over plain HTTP, traffic on your Wi-Fi is not encrypted, so use this only on a trusted home network, not a guest or shared one. Browser notifications, Face ID/fingerprint, installing as an app and offline capture need HTTPS.

## Use it from your phone

The app is a website, so a phone needs only a browser. The computer running it must be on and awake.

- **At home, on the same Wi-Fi:** follow "Share it at home" and open that address on the phone.
- **Away from home, without hosting:** put the computer and the phone on a private network such as Tailscale. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) (`tailscale serve 3000`) gives the app an `https://` address; set `APP_URL` to it exactly, set `TRUST_PROXY=true`, and restart. HTTPS also turns on notifications, Face ID and installing as an app.
- **Without a computer at home:** host it, see "Deploy". Do not keep real data on a free database that expires.

Do not put PostgreSQL's data folder in OneDrive or another synced folder; syncing a live database can corrupt it. Keep encrypted backups there instead.

## Settings (`.env`)

| Variable | Needed for |
|---|---|
| `APP_URL` | Links in emails, request checks and biometrics. Must be the exact address you open. HTTPS is required for push and Face ID, except on localhost. |
| `SMTP_URL` | Real email (reminders, resets, invites), e.g. `smtps://user:pass@smtp.example.com`. Without it, emails print to the server log in development and fail in production. |
| `ANTHROPIC_API_KEY` | Optional. Run `npm run claude` to check and save it. See below. |
| `MARKET_DATA` | `yahoo` (default) or `none` |
| `TRUST_PROXY` | `true` behind a reverse proxy, so rate limits see real addresses |

**With a Claude key**, unknown merchants are classified, unusual PDF layouts are read, and the Copilot understands freer questions. Merchant text, statement text (long numbers masked) and your questions are then sent to Anthropic; the default model, Claude Opus 5.6, requires 30-day data retention. Look-up results are never sent; the insurance check and Challenge my plan do send a summary of your figures (see below). Without a key, built-in rules do these jobs.

## Deploy

`docker-compose.yml` runs the app and PostgreSQL on port 3000 (local only). Put an HTTPS reverse proxy in front, and add `DB_PASSWORD`, `APP_URL`, `SMTP_URL` and `TRUST_PROXY=true` to `.env`. Run one app instance; it includes the hourly worker.

**Backups:** schedule `scripts/backup.sh` (AES-256 via gpg, optional upload command; restore steps are in the file). On a new server, create the roles before restoring: `create role fwc_app; create role fwc_copilot; create role fwc_worker;`. Keep the passphrase somewhere other than the server.

## How it works

- `server/migrations/001_schema.sql`: tables, RLS policies, FX lock, audit triggers. Every request runs as a restricted role with the user's identity set, so privacy is enforced by the database.
- **Categories:** the admin manages them in Settings. Built-in ones can be renamed or hidden without breaking automatic matching (`categories.builtin_key`); ones in use cannot be deleted.
- **Balance transfers and card payments:** if the original purchases are already recorded, record repayments as a *Transfer or card payment* between accounts, and only the fee or interest as spending. Otherwise the same money is counted twice.
- **Homes being built:** set the loan's interest-only date and the property's key collection date. The balance stays level until keys, and what is still owed to the developer counts as a liability.
- **Who sees what:** members see their own records and shared ones. The household admin can also view, but not change, members' private records, and the admin's totals, Copilot answers and exports include them (`002_admin_read_all.sql`). Uploaded statement drafts, Copilot history and learned merchants stay personal.
- `server/src/imports.ts`: statement matching, commit and rollback. `ledger.ts`: money rules. `reminders.ts`, `recurring.ts`: idempotent hourly jobs. `wealth.ts`: loan and ROE formulas. `copilot.ts`: turns a question into a fixed plan, then parameterised SQL under a SELECT-only role.
- `web/src`: React PWA. Offline it only captures new spending; your figures are never stored on the device.

## Forecast, card bills, loans and insurance

- **Forecast** is month-end cash for this month and the next 12: cash now, plus regular income, minus each bill in the month it is due, minus average everyday spending. It warns below your cash floor. "Can I afford this?" never saves anything.
- **Statement PDFs** are read without AI. Bank PDFs use the running balance to tell money in from money out. Files holding several cards or accounts are split by account number, and every import is checked against the bank's closing balance. A card bill also sets its dates and amount to pay. Scanned PDFs cannot be read.
- **Account balances** are the starting balance plus recorded entries. Importing a PDF statement, or **Settings > Correct a balance**, matches them to the bank.
- **Transfers are not spending.** *Internal Transfer* is money moved between your own accounts. *To Wife*, *To Son* and *To Daughter* are money given to family: shown separately on Home, and still taken off balances and the forecast. Rename them or add more under **Settings > Categories**, with the type "Money to family".
- **Exchange rates** come from the market. If one is not available, the admin can add it under **Settings > Exchange rates**. It is used from that date until a newer rate exists, and saved entries keep the rate they had.
- **Transfers between currencies** take the exchange rate or the amount that arrived. Left blank, the arriving amount is estimated at that day's market rate, and importing the receiving bank's statement replaces it with the real one.
- **Card bills** groups purchases by each card's cut-off date and shows how much to pay and by when. Set the usual days once; any single month can have its own dates. A purchase the bank settled after the cut-off can be moved to the next bill: enter the bank's total and the app looks for the purchases that explain the difference, or import the bank's bill and it lists exactly what was left out. Moving a purchase never changes its date or your monthly spending.
- **Loan checks** judge personal loans on EIR with all fees, never the flat rate. Refinancing shows the payment change and the true saving separately.
- **Insurance** records each policy, who it covers and how the premium is paid. Only the cash part of a premium touches the forecast and emergency buffer; MediSave and employer premiums still show in totals and reminders. Half-yearly and yearly premiums get a sinking fund.
- **The insurance check** looks for gaps and for cover you may be overpaying for, and can test what is left if the job ends. Rules decide the verdict, so the same records give the same answer. With `ANTHROPIC_API_KEY` set, Claude adds its own challenge. It is a starting point, not advice: confirm changes with the insurer or a licensed adviser.
- **Ask > Challenge my plan** argues against a plan using your own figures, and you can answer back. Without a key it can only test an amount against your cash forecast.
- **What the AI is sent:** the insurance check and Challenge my plan send a summary of your figures (totals, forecast, spending by category, loans, bills, goals and policy details, including your notes on cover). Family names, policy names and policy numbers are left out or replaced with codes. A name spelled differently from your records is not caught. Neither feature can change your records.
- **Education goals** are under Plans.
- The old Protection and In an emergency pages were removed. Emergency notes already saved stay in the database and in **Settings > Everything (JSON)**.

## Retirement

Eight short steps (family, children, loans, living, fixed bills, medical, insurance, money) give the earliest age the main earner could stop work, in a cautious, expected and hopeful case, with the working for every year.

- **Filled in for you:** what the app already knows is copied in from your own and shared records. Changing the plan never changes your records. "Use my latest figures" shows the differences before replacing anything.
- **Check these yourself:** what living will cost after you stop, your CPF payout estimate and the age it assumes, and for each policy how long you pay, when cover ends and any payout.
- **Not counted as money to spend:** CPF balances, a policy's cash value unless you say you will cash it in, and critical illness, disability or hospital payouts. Trading only ever shows as a bonus.
- **The answer** is the first age from which stopping then, or later, never leaves a year short. Amounts are in today's money.
- **Who sees it:** a plan is private unless you share it. The household admin can view members' plans but not change them. Sharing shows your pay and savings to everyone in the household.

It is an estimate, not licensed advice. It does not work out tax or CPF rules; enter amounts after tax.

## TradeGuard

Scores US, Singapore, Hong Kong and Japan shares from public prices and company figures. It explains what each score is made of. It does not tell you to trade, and the points are a starting choice that is not proven to predict returns.

It needs Python 3.11 or later on the computer the app runs on (the Docker image already includes it):

```bash
npm run setup:trade
```

Restart the app. The first download starts by itself and takes a few minutes; until then the page says so.

- **Two scores:** *Trade* is for weeks to months (trend, momentum, volume, volatility). *Long-term* is for years (valuation against similar companies, business health, long-term trend). Too little data gives "Not enough data", never a guess.
- **Shares followed:** the S&P 100, Straits Times Index, Hang Seng Index and Nikkei 225, listed in `worker/universe/`. Index members change a few times a year, so those files need updating by hand. Any other share or fund on the four markets can be added to a watchlist by its Yahoo symbol, such as `D05.SI`, `0700.HK`, `7203.T` or `AAPL`.
- **When it updates:** after each market closes on weekdays, and company figures in the evening. If the computer was off, it catches up when the app starts. A failed update keeps the last good prices and is shown on the page.
- **Where data comes from:** Yahoo Finance's public pages, through the `yfinance` library, and exchange rates from Frankfurter with Yahoo as a fallback. Yahoo offers no promise of accuracy or availability, and its terms allow personal use only. Only share symbols are sent, never units, amounts or anything about your family. The worker switches to a database role that reaches only the shared price tables. That guards against mistakes, not against a harmful Python library, because it signs in with the app's own database address.
- **Turn it off:** set `MARKET_DATA=none`. This also stops price and exchange rate updates elsewhere in the app.
- **Holdings:** type in what you bought and sold, or tag a share already under Wealth. Units, average cost, and profit in SGD are worked out from those entries, and the same record feeds your net worth. Once TradeGuard looks after a share, its units and price can only be changed there.
- **Splits and dividends:** a reported split is applied by itself and can be undone. Dividends are suggested with the usual tax taken off, and count only after you confirm them. A fall of more than 25% in a day without a reported split asks you what happened.
- **Limits:** most to lose on one trade, trades a day, and most to lose in a day. Going past one shows a note and never stops you recording the trade. Spare cash entered there is used for the limits only and is not added to net worth.
- **Not here yet:** stops and reviews of your holdings, and news.

## Test

```bash
createdb -U fwc -h localhost fwc_test   # once
npm run typecheck && npm test
```

The Python tests need their own database:

```bash
createdb -U fwc -h localhost fwc_worker_test   # once
worker/.venv/bin/pip install -r worker/requirements-dev.txt   # once
TEST_DATABASE_URL=postgres://fwc:fwc@localhost:5432/fwc_worker_test npm run test:worker
```

The tests wipe their database, so its name must end in `_test`.
