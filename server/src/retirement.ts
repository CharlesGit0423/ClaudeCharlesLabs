import { z } from 'zod';
import { AppError, round2 } from './util.ts';

// ── What the user enters. Every field has a default, so a half-filled plan still works. ──
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !isNaN(Date.parse(s)), 'Use a valid date'), Cur = z.enum(['SGD', 'MYR', 'USD']).default('SGD');
const M = z.number().min(0).max(1e9).default(0), Signed = z.number().min(-1e9).max(1e9).default(0), Pct = z.number().min(0).max(100), Age = z.number().int().min(0).max(110), Id = z.string().min(1).max(60), Name = z.string().trim().min(1).max(120), Yes = z.boolean();
const list = <T extends z.ZodType>(t: T) => z.array(t).max(60).default([]);
const Rates = z.object({ prices: Pct, medical: Pct, education: Pct, pay: Pct, invest: z.number().min(-10).max(20), cash: Pct, medisave: Pct, myr: z.number().min(-10).max(10) });
export const RATES = {
  cautious: { prices: 3.5, medical: 8, education: 4, pay: 1, invest: 3, cash: 0.5, medisave: 2.5, myr: 1 },
  expected: { prices: 2.5, medical: 6, education: 3, pay: 2, invest: 5, cash: 1.5, medisave: 4, myr: 0 },
  hopeful: { prices: 2, medical: 4, education: 3, pay: 3, invest: 6.5, cash: 2, medisave: 4, myr: 0 },
};
export type Case = keyof typeof RATES;
export const CASES = ['cautious', 'expected', 'hopeful'] as const;
const pot = (from: number) => z.object({ balance: M, yearly: M, from: Age.default(from), take: M }).prefault({});

export const Steps = {
  family: z.object({ born: DateStr.nullable().default(null), hope: Age.min(30).max(75).nullable().default(null), until: Age.min(60).default(90), spouse: Yes.default(false), spouseBorn: DateStr.nullable().default(null), spouseUntil: Age.min(60).default(95), survivorPct: Pct.default(70), spousePay: M, spousePayUntil: Age.default(60), parents: M, parentsYears: Age.default(10) }).prefault({}),
  children: list(z.object({ id: Id, name: Name, born: DateStr.nullable().default(null), monthly: M, until: Age.max(40).default(23), eduCost: M, eduFrom: Age.max(40).default(19), eduYears: z.number().int().min(1).max(10).default(4) })),
  loans: z.object({ items: list(z.object({ id: Id, name: Name, currency: Cur, monthly: M, monthsLeft: z.number().int().min(0).max(600).default(0), cpfPct: Pct.default(0) })), rule: z.enum(['any', 'free', 'max']).default('any'), max: M }).prefault({}),
  living: z.object({
    nowMust: M, nowNice: M, sgMust: M, sgNice: M, myMust: M, myNice: M, homeSg: M, homeMy: M, travelBetween: M,
    stages: z.array(z.object({ years: z.number().int().min(1).max(60).nullable(), myPct: Pct })).min(1).max(8).default([{ years: null, myPct: 0 }]),
    carMonthly: M, carReplace: M, carEvery: z.number().int().min(1).max(30).default(10), carUntil: Age.default(75), tripCost: M, tripsAYear: z.number().min(0).max(52).default(0), slowFrom: Age.default(75), slowPct: Pct.default(70),
    downsizeAge: Age.nullable().default(null), downsizeCash: M, oneOffs: list(z.object({ id: Id, name: Name, age: Age, amount: M, currency: Cur, must: Yes.default(true) })),
  }).prefault({}),
  bills: list(z.object({ id: Id, name: Name, currency: Cur, monthly: M, must: Yes.default(true), stops: Yes.default(false) })),
  medical: z.object({ monthly: M, reserve: M, newCover: M }).prefault({}),
  policies: list(z.object({
    id: Id, name: Name, currency: Cur, yearly: M, medisavePct: Pct.default(0), rises: z.enum(['level', 'prices', 'medical']).default('level'), pay: z.enum(['life', 'age', 'job']).default('life'), payUntil: Age.default(65),
    kind: z.enum(['hospital', 'life', 'other']).default('other'), country: z.enum(['SG', 'MY']).default('SG'), ends: z.enum(['never', 'age', 'job']).default('never'), endsAt: Age.default(65),
    payout: z.enum(['none', 'lump', 'income', 'cash', 'death']).default('none'), payoutAge: Age.default(65), payoutUntil: Age.nullable().default(null), low: M, mid: M.nullable().default(null), high: M.nullable().default(null),
  })),
  money: z.object({
    pay: M, cash: M, investments: M, investPct: Pct.default(0), srs: pot(63), epf: pot(55), cpfBalance: M, medisave: M, medisaveYearly: M, cpfFrom: Age.default(65), cpfPayouts: z.array(z.object({ stopAge: Age, monthly: M })).max(2).default([]), cpfLumpAge: Age.default(55), cpfLump: M, spouseCpf: M,
    sources: list(z.object({ id: Id, name: Name, kind: z.enum(['dividend', 'rent', 'part_time', 'other']), currency: Cur, low: Signed, mid: Signed, high: Signed, from: Age.nullable().default(null), until: Age.nullable().default(null) })),
    trading: z.object({ amount: M, low: Signed, mid: Signed, high: Signed, until: Age.default(70) }).prefault({}),
  }).prefault({}),
  rates: z.object({ cautious: Rates.default(RATES.cautious), expected: Rates.default(RATES.expected), hopeful: Rates.default(RATES.hopeful) }).prefault({}),
};
export const Inputs = z.object(Steps);
export type Plan = z.infer<typeof Inputs>;
export type World = { today: string; fx: Record<string, number | null> };
type Opts = { mustOnly?: boolean; trading?: boolean; noLoanRule?: boolean; extra?: number };
export type Year = { year: number; age: number; spouseAge: number | null; working: boolean; income: Record<string, number>; costs: Record<string, number>; in: number; out: number; cash: number; investments: number; left: number; short: number };

/** Months since year 0. Everything with a start and an end is a span of months, and a year takes the part that overlaps it. */
const monthOf = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
export const cur = (w: World, amount: number, c: string) => {
  if (!amount || c === 'SGD') return amount;
  const r = w.fx[c]; if (!r) throw new AppError(422, `No ${c}/SGD rate is available. The household admin can add one under Settings, Exchange rates.`, 'fx_unavailable');
  return amount * r;
};
/** CPF's monthly estimate depends on when work stops: a straight line between two estimates, the nearer one outside them. */
export function cpfMonthly(p: Plan, stopAge: number) {
  const [a, b] = [...p.money.cpfPayouts].sort((x, y) => x.stopAge - y.stopAge); if (!a) return 0;
  if (!b || a.stopAge === b.stopAge || stopAge <= a.stopAge) return a.monthly;
  return stopAge >= b.stopAge ? b.monthly : a.monthly + (b.monthly - a.monthly) * (stopAge - a.stopAge) / (b.stopAge - a.stopAge);
}

/** One row per year from now until both adults reach their planned ages, for one case and one stopping age. Amounts in the rows are in today's money. */
export function project(p: Plan, w: World, kase: Case, stopAge: number, o: Opts = {}): { years: Year[]; short: Year | null; earlyShort: Year | null; loansOk: boolean } {
  const r = p.rates[kase], now = monthOf(w.today), born = monthOf(p.family.born!), at = (age: number) => born + age * 12, sBorn = p.family.spouse && p.family.spouseBorn ? monthOf(p.family.spouseBorn) : null;
  const stop = Math.max(now, at(stopAge)), selfEnd = at(p.family.until), end = Math.max(selfEnd, sBorn === null ? 0 : sBorn + p.family.spouseUntil * 12), { living: l, money: m } = p, trading = kase === 'hopeful' || !!o.trading;
  const pick = (x: { low: number; mid: number | null; high: number | null }) => kase === 'cautious' ? x.low : kase === 'expected' ? x.mid ?? x.low : x.high ?? x.mid ?? x.low;
  // Stages as spans of months from the day work stops.
  const stages: { a: number; b: number; my: number }[] = []; { let a = stop; for (const s of l.stages) { const b = s.years === null ? Infinity : a + s.years * 12; stages.push({ a, b, my: s.myPct / 100 }); a = b; } if (a !== Infinity) stages.at(-1)!.b = Infinity; }
  const dividends = m.sources.filter((s) => s.kind === 'dividend').map((s) => ({ s, yield: m.investments > 0 ? cur(w, pick(s), s.currency) / m.investments : 0 }));
  let cash = m.cash, inv = m.investments + (o.extra ?? 0), srs = m.srs.balance, epf = m.epf.balance, medisave = m.medisave;
  const years: Year[] = [];

  for (let y = Math.floor(now / 12); y * 12 < end; y++) {
    const t = y - Math.floor(now / 12), w0 = Math.max(now, y * 12), w1 = Math.min(end, y * 12 + 12), part = (w1 - w0) / 12, up = (g: number) => (1 + g / 100) ** t, fx = (v: number, c: string) => cur(w, v, c) * (c === 'MYR' ? up(r.myr) : 1);
    const share = (a: number, b: number) => Math.max(0, Math.min(b, w1) - Math.max(a, w0)) / 12, hits = (month: number) => month >= w0 && month < w1;
    const income: Record<string, number> = {}, costs: Record<string, number> = {}, add = (to: Record<string, number>, k: string, v: number) => { if (v) to[k] = (to[k] ?? 0) + v; };
    const alone = selfEnd > w0 ? 1 : p.family.survivorPct / 100, slow = w0 >= at(l.slowFrom) ? l.slowPct / 100 : 1;

    add(income, 'Your pay', m.pay * up(r.pay) * share(now, stop));
    if (sBorn !== null) { add(income, 'Spouse’s pay', p.family.spousePay * 12 * up(r.pay) * share(now, sBorn + p.family.spousePayUntil * 12)); add(income, 'Spouse’s CPF payout', m.spouseCpf * 12 * share(sBorn + 65 * 12, end)); }
    add(income, 'CPF payout', cpfMonthly(p, stopAge) * 12 * share(at(m.cpfFrom), selfEnd));
    if (hits(at(m.cpfLumpAge))) add(income, 'CPF lump sum', m.cpfLump);
    for (const s of m.sources) {
      if (s.kind === 'dividend') continue; if (s.kind === 'part_time' && kase === 'cautious') continue;
      const from = s.from === null ? s.kind === 'part_time' ? stop : now : Math.max(at(s.from), s.kind === 'part_time' ? stop : now);
      add(income, s.name, fx(s.kind === 'part_time' ? s.mid : pick(s), s.currency) * (s.kind === 'other' ? 1 : up(r.prices)) * share(from, s.until === null ? s.kind === 'part_time' ? selfEnd : end : at(s.until)));
    }
    if (trading) add(income, 'Trading', m.trading.mid * share(now, at(m.trading.until)));
    // Dividends come out of the investment return. What is left of the return is growth, added at the end of the year.
    let paid = 0; for (const d of dividends) { const k = share(d.s.from === null ? now : at(d.s.from), d.s.until === null ? end : at(d.s.until)), v = inv * d.yield * k; paid += d.yield * k; add(income, d.s.name, v); }
    const take = (bal: number, pt: typeof m.srs, k: string, rate: number) => { const v = Math.min(bal * rate, pt.take * rate * share(at(pt.from), end)); add(income, k, v); return bal - v / rate; };
    srs += m.srs.yearly * share(now, stop); add(costs, 'Paid into SRS', m.srs.yearly * share(now, stop)); srs = take(srs, m.srs, 'SRS', 1) * (1 + r.invest / 100) ** part;
    epf += m.epf.yearly * share(now, stop); if (epf > 0 || m.epf.take) epf = take(epf, m.epf, 'EPF', fx(1, 'MYR')) * (1 + r.invest / 100) ** part;
    if (l.downsizeAge !== null && hits(at(l.downsizeAge))) add(income, 'Downsizing your home', l.downsizeCash * up(r.prices));

    // Costs. Nice-to-have ones are left out only after work stops: until then you go on living as now.
    const must = (k: string, v: number) => add(costs, k, v), nice = (k: string, v: number) => { if (!o.mustOnly) add(costs, k, v); };
    must('Living, must-have', l.nowMust * 12 * up(r.prices) * share(now, stop)); add(costs, 'Living, nice-to-have', l.nowNice * 12 * up(r.prices) * share(now, stop));
    for (const s of stages) {
      const k = share(s.a, Math.min(s.b, end)) * 12 * up(r.prices) * alone; if (!k) continue;
      must('Living, must-have', k * ((1 - s.my) * l.sgMust + s.my * fx(l.myMust, 'MYR'))); nice('Living, nice-to-have', k * slow * ((1 - s.my) * l.sgNice + s.my * fx(l.myNice, 'MYR')));
      if (s.my > 0 && s.my < 1) must('Travel between homes', l.travelBetween * k / 12);
    }
    const retired = share(stop, end) * up(r.prices);
    must('Keeping your homes', retired * 12 * (l.homeSg + fx(l.homeMy, 'MYR'))); nice('Trips', retired * l.tripCost * l.tripsAYear * slow * alone);
    must('Car', l.carMonthly * 12 * up(r.prices) * share(stop, at(l.carUntil)));
    if (l.carReplace > 0) for (let c = stop + l.carEvery * 12; c < at(l.carUntil); c += l.carEvery * 12) if (hits(c)) must('Replacing the car', l.carReplace * up(r.prices));
    for (const x of l.oneOffs) if (hits(at(x.age))) (x.must || at(x.age) < stop ? must : nice)(x.name, fx(x.amount, x.currency) * up(r.prices));
    for (const b of p.bills) (b.must ? must : nice)('Fixed bills', fx(b.monthly, b.currency) * 12 * up(r.prices) * share(b.must ? now : stop, b.stops ? stop : end));
    for (const b of p.bills) if (!b.must) must('Fixed bills', fx(b.monthly, b.currency) * 12 * up(r.prices) * share(now, stop));
    must('Parents', p.family.parents * 12 * up(r.prices) * share(now, now + p.family.parentsYears * 12));
    for (const c of p.children) if (c.born) { const b = monthOf(c.born); must('Children', c.monthly * 12 * up(r.prices) * share(now, b + c.until * 12)); must('Education', c.eduCost / c.eduYears * up(r.education) * share(b + c.eduFrom * 12, b + (c.eduFrom + c.eduYears) * 12)); }
    // Once work stops there is no new CPF going in, so the whole payment has to come from cash.
    for (const n of p.loans.items) must('Loans', fx(n.monthly, n.currency) * 12 * (share(now, Math.min(stop, now + n.monthsLeft)) * (1 - n.cpfPct / 100) + share(stop, now + n.monthsLeft)));
    must('Medical', p.medical.monthly * 12 * up(r.medical) * share(now, end)); must('New medical cover', p.medical.newCover * up(r.medical) * share(stop, end));
    medisave += m.medisaveYearly * share(now, stop); let fromMedisave = 0;
    for (const q of p.policies) {
      const last = Math.min(q.pay === 'life' ? q.kind === 'life' ? selfEnd : end : q.pay === 'job' ? stop : at(q.payUntil), q.payout === 'cash' ? at(q.payoutAge) : Infinity), v = fx(q.yearly, q.currency) * (q.rises === 'level' ? 1 : up(r[q.rises])) * share(now, last);
      const ms = Math.min(medisave, v * q.medisavePct / 100); medisave -= ms; fromMedisave += ms; must('Insurance premiums', v - ms);
      const amount = fx(pick(q), q.currency);
      if ((q.payout === 'lump' || q.payout === 'cash') && hits(at(q.payoutAge))) add(income, `${q.name} payout`, amount);
      if (q.payout === 'income') add(income, `${q.name} payout`, amount * share(at(q.payoutAge), q.payoutUntil === null ? selfEnd : at(q.payoutUntil)));
      if (q.payout === 'death' && hits(selfEnd) && (q.ends === 'never' || q.ends === 'age' && at(q.endsAt) >= selfEnd)) add(income, `${q.name} death payout`, fx(q.low, q.currency));
    }
    medisave *= (1 + r.medisave / 100) ** part;

    const tin = Object.values(income).reduce((a, b) => a + b, 0), tout = Object.values(costs).reduce((a, b) => a + b, 0), net = tin - tout;
    if (net >= 0) { const put = net * m.investPct / 100; inv += put; cash += net - put; } else { cash += net; if (cash < 0) { inv += cash; cash = 0; } }
    // The medical reserve counts only once work stops. Before that you may still be building it up.
    const need = w1 > stop ? p.medical.reserve * up(r.medical) : 0, short = Math.max(0, need - cash - inv); inv = Math.max(0, inv);
    cash *= (1 + r.cash / 100) ** part; inv = Math.max(0, inv * (1 + (r.invest / 100 - (part ? paid / part : 0))) ** part);
    const real = (v: number) => round2(v / up(r.prices)), all = (x: Record<string, number>) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, real(v)]));
    if (fromMedisave) income['(MediSave paid for premiums)'] = fromMedisave;
    years.push({ year: y, age: Math.floor((w1 - 1 - born) / 12), spouseAge: sBorn === null ? null : Math.floor((w1 - 1 - sBorn) / 12), working: w0 < stop, income: all(income), costs: all(costs), in: real(tin), out: real(tout), cash: real(cash), investments: real(inv), left: real(cash + inv), short: short < 0.01 ? 0 : Math.max(1, real(short)) });
  }
  const later = p.loans.items.filter((n) => now + n.monthsLeft > stop), owed = later.reduce((a, n) => a + cur(w, n.monthly, n.currency), 0);
  const short = years.find((x) => x.short > 0) ?? null, early = short && short.year * 12 + 12 <= stop ? short : null;
  return { years, short, earlyShort: early, loansOk: o.noLoanRule || p.loans.rule === 'any' || (p.loans.rule === 'free' ? !later.length : owed <= p.loans.max) };
}

export const LAST = 75;
/** The first age from which stopping at that age, or at any later one up to 75, never leaves a year short. */
export function earliest(p: Plan, w: World, kase: Case, o: Opts = {}): number | null {
  const now = ageNow(p, w); let best: number | null = null;
  for (let a = Math.max(LAST, now); a >= now; a--) { const x = project(p, w, kase, a, o); if (x.short || !x.loansOk) break; best = a; }
  return best;
}
export const ageNow = (p: Plan, w: World) => Math.floor((monthOf(w.today) - monthOf(p.family.born!)) / 12);
export const missing = (p: Plan) => [!p.family.born && 'your date of birth', p.family.spouse && !p.family.spouseBorn && 'your spouse’s date of birth', p.living.stages.some((s) => s.myPct < 100) && p.living.sgMust <= 0 && 'what living in Singapore will cost after you stop', p.living.stages.some((s) => s.myPct > 0) && p.living.myMust <= 0 && 'what living in Malaysia will cost after you stop'].filter(Boolean) as string[];

export type Warning = { code: string; text: string };
export function assess(p: Plan, w: World, o: { age?: number; kase?: Case; asOf?: string } = {}) {
  const gaps = missing(p); if (gaps.length) return { ready: false as const, missing: gaps };
  const now = ageNow(p, w), top = Math.max(LAST, now), ages = Object.fromEntries(CASES.map((k) => [k, { full: earliest(p, w, k), must: earliest(p, w, k, { mustOnly: true }) }])) as Record<Case, { full: number | null; must: number | null }>;
  const trade = p.money.trading.mid !== 0, withTrading = trade ? earliest(p, w, 'expected', { trading: true }) : null, age = Math.min(top, Math.max(now, o.age ?? ages.expected.full ?? p.family.hope ?? 65)), kase = o.kase ?? 'expected';
  const runs = Object.fromEntries(CASES.map((k) => [k, project(p, w, k, age)])) as Record<Case, ReturnType<typeof project>>, shown = runs[kase], latest = project(p, w, 'expected', top);
  // How much more, invested today, is needed for the chosen age to work. Loans are a separate rule, so they are left out here.
  let extra = 0; if (shown.short) { let lo = 0, hi = 1000; while (project(p, w, kase, age, { extra: hi }).short && hi < 1e9) hi *= 2; for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (project(p, w, kase, age, { extra: mid }).short) lo = mid; else hi = mid; } extra = Math.ceil(hi / 1000) * 1000; }
  const noRule = p.loans.rule === 'any' ? ages.expected.full : earliest(p, w, 'expected', { noLoanRule: true });
  return { ready: true as const, now, ages, trading: trade ? withTrading : undefined, age, kase, extra, short: shown.short && { year: shown.short.year, age: shown.short.age }, loansOk: shown.loansOk,
    earlyShort: latest.earlyShort && { year: latest.earlyShort.year, age: latest.earlyShort.age }, loanRuleDelays: noRule !== ages.expected.full ? noRule : null,
    lines: CASES.reduce((a, k) => ({ ...a, [k]: runs[k].years.map((y) => y.left) }), {} as Record<Case, number[]>), years: shown.years, warnings: warn(p, w, age, project(p, w, 'expected', age).years, o.asOf) };
}

function warn(p: Plan, w: World, age: number, years: Year[], asOf?: string): Warning[] {
  const out: Warning[] = [], add = (code: string, text: string) => out.push({ code, text }), stop = Math.max(monthOf(w.today), monthOf(p.family.born!) + age * 12), at = (a: number) => monthOf(p.family.born!) + a * 12, names = (x: { name: string }[]) => x.map((v) => v.name).join(', ');
  if (p.money.pay <= 0 && age > ageNow(p, w)) add('pay', 'No pay is entered, so the years before you stop look worse than they are.');
  if (p.living.nowMust + p.living.nowNice <= 0 && age > ageNow(p, w)) add('spending', 'No spending is entered for the years before you stop, so the answer is too early.');
  if (asOf && (Date.parse(w.today) - Date.parse(asOf)) / 864e5 > 90) add('old', 'These figures are more than 90 days old. Use your latest figures.');
  const job = p.policies.filter((q) => q.ends === 'job'); if (job.length && !p.medical.newCover) add('job_cover', `Ends with your job: ${names(job)}. No replacement cover is in the plan.`);
  const start = p.living.stages.findIndex((s) => s.myPct > 0); if (start >= 0 && !p.policies.some((q) => q.kind === 'hospital' && q.country === 'MY' && q.ends !== 'job')) add('my_cover', `You live in Malaysia from stage ${start + 1}, but no Malaysian medical cover is recorded. Singapore plans may pay little there. Ask your insurer.`);
  const kids = p.children.filter((c) => c.born && monthOf(c.born) + Math.max(c.until, c.eduCost ? c.eduFrom + c.eduYears : 0) * 12 > stop); if (kids.length) add('children', `Still supported after you stop: ${names(kids)}.`);
  if (p.children.some((c) => !c.born)) add('child_age', `No date of birth, so left out: ${names(p.children.filter((c) => !c.born))}.`);
  const loans = p.loans.items.filter((n) => monthOf(w.today) + n.monthsLeft > stop); if (loans.length) add('loans', `Still being repaid after you stop: ${names(loans)}. CPF money may no longer be coming in to help pay.`);
  const c = p.money.cpfPayouts; if (!c.length) add('cpf_none', 'No CPF payout is entered, so none is counted.'); else if (age < Math.min(...c.map((x) => x.stopAge))) add('cpf_age', `Your CPF estimate assumes you work until ${Math.min(...c.map((x) => x.stopAge))}. Stopping at ${age} may lower it.`);
  const need = Math.max(stop, ...p.loans.items.map((n) => monthOf(w.today) + n.monthsLeft), ...p.children.filter((k) => k.born).map((k) => monthOf(k.born!) + k.until * 12)), ends = p.policies.filter((q) => q.kind === 'life' && (q.ends === 'job' && stop < need || q.ends === 'age' && at(q.endsAt) < need)); if (ends.length) add('life_ends', `Life cover ends while loans or children still depend on it: ${names(ends)}.`);
  if (p.money.sources.some((s) => s.kind === 'dividend') && !p.money.investments) add('dividends', 'Dividends are entered but no investments, so they are not counted.');
  const heavy = years.find((y) => !y.working && y.out > 0 && ((y.costs['Insurance premiums'] ?? 0) + (y.costs['New medical cover'] ?? 0)) / y.out > 0.15); if (heavy) add('premiums', `Premiums take ${Math.round(((heavy.costs['Insurance premiums'] ?? 0) + (heavy.costs['New medical cover'] ?? 0)) / heavy.out * 100)}% of your spending at age ${heavy.age}.`);
  return out;
}
