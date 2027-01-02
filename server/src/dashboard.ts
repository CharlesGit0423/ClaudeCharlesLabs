import type { Ctx, Db } from './db.ts';
import { monthlyContribution } from './recurring.ts';
import { addDays, addMonths, daysInMonth, monthsBetween, monthStart, round2 } from './util.ts';
import { loanAdvice, netWorth, settings } from './wealth.ts';

const clamp = (n: number) => Math.max(0, Math.min(1, n));
export function healthScore(m: { savingsRate: number | null; fixedRatio: number | null; sinking: number | null; pace: number | null; runwayMonths: number | null }) {
  // [value 0..1, weight]. Measures without data are left out rather than guessed.
  const parts: [string, number | null, number][] = [
    ['Savings rate', m.savingsRate === null ? null : clamp(m.savingsRate / 0.25), 30],
    ['Fixed costs', m.fixedRatio === null ? null : clamp((0.8 - m.fixedRatio) / 0.4), 20],
    ['Sinking funds', m.sinking === null ? null : clamp(m.sinking), 15],
    ['Spending pace', m.pace === null ? null : clamp((1.5 - m.pace) / 0.5), 15],
    ['Cash runway', m.runwayMonths === null ? null : clamp(m.runwayMonths / 6), 20],
  ];
  const have = parts.filter((p) => p[1] !== null), w = have.reduce((a, p) => a + p[2], 0);
  const score = w ? Math.round(have.reduce((a, p) => a + p[1]! * p[2], 0) / w * 100) : 50;
  return { score, status: score >= 70 ? 'green' as const : score >= 45 ? 'amber' as const : 'red' as const, parts: parts.map(([name, v]) => ({ name, score: v === null ? null : Math.round(v * 100) })) };
}
/** Share of what should have been set aside by now. */
export function fundReadiness(f: any, today: string) {
  const start = addMonths(f.due_date, -f.cadence_months), elapsed = Math.max(0, Math.min(f.cadence_months, monthsBetween(start, today)));
  const expected = round2(f.target_amount * elapsed / f.cadence_months);
  return { expected, monthly: monthlyContribution(f, today), readiness: expected > 0 ? round2(Math.min(1, f.saved_amount / expected)) : 1 };
}

export async function dashboard(c: Db, x: Ctx, month = monthStart(x.today)) {
  const cur = monthStart(month), isNow = cur === monthStart(x.today), end = isNow ? x.today : addDays(addMonths(cur, 1), -1);
  const from = addMonths(cur, -5), p3 = [1, 2, 3].map((k) => addMonths(cur, -k));
  const rows = (await c.query(`select month, type, category_group g, category cat, is_fixed, is_irregular irr, (sinking_fund_id is not null) as sunk, sum(amount_sgd) s from v_ledger where txn_date >= $1 and txn_date <= $2 group by 1,2,3,4,5,6,7`, [from, end])).rows;
  const pick = (m: string, f: (r: any) => boolean) => round2(rows.filter((r) => r.month === m && f(r)).reduce((a, r) => a + r.s, 0));
  const exp = (r: any) => r.type === 'expense', inc = (r: any) => r.type === 'income';
  const trend = [5, 4, 3, 2, 1, 0].map((k) => { const m = addMonths(cur, -k); return { month: m, income: pick(m, inc), outflow: pick(m, exp) }; });
  const income = pick(cur, inc), baselineIncome = pick(cur, (r) => inc(r) && !r.irr), outflow = pick(cur, exp);

  const funds = (await c.query('select f.*, k.name as category from sinking_funds f left join categories k on k.id = f.category_id order by due_date')).rows.map((f) => ({ ...f, ...fundReadiness(f, x.today) }));
  const nw = await netWorth(c, x.today);
  const rate = (cur: string) => nw.fx[cur] ?? 0;
  const contrib = round2(funds.reduce((a, f) => a + f.monthly * rate(f.currency), 0));
  const smoothed = round2(pick(cur, (r) => exp(r) && !r.sunk) + contrib);
  const fixed = pick(cur, (r) => exp(r) && r.is_fixed && !r.sunk), variable = pick(cur, (r) => exp(r) && !r.is_fixed && !r.sunk);

  // A first month that started late would pull every average down, so it is used only when there is no fuller one.
  const first = (await c.query('select min(txn_date) d from v_ledger')).rows[0].d as string | null, seen = p3.filter((m) => rows.some((r) => r.month === m)), whole = seen.filter((m) => first! <= addDays(m, 6)), active = whole.length ? whole : seen, avg = (f: (r: any) => boolean) => active.length ? round2(active.reduce((a, m) => a + pick(m, f), 0) / active.length) : null;
  const dayShare = isNow ? Number(x.today.slice(8)) / daysInMonth(cur) : 1;
  const avgVar = avg((r) => exp(r) && !r.is_fixed && !r.sunk), pace = avgVar ? round2(variable / (avgVar * dayShare)) : null;
  // Early in the month pay may not have arrived yet, so fall back to the usual monthly income.
  const avgInc = avg((r) => inc(r) && !r.irr), baseInc = Math.max(baselineIncome, isNow ? avgInc ?? 0 : 0);
  const savingsRate = baseInc > 0 ? round2((baseInc - (isNow ? Math.max(smoothed, (avg((r) => exp(r) && !r.sunk) ?? 0) + contrib) : smoothed)) / baseInc) : null;
  const avgFixed = avg((r) => exp(r) && r.is_fixed && !r.sunk), fixedRatio = baseInc > 0 ? round2(Math.max(fixed, isNow ? avgFixed ?? 0 : 0) / baseInc) : null;
  const targetSum = funds.reduce((a, f) => a + f.expected * rate(f.currency), 0);
  const sinking = funds.length ? (targetSum > 0 ? round2(Math.min(1, funds.reduce((a, f) => a + Math.min(f.saved_amount, f.expected) * rate(f.currency), 0) / targetSum)) : 1) : null;
  const liquid = nw.items.filter((i) => i.group === 'Cash & deposits').reduce((a, i) => a + i.sgd, 0), usual = avg(exp) ?? outflow;
  const runwayMonths = usual > 0 ? round2(liquid / usual) : null;

  const cats = [...new Set(rows.filter(exp).map((r) => `${r.g}|${r.cat}`))].map((k) => {
    const [g, cat] = k.split('|'), f = (r: any) => exp(r) && r.g === g && r.cat === cat;
    // One-offs are left out of "usual", and shown separately.
    const now = pick(cur, f), usual = (r: any) => f(r) && !r.irr, a = avg(usual);
    return { group: g, category: cat, now, average: a, change: a === null ? null : round2(now - a), past: active.map((m) => ({ month: m, amount: pick(m, usual) })), oneOffs: round2(active.reduce((t, m) => t + pick(m, (r) => f(r) && r.irr), 0)) };
  }).filter((k) => k.now || k.average || k.oneOffs).sort((a, b) => Math.max(b.now, b.average ?? 0) - Math.max(a.now, a.average ?? 0));

  const fam = (r: any) => r.type === 'family', family = { total: pick(cur, fam), items: [...new Set<string>(rows.filter(fam).map((r) => r.cat))].map((cat) => ({ name: cat, now: pick(cur, (r) => fam(r) && r.cat === cat) })).filter((f) => f.now).sort((a, b) => b.now - a.now) };

  // Only drafts this person can confirm; the admin can see members' private ones but not change them.
  const pending = (await c.query(`select count(*)::int n from transactions where status = 'pending_review' and (owner_id = app_user() or visibility = 'shared_household')`)).rows[0].n;
  const set = await settings(c);
  const loans = (await c.query('select * from loans')).rows.map((l) => ({ name: l.name, currency: l.currency, ...loanAdvice(l, x.today, { SORA_3M: set.sora3mPct, OPR: set.oprPct }) }));
  const health = healthScore({ savingsRate, fixedRatio, sinking, pace, runwayMonths });

  // Three most useful actions, largest effect first.
  const acts: { weight: number; title: string; detail: string; link: string }[] = [], $ = (n: number) => `S$${Math.round(n).toLocaleString('en-SG')}`;
  if (pending) acts.push({ weight: 60 + pending, title: `Confirm ${pending} draft bill${pending > 1 ? 's' : ''}`, detail: `Drafts are not counted in your totals until you confirm them.`, link: '/transactions?status=pending_review' });
  for (const l of loans) if (l.reviewNow && l.balance > 0) acts.push({ weight: 90, title: `Review ${l.name}`, detail: l.daysToLockEnd! > 0 ? `Lock-in ends in ${l.daysToLockEnd} days.` + (l.refi?.breakEvenMonths ? ` Your offer breaks even in ${l.refi.breakEvenMonths} months.` : ' Get repricing offers now.') : 'Lock-in has ended, so you can reprice without clawback.', link: '/wealth' });
  for (const l of loans) if (l.needsUpdate) acts.push({ weight: 85, title: `Update ${l.name}`, detail: 'Key collection has passed. Enter the full outstanding amount and the new monthly instalment.', link: '/wealth' });
  // Category drift and the emergency buffer are covered by alerts.ts.
  for (const f of funds) if (f.readiness < 0.8) acts.push({ weight: 55 + (1 - f.readiness) * 25, title: `Top up ${f.name}`, detail: `${{ SGD: 'S$', MYR: 'RM', USD: 'US$' }[f.currency as string] ?? `${f.currency} `}${Math.round(f.expected - f.saved_amount).toLocaleString('en-SG')} behind. Due ${new Date(`${f.due_date}T00:00:00Z`).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}.`, link: '/plans' });
  if (pace !== null && pace > 1.15) acts.push({ weight: 65, title: 'Slow day-to-day spending', detail: `You are spending ${Math.round((pace - 1) * 100)}% faster than usual.`, link: '/transactions' });
  if (savingsRate !== null && savingsRate < 0.1) acts.push({ weight: 70, title: 'Raise your savings rate', detail: `It is ${Math.round(savingsRate * 100)}%. Reaching 10% needs ${$(baseInc * (0.1 - savingsRate))} more a month.`, link: '/' });
  if (income - baselineIncome > 0) acts.push({ weight: 40, title: 'Give your bonus a job', detail: `${$(income - baselineIncome)} of one-off income arrived. It is left out of your baseline.`, link: '/plans' });
  if (!funds.length) acts.push({ weight: 30, title: 'Set up a sinking fund', detail: 'Spread yearly bills such as car insurance over 12 months.', link: '/plans' });
  acts.push({ weight: 5, title: 'Import this month’s card statement', detail: 'It confirms your entries and catches anything missing.', link: '/import' });

  return { month: cur, isNow, income, baselineIncome, family, outflow, smoothedOutflow: smoothed, net: round2(income - outflow), savingsRate, fixedRatio, sinkingReadiness: sinking, pace, runwayMonths, health, trend, averageMonths: [...active].reverse(), categories: cats, funds, netWorth: nw, pending, actions: acts.sort((a, b) => b.weight - a.weight).slice(0, 3).map(({ weight, ...a }) => a) };
}
export async function saveSnapshot(c: Db, x: Ctx, d: Awaited<ReturnType<typeof dashboard>>) {
  if (d.isNow) await c.query(`insert into monthly_health_snapshots (user_id, month, score, status, net_worth_sgd, metrics) values ($1,$2,$3,$4,$5,$6)
    on conflict (user_id, month) do update set score = excluded.score, status = excluded.status, net_worth_sgd = excluded.net_worth_sgd, metrics = excluded.metrics`,
    [x.userId, d.month, d.health.score, d.health.status, d.netWorth.net, { income: d.income, outflow: d.outflow, savingsRate: d.savingsRate, fixedRatio: d.fixedRatio, pace: d.pace, assets: d.netWorth.assets, liabilities: d.netWorth.liabilities }]);
}
