import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asSystem } from '../src/db.ts';
import { addMonths, monthStart } from '../src/util.ts';
import { boot, day, dmy, family, setMyr, today, upload, type Client } from './helpers.ts';
import { bankBook, cardBill } from './statements.ts';

// Kept apart from app.test.ts: each file starts its own app, so uploads here do not use up that file's rate limit.
let admin: Client, member: Client, cat: (n: string) => string;
beforeAll(boot);
beforeEach(async () => { await asSystem((c) => c.query('truncate households, fx_rate_cache cascade')); setMyr(0.3); ({ admin, member, cat } = await family()); });
const account = (c: Client, b: any) => c('POST', '/accounts', { name: 'Card', kind: 'credit_card', ...b });
const spend = async (c: Client) => (await c('GET', `/dashboard?month=${monthStart(today)}`)).outflow;

describe('PDF statements', () => {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], word = (d: string) => `${d.slice(8)} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`, short = (n: number) => word(day(n)).slice(0, 6);
  const month = monthStart(day(-10)), bal = async (id: string) => (await admin('GET', '/balances')).find((a: any) => a.id === id).balance;
  const file = () => cardBill(word(day(-10)), word(day(12)), [[short(-41), 'COLD STORAGE', 60], [short(-30), 'INTER BANK PAYMENT - FAST', -470], [short(-15), 'NETFLIX.COM', 19.98], [short(-12), 'IKEA', 200]]);
  const finish = async (imp: any, body = {}) => { const need = imp.lines.filter((l: any) => l.needs_review && !l.category_id && l.type !== 'transfer').map((l: any) => l.id); if (need.length) await admin('PATCH', `/imports/${imp.id}/lines`, { ids: need, category_id: cat('Grocery') }); return admin('POST', `/imports/${imp.id}/commit`, body); };
  it('sets up a card’s dates, bill and balance from its PDF, and undoes all of it', async () => {
    const card = await account(admin, { name: 'Everyday', last4: '4321' }), imp = await upload(admin, card.id, 'bill.pdf', await file());
    expect(imp).toMatchObject({ bill_month: month, summary: { checked: true, others: [{ last4: '8765' }] } }); expect(await finish(imp)).toMatchObject({ created: 4, billMonth: month, balance: 309.98 });
    expect((await admin('GET', '/accounts')).find((a: any) => a.id === card.id)).toMatchObject({ statement_day: Number(day(-10).slice(8)), due_day: Number(day(12).slice(8)), balance_as_of: day(-10) });
    // Bought before the previous cut-off but on this bill; 30 of the last bill is still owed.
    const b = await admin('GET', `/card-bills/${card.id}/${month}`); expect(b).toMatchObject({ cutOff: day(-10), due: day(12), bankAmount: 309.98, toPay: 309.98, entries: 279.98, carried: 30, minPayment: 50, difference: 0, unlisted: [], status: 'due' }); expect(b.items).toHaveLength(3);
    expect(await bal(card.id)).toBe(-309.98);
    const t = (await admin('GET', `/transactions?account=${card.id}`)).find((x: any) => x.description === 'COLD STORAGE'); expect(t.bill).toEqual({ month, cutOff: day(-10), due: day(12) });
    // The bill before is settled: anything left of it is on this one.
    const old = (await admin('GET', '/card-bills')).find((k: any) => k.card.id === card.id).bills.filter((x: any) => x.month < month); expect(old.every((x: any) => x.remaining === 0)).toBe(true);
    await admin('POST', `/imports/${imp.id}/rollback`); expect(await bal(card.id)).toBe(0); expect((await admin('GET', `/card-bills/${card.id}/${month}`)).bankAmount).toBe(null);
  });
  it('leaves late purchases out when matching the balance', async () => {
    const card = await account(admin, { name: 'Everyday', last4: '4321' }); await admin('POST', '/transactions', { date: day(-11), description: 'Klook', amount: 75, categoryId: cat('Grocery'), accountId: card.id });
    await finish(await upload(admin, card.id, 'bill.pdf', await file())); expect(await bal(card.id)).toBe(-384.98); // owed to the bank, plus the one it has not billed
    expect((await admin('GET', `/card-bills/${card.id}/${month}`)).unlisted).toHaveLength(1);
  });
  it('refuses a bill for a different card', async () => { const card = await account(admin, { last4: '1111' }); expect((await upload(admin, card.id, 'bill.pdf', await file(), '', 422)).error ?? '').toBeDefined(); });
  it('imports a bank PDF, keeps own transfers out of spending and matches the balance', async () => {
    const dbs = await account(admin, { name: 'DBS', kind: 'deposit', opening_balance: 3000 }); await account(admin, { name: 'OCBC', kind: 'deposit' });
    const f = await bankBook(word(day(-3)), 557.02, [[dmy(day(-9)), 'FAST Payment / Receipt', ['TO: MADE UP NOODLES'], 6.2], [dmy(day(-8)), 'FAST Payment / Receipt', ['OCBC:123456789012:I-BANK', 'SALARY PAYMENT'], 400], [dmy(day(-7)), 'Interest Earned', [], -0.15]]);
    const imp = await upload(admin, dbs.id, 'b.pdf', f); expect(imp.lines.map((l: any) => [l.type, l.needs_review])).toEqual([['expense', true], ['transfer', true], ['income', false]]);
    await admin('PATCH', `/imports/${imp.id}/lines`, { ids: [imp.lines[1].id], type: 'transfer', approve: true }); const before = await spend(admin); await finish(imp); expect((await spend(admin)) - before).toBeCloseTo(day(-9).slice(0, 7) === today.slice(0, 7) ? 6.2 : 0, 2);
    expect(await bal(dbs.id)).toBe(150.97); const again = await upload(admin, dbs.id, 'b.pdf', f); expect(again.lines.every((l: any) => l.action === 'skip')).toBe(true);
    await admin('POST', `/imports/${again.id}/rollback`); await admin('POST', `/imports/${imp.id}/rollback`); expect(await bal(dbs.id)).toBe(3000);
    const keep = await upload(admin, dbs.id, 'b.pdf', f); await admin('PATCH', `/imports/${keep.id}/lines`, { ids: [keep.lines[1].id], type: 'transfer', approve: true }); await finish(keep, { matchBalance: false }); expect(await bal(dbs.id)).toBe(2593.95);
  });
  it('corrects a balance by hand without changing entries, for the owner only', async () => {
    const a = await account(admin, { name: 'UOB', kind: 'bank', opening_balance: 100, visibility: 'shared_household' }); await admin('POST', '/transactions', { date: day(-4), description: 'Lunch', amount: 10, categoryId: cat('Grocery'), accountId: a.id });
    await admin('POST', `/accounts/${a.id}/balance`, { balance: 500, date: day(-5) }); expect(await bal(a.id)).toBe(490); await admin('POST', `/accounts/${a.id}/balance`, { balance: 1, date: day(1) }, 422);
    const p = await account(admin, { name: 'Mine', kind: 'bank' }); await member('POST', `/accounts/${p.id}/balance`, { balance: 5, date: today }, 404);
    const hers = await account(member, { name: 'Hers', kind: 'bank' }); await admin('POST', `/accounts/${hers.id}/balance`, { balance: 5, date: today }, 404);
  });
});
describe('transfer categories', () => {
  const dash = () => admin('GET', `/dashboard?month=${monthStart(today)}`), bal = async (id: string) => (await admin('GET', '/balances')).find((a: any) => a.id === id).balance;
  it('keeps own transfers and money to family out of spending, but not out of balances', async () => {
    const dbs = await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 9000 }), ocbc = await account(admin, { name: 'OCBC', kind: 'bank' }), before = await dash();
    const own = await admin('POST', '/transactions', { type: 'transfer', date: today, description: 'To OCBC', amount: 5000, categoryId: cat('Internal Transfer'), accountId: dbs.id, transferAccountId: ocbc.id }); expect(own.category_id).toBe(cat('Internal Transfer'));
    // Choosing a family category is enough to make it a transfer.
    const t = await admin('POST', '/transactions', { date: today, description: 'Allowance', amount: 200, categoryId: cat('To Son'), accountId: dbs.id }); expect(t.type).toBe('transfer'); await admin('POST', '/transactions', { type: 'transfer', date: today, description: 'Home', amount: 800, categoryId: cat('To Wife'), accountId: dbs.id });
    const d = await dash(); expect(d.outflow).toBe(before.outflow); expect(d.income).toBe(before.income); expect(d.family).toEqual({ total: 1000, items: [{ name: 'To Wife', now: 800 }, { name: 'To Son', now: 200 }] }); expect([await bal(dbs.id), await bal(ocbc.id)]).toEqual([3000, 5000]);
    // Into an account kept in the app, it has not left the household.
    await admin('PATCH', `/transactions/${t.id}`, { transferAccountId: ocbc.id }); expect((await dash()).family.total).toBe(800);
    // Turning it into spending, and back.
    expect(await admin('PATCH', `/transactions/${t.id}`, { type: 'expense', categoryId: cat('Grocery') })).toMatchObject({ type: 'expense', transfer_account_id: null }); expect((await dash()).outflow).toBeCloseTo(before.outflow + 200, 2);
    expect((await admin('PATCH', `/transactions/${t.id}`, { categoryId: cat('To Daughter') })).type).toBe('transfer'); expect((await dash()).outflow).toBe(before.outflow);
    await admin('POST', '/transactions', { date: today, description: 'No account', amount: 5, categoryId: cat('To Son') }, 422); await admin('PATCH', `/transactions/${t.id}`, { type: 'expense' }, 422);
  });
  it('takes regular money to family out of the forecast', async () => {
    const dbs = await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 50000 }), m0 = monthStart(today); await admin('POST', '/transactions', { date: addMonths(m0, -3), description: 'Start', amount: 1, categoryId: cat('Grocery'), accountId: dbs.id });
    const a = await admin('GET', '/v1/forecast/12m'); for (const k of [1, 2, 3]) await admin('POST', '/transactions', { date: addMonths(m0, -k), description: 'Home', amount: 900, categoryId: cat('To Wife'), accountId: dbs.id });
    for (const k of [1, 2, 3]) await admin('POST', '/transactions', { type: 'transfer', date: addMonths(m0, -k), description: 'Own', amount: 700, categoryId: cat('Internal Transfer'), accountId: dbs.id }); expect((await admin('GET', '/v1/forecast/12m')).everyday - a.everyday).toBeCloseTo(900, 2);
  });
  it('learns who is family from one statement for the next', async () => {
    const dbs = await account(admin, { name: 'DBS', kind: 'bank' }); await account(admin, { name: 'OCBC', kind: 'bank' });
    const file = (n: number, a: number) => bankBook('30 Nov 2026', 5000, [[dmy(day(n)), 'FAST Payment / Receipt', ['PAYNOW TRANSFER 1234567', 'TO: MADE UP PERSON'], a], [dmy(day(n)), 'FAST Payment / Receipt', ['OCBC:123456789012:I-BANK', 'TRANSFER'], a + 1]]);
    const one = await upload(admin, dbs.id, 'a.pdf', await file(-40, 300)); expect(one.lines.map((l: any) => [l.type, l.category_id, l.needs_review])).toEqual([['expense', null, true], ['transfer', cat('Internal Transfer'), true]]);
    await admin('PATCH', `/imports/${one.id}/lines`, { ids: [one.lines[0].id], category_id: cat('To Wife'), type: 'transfer' }); await admin('PATCH', `/imports/${one.id}/lines`, { ids: [one.lines[1].id], approve: true }); await admin('POST', `/imports/${one.id}/commit`, { matchBalance: false });
    const two = await upload(admin, dbs.id, 'b.pdf', await file(-9, 350)); expect(two.lines.map((l: any) => [l.type, l.category_id, l.needs_review])).toEqual([['transfer', cat('To Wife'), false], ['transfer', cat('Internal Transfer'), false]]);
    await admin('POST', `/imports/${two.id}/commit`, { matchBalance: false }); expect((await admin('GET', `/transactions?account=${dbs.id}`)).map((t: any) => t.category).sort()).toEqual(['Internal Transfer', 'Internal Transfer', 'To Wife', 'To Wife']);
  });
});

describe('transfers between currencies', () => {
  const bal = async (id: string) => (await admin('GET', '/balances')).find((a: any) => a.id === id).balance;
  const pair = async () => [await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 5000 }), await account(admin, { name: 'Maybank', kind: 'bank', currency: 'MYR', opening_balance: 100 })];
  const send = (a: any, b: any, more = {}, code = 200) => admin('POST', '/transactions', { type: 'transfer', date: day(-5), description: 'To Malaysia', amount: 1000, currency: 'SGD', categoryId: cat('Internal Transfer'), accountId: a.id, transferAccountId: b.id, ...more }, code);
  const csv = (rows: [string, string, string][]) => 'Transaction Date,Description,Withdrawal,Deposit\n' + rows.map((r) => `${dmy(r[0])},${r[1]},${r[2].startsWith('-') ? `,${r[2].slice(1)}` : `${r[2]},`}`).join('\n');
  beforeEach(() => asSystem((c) => c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ('MYR', $1, 0.3, 'test')`, [day(-9)])));

  it('credits MYR at the entered amount, or the market rate when blank', async () => {
    const [sg, my] = await pair(), t = await send(sg, my, { receivedAmount: 3180 }); expect(t).toMatchObject({ received_amount: 3180, received_currency: 'MYR', converted_sgd_amount: 1000 });
    expect([await bal(sg.id), await bal(my.id)]).toEqual([4000, 3280]); expect(await spend(admin)).toBe(0);
    await admin('PATCH', `/transactions/${t.id}`, { receivedAmount: 3200 }); expect(await bal(my.id)).toBe(3300);
    await admin('PATCH', `/transactions/${t.id}`, { description: 'Renamed' }); expect(await bal(my.id)).toBe(3300);
    // A changed amount makes the old figure wrong, so it goes back to the market rate (0.3).
    await admin('PATCH', `/transactions/${t.id}`, { amount: 600 }); expect([await bal(sg.id), await bal(my.id)]).toEqual([4400, 2100]);
    expect(await admin('PATCH', `/transactions/${t.id}`, { type: 'expense', categoryId: cat('Grocery'), receivedAmount: 5 })).toMatchObject({ received_amount: null, transfer_account_id: null });
    await send(sg, my, { amount: -5, receivedAmount: 5 }, 422); expect((await admin('GET', `/fx?from=SGD&to=MYR&date=${today}`)).rate).toBeCloseTo(1 / 0.3, 6);
  });
  it('works from MYR to SGD, and ignores a received amount in the same currency', async () => {
    const [sg, my] = await pair(), t = await send(my, sg, { amount: 320, currency: 'MYR', receivedAmount: 100 }); expect(t.converted_sgd_amount).toBe(100); expect([await bal(sg.id), await bal(my.id)]).toEqual([5100, -220]);
    await admin('PATCH', `/transactions/${t.id}`, { receivedAmount: null }); expect(await bal(sg.id)).toBe(5096);
    const uob = await account(admin, { name: 'UOB', kind: 'bank' }); expect((await send(sg, uob, { receivedAmount: 7 })).received_amount).toBeNull(); expect(await bal(uob.id)).toBe(1000);
  });
  it('pays a MYR card from an SGD account', async () => {
    const [sg] = await pair(), card = await account(admin, { name: 'AmBank', currency: 'MYR', statement_day: 1, due_day: 20 }), month = addMonths(monthStart(today), -1);
    await admin('PATCH', `/card-bills/${card.id}/${month}`, { bank_amount: 320 }); await admin('POST', `/card-bills/${card.id}/${month}/pay`, { amount: 320, date: today, fromAccountId: sg.id, takenAmount: 101 });
    expect(await admin('GET', `/card-bills/${card.id}/${month}`)).toMatchObject({ paid: 320, remaining: 0 }); expect([await bal(sg.id), await bal(card.id)]).toEqual([4899, 320]);
  });
  it('matches both banks\' statements to one transfer, and rolls back', async () => {
    const [sg, my] = await pair(), t = await send(sg, my);
    const a = await upload(admin, sg.id, 'sg.csv', csv([[day(-5), 'To Malaysia', '1000.00']])); expect(a.lines[0]).toMatchObject({ action: 'merge', match_transaction_id: t.id }); await admin('POST', `/imports/${a.id}/commit`, {});
    const b = await upload(admin, my.id, 'my.csv', csv([[day(-4), 'INWARD REMITTANCE', '-3290.55']])); expect(b.lines[0]).toMatchObject({ action: 'merge', match_transaction_id: t.id, needs_review: true });
    await admin('PATCH', `/imports/${b.id}/lines`, { ids: [b.lines[0].id], approve: true }); await admin('POST', `/imports/${b.id}/commit`, {}); expect([await bal(sg.id), await bal(my.id)]).toEqual([4000, 3390.55]);
    // The next statement cannot use the same transfer again.
    const c = await upload(admin, my.id, 'my2.csv', csv([[day(-3), 'INWARD REMITTANCE 2', '-3290.55']])); expect(c.lines[0].action).toBe('create');
    await admin('POST', `/imports/${b.id}/rollback`); expect([await bal(sg.id), await bal(my.id)]).toEqual([4000, 3433.33]);
  });
  it('does not add a same-currency transfer twice', async () => {
    const [sg] = await pair(), uob = await account(admin, { name: 'UOB', kind: 'bank' }), t = await send(sg, uob);
    for (const [id, amount] of [[sg.id, '1000.00'], [uob.id, '-1000.00']]) { const i = await upload(admin, id, 'x.csv', csv([[day(-5), 'To Malaysia', amount]])); expect(i.lines[0].match_transaction_id).toBe(t.id); if (i.lines[0].needs_review) await admin('PATCH', `/imports/${i.id}/lines`, { ids: [i.lines[0].id], approve: true }); await admin('POST', `/imports/${i.id}/commit`, {}); }
    expect([await bal(sg.id), await bal(uob.id)]).toEqual([4000, 1000]);
  });
});
