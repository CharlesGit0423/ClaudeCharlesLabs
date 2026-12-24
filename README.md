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

## Settings (`.env`)

| Variable | Needed for |
|---|---|
| `APP_URL` | Links in emails, request checks and biometrics. Must be the exact address you open. HTTPS is required for push and Face ID, except on localhost. |
| `SMTP_URL` | Real email (reminders, resets, invites), e.g. `smtps://user:pass@smtp.example.com`. Without it, emails print to the server log in development and fail in production. |
| `ANTHROPIC_API_KEY` | Optional. See below. |
| `MARKET_DATA` | `yahoo` (default) or `none` |
| `TRUST_PROXY` | `true` behind a reverse proxy, so rate limits see real addresses |

**With a Claude key**, unknown merchants are classified, unusual PDF layouts are read, and the Copilot understands freer questions. Merchant text, statement text (long numbers masked) and your questions are then sent to Anthropic; the default model, Claude Opus 5.6, requires 30-day data retention. Query results are never sent. Without a key, built-in rules do these jobs.

## Deploy

`docker-compose.yml` runs the app and PostgreSQL on port 3000 (local only). Put an HTTPS reverse proxy in front, and add `DB_PASSWORD`, `APP_URL`, `SMTP_URL` and `TRUST_PROXY=true` to `.env`. Run one app instance; it includes the hourly worker.

**Backups:** schedule `scripts/backup.sh` (AES-256 via gpg, optional upload command; restore steps are in the file). On a new server, create the roles before restoring: `create role fwc_app; create role fwc_copilot;`. Keep the passphrase somewhere other than the server.

## How it works

- `server/migrations/001_schema.sql`: tables, RLS policies, FX lock, audit triggers. Every request runs as a restricted role with the user's identity set, so privacy is enforced by the database.
- **Who sees what:** members see their own records and shared ones. The household admin can also view, but not change, members' private records, and the admin's totals, Copilot answers and exports include them (`002_admin_read_all.sql`). Uploaded statement drafts, Copilot history and learned merchants stay personal.
- `server/src/imports.ts`: statement matching, commit and rollback. `ledger.ts`: money rules. `reminders.ts`, `recurring.ts`: idempotent hourly jobs. `wealth.ts`: loan and ROE formulas. `copilot.ts`: turns a question into a fixed plan, then parameterised SQL under a SELECT-only role.
- `web/src`: React PWA. Offline it only captures new spending; your figures are never stored on the device.

## Test

```bash
createdb -U fwc -h localhost fwc_test   # once
npm run typecheck && npm test
```

The tests wipe their database, so its name must end in `_test`.
