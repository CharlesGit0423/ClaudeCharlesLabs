# Retirement planner: design

Status: waiting for approval. All figures here are made-up examples.

## Why
The household wants to know when the main earner can afford to stop working, and what to change if that is later than hoped. One income supports a spouse and children, with ties to both Singapore and Malaysia.

**Goals**
- Give the earliest age the main earner can stop, as a cautious, expected and hopeful answer.
- Say when must-have costs are safe, separately from the full lifestyle.
- Show the working for every year.
- Use what the app already knows, and let the user correct it.

**Not included**
- Tax, CPF or visa calculations. The user enters after-tax amounts and CPF's own estimates.
- Product or investment recommendations, wills and estate planning.
- A percentage chance of success. It could be added on top of this later.

**This has failed if** it shows one confident age, hides an assumption, or gives an early age by counting money twice or money that cannot be spent yet.

## Approaches considered
| Way | Trade-off |
|---|---|
| Quick calculator | Fast, but cannot handle stages, loans ending or CPF being locked |
| **Year-by-year plan (chosen)** | More to fill in and test, but every answer can be explained |
| Chance of success | Shows market risk best, but is hard to explain and needs the yearly plan first |

## What the user enters
Eight steps. Each saves by itself and can be left and resumed. Filled-in values are copies: changing them does not change the original records. "Use my latest figures" shows the differences before replacing anything.

| Step | Fields | Filled in from |
|---|---|---|
| 1. Family | Age hoped for; age to plan until, for each adult (90 and 95 to start); any spouse income; support for parents and until when | Insurance > Family |
| 2. Children | For each child: monthly cost, age supported until, education cost and years | Education goals, Kid Spending |
| 3. Loans | For each loan: payment, months left, share paid from CPF. A rule: loan-free when stopping, or a largest monthly payment | Wealth > Loans |
| 4. Living | Stages (below), car, trips, hobbies, one-off costs, the home | Spending in the last 12 months |
| 5. Must-pay | Fixed bills, each marked "stops when I stop work" or "carries on" | Recurring bills |
| 6. Medical | Regular treatment, and a reserve never to be spent | Nothing |
| 7. Insurance | For each policy: how long premiums last, when cover ends, and any payout (below) | Insurance |
| 8. Money | Pay after CPF, cash, investments, SRS, EPF, CPF, uneven income, trading | Recurring income, balances, Wealth |

Every cost is marked **must-have** or **nice-to-have**.

### Living stages
A stage has a length in years, counted from the day work stops, and a share of time in each country. The last stage runs for life. Lengths are used instead of ages because the app is looking for the stopping age.

```
Stage 1   first 5 years    Singapore 100%
Stage 2   next 10 years    Malaysia 70%, Singapore 30%
Stage 3   rest of life     Malaysia 100%
```

The user gives a monthly cost for living full-time in each country, in that country's currency. A stage uses its share of each. Costs of keeping a home are entered separately and are paid in full while the home is kept, wherever the family is. Travel between the two is its own line.

### Lifestyle
- **Car:** monthly cost, replacement cost, how often it is replaced, and the age to give it up.
- **Trips:** cost of one trip and how many a year.
- **Slowing down:** nice-to-have spending drops to 70% from age 75. Both numbers can be changed.
- **Home:** keep it, or downsize in a chosen year and enter the cash released. Rent goes under uneven income.

### Insurance
Policies come from the Insurance page. The plan adds what matters later in life, for each one:

- **Premiums:** paid for life, until an age, or stopping with the job. The amount, currency and MediSave share are filled in. Hospital premiums rise with medical costs. Other premiums stay level unless the user says they rise.
- **Cover ends:** never, at an age, or when the job ends.
- **Replacement cover:** a new premium from the day the job ends, for employer cover the user wants to replace.
- **Payout,** one of:
  - *none*
  - *lump sum* at an age, such as an endowment that matures
  - *regular income* from one age to another, or for life
  - *cash in* the policy at an age. Premiums and cover then stop
  - *on death*

| | Cautious | Expected | Hopeful |
|---|---|---|---|
| Lump sum, income or cash-in value | guaranteed only | lower projected figure | higher projected figure |

The insurer's statement or benefit illustration gives these figures. If only the guaranteed amount is entered, it is used in all three cases. Guaranteed starts blank: a surrender value from the Insurance page is not assumed to be guaranteed later.

**Rules against counting too much**
- A policy's cash value is never spendable money unless the user chooses to cash it in.
- Cashing in and a later payout from the same policy cannot both be used.
- Critical illness, hospital and disability payouts are never counted as income. They only arrive with a cost.
- A death payout is counted only if cover is still running at the main earner's planned age. It goes to the spouse in that year and cannot make an earlier year pass. The yearly table shows it separately.

### CPF, SRS and EPF
- **CPF:** the user enters the monthly payout estimated by CPF, and the working age that estimate assumes. Two estimates are better, because stopping earlier lowers the payout. The app draws a straight line between them and uses the nearer one outside them. With one estimate, an earlier stopping age is marked as uncertain.
- CPF balances are shown but never added to spendable money, because the payout already comes from them. A lump sum from 55 can be entered. The screen warns that CPF's estimate must already allow for it.
- **MediSave:** pays its share of premiums until it runs out. After that, cash pays.
- **SRS and EPF:** balance, yearly additions until work stops, the age it opens, and the after-tax amount taken each year.

### Uneven income
Each source has a poor, typical and good year, and a start and end age.

| | Cautious | Expected | Hopeful |
|---|---|---|---|
| Dividends | poor | typical | good |
| Rent and other | poor | typical | good |
| Part-time work | none | typical | typical |
| Trading | none | none | typical |

- **Dividends are part of the investment return.** They are turned into a percentage of today's investments, and only the rest of the return is growth. S$300,000 earning 5% with S$12,000 of dividends has S$3,000 of growth. As investments are sold, dividends shrink.
- **Trading is only a bonus.** It has its own ring-fenced amount, which must not also be entered as investments. That amount never pays for anything in the cautious or expected answers. A separate line shows the expected answer with trading added.

## How it is worked out
One function takes the inputs, a case and a stopping age, and returns a row per year. It does not touch the database and gives the same answer each time.

For each year, from today until both adults reach their planned ages:
1. Add pay (until work stops), spouse income, uneven income, CPF payouts, insurance payouts, and SRS and EPF withdrawals.
2. Subtract must-have costs, nice-to-have costs, loans, children, education, medical, insurance premiums and one-offs, each raised by its own price rise.
3. Keep anything left over as cash. The user can choose a share to invest.
4. Cover any gap from cash, then investments.
5. If that would go below the medical reserve, the year is **short** by the difference.
6. Grow what remains.

The first year counts only the months left. Results are shown in today's money. Ringgit costs use the app's current rate, moved each year by the assumption below.

After the main earner's planned age, their pay and CPF payout stop and living costs drop to 70%, which can be changed.

**Earliest age:** the app tries every age from now to 75. An age passes if no year is short and the loan rule is met. The answer is the first age from which every later age also passes. It is worked out twice in each case: with all costs, and with must-have costs only.

**If the money runs short before work even stops,** that is the headline, with the year. If no age passes, it says "Not by 75 on this path" and how much is missing.

### Starting assumptions
These are cautious starting points chosen for this design, not forecasts. All can be seen and changed on one screen.

| Each year | Cautious | Expected | Hopeful |
|---|---|---|---|
| General prices | 3.5% | 2.5% | 2% |
| Medical costs and hospital premiums | 8% | 6% | 4% |
| Education costs | 4% | 3% | 3% |
| Pay | 1% | 2% | 3% |
| Investments, including dividends | 3% | 5% | 6.5% |
| Cash | 0.5% | 1.5% | 2% |
| MediSave | 2.5% | 4% | 4% |
| Ringgit against SGD | +1% | 0% | 0% |

A stronger ringgit is the cautious case because it makes life in Malaysia cost more SGD.

## What the user sees
A new **Retirement** page.

```
You could stop at about 64
Cautious 68   |  Expected 64  |  Hopeful 61
Must-have costs only: 62          With trading: 62

[ chart: money left each year, one line per case ]

Watch out for
- Medical cover from your job ends when you stop
- Your Singapore cover may pay little in Malaysia from stage 2
- Premiums take 22% of spending from age 75

Year by year                      (open a year for details)
2041   age 60   in S$38,000   out S$61,000   left S$412,000
```

Warnings appear for: cover that ends with the job; cover at each move to another country; children still supported after stopping or moving; loans that outlast work; life cover that ends while loans or children still depend on it; premiums that carry on after work and take more than 15% of that year's spending; a CPF estimate that assumes a later age; figures more than 90 days old; and missing pay, dates of birth or spending.

Every result says it is an estimate, not licensed advice.

## Privacy
- A plan is private to its owner unless shared with the household. The admin can view members' plans but not change them, as with other records.
- Figures are filled in only from the user's own and shared records. The admin does **not** get members' private figures filled in, because sharing the plan would then reveal them.
- Before sharing, the screen says that pay and balances in the plan become visible.

## Parts
| Part | Contents |
|---|---|
| **1** | The eight steps, stages, all three cases, trading line, assumptions, warnings, chart and yearly table. One plan each |
| **2** | "What gets me to 60?", several plans side by side, stress tests (half the trading money lost, job lost at 55), and Claude challenging the plan |

Each part is delivered and merged separately.

**Building it:** a migration adds `retirement_plans` (owner, visibility, name, checked inputs as JSON) with the usual privacy rules and change history. The calculation goes in `server/src/retirement.ts`, the page in `web/src/retirement.tsx`, and routes under `/v1/retirement`. Plans are included in the JSON export.

## How we will know it works
1. S$300,000 invested at 5% with S$12,000 of dividends ends the year at S$303,000, with S$12,000 paid out.
2. CPF balances never raise spendable money, and payouts never start before the age entered.
3. Changing the trading figures never changes the cautious or expected ages.
4. A home kept in both countries is paid for in both, whatever the time split.
5. A stage change, a loan ending and a child becoming independent each change costs in the right year.
6. The expected age is never earlier than the hopeful one, or later than the cautious one, with the starting assumptions.
7. Must-have costs only is never later than the full lifestyle.
8. A household already short of money sees that first, not a retirement age.
9. A small plan worked out by hand matches the app to the dollar.
10. A premium paid until 65 stops at 65, one for life never stops, and a payout arrives once, in the right year, at the right figure for each case.
11. Changing a critical illness or hospital payout changes nothing. A cash value changes nothing until the user chooses to cash in.
12. Members cannot see others' private plans, and an admin's plan contains no member's private figures.

## Left to the builder
Wording, field order within a step, chart details, and how steps are laid out on a phone.
