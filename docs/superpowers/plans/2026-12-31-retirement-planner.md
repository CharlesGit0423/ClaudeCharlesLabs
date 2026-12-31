# Retirement planner, Part 1: build plan

**Goal:** a Retirement page that gives the earliest age the main earner can stop, in three cases, with the working for every year.
**Spec:** `docs/superpowers/specs/2026-12-31-retirement-planner-design.md`. Built task by task in one session.
**Approach:** one pure function projects a plan; everything else feeds it or shows it. No new libraries.

## Rules for every task
- CPF balances and policy cash values are never spendable. Trading never affects cautious or expected.
- Results are in today's money, and say they are estimates.
- Figures are filled in from the user's own and shared records only (`asUser`, never `asReader`).
- The repository is public: invented test data only.

## Tasks
1. **Calculation** (`server/src/retirement.ts`, `server/test/retirement.test.ts`)
   `Inputs` (zod, every field has a default), `project(inputs, case, stopAge, opts) -> { years, firstShort }`, `assess(inputs, opts, age?) -> result`.
   Everything with a start and end is an interval of months; a year takes the overlap. Tests: acceptance 1 to 11 of the spec.
2. **Storage and routes** (`010_retirement.sql`, `server/src/retirement-data.ts`, `app.ts`)
   `prefill(c, x)`, `latest(inputs, fresh)`; `/v1/retirement/plans` list, create, change one or more steps, delete, `/result`, `/latest`. Tests: acceptance 12, one plan each, bad input refused.
3. **Page** (`web/src/retirement.tsx`, `charts.tsx`, menu): answer, chart, warnings, years, eight steps, assumptions, latest figures.
4. **README, demo data, browser check at phone and laptop size.**

## Inputs most likely to go wrong, each with a test
- No date of birth: says what is missing, no crash.
- Already past the hoped-for age, or older than 75.
- A ringgit cost with no exchange rate: says how to add one.
- No spouse and no children.
- Reserve larger than today's savings while still working: not a shortfall until work stops.
