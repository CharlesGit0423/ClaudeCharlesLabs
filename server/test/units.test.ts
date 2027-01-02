import { bankBook, cardBill, type Move } from './statements.ts';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { explain } from '../src/llm.ts';
import { aliases, readAmount } from '../src/advisor.ts';
import { compile, planByRules } from '../src/copilot.ts';
import { ageOn } from '../src/insurance.ts';
import { compareRefinance, eirOfFlows, loanCost, prepay, schedule } from '../src/decisions.ts';
import { project } from '../src/forecast.ts';
import { billFor, cutOff, dueDate, likelyLate, type Schedule } from '../src/bills.ts';
import { parseQuickAdd, sliceAmount } from '../src/ledger.ts';
import { redact } from '../src/llm.ts';
import { parseChart } from '../src/market.ts';
import { parseAmount, parseDate, parseStatement } from '../src/parse.ts';
import { dueOffset } from '../src/reminders.ts';
import { addMonths, merchantKey, nextOccurrence, round2, signLink, verifyLink } from '../src/util.ts';
import { behind, byDay } from '../../web/src/group.ts';
import { arbitrage, balanceAfter, eirPct, growthFromHistory, holdVsSell, instalment, loanAdvice } from '../src/wealth.ts';

const T = '2026-12-23';
describe('dates and money', () => {
  it('clamps month ends without drifting', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31');
    expect(nextOccurrence('2026-01-31', 1, '2026-02-28')).toBe('2026-03-31');
    expect(nextOccurrence('2027-01-05', 1, '2026-12-01')).toBe('2027-01-05');
  });
  it('rounds half away from zero', () => { expect(round2(1.005)).toBe(1.01); expect(round2(-2.675)).toBe(-2.68); });
  it('makes stable merchant keys', () => {
    expect(merchantKey('LOTUS’S TEBRAU 00231 JOHOR BAHRU MY')).toBe('LOTUSS TEBRAU');
    expect(merchantKey('Netflix.com  Singapore')).toBe('NETFLIX');
    expect(merchantKey('GRAB* A-7XK29QW11 SG')).toBe(merchantKey('GRAB* A-9QQ18ZZ02 SG'));
  });
  it('rejects tampered reminder links', () => {
    const t = signLink({ p: 'a', exp: Date.now() + 1e4 });
    expect(verifyLink<any>(t).p).toBe('a');
    expect(() => verifyLink(Buffer.from('{"p":"b","exp":9e15}').toString('base64url') + '.' + t.split('.')[1])).toThrow();
    expect(() => verifyLink(signLink({ exp: 1 }))).toThrow(/expired/);
  });
});
describe('quick add', () => {
  it.each([
    ['JB Lotus 245 myr', 245, 'MYR', 'JB Lotus', T, 'MY'], ['rm80.50 petronas yesterday', 80.5, 'MYR', 'petronas', '2026-12-22', 'MY'],
    ['lunch 12.50', 12.5, 'SGD', 'lunch', T, 'SG'], ['1,234.50 sgd sofa 3 dec', 1234.5, 'SGD', 'sofa', '2026-12-03', 'SG'],
    ['refund shopee 20', -20, 'SGD', 'refund shopee', T, 'SG'], ['7 eleven 3.20', 3.2, 'SGD', '7 eleven', T, 'SG'],
  ])('%s', (s, amount, currency, description, date, country) => expect(parseQuickAdd(s, T)).toEqual({ amount, currency, description, date, country }));
  it('needs an amount', () => expect(() => parseQuickAdd('lunch', T)).toThrow());
});
describe('statement parsing', () => {
  it('reads amounts and dates', () => {
    expect(parseAmount('(1,234.50)')).toBe(-1234.5); expect(parseAmount('50.00 CR')).toBe(-50); expect(parseAmount('abc')).toBe(null); expect(parseAmount('S$1.2')).toBe(1.2);
    expect(parseDate('03/12/2026', T)).toBe('2026-12-03'); expect(parseDate('28 DEC', '2027-01-15')).toBe('2026-12-28'); expect(parseDate('31/02/2026', T)).toBe(null);
  });
  const pdf = (password?: string) => new Promise<Buffer>((res) => {
    const d = new PDFDocument(password ? { userPassword: password } : {}), b: Buffer[] = [];
    d.on('data', (x) => b.push(x)); d.on('end', () => res(Buffer.concat(b)));
    d.fontSize(9).text('DBS Cards   Statement Date: 15 Jan 2027', 50, 50);
    const row = (y: number, a: string, t: string, v: string) => { d.text(a, 50, y); d.text(t, 110, y); d.text(v, 450, y); };
    row(80, '20 DEC', 'PREVIOUS BALANCE', '900.00'); row(100, '22 DEC', 'GIRO PAYMENT THANK YOU', '900.00 CR');
    row(120, '28 DEC', 'LOTUSS TEBRAU JOHOR BAHRU', '75.10'); d.text('FOREIGN CURRENCY MYR 245.00', 110, 134);
    row(150, '03 JAN', 'NETFLIX.COM', '19.98'); row(170, '', 'TOTAL', '95.08'); d.end();
  });
  it('reads a password-protected card PDF across a year boundary', async () => {
    const f = await pdf('s3cret'), o = { isCard: true, today: '2027-01-20' };
    await expect(parseStatement(f, 'a.pdf', o)).rejects.toThrow(/needs a password/);
    await expect(parseStatement(f, 'a.pdf', { ...o, password: 'x' })).rejects.toThrow(/wrong/);
    expect((await parseStatement(f, 'a.pdf', { ...o, password: 's3cret' })).lines).toEqual([
      { date: '2026-12-22', description: 'GIRO PAYMENT THANK YOU', amount: -900 },
      { date: '2026-12-28', description: 'LOTUSS TEBRAU JOHOR BAHRU', amount: 75.1, foreignAmount: 245, foreignCurrency: 'MYR' },
      { date: '2027-01-03', description: 'NETFLIX.COM', amount: 19.98 }]);
  });
  it('reads bank CSV with debit and credit columns after a preamble', async () => {
    const r = await parseStatement(Buffer.from('Account,123\n\nTransaction Date,Details,Withdrawal,Deposit\n01/12/2026,"SALARY, ACME",,"8,000.00"\n02/12/2026,SP SERVICES,120.30,\n'), 'b.csv', { isCard: false, today: T });
    expect(r.lines).toEqual([{ date: '2026-12-01', description: 'SALARY, ACME', amount: -8000 }, { date: '2026-12-02', description: 'SP SERVICES', amount: 120.3 }]);
  });
  const card = { isCard: true, today: '2026-12-01' }, bank = { isCard: false, today: '2026-12-01' };
  it('reads a card bill that holds two accounts, each on its own, with its dates and totals', async () => {
    const f = await cardBill('12 Nov 2026', '06 Dec 2026', [['12 Oct', 'CASHBACK', -10], ['01 Nov', 'INTER BANK PAYMENT - FAST', -490], ['10 Nov', 'Cold Storage Singapore SG', 1080.5]]);
    const a = await parseStatement(f, 'a.pdf', card); expect(a.lines.map((l) => [l.date, l.description, l.amount])).toEqual([['2026-10-12', 'CASHBACK', -10], ['2026-11-01', 'INTER BANK PAYMENT - FAST', -490], ['2026-11-10', 'Cold Storage Singapore SG', 1080.5]]);
    expect(a.summary).toMatchObject({ statementDate: '2026-11-12', dueDate: '2026-12-06', name: 'EVERYDAY CREDIT CARD', last4: '4321', opening: 500, closing: 1080.5, minPayment: 50, checked: true, others: [{ name: 'BALANCE TRANSFER A/C', last4: '8765', closing: 600, lines: 1 }] });
    expect((await parseStatement(f, 'a.pdf', { ...card, last4: '8765' })).summary).toMatchObject({ closing: 600, checked: true });
    await expect(parseStatement(f, 'a.pdf', { ...card, last4: '1111' })).rejects.toThrow(/••4321, ••8765/);
  });
  const moves: Move[] = [['06/11/2026', 'FAST Payment / Receipt', ['PAYNOW TRANSFER 1234567', 'TO: MADE UP NOODLES PTE. LTD.', 'OTHER'], 6.2], ['11/11/2026', 'FAST Payment / Receipt', ['OTHER', '20261111OCBCSGSGBRT1234567'], -3000], ['20/11/2026', 'Salary', ['EXAMPLE EMPLOYER', 'PAYMENT', '2611'], -5000], ['21/11/2026', 'FAST Payment / Receipt', ['OCBC:123456789012:I-BANK', 'TRANSFER'], 3000], ['26/11/2026', 'Payments / Collections via GIRO', ['EXAMPLE CLUB', 'S1234567D'], 9]];
  const want = [6.2, -3000, -5000, 3000, 9];
  it('reads a bank PDF by its running balance and names who was paid', async () => {
    const r = await parseStatement(await bankBook('30 Nov 2026', 557.02, moves), 'b.pdf', bank);
    expect(r.lines.map((l) => l.amount)).toEqual(want); expect(r.lines.map((l) => l.description)).toEqual(['MADE UP NOODLES PTE. LTD. · PayNow', 'From OCBC · FAST', 'EXAMPLE EMPLOYER · Salary', 'OCBC ••9012 I-BANK · FAST', 'EXAMPLE CLUB · GIRO']);
    expect(r.summary).toMatchObject({ statementDate: '2026-11-30', last4: '6789', opening: 557.02, closing: 5541.82, checked: true });
  });
  it('still tells money in from out without columns, or with a balance only on some lines', async () => {
    expect((await parseStatement(await bankBook('30 Nov 2026', 100, moves, { columns: false }), 'b.pdf', bank)).lines.map((l) => l.amount)).toEqual(want);
    const few = await parseStatement(await bankBook('30 Nov 2026', 100, moves, { every: 5 }), 'b.pdf', bank); expect(few.lines.map((l) => l.amount)).toEqual(want); expect(few.summary.checked).toBe(true);
  });
  it('says so when the lines do not add up to the closing balance', async () => expect((await parseStatement(await bankBook('30 Nov 2026', 100, moves.slice(0, 2), { close: 3100 }), 'b.pdf', bank)).summary).toMatchObject({ checked: false }));
  it('masks card numbers before any AI call', () => expect(redact('CARD 4111 1111 1111 1111 LOTUS 245.00')).toBe('CARD [number] LOTUS 245.00'));
});
describe('installments', () => it('slices always add up, fee first', () => {
  const p = { total_amount: 1000, fee_amount: 12, months: 3 };
  expect([1, 2, 3].map((n) => sliceAmount(p, n))).toEqual([345.33, 333.33, 333.34]);
}));
describe('wealth maths', () => {
  it('computes loan figures', () => {
    const pay = instalment(500000, 3, 300);
    expect(round2(pay)).toBe(2371.06);
    expect(balanceAfter(500000, 3, pay, 300)).toBe(0);
    expect(eirPct(10000, 10000 / 12, 12)).toBe(0);
    expect(eirPct(10000, instalment(10000, 12, 12), 12)).toBeCloseTo(12.68, 1);
  });
  it('uses EIR, not the flat rate, and warns under EIR + 1%', () => {
    const a = arbitrage({ amount: 10000, months: 12, ratePct: 3, rateType: 'flat', fees: 100, yieldPct: 6, taxPct: 0 });
    expect(a.eirPct!).toBeGreaterThan(6); expect(a.redWarning).toBe(true);
    const b = arbitrage({ amount: 10000, months: 12, ratePct: 1, rateType: 'reducing', fees: 0, yieldPct: 4, taxPct: 0 });
    expect(b.redWarning).toBe(false);
  });
  it('gives hold / review / sell verdicts from the ROE formula', () => {
    const base = { value: 1e6, loanBalance: 475000, sellingCostPct: 2.5, exitTax: 0, clawback: 0, benchmarkPct: 4 };
    const r = holdVsSell({ ...base, netRentalCashflow: 5000, principalPaydown: 15000, growth: 10000 });
    expect(r).toMatchObject({ netRealizableEquity: 500000, annualGain: 30000, roePct: 6, verdict: 'HOLD' });
    expect(holdVsSell({ ...base, netRentalCashflow: 0, principalPaydown: 16000, growth: 0 }).verdict).toBe('REVIEW');
    expect(holdVsSell({ ...base, netRentalCashflow: -5000, principalPaydown: 15000, growth: 0 }).verdict).toBe('CONSIDER SELLING');
    expect(holdVsSell({ ...base, loanBalance: 2e6, netRentalCashflow: 0, principalPaydown: 0, growth: 0 })).toMatchObject({ roePct: null, verdict: 'REVIEW' });
  });
  it('starts repaying principal only after key collection', () => {
    const l = { outstanding: 100000, outstanding_as_of: '2026-01-10', annual_rate_pct: 3, monthly_payment: 1000, remaining_months: 120, benchmark: 'none', lock_in_end: null, offer_rate_pct: 2, switching_fees: 1000, clawback_amount: 0, interest_only_until: '2026-07-10', loan_limit: null };
    expect(loanAdvice(l, '2026-06-20', {})).toMatchObject({ balance: 100000, interestOnly: true, currentPayment: 250, refi: { monthlySaving: 83.33 } });
    expect(loanAdvice(l, '2026-09-10', {})).toMatchObject({ balance: balanceAfter(100000, 3, 1000, 2), interestOnly: false, currentPayment: 1000, needsUpdate: true });
    expect(loanAdvice({ ...l, interest_only_until: null }, '2026-09-10', {}).balance).toBe(balanceAfter(100000, 3, 1000, 8));
  });
  it('annualises valuation growth', () => { expect(growthFromHistory([{ valued_on: '2025-01-01', market_value: 100 }, { valued_on: '2027-01-01', market_value: 110.25 }])).toBe(5); expect(growthFromHistory([{ valued_on: T, market_value: 1 }])).toBe(null); });
  it('alerts 90 days before lock-in ends with break-even', () => {
    const l = { outstanding: 500000, outstanding_as_of: T, annual_rate_pct: 4, monthly_payment: 2639, remaining_months: 300, benchmark: 'SORA_3M', lock_in_end: '2027-03-01', clawback_amount: 5000, switching_fees: 2500, offer_rate_pct: 3 };
    const a = loanAdvice(l, T, { SORA_3M: 2.5 });
    expect(a).toMatchObject({ reviewNow: true, locked: true, spreadOverBenchmarkPct: 1.5 }); expect(a.refi).toMatchObject({ switchingCost: 7500, breakEvenMonths: Math.ceil(7500 / a.refi!.monthlySaving) });
  });
});
describe('reminder cadence', () => {
  const p = { next_due_date: '2026-12-23', lead_days: [14, 3, 0], overdue_escalation: true, snoozed_until: null as string | null };
  it('fires on lead days and up to 3 days overdue', () => {
    const on = ['2026-12-09', '2026-12-10', '2026-12-20', '2026-12-23', '2026-12-24', '2026-12-26', '2026-12-27'].map((d) => dueOffset(p, d));
    expect(on).toEqual([14, null, 3, 0, -1, -3, null]);
    expect(dueOffset({ ...p, overdue_escalation: false }, '2026-12-24')).toBe(null);
  });
  it('is quiet while snoozed, then fires once', () => { const s = { ...p, snoozed_until: '2026-12-25' }; expect(['2026-12-23', '2026-12-24', '2026-12-25'].map((d) => dueOffset(s, d))).toEqual([null, null, -2]); });
});
describe('copilot planning', () => {
  const cats = [{ name: 'Grocery', group_name: 'Household' }, { name: 'Petrol', group_name: 'Car' }];
  it('plans common questions', () => {
    expect(planByRules('How much did I spend on groceries in Malaysia last month?', T, cats)).toMatchObject({ metric: 'spending', category: 'Grocery', country: 'MY', from: '2026-11-01', to: '2026-11-30' });
    expect(planByRules('Show petrol by month', T, cats)).toMatchObject({ category: 'Petrol', group_by: 'month' });
  });
  it('never puts user text in the SQL', () => {
    const evil = `x'; drop table users; --`, q = compile({ ...planByRules('spend', T, cats), merchant: evil, category: evil });
    expect(q.sql).not.toContain('drop'); expect(q.params).toContain(`%${evil}%`);
  });
});
it('parses Yahoo chart data and skips gaps', () => expect(parseChart({ chart: { result: [{ meta: { currency: 'SGD', gmtoffset: 0 }, timestamp: [1766448000, 1766534400], indicators: { quote: [{ close: [0.31, null] }] } }] } }).points).toEqual([{ date: '2025-12-23', value: 0.31 }]));

describe('forecast and loan decisions', () => {
  it('pro-rates everyday spending this month and carries balances forward', () => {
    const m = project({ today: '2026-06-15', cash: 1000, floor: 0, everyday: 300, otherIncome: 200, otherIncomeReceived: 200, events: [{ date: '2026-08-31', name: 'Tax', amount: -5000, periodic: true, kind: 'bill' }] });
    expect(m[0]).toMatchObject({ partial: true, income: 0, everyday: 150, closing: 850 }); expect(m[1]).toMatchObject({ opening: 850, closing: 750 }); expect(m[2]).toMatchObject({ month: '2026-08-01', closing: -4350, spike: true, shortfall: 4350 }); expect(m[12].month).toBe('2027-06-01');
  });
  it('turns a flat rate into its true yearly cost', () => {
    const p = { amount: 10000, months: 12, ratePct: 5, rateType: 'flat' as const, fees: 200, settleMonth: null, settleFeePct: 0 }, c = loanCost(p);
    expect(c.monthlyPayment).toBe(875); expect(c.eirPct).toBeCloseTo(eirOfFlows(9800, Array(12).fill(875))!, 2); expect(c.eirPct).toBeGreaterThan(13);
    expect(loanCost({ ...p, ratePct: 12, rateType: 'reducing', fees: 0 }).eirPct).toBeCloseTo(12.68, 2);
  });
  it('amortises to zero, handles rate changes and interest-only months', () => {
    const s = schedule({ balance: 100000, months: 120, rateAt: (m) => m > 24 ? 4 : 2 }); expect(s.rows).toHaveLength(120); expect(s.rows.at(-1)!.balance).toBeCloseTo(0, 6); expect(s.rows[24].payment).toBeGreaterThan(s.rows[0].payment);
    const io = schedule({ balance: 120000, months: 60, interestOnlyMonths: 12, rateAt: () => 3 }); expect(io.rows[11]).toMatchObject({ payment: 300, balance: 120000 }); expect(io.rows.at(-1)!.balance).toBeCloseTo(0, 6);
  });
  it('separates a smaller payment from a real saving, and finds nothing when nothing helps', () => {
    const cur = { balance: 300000, months: 240, ratePct: 3, interestOnlyMonths: 0 }, o = { name: 'A', ratePct: 3, lockInMonths: 0, thereafterRatePct: null, tenureMonths: 360, clawback: 0, legal: 0, valuation: 0, cashRebate: 0 };
    const r = compareRefinance(cur, [o], 36); expect(r.offers[0]).toMatchObject({ lowerPaymentButCostsMore: true, breakEvenMonth: 0 }); expect(r.best).toBeNull();
  });
  it('shortens the loan when a yearly bonus goes in', () => {
    const r = prepay({ balance: 12000, months: 12, ratePct: 0, interestOnlyMonths: 0 }, { amount: 3000, firstMonth: 1, yearly: true }); expect(r).toMatchObject({ monthlyPayment: 1000, monthsNow: 12, monthsWith: 9, monthsSaved: 3, interestSaved: 0 });
  });
});

describe('card bills', () => {
  const s = (statement_day: number, due_day: number, set: [string, { cut_off: string | null; due_date: string | null }][] = []): Schedule => ({ statement_day, due_day, set: new Map(set) });
  it('puts the cut-off day on this bill and the day after on the next', () => {
    const k = s(25, 15); expect(billFor(k, '2026-12-25')).toBe('2026-12-01'); expect(billFor(k, '2026-12-26')).toBe('2027-01-01'); expect(dueDate(k, '2026-12-01')).toBe('2027-01-15'); expect(dueDate(s(1, 22), '2026-12-01')).toBe('2026-12-22');
  });
  it('handles short months and one-month changes', () => {
    const k = s(31, 31, [['2026-12-01', { cut_off: '2026-12-28', due_date: '2027-01-20' }]]); expect(cutOff(k, '2027-02-01')).toBe('2027-02-28'); expect(dueDate(k, '2027-02-01')).toBe('2027-03-31');
    expect(billFor(k, '2026-12-29')).toBe('2027-01-01'); expect(billFor(k, '2026-12-28')).toBe('2026-12-01'); expect(dueDate(k, '2026-12-01')).toBe('2027-01-20');
    expect(billFor(s(25, 15, [['2026-12-01', { cut_off: '2027-01-02', due_date: null }]]), '2027-01-01')).toBe('2026-12-01');
  });
  it('finds the purchases that explain a difference', () => {
    const i = (id: string, date: string, amount: number) => ({ id, date, amount }), all = [i('a', '2026-12-20', 30), i('b', '2026-12-24', 30), i('c', '2026-12-25', 12.35), i('d', '2026-12-22', 17.65), i('r', '2026-12-25', -5)];
    expect(likelyLate(all, 30).map((x) => x.id)).toEqual(['b']); expect(likelyLate(all, 42.35).map((x) => x.id).sort()).toEqual(['b', 'c']); expect(likelyLate(all, 9.99)).toEqual([]); expect(likelyLate(all, 0)).toEqual([]);
  });
});

describe('advisers', () => {
  it('reads the amount in a proposal and ignores ages, years and terms', () => {
    expect(readAmount('Spend S$35,000 in 2027 over 24 months')).toEqual({ amount: 35000, currency: 'SGD', monthly: false }); expect(readAmount('put RM1.5k a month into a fund')).toEqual({ amount: 1500, currency: 'MYR', monthly: true });
    expect(readAmount('buy a condo for 1.2m')).toMatchObject({ amount: 1.2e6 }); expect(readAmount('retire at 55 in 2040')).toBeNull(); expect(readAmount('pay 3.5% for 20 months')).toBeNull();
  });
  it('hides names and numbers from the AI and puts them back', () => {
    const a = aliases([{ display_name: 'Wei' }, { display_name: 'Wei Ling' }], [{ name: 'AIA Wei plan' }]); const h = a.hide('Wei Ling and wei hold AIA Wei plan 1234567890, weight');
    expect(h).toBe('M2 and M1 hold P1 [number], weight'); expect(a.hide('due 2027-03-01, card 4111-1111-1111-1111')).toBe('due 2027-03-01, card [number]'); expect(a.show('M2 should keep P1, not P9')).toBe('Wei Ling should keep AIA Wei plan, not P9');
  });
  it('works out ages on and around a birthday', () => { expect(ageOn('2016-05-10', '2026-05-09')).toBe(9); expect(ageOn('2016-05-10', '2026-05-10')).toBe(10); expect(ageOn('2016-05-10', '2026-04-30')).toBe(9); expect(ageOn(null, '2026-05-09')).toBeNull(); });
  it('says what to do when Claude fails', () => { expect(explain({ status: 401, message: 'invalid x-api-key' })).toMatch(/API key/); expect(explain({ status: 400, message: 'Your credit balance is too low' })).toMatch(/credit/); expect(explain(new Error('Connection error.'))).toMatch(/internet/); });
});

describe('screen helpers', () => {
  const t = (txn_date: string, sgd: number, o = {}) => ({ txn_date, converted_sgd_amount: sgd, type: 'expense', status: 'posted', is_installment_parent: false, ...o });
  it('groups entries by day, drafts apart, and adds up only what was spent', () => {
    const draft = t('2026-12-15', 165, { status: 'pending_review' }), g = byDay([draft, t('2027-01-02', 10.1), t('2027-01-02', 20.2), t('2027-01-02', 900, { type: 'transfer' }), t('2027-01-02', 50, { type: 'income' }), t('2027-01-02', 1200, { is_installment_parent: true }), t('2027-01-01', 5)], false);
    expect(g.drafts).toEqual([draft]); expect(g.days.map((d) => [d.date, d.rows.length, d.spent])).toEqual([['2027-01-02', 5, 30.3], ['2027-01-01', 1, 5]]);
  });
  it('gives no total for a last day that may be cut off', () => {
    expect(byDay([t('2027-01-02', 10), t('2027-01-01', 5)], true).days.map((d) => d.spent)).toEqual([10, null]);
    expect(byDay([], true)).toEqual({ drafts: [], days: [] });
  });
  it('says how far a sinking fund is behind its plan', () => {
    expect(behind({ expected: 521.4, saved_amount: 521.4 })).toBe(0); expect(behind({ expected: 500, saved_amount: 620 })).toBe(0);
    expect(behind({ expected: 500.5, saved_amount: 500.2 })).toBe(0); expect(behind({ expected: 604, saved_amount: 0 })).toBe(604);
  });
});
