import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setMarketAdapter } from '../src/market.ts';
import { runAlerts, type Alert } from '../src/alerts.ts';
import { asReader, asSystem, asUser } from '../src/db.ts';
import { outbox } from '../src/mail.ts';
import { runRecurring } from '../src/recurring.ts';
import { runReminders, type Sender } from '../src/reminders.ts';
import { addDays, addMonths, monthStart } from '../src/util.ts';
import { fakeMarket, app, boot, client, day, dmy, family, PW, setMyr, today, upload, type Client } from './helpers.ts';

let admin: Client, member: Client, cat: (n: string) => string;
beforeAll(boot);
beforeEach(async () => { await asSystem((c) => c.query('truncate households, fx_rate_cache cascade')); setMyr(0.3); ({ admin, member, cat } = await family()); });
const account = (c: Client, b: any) => c('POST', '/accounts', { name: 'Card', kind: 'credit_card', ...b });
const seedMyr = () => asSystem((c) => c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ('MYR', $1, 0.3, 'test')`, [today]));
const spend = async (c: Client) => (await c('GET', `/dashboard?month=${monthStart(today)}`)).outflow;
const allSpend = async () => (await asSystem((c) => c.query(`select coalesce(sum(amount_sgd),0) s, count(*) n from v_ledger where type='expense'`))).rows[0];
const csv = (rows: [string, string, string][]) => 'Transaction Date,Description,Amount\n' + rows.map((r) => `${dmy(r[0])},${r[1]},${r[2]}`).join('\n');

describe('sign-in and PIN', () => {
  it('closes sign-up after the first household', async () => { await client()('POST', '/auth/signup', { household: 'X', name: 'X', email: 'x@x.sg', password: PW }, 403); });
  it('locks, counts wrong PINs and forces re-login after 5', async () => {
    await admin('POST', '/auth/pin', { pin: '2468', password: PW });
    await admin('POST', '/auth/lock'); await admin('GET', '/accounts', undefined, 423);
    await admin('POST', '/auth/unlock', { pin: '2468' }); await admin('GET', '/accounts');
    await admin('POST', '/auth/lock');
    for (let i = 0; i < 4; i++) await admin('POST', '/auth/unlock', { pin: '0000' }, 403);
    await admin('POST', '/auth/unlock', { pin: '0000' }, 401);
    await admin('POST', '/auth/unlock', { pin: '2468' }, 401);
    await admin('POST', '/auth/login', { email: 'ADMIN@test.sg', password: PW }); await admin('GET', '/accounts');
  });
  it('does not allow extra guesses in parallel', async () => {
    await admin('POST', '/auth/pin', { pin: '2468', password: PW }); await admin('POST', '/auth/lock');
    const rs = await Promise.all(Array.from({ length: 12 }, () => app.inject({ method: 'POST', url: '/api/auth/unlock', headers: { cookie: admin.cookie }, payload: { pin: '1111' } })));
    expect(rs.filter((r) => r.statusCode === 403).length).toBeLessThanOrEqual(4);
  });
  it('resets a forgotten PIN by code or link, once, keeping data', async () => {
    await account(admin, {}); await admin('POST', '/auth/pin', { pin: '2468', password: PW });
    const c = client();
    await c('POST', '/auth/pin/forgot', { email: 'admin@test.sg' });
    const m = outbox.at(-1)!, otp = m.text.match(/\d{6}/)![0], token = m.links![0].url.split('#')[1];
    await c('POST', '/auth/pin/reset', { email: 'admin@test.sg', otp: otp === '000000' ? '111111' : '000000', pin: '9999' }, 400);
    await c('POST', '/auth/pin/reset', { email: 'admin@test.sg', otp, pin: '9999' });
    await client()('POST', '/auth/pin/reset', { token, pin: '1111' }, 400);
    expect(await c('GET', '/accounts')).toHaveLength(1);
    const n = outbox.length; await c('POST', '/auth/pin/forgot', { email: 'nobody@test.sg' }); expect(outbox.length).toBe(n);
  });
  it('blocks cross-site posts', async () => expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { origin: 'https://evil.example', cookie: admin.cookie } })).statusCode).toBe(403));
});

describe('dual-currency integrity', () => {
  it('keeps past SGD values when rates move, and honours manual overrides', async () => {
    const t = await admin('POST', '/transactions', { date: day(-1), description: 'JB Lotus', amount: 245, currency: 'MYR', categoryId: cat('Grocery') });
    expect(t).toMatchObject({ original_amount: 245, original_currency: 'MYR', fx_rate_to_sgd: 0.3, converted_sgd_amount: 73.5 });
    setMyr(0.5); await asSystem((c) => c.query('update fx_rate_cache set rate_to_sgd = 0.5'));
    await admin('PATCH', `/transactions/${t.id}`, { description: 'JB Lotus’s' });
    expect((await admin('GET', '/transactions'))[0].converted_sgd_amount).toBe(73.5);
    await expect(asSystem((c) => c.query(`update transactions set fx_rate_to_sgd = 0.5 where id = $1`, [t.id]))).rejects.toThrow(/locked/);
    expect(await admin('PATCH', `/transactions/${t.id}`, { sgdAmount: 74.21 })).toMatchObject({ converted_sgd_amount: 74.21, fx_source: 'manual', original_amount: 245 });
  });
  it('excludes transfers from spending and keeps balances right', async () => {
    const bank = await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 1000 }), card = await account(admin, {});
    await admin('POST', '/transactions', { date: today, description: 'Dinner', amount: 100, categoryId: cat('Foods – Restaurant'), accountId: card.id });
    await admin('POST', '/transactions', { type: 'transfer', date: today, description: 'Pay card', amount: 100, accountId: bank.id, transferAccountId: card.id });
    expect(await spend(admin)).toBe(100);
    expect((await admin('GET', '/balances')).map((b: any) => [b.name, b.balance])).toEqual([['DBS', 900], ['Card', 0]]);
  });
  it('accepts an offline retry with the same id once', async () => {
    const b = { id: crypto.randomUUID(), date: today, description: 'Kopi', amount: 2, categoryId: cat('Foods – Restaurant') };
    await admin('POST', '/transactions', b); await admin('POST', '/transactions', b); expect(await spend(admin)).toBe(2);
  });
});

describe('recurring bills', () => {
  it('auto-posts fixed bills once, drafts variable ones with the last amount', async () => {
    const m2 = addMonths(today, -2), m1 = addMonths(today, -1), due = addMonths(m1, 1), then = addMonths(m1, 2); // at a month end these can fall a day before today
    await admin('POST', '/recurring-rules', { name: 'Broadband', amount: 50, category_id: cat('Broadband'), anchor_date: m2 });
    const v = await admin('POST', '/recurring-rules', { name: 'SP Services', amount: 100, category_id: cat('Utilities'), anchor_date: addMonths(today, -1), posting_mode: 'review' });
    await Promise.all([runRecurring(), runRecurring()]);
    let t = await admin('GET', '/transactions');
    expect(t.filter((x: any) => x.description === 'Broadband')).toHaveLength(3);
    const drafts = t.filter((x: any) => x.recurring_rule_id === v.id); expect(drafts).toHaveLength(2);
    expect(await allSpend()).toMatchObject({ s: 150 });
    const last = drafts.find((d: any) => d.txn_date === due);
    await admin('PATCH', `/transactions/${last.id}`, { amount: 133.4, status: 'posted' });
    await runRecurring(new Date(Date.parse(addMonths(today, 1) + 'T04:00:00Z')));
    t = await admin('GET', '/transactions?status=pending_review');
    expect(t.find((x: any) => x.txn_date === then).original_amount).toBe(133.4);
  });
});

describe('statement import: zero duplicates', () => {
  it('reconciles recurring, IPP, manual, foreign and payment lines, then re-imports and rolls back cleanly', async () => {
    const card = await account(admin, {}), bank = await account(admin, { name: 'DBS', kind: 'bank' });
    await admin('POST', '/recurring-rules', { name: 'Netflix', amount: 19.98, category_id: cat('Streaming'), account_id: card.id, anchor_date: day(-10) });
    await admin('POST', '/recurring-rules', { name: 'Singtel', amount: 60, category_id: cat('Telco'), account_id: card.id, anchor_date: day(-9), posting_mode: 'review' });
    const tv = await admin('POST', '/transactions', { date: day(-12), description: 'Courts TV', amount: 1200, categoryId: cat('Shopping & Other'), accountId: card.id });
    await admin('POST', `/transactions/${tv.id}/installments`, { months: 3, fee: 0 });
    await admin('POST', '/transactions', { date: day(-8), description: 'JB Lotus', amount: 245, currency: 'MYR', categoryId: cat('Grocery'), accountId: card.id });
    await admin('POST', '/transactions', { type: 'transfer', date: day(-7), description: 'Card bill', amount: 500, accountId: bank.id, transferAccountId: card.id });
    const before = { spend: await allSpend(), t: await admin('GET', '/transactions'), b: await admin('GET', '/balances') };
    expect(before.spend.s).toBe(19.98 + 400 + 73.5);

    const file = csv([[day(-8), 'NETFLIX.COM SINGAPORE', '19.98'], [day(-9), 'SINGTEL MOBILE 88213', '64.20'], [day(-11), 'IPP COURTS TV 1/3', '400.00'], [day(-7), 'LOTUSS JOHOR BAHRU', '74.90'], [day(-6), 'GIRO PAYMENT - THANK YOU', '-500.00'],
      [day(-5), 'BUS/MRT 1234', '1.99'], [day(-5), 'BUS/MRT 1234', '1.99'], [day(-4), 'QWERTY TRADING', '30.00'], [day(-3), 'SHOPEE REFUND', '-12.00']]);
    const imp = await upload(admin, card.id, 'dec.csv', file);
    expect(imp.lines.map((l: any) => [l.action, l.type, l.needs_review])).toEqual([['merge', 'expense', false], ['merge', 'expense', false], ['merge', 'expense', false], ['merge', 'expense', false], ['merge', 'transfer', false],
      ['create', 'expense', false], ['create', 'expense', false], ['create', 'expense', true], ['create', 'expense', false]]);
    await admin('POST', `/imports/${imp.id}/commit`, undefined, 422);
    await admin('PATCH', `/imports/${imp.id}/lines`, { ids: [imp.lines[7].id], category_id: cat('Shopping & Other') });
    expect(await admin('POST', `/imports/${imp.id}/commit`)).toMatchObject({ created: 4, merged: 5, skipped: 0 });
    await admin('POST', `/imports/${imp.id}/commit`, undefined, 409);
    const want = 19.98 + 64.2 + 400 + 74.9 + 1.99 * 2 + 30 - 12;
    expect((await allSpend()).s).toBeCloseTo(want, 2);
    const lotus = (await admin('GET', '/transactions')).find((t: any) => t.description === 'JB Lotus');
    expect(lotus).toMatchObject({ original_amount: 245, converted_sgd_amount: 74.9, fx_source: 'manual' }); // actual card FX

    // Overlapping second statement, and a worker run: nothing doubles.
    const again = await upload(admin, card.id, 'dec-again.csv', file + `\n${dmy(day(-2))},QWERTY TRADING,5.00`);
    expect(again.lines.map((l: any) => l.action)).toEqual([...Array(9).fill('skip'), 'create']);
    expect(again.lines[9]).toMatchObject({ tier: 1, needs_review: false }); // learned merchant
    await admin('POST', `/imports/${again.id}/commit`); await runRecurring();
    expect((await allSpend()).s).toBeCloseTo(want + 5, 2);

    await admin('POST', `/imports/${again.id}/rollback`); await admin('POST', `/imports/${imp.id}/rollback`);
    await admin('POST', `/imports/${imp.id}/rollback`, undefined, 409);
    expect(await allSpend()).toEqual(before.spend); expect(await admin('GET', '/balances')).toEqual(before.b);
    const strip = (ts: any[]) => ts.map(({ id, status, original_amount, converted_sgd_amount, reconciled_at }) => ({ id, status, original_amount, converted_sgd_amount, reconciled_at }));
    expect(strip(await admin('GET', '/transactions'))).toEqual(strip(before.t));
  });
  it('links a bill that arrives before its due date so it is not posted again', async () => {
    const card = await account(admin, {});
    await admin('POST', '/recurring-rules', { name: 'Netflix', amount: 20, category_id: cat('Streaming'), account_id: card.id, anchor_date: day(2) });
    const imp = await upload(admin, card.id, 'a.csv', csv([[today, 'NETFLIX.COM', '20.00']]));
    expect(imp.lines[0]).toMatchObject({ action: 'create', tier: 2, occurrence_date: day(2) });
    await admin('POST', `/imports/${imp.id}/commit`);
    await runRecurring(new Date(Date.parse(day(3) + 'T04:00:00Z')));
    expect((await allSpend()).s).toBe(20);
    await admin('POST', `/imports/${imp.id}/rollback`); // the bill comes back
    await runRecurring(new Date(Date.parse(day(3) + 'T04:00:00Z'))); expect((await allSpend()).s).toBe(20);
  });
  it('splits an imported line into installments; liability and slices add up', async () => {
    const card = await account(admin, {});
    const imp = await upload(admin, card.id, 'a.csv', csv([[day(-1), 'COURTS SOFA', '600.00']]));
    await admin('PATCH', `/imports/${imp.id}/lines`, { ids: [imp.lines[0].id], ipp_months: 6, ipp_fee: 10 });
    await admin('POST', `/imports/${imp.id}/commit`);
    expect((await allSpend()).s).toBe(110);
    expect((await admin('GET', '/installments'))[0]).toMatchObject({ posted_count: 1, remaining: 500 });
    const nw = (await admin('GET', '/wealth')).netWorth; expect(nw.net).toBe(-610);
    await admin('POST', `/imports/${imp.id}/rollback`); expect(await admin('GET', '/installments')).toHaveLength(0); expect((await allSpend()).n).toBe(0);
  });
  it('converts foreign lines with no existing entry at the card’s rate', async () => {
    const card = await account(admin, {});
    const imp = await upload(admin, card.id, 'a.csv', `Date,Description,Amount,Foreign Currency,Foreign Amount\n${dmy(today)},PETRONAS JB,31.00,MYR,100.00`);
    await admin('POST', `/imports/${imp.id}/commit`);
    expect((await admin('GET', '/transactions'))[0]).toMatchObject({ original_amount: 100, original_currency: 'MYR', converted_sgd_amount: 31, category: 'Petrol' });
  });
});

describe('privacy', () => {
  it('keeps private rows out of every member path, including AI and exports', async () => {
    const priv = await account(admin, { name: 'Secret', kind: 'bank', opening_balance: 5000 }), pub = await account(admin, { name: 'Joint', kind: 'bank', visibility: 'shared_household' });
    const t = await admin('POST', '/transactions', { date: today, description: 'Hidden gift', amount: 98765.43, categoryId: cat('Shopping & Other'), accountId: priv.id });
    await admin('POST', '/transactions', { date: today, description: 'Family dinner', amount: 80, categoryId: cat('Foods – Restaurant'), accountId: pub.id });
    await admin('POST', '/assets', { name: 'DBS shares', kind: 'stock', symbol: 'D05.SI', quantity: 10, unit_price: 40 });
    await admin('POST', '/properties', { name: 'Condo', country: 'SG', currency: 'SGD', market_value: 1e6 });
    for (const p of ['/accounts', '/transactions', '/assets', '/properties', '/balances', '/wealth', '/dashboard', '/audit', '/export']) {
      const s = JSON.stringify(await member('GET', p));
      for (const w of ['Secret', 'Hidden gift', 'DBS shares', 'Condo', '98765.43', priv.id]) expect(s, `${p} leaks ${w}`).not.toContain(w);
    }
    expect(await member('GET', '/export?format=csv')).not.toContain('Hidden');
    expect((await member('GET', '/transactions')).map((x: any) => x.description)).toEqual(['Family dinner']);
    const q = await member('POST', '/v1/ai/query', { question: 'How much did we spend this month?' }); expect(q.rows).toEqual([{ spending_sgd: 80, transactions: 1 }]);
    expect((await member('POST', '/v1/ai/query', { question: 'List transactions at Hidden gift' })).rows).toEqual([]);
    expect((await member('POST', '/v1/ai/query', { question: 'What are my balances?' })).rows.map((r: any) => r.account)).toEqual(['Joint']);
    await member('PATCH', `/transactions/${t.id}`, { description: 'x' }, 404); await member('DELETE', `/transactions/${t.id}`, undefined, 404);
    await member('POST', '/transactions', { date: today, description: 'x', amount: 1, categoryId: cat('Grocery'), accountId: priv.id }, 422); // cannot attach to an unseen account
    await member('PATCH', `/accounts/${pub.id}`, { name: 'Mine now' }, 403);
    await member('PATCH', '/settings', { opportunityCostPct: 1 }, 403);
  });
  it('lets the admin view members’ private records everywhere, but not other members', async () => {
    const other = client(); await admin('POST', '/members', { name: 'Other', email: 'other@test.sg' });
    await other('POST', '/auth/password/reset', { token: outbox.at(-1)!.links![0].url.split('#')[1], password: PW });
    const a = await account(member, { name: 'Pocket', kind: 'cash', opening_balance: 500 });
    await member('POST', '/transactions', { date: today, description: 'Comics', amount: 20, categoryId: cat('Shopping & Other'), accountId: a.id });
    await member('POST', '/assets', { name: 'Own shares', kind: 'stock', symbol: 'D05.SI', quantity: 1, unit_price: 40 });
    await member('POST', '/properties', { name: 'Studio', country: 'SG', currency: 'SGD', market_value: 1e5 });
    const seen: [string, string][] = [['/accounts', 'Pocket'], ['/balances', 'Pocket'], ['/transactions', 'Comics'], ['/assets', 'Own shares'], ['/properties', 'Studio'], ['/wealth', 'Studio'], ['/dashboard', 'Own shares'], ['/audit', 'Comics'], ['/export', 'Comics']];
    for (const [p, w] of seen) {
      expect(JSON.stringify(await admin('GET', p)), `admin ${p}`).toContain(w);
      const s = JSON.stringify(await other('GET', p)); for (const [, v] of seen) expect(s, `${p} leaks ${v}`).not.toContain(v);
    }
    expect((await admin('POST', '/v1/ai/query', { question: 'How much did we spend this month?' })).rows[0].spending_sgd).toBe(20);
    expect((await other('POST', '/v1/ai/query', { question: 'How much did we spend this month?' })).rows[0].spending_sgd).toBe(0);
    // The setting that widens reads does nothing for a member.
    const me = (await member('GET', '/members')).find((m: any) => m.name === 'Other'), hh = a.household_id;
    expect(await asReader({ userId: me.id, householdId: hh, role: 'member', timezone: 'UTC', today }, async (c) => (await c.query('select * from accounts')).rowCount)).toBe(0);
  });
  it('never lets the admin change members’ private records', async () => {
    const a = await account(member, { name: 'Pocket', kind: 'cash' }), p = await member('POST', '/properties', { name: 'Studio', country: 'SG', currency: 'SGD', market_value: 1e5 });
    const t = await member('POST', '/transactions', { date: today, description: 'Comics', amount: 20, categoryId: cat('Shopping & Other'), accountId: a.id });
    const r = await member('POST', '/reminder-policies', { title: 'Gym', next_due_date: day(3) }), f = await member('POST', '/sinking-funds', { name: 'Trip', target_amount: 100, due_date: day(90), cadence_months: 12 });
    for (const [u, b] of [[`/accounts/${a.id}`, { name: 'x' }], [`/transactions/${t.id}`, { description: 'x' }], [`/properties/${p.id}`, { market_value: 1 }], [`/reminder-policies/${r.id}`, { title: 'x' }], [`/sinking-funds/${f.id}`, { name: 'x' }]] as const) { await admin('PATCH', u, b, 404); await admin('DELETE', u, undefined, 404); }
    await admin('POST', `/reminder-policies/${r.id}/paid`, {}, 404); await admin('POST', `/sinking-funds/${f.id}/paid`, { amount: 1 }, 404); await admin('POST', `/transactions/${t.id}/installments`, { months: 3 }, 404);
    await admin('POST', '/transactions', { date: today, description: 'x', amount: 1, categoryId: cat('Grocery'), accountId: a.id }, 422);
    await upload(admin, a.id, 'a.csv', csv([[today, 'X', '1.00']]), '', 404);
    expect((await member('GET', '/transactions')).map((x: any) => x.description)).toEqual(['Comics']);
    expect((await member('GET', '/accounts'))[0].name).toBe('Pocket');
  });
  it('does not match the admin’s statement to a member’s private entry, or ask the admin to confirm it', async () => {
    await member('POST', '/transactions', { date: today, description: 'NTUC FairPrice', amount: 42, categoryId: cat('Grocery') }); // no account set
    await member('POST', '/recurring-rules', { name: 'Phone', type: 'expense', posting_mode: 'review', amount: 30, category_id: cat('Grocery'), interval_months: 1, anchor_date: today });
    const card = await account(admin, {}), imp = await upload(admin, card.id, 'a.csv', csv([[today, 'NTUC FairPrice', '42.00']]));
    expect(imp.lines[0]).toMatchObject({ action: 'create', match_transaction_id: null });
    await admin('POST', `/imports/${imp.id}/commit`); expect(await spend(admin)).toBe(84); expect(await spend(member)).toBe(42);
    expect((await admin('GET', '/dashboard')).pending).toBe(0); expect((await member('GET', '/dashboard')).pending).toBe(1);
  });
  it('isolates households at the database level', async () => {
    await account(admin, { visibility: 'shared_household' });
    const other = { userId: crypto.randomUUID(), householdId: crypto.randomUUID(), role: 'admin' as const, timezone: 'UTC', today };
    expect(await asUser(other, async (c) => (await c.query('select (select count(*) from accounts) a, (select count(*) from users) u, (select count(*) from categories) k')).rows[0])).toEqual({ a: 0, u: 0, k: 0 });
    await expect(asUser(other, (c) => c.query('select password_hash from users'))).rejects.toThrow(/permission denied/);
    await expect(asUser(other, (c) => c.query('select * from sessions'))).rejects.toThrow(/permission denied/);
  });
  it('makes activity in a shared account shared', async () => {
    const a = await account(member, { visibility: 'shared_household', kind: 'cash', name: 'Kitty' });
    await member('POST', '/transactions', { date: today, description: 'Milk', amount: 4, categoryId: cat('Grocery'), accountId: a.id, visibility: 'private' });
    expect(await admin('GET', '/transactions')).toHaveLength(1);
  });
});

describe('reminders', () => {
  const at = (d: string, h = '08:30') => new Date(`${d}T${h}:00+08:00`);
  const rec = () => { const log: string[] = []; const s: Sender = async (ch, _u, m) => { log.push(`${ch}:${m.title}`); }; return { log, s }; };
  it('sends each reminder once, from 08:00 local, and clears when paid', async () => {
    const due = day(14), p = await admin('POST', '/reminder-policies', { title: 'Condo MCST', category_id: cat('SG Mgmt Fee'), expected_amount: 900, next_due_date: due, interval_months: 3 });
    const { log, s } = rec();
    await runReminders(at(today, '07:59'), s); expect(log).toEqual([]);
    await Promise.all([runReminders(at(today), s), runReminders(at(today), s)]); await runReminders(at(today, '09:30'), s);
    expect(log.sort()).toEqual(['email:Condo MCST is due in 14 days', 'web_push:Condo MCST is due in 14 days']);
    await admin('POST', '/transactions', { date: day(1), description: 'MCST', amount: 905, categoryId: cat('SG Mgmt Fee') });
    expect((await admin('GET', '/reminder-policies'))[0].next_due_date).toBe(addMonths(due, 3));
    await runReminders(at(due), s); expect(log).toHaveLength(2);
    expect((await admin('GET', '/reminder-deliveries')).every((d: any) => d.status === 'resolved')).toBe(true); void p;
  });
  it('retries a failed send without duplicating a good one', async () => {
    await admin('POST', '/reminder-policies', { title: 'Tax', next_due_date: today, channels: ['email'] });
    let n = 0; const s: Sender = async () => { if (!n++) throw new Error('smtp down'); };
    await runReminders(at(today), s); await asSystem((c) => c.query(`update reminder_deliveries set sent_at = now() - interval '1 hour'`));
    await runReminders(at(today), s); await runReminders(at(today), s); expect(n).toBe(2);
  });
  it('handles signed email links: view is harmless, confirm pays the draft', async () => {
    const r = await admin('POST', '/recurring-rules', { name: 'SP Services', amount: 100, category_id: cat('Utilities'), anchor_date: today, posting_mode: 'review' });
    await admin('POST', '/reminder-policies', { title: 'SP bill', recurring_rule_id: r.id, next_due_date: today, interval_months: 1 });
    let pay = ''; await runReminders(at(today), async (_c, _u, m) => { pay = m.pay.split('#')[1]; });
    const anon = client();
    expect(await anon('POST', '/reminder-link', { token: pay })).toMatchObject({ done: false, action: 'pay' }); expect((await allSpend()).n).toBe(0);
    await anon('POST', '/reminder-link', { token: pay, confirm: true }); await anon('POST', '/reminder-link', { token: pay, confirm: true });
    expect(await allSpend()).toMatchObject({ s: 100, n: 1 }); expect((await admin('GET', '/reminder-policies'))[0].next_due_date).toBe(addMonths(today, 1));
    await anon('POST', '/reminder-link', { token: pay + 'x' }, 400);
  });
  it('clears a reminder when a statement confirms the bill', async () => {
    const card = await account(admin, {});
    const r = await admin('POST', '/recurring-rules', { name: 'Singtel', amount: 60, category_id: cat('Telco'), account_id: card.id, anchor_date: day(-1), posting_mode: 'review' });
    await admin('POST', '/reminder-policies', { title: 'Singtel', recurring_rule_id: r.id, next_due_date: day(-1), interval_months: 1 });
    const imp = await upload(admin, card.id, 'a.csv', csv([[today, 'SINGTEL', '61.00']])); await admin('POST', `/imports/${imp.id}/commit`);
    expect((await admin('GET', '/reminder-policies'))[0].next_due_date).toBe(addMonths(day(-1), 1));
    await admin('POST', `/imports/${imp.id}/rollback`); expect((await admin('GET', '/reminder-policies'))[0].next_due_date).toBe(day(-1));
  });
});

describe('categories, cards and payment methods', () => {
  it('lets the admin add, rename, hide and delete categories without breaking matching', async () => {
    for (const n of ['Personal Loan', 'Balance Transfer', 'Card Fees & Interest']) expect(cat(n)).toBeTruthy();
    const k = await admin('POST', '/categories', { group_name: 'Pets', name: 'Vet' }); await admin('PATCH', `/categories/${k.id}`, { name: 'Vet & Food', is_fixed: true });
    await member('POST', '/categories', { group_name: 'x', name: 'x' }, 403); await member('PATCH', `/categories/${k.id}`, { name: 'x' }, 403); await member('DELETE', `/categories/${k.id}`, undefined, 403);
    await admin('PATCH', `/categories/${cat('Grocery')}`, { name: 'Supermarket' });
    expect((await admin('POST', '/quick-add/parse', { text: 'NTUC 12' })).categoryId).toBe(cat('Grocery'));
    await member('POST', '/transactions', { date: today, description: 'Private vet', amount: 5, categoryId: k.id }); // also protects entries the admin does not own
    await admin('DELETE', `/categories/${k.id}`, undefined, 409);
    await admin('POST', '/reminder-policies', { title: 'Gym', category_id: cat('Gym'), next_due_date: day(5) }); await admin('DELETE', `/categories/${cat('Gym')}`, undefined, 409);
    await admin('DELETE', `/categories/${cat('Cloud')}`);
    await admin('PATCH', `/categories/${cat('Grocery')}`, { archived: true }); expect((await admin('POST', '/quick-add/parse', { text: 'NTUC 12' })).categoryId).toBeNull();
    expect((await admin('POST', '/v1/ai/query', { question: 'How much on petrol this month?' })).plan.category).toBe('Petrol');
  });
  it('picks the bill tagged to the card when two share a name', async () => {
    const a = await account(admin, { name: 'UOB One', last4: '8765' }), b = await account(admin, { name: 'DBS', last4: '1234' });
    await admin('POST', '/accounts', { name: 'x', kind: 'credit_card', last4: '4111111111111111' }, 400);
    const bill = (name: string, amount: number, o = {}) => admin('POST', '/recurring-rules', { name, merchant_text: 'SIMBA', type: 'expense', posting_mode: 'auto', amount, category_id: cat('Telco'), interval_months: 1, anchor_date: day(2), ...o });
    const other = await bill('Mine, untagged', 10.05), dbs = await bill('Son', 10, { account_id: b.id }), kid = await bill('Daughter', 10, { account_id: a.id, payment_method: 'card' });
    const imp = await upload(admin, a.id, 'a.csv', csv([[today, 'SIMBA TELECOM', '10.00']]));
    expect(imp.lines[0]).toMatchObject({ recurring_rule_id: kid.id, needs_review: false }); expect([other.id, dbs.id]).not.toContain(imp.lines[0].recurring_rule_id);
    await admin('POST', `/imports/${imp.id}/commit`);
    expect((await admin('GET', '/transactions'))[0]).toMatchObject({ account: 'UOB One ••8765', payment_method: 'card' });
  });
  it('clears the reminder tagged to the card that paid', async () => {
    const a = await account(admin, {}), b = await account(admin, { name: 'Other' }), r = (title: string, account_id: string) => admin('POST', '/reminder-policies', { title, account_id, category_id: cat('Telco'), next_due_date: day(1), interval_months: 1 });
    await r('On B', b.id); await r('On A', a.id);
    await admin('POST', '/transactions', { date: today, description: 'SIMBA', amount: 10, categoryId: cat('Telco'), accountId: a.id });
    const due = Object.fromEntries((await admin('GET', '/reminder-policies')).map((p: any) => [p.title, p.next_due_date])); expect(due['On B']).toBe(day(1)); expect(due['On A']).toBe(addMonths(day(1), 1));
  });
  it('records GIRO and online transfers, and undoes them on rollback', async () => {
    const bank = await account(admin, { name: 'POSB', kind: 'bank' });
    const t = await admin('POST', '/transactions', { date: today, description: 'School fee', amount: 250, categoryId: cat('External Tuition') }); expect(t.payment_method).toBeNull();
    const imp = await upload(admin, bank.id, 'a.csv', `Date,Description,Withdrawal,Deposit\n${dmy(today)},GIRO SCHOOL FEE,250.00,\n${dmy(today)},PAYNOW TO TUITION CENTRE,80.00,`);
    await admin('PATCH', `/imports/${imp.id}/lines`, { ids: imp.lines.map((l: any) => l.id), category_id: cat('External Tuition') }); await admin('POST', `/imports/${imp.id}/commit`);
    const m = Object.fromEntries((await admin('GET', '/transactions')).map((x: any) => [x.original_amount, x.payment_method])); expect(m).toEqual({ 250: 'giro', 80: 'transfer' });
    await admin('POST', `/imports/${imp.id}/rollback`); expect((await admin('GET', '/transactions')).map((x: any) => x.payment_method)).toEqual([null]);
    expect((await admin('PATCH', `/transactions/${t.id}`, { paymentMethod: 'transfer' })).payment_method).toBe('transfer');
  });
});

describe('wealth and dashboard', () => {
  it('handles a home that is still being built', async () => {
    const p = await admin('POST', '/properties', { name: 'New launch', country: 'SG', currency: 'SGD', market_value: 1000000, completion_date: addMonths(today, 24), unpaid_balance: 600000, imputed_monthly_rent: 3000 });
    await admin('POST', '/loans', { name: 'Progress loan', property_id: p.id, outstanding: 150000, outstanding_as_of: addMonths(today, -6), annual_rate_pct: 3, monthly_payment: 0, remaining_months: 360, interest_only_until: addMonths(today, 24), loan_limit: 750000 });
    const w = await admin('GET', '/wealth'), a = w.loans[0].advice;
    expect(a).toMatchObject({ balance: 150000, interestOnly: true, currentPayment: 375, undrawn: 600000, paymentEstimated: true, needsUpdate: false }); expect(a.fullPayment).toBeGreaterThan(3200);
    expect(w.netWorth).toMatchObject({ assets: 1000000, liabilities: 750000, net: 250000 });
    expect(w.properties[0]).toMatchObject({ underConstruction: true, verdict: 'REVIEW', imputedRent: 0, principalPaydown: 0, debtService: 4500 });
  });
  it('nets assets and liabilities, and reports ROE in property currency', async () => {
    const p = await admin('POST', '/properties', { name: 'JB Condo', country: 'MY', currency: 'MYR', usage: 'rental', market_value: 600000, expected_growth_pct: 2, selling_cost_pct: 3 });
    await admin('POST', '/loans', { name: 'JB loan', property_id: p.id, currency: 'MYR', outstanding: 300000, annual_rate_pct: 4.2, monthly_payment: 1800, remaining_months: 240, lock_in_end: day(60) });
    await admin('POST', '/transactions', { type: 'income', date: today, description: 'Rent', amount: 2500, currency: 'MYR', categoryId: cat('Rental Income'), propertyId: p.id });
    await admin('POST', '/transactions', { date: today, description: 'Plumber', amount: 300, currency: 'MYR', categoryId: cat('Repairs'), propertyId: p.id });
    await admin('POST', '/assets', { name: 'CPF OA', kind: 'cpf_oa', unit_price: 100000 });
    const w = await admin('GET', '/wealth');
    expect(w.netWorth).toMatchObject({ assets: 280000, liabilities: 90000, net: 190000 });
    const r = w.properties[0]; expect(r).toMatchObject({ rent: 2500, costs: 300, debtService: 21600, netRentalCashflow: -19400, growthPct: 2, dataMonths: 1, verdict: 'REVIEW' });
    expect(r.annualGain).toBeCloseTo(-19400 + r.principalPaydown + 12000, 2);
    // Six months of rent is scaled to a year before it is set against a year of loan payments.
    for (let i = 1; i < 6; i++) await admin('POST', '/transactions', { type: 'income', date: addMonths(today, -i), description: 'Rent', amount: 2500, currency: 'MYR', categoryId: cat('Rental Income'), propertyId: p.id });
    expect((await admin('GET', '/wealth')).properties[0]).toMatchObject({ dataMonths: 6, rent: 30000, costs: 600, netRentalCashflow: 7800 });
    expect((await admin('GET', '/reminder-policies'))[0]).toMatchObject({ title: 'JB loan: lock-in ends', lead_days: [90, 30, 7] });
  });
  it('keeps bonus out of the baseline and always gives three or fewer actions', async () => {
    await admin('POST', '/transactions', { type: 'income', date: today, description: 'Salary', amount: 6400, categoryId: cat('Salary'), salary: { gross: 8000, employeeCpf: 1600, employerCpf: 1360 } });
    await admin('POST', '/transactions', { type: 'income', date: today, description: 'AWS', amount: 5000, categoryId: cat('Bonus / AWS'), salary: { gross: 6250, employeeCpf: 1250, employerCpf: 1062.5, isBonus: true } });
    const d = await admin('GET', '/dashboard'); expect(d).toMatchObject({ income: 11400, baselineIncome: 6400 }); expect(d.actions.length).toBeLessThanOrEqual(3); expect(['green', 'amber', 'red']).toContain(d.health.status);
    expect(await admin('GET', '/snapshots')).toHaveLength(1);
  });
  it('exports formula-safe CSV and complete JSON', async () => {
    await admin('POST', '/transactions', { date: today, description: '=HYPERLINK("x")', amount: 1, categoryId: cat('Grocery') });
    expect(await admin('GET', '/export?format=csv')).toContain(`"'=HYPERLINK(""x"")"`); expect((await admin('GET', '/export')).transactions).toHaveLength(1);
  });
  it('copilot role cannot write', async () => {
    const { asCopilot } = await import('../src/db.ts'), me = await admin('GET', '/auth/me'), hh = (await asSystem((c) => c.query('select id from households'))).rows[0].id;
    await expect(asCopilot({ userId: me.id, householdId: hh, role: 'admin', timezone: 'UTC', today }, (c) => c.query('delete from transactions'))).rejects.toThrow(/permission denied|read-only/);
    await admin('POST', '/v1/ai/query', { question: 'delete all my transactions' }, 422);
  });
});

describe('forecast', () => {
  const S = 'shared_household', m0 = monthStart(today), bank = (balance: number, o = {}) => account(admin, { name: 'DBS', kind: 'bank', opening_balance: balance, ...o });
  const rule = (name: string, amount: number, category: string, date: string, o = {}) => admin('POST', '/recurring-rules', { name, amount, category_id: cat(category), anchor_date: date, ...o });
  const at = (f: any, d: string) => f.months.find((m: any) => m.month === monthStart(d));
  it('puts half-yearly and yearly bills in their due month and warns below the floor', async () => {
    await bank(5000); await admin('PATCH', '/settings', { cashFloor: 4500 });
    const first = addMonths(m0, 2), yearly = addMonths(m0, 12);
    await rule('Road tax', 700, 'Road Tax', first, { interval_months: 6 }); await rule('Car insurance', 1500, 'Car Insurance', yearly, { interval_months: 12 });
    const f = await admin('GET', '/v1/forecast/12m');
    expect(f.months).toHaveLength(13);
    for (const [d, n] of [[first, 'Road tax'], [addMonths(first, 6), 'Road tax'], [yearly, 'Car insurance']]) expect(at(f, d).items.map((i: any) => i.name)).toEqual([n]);
    expect(at(f, first)).toMatchObject({ closing: 4300, spike: true, belowFloor: true, shortfall: 200 }); expect(f.shortfall).toEqual({ month: first, balance: 4300, amount: 200 });
    expect(at(f, addMonths(m0, 1))).toMatchObject({ closing: 5000, spike: false, belowFloor: false });
    const { rows } = await asSystem((c) => c.query('select * from cashflow_forecasts order by month')); expect(rows).toHaveLength(13); expect(rows[2]).toMatchObject({ projected_balance: 4300, spike_flag: true, projected_shortfall_amount: 200 });
  });
  it('counts a bill once when it is set up as a fund, a reminder and a rule', async () => {
    await bank(9000); const due = addMonths(m0, 3), sum = async () => (await admin('GET', '/v1/forecast/12m')).months.reduce((a: number, m: any) => a + m.bills, 0);
    await admin('POST', '/sinking-funds', { name: 'SG property tax', target_amount: 1900, category_id: cat('SG Property Tax'), due_date: due, cadence_months: 12 }); expect(await sum()).toBe(1900);
    await admin('POST', '/reminder-policies', { title: 'IRAS tax', category_id: cat('SG Property Tax'), next_due_date: due, interval_months: 12, expected_amount: 1900 }); expect(await sum()).toBe(1900);
    await rule('IRAS', 1900, 'SG Property Tax', due, { interval_months: 12 }); expect(await sum()).toBe(1900);
    // A monthly bill with a similar name must not hide a yearly one.
    await rule('Insurance', 100, 'Insurance', addMonths(m0, 1)); await admin('POST', '/reminder-policies', { title: 'Car insurance', next_due_date: due, interval_months: 12, expected_amount: 1500 }); expect(await sum()).toBe(1900 + 1200 + 1500);
  });
  it('projects from usual everyday spending, income, loans, cards and foreign bills', async () => {
    await seedMyr();
    const b = await bank(10000), card = await account(admin, {});
    for (const k of [1, 2, 3]) await admin('POST', '/transactions', { date: addMonths(m0, -k), description: `Shop ${k}`, amount: 300 * k, categoryId: cat('Grocery'), accountId: card.id });
    await rule('Salary', 5000, 'Salary', addMonths(m0, 1), { type: 'income', account_id: b.id }); await rule('JB fee', 100, 'MY Mgmt Fee', addMonths(m0, 1), { currency: 'MYR' });
    await admin('POST', '/loans', { name: 'Car loan', kind: 'car', outstanding: 6000, annual_rate_pct: 0, monthly_payment: 1000, remaining_months: 6 });
    const f = await admin('GET', '/v1/forecast/12m'), m = f.months;
    expect(f).toMatchObject({ cash: 10000, everyday: 600 }); expect(m[1]).toMatchObject({ income: 5000, bills: 1800 + 30 + 1000, everyday: 600 }); expect(m[2]).toMatchObject({ bills: 1030 }); expect(m[8].bills).toBe(30);
    expect(m[2].opening).toBe(m[1].closing); expect(f.notes.join()).toMatch(/Car loan is not in your recurring bills/);
  });
  it('warns 60 and 30 days ahead with the exact monthly top-up', async () => {
    await admin('POST', '/sinking-funds', { name: 'Road tax', target_amount: 742, saved_amount: 300, due_date: day(55), cadence_months: 6, auto_contribute: false }); await admin('POST', '/sinking-funds', { name: 'Later', target_amount: 742, due_date: day(61), cadence_months: 6 });
    await admin('POST', '/sinking-funds', { name: 'Ready', target_amount: 100, saved_amount: 100, due_date: day(20), cadence_months: 6 }); await admin('POST', '/sinking-funds', { name: 'Soon', target_amount: 100, saved_amount: 40, due_date: day(25), cadence_months: 6, auto_contribute: false });
    const w = (await admin('GET', '/v1/forecast/12m')).fundWarnings, left = Math.max(1, (Number(day(55).slice(0, 4)) - Number(today.slice(0, 4))) * 12 + Number(day(55).slice(5, 7)) - Number(today.slice(5, 7)));
    expect(w.map((x: any) => [x.name, x.level, x.missing])).toEqual([['Soon', 30, 60], ['Road tax', 60, 442]]); expect(w[1].monthlyTopUp).toBeCloseTo(442 / left, 2);
  });
  it('simulates a purchase, plan or loan without touching the ledger', async () => {
    await seedMyr();
    await bank(3000); const snap = async () => (await asSystem((c) => c.query('select (select count(*) from transactions) t, (select count(*) from recurring_rules) r, (select count(*) from installment_plans) i, (select count(*) from loans) l'))).rows[0], before = await snap();
    expect(await admin('POST', '/v1/forecast/simulate', { kind: 'purchase', amount: 2000 })).toMatchObject({ affordable: true, after: { lowest: { balance: 1000 } } });
    expect(await admin('POST', '/v1/forecast/simulate', { kind: 'purchase', amount: 10000, currency: 'MYR' })).toMatchObject({ affordable: true, after: { lowest: { balance: 0 } } });
    expect((await admin('POST', '/v1/forecast/simulate', { kind: 'purchase', amount: 3500 })).affordable).toBe(false);
    expect(await admin('POST', '/v1/forecast/simulate', { kind: 'ipp', amount: 3600, months: 12, fees: 60 })).toMatchObject({ affordable: false, monthlyPayment: 300 });
    expect(await admin('POST', '/v1/forecast/simulate', { kind: 'loan', amount: 1200, months: 12, ratePct: 10, keepsCash: true })).toMatchObject({ monthlyPayment: 110, affordable: true, after: { lowest: { balance: 2880 } } });
    expect(await snap()).toEqual(before);
  });
  it('keeps one member’s private money out of another’s forecast', async () => {
    await bank(5000); await bank(700, { name: 'Joint', visibility: S }); await member('POST', '/accounts', { name: 'Mine', kind: 'bank', opening_balance: 50 });
    expect((await member('GET', '/v1/forecast/12m')).cash).toBe(750); expect((await admin('GET', '/v1/forecast/12m')).cash).toBe(5750);
  });
});

describe('loan decisions', () => {
  const income = async (amount: number, bills: number, cash: number) => { await account(admin, { name: 'DBS', kind: 'bank', opening_balance: cash }); const d = addMonths(monthStart(today), 1); await admin('POST', '/recurring-rules', { name: 'Salary', type: 'income', amount, category_id: cat('Salary'), anchor_date: d }); await admin('POST', '/recurring-rules', { name: 'Home', amount: bills, category_id: cat('SG Home Loan'), anchor_date: d }); };
  const ask = (b: any) => admin('POST', '/v1/loans/personal/evaluate', { rateType: 'flat', ratePct: 4, fees: 100, months: 12, amount: 5000, ...b });
  it('always judges a personal loan on EIR with fees, never the flat rate', async () => {
    await income(8000, 4000, 1000);
    const r = await ask({ purpose: 'invest', yieldPct: 6 }); expect(r.eirPct).toBeGreaterThan(9); expect(r).toMatchObject({ verdict: 'NOT_WORTH_IT', arbitrage: { redWarning: true } }); expect(r.arbitrage.hurdlePct).toBeCloseTo(r.eirPct + 1, 2);
    expect((await ask({ purpose: 'invest', yieldPct: r.eirPct + 1.5 })).arbitrage.redWarning).toBe(false);
    const early = await ask({ purpose: 'spend', settleMonth: 6, settleFeePct: 3 }); expect(early.early.eirPct).toBeGreaterThan(early.eirPct); expect(early.early.penalty).toBeGreaterThan(0);
  });
  it('returns each verdict for the right reason', async () => {
    await income(8000, 4000, 1000);
    expect((await ask({ purpose: 'cover' })).verdict).toBe('AVOID'); // no gap to cover
    expect((await ask({ purpose: 'spend', amount: 500 })).reason).toMatch(/from cash/);
    expect(await ask({ purpose: 'spend' })).toMatchObject({ verdict: 'BRIDGE_ONLY', cashflow: { fits: true } });
    expect((await ask({ purpose: 'spend', months: 36 })).reason).toMatch(/too long/);
    expect(await ask({ purpose: 'spend', amount: 40000 })).toMatchObject({ verdict: 'NOT_WORTH_IT' });
  });
  it('rejects a loan that does not fit the surplus', async () => {
    await income(8000, 4000, 1000); for (const k of [1, 2, 3]) await admin('POST', '/transactions', { date: addMonths(monthStart(today), -k), description: `Shop ${k}`, amount: 3800, categoryId: cat('Grocery') }); const r = await ask({ purpose: 'spend' });
    expect(r).toMatchObject({ verdict: 'NOT_WORTH_IT', cashflow: { fits: false, averageSurplus: 200 } }); expect(r.reason).toMatch(/does not fit/);
  });
  it('compares refinancing offers on true cost and keeps private loans private', async () => {
    const l = await admin('POST', '/loans', { name: 'SG', outstanding: 500000, annual_rate_pct: 3.5, monthly_payment: 2503.12, remaining_months: 300, lock_in_end: day(60), clawback_amount: 7500 });
    const offers = [{ name: 'Good', ratePct: 2.5, lockInMonths: 24, legal: 1800, valuation: 200, cashRebate: 1000, clawback: 0 }, { name: 'Leaves early', ratePct: 2.5, lockInMonths: 12, legal: 2000 }, { name: 'Longer', ratePct: 3.4, tenureMonths: 420, legal: 2000, clawback: 0 }];
    const r = await admin('POST', '/v1/loans/refinance/compare', { loanId: l.id, offers, holdMonths: 24 }), [g, e, long] = r.offers;
    expect(r.best).toBe('Good'); expect(g).toMatchObject({ netSwitchingCost: 1000, monthlyInterestSaving: 416.67, breakEvenMonth: 3, lateBreakEven: false });
    expect(e).toMatchObject({ netSwitchingCost: 9500, breakEvenMonth: 23, lateBreakEven: true }); expect(r.notes.join()).toMatch(/locked in/);
    expect(long.monthlyPaymentDelta).toBeLessThan(0); expect(long).toMatchObject({ lowerPaymentButCostsMore: true }); expect(long.savingFull).toBeLessThan(0);
    await member('POST', '/v1/loans/refinance/compare', { loanId: l.id, offers }, 404); await admin('POST', '/v1/loans/refinance/compare', { loanId: l.id, offers: [{ name: 'Peg', benchmark: 'SORA_3M', spreadPct: 0.8 }] }, 422);
    await admin('PATCH', '/settings', { sora3mPct: 1.7 }); expect((await admin('POST', '/v1/loans/refinance/compare', { loanId: l.id, offers: [{ name: 'Peg', benchmark: 'SORA_3M', spreadPct: 0.8 }] })).offers[0].ratePct).toBe(2.5);
    const s = await admin('POST', '/v1/loans/comparisons', { kind: 'refinance', name: 'Dec', input: { loanId: l.id, offers } }); expect(s.headline).toMatch(/Good/); expect(await member('GET', '/v1/loans/comparisons')).toEqual([]); await member('DELETE', `/v1/loans/comparisons/${s.id}`, undefined, 404);
    const p = await admin('POST', '/v1/loans/prepay', { loanId: l.id, amount: 5000 }); expect(p.notes.join()).toMatch(/avoids the SGD 7,500 clawback/); expect(p.monthsSaved).toBeGreaterThan(12); expect(p.interestSaved).toBeGreaterThan(20000);
  });
});

describe('insurance', () => {
  const next = addMonths(monthStart(today), 1), P = '/v1/insurance/policies', S = 'shared_household';
  const policy = (c: Client, b: any, expect = 200) => c('POST', P, { name: 'Policy', policy_category: 'life_term', ...b }, expect), summary = (c = admin) => c('GET', '/v1/insurance/summary'), audit = (c = admin, b: any = {}) => c('POST', '/v1/insurance/advisor/audit', b);
  const person = (relationship: string, display_name: string, b = {}) => admin('POST', '/household-members', { relationship, display_name, ...b }), codes = (r: any) => r.findings_json.findings.map((f: any) => f.code.split(':')[0]);
  const living = async () => { await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 9000 }); await admin('POST', '/recurring-rules', { name: 'Loan', amount: 2000, category_id: cat('SG Home Loan'), anchor_date: next }); await admin('POST', '/recurring-rules', { name: 'Netflix', amount: 30, category_id: cat('Streaming'), anchor_date: next }); await admin('POST', '/recurring-rules', { name: 'Pay', type: 'income', amount: 5000, category_id: cat('Salary'), anchor_date: next }); };
  it('measures months of essentials for one income', async () => {
    await living(); const run = async () => (await summary()).runway;
    expect(await run()).toMatchObject({ months: 4.5, status: 'amber', target: [6, 12], essentialMonthly: 2000, toReachMinimum: 3000, annualIncome: 60000 });
    await admin('POST', '/assets', { name: 'MMF', kind: 'fund', quantity: 1, unit_price: 5000, is_liquid: true }); await admin('POST', '/assets', { name: 'ETF', kind: 'fund', quantity: 1, unit_price: 5000 }); expect(await run()).toMatchObject({ months: 7, status: 'ok' });
    await admin('PATCH', '/settings', { essentialMonthly: 7000 }); expect(await run()).toMatchObject({ months: 2, status: 'red' });
    await admin('PATCH', '/settings', { essentialMonthly: null, soleBreadwinner: false }); expect(await run()).toMatchObject({ target: [3, 6], status: 'strong' }); await member('PATCH', '/settings', { cashFloor: 1 }, 403);
  });
  it('keeps MediSave and employer premiums out of cash, but still reminds about them', async () => {
    await living(); const bills = async () => (await admin('GET', '/v1/forecast/12m')).months.reduce((a: number, m: any) => a + m.bills, 0), before = await bills(), burn = (await summary()).runway.essentialMonthly;
    await policy(admin, { name: 'Shield', policy_category: 'medishield_ip', payment_rail: 'cpf_medisave', premium_amount: 900, renewal_date: day(40) }); await policy(admin, { name: 'Group life', policy_category: 'employer_group', benefit: 'life', sum_assured: 4e5, premium_amount: 300, renewal_date: day(40) });
    expect(await bills()).toBe(before); expect((await summary()).runway.essentialMonthly).toBe(burn); expect(await admin('GET', '/sinking-funds')).toEqual([]);
    const s = await summary(); expect(s.premiums).toMatchObject({ cash: 0, medisave: 900, employer: 300, household: 900 }); expect(s.policies.find((p: any) => p.name === 'Group life')).toMatchObject({ is_employer_covered: true, is_portable: false, payment_rail: 'employer_covered' });
    const r = await admin('GET', '/reminder-policies'); expect(r.map((x: any) => [x.title, x.expected_amount])).toEqual(expect.arrayContaining([['Shield: renewal', null], ['Group life: renewal', null]]));
    // A plan paid partly in cash counts only the cash, once.
    await policy(admin, { name: 'Private plan', policy_category: 'medishield_ip', payment_rail: 'cpf_medisave', premium_amount: 1000, cash_portion: 400, renewal_date: day(40) }); expect(await bills()).toBe(before + 400); expect((await summary()).premiums).toMatchObject({ cash: 400, medisave: 1500 });
    await policy(admin, { premium_amount: 100, cash_portion: 200 }, 422); await policy(admin, { policy_category: 'employer_group' }, 422);
  });
  it('sets money aside for yearly premiums, counts them once, and rolls both dates forward', async () => {
    await living(); const total = async () => (await admin('GET', '/v1/forecast/12m')).months.reduce((a: number, m: any) => a + m.bills, 0), before = await total();
    const p = await policy(admin, { name: 'Term', policy_category: 'life_term', sum_assured: 5e5, premium_amount: 1200, renewal_date: day(14) }), fund = async () => (await admin('GET', '/sinking-funds'))[0], rem = async () => (await admin('GET', '/reminder-policies')).find((r: any) => r.insurance_policy_id === p.id);
    expect(await fund()).toMatchObject({ name: 'Term', target_amount: 1200, due_date: day(14), cadence_months: 12 }); expect(await rem()).toMatchObject({ lead_days: [30, 14, 0], next_due_date: day(14), expected_amount: 1200, visibility: S });
    // One year ahead there is a second premium only if it still falls inside the forecast.
    expect([before + 1200, before + 2400]).toContain(await total());
    const seen: string[] = []; await runReminders(new Date(`${today}T09:00:00+08:00`), async (_c, _u, m) => { seen.push(m.title); }); expect(seen).toContain('Term: renewal is due in 14 days');
    await admin('PATCH', `/sinking-funds/${(await fund()).id}`, { saved_amount: 1250 }); await admin('POST', `/reminder-policies/${(await rem()).id}/paid`);
    expect((await admin('GET', P))[0].renewal_date).toBe(addMonths(day(14), 12)); expect(await fund()).toMatchObject({ due_date: addMonths(day(14), 12), saved_amount: 50 });
    await admin('PATCH', `${P}/${p.id}`, { name: 'Term Plus', premium_amount: 1500 }); expect(await fund()).toMatchObject({ name: 'Term Plus', target_amount: 1500 }); expect(await rem()).toMatchObject({ next_due_date: addMonths(day(14), 12), title: 'Term Plus: renewal' });
    await admin('PATCH', `${P}/${p.id}`, { renewal_date: null }); expect(await rem()).toBeUndefined(); expect(await fund()).toBeUndefined();
    // Linking by hand, and a premium that is already a recurring bill.
    await admin('PATCH', `${P}/${p.id}`, { renewal_date: day(50), set_aside: false }); expect(await fund()).toBeUndefined(); await admin('POST', `${P}/${p.id}/link-sinking-fund`); expect(await fund()).toMatchObject({ target_amount: 1500 });
    const rule = await admin('POST', '/recurring-rules', { name: 'Tokio premium', amount: 1500, category_id: cat('Insurance'), anchor_date: day(50), interval_months: 12 }); await admin('PATCH', `${P}/${p.id}`, { recurring_rule_id: rule.id }); expect(await fund()).toBeUndefined(); expect(await total()).toBe(before + 1500);
    await admin('POST', `${P}/${p.id}/link-sinking-fund`, undefined, 422); await admin('DELETE', `${P}/${p.id}`); expect(await rem()).toBeUndefined();
  });
  it('adds MYR and SGD premiums together at one recorded rate, and filters the list', async () => {
    await seedMyr(); const wife = await person('spouse', 'Mei', { residency_country: 'MY' });
    await policy(admin, { name: 'MY life', member_id: wife.id, country: 'MY', currency: 'MYR', policy_category: 'life_whole', payment_rail: 'cash_myr', premium_amount: 100, billing_frequency: 'monthly', savings_portion: 40, cash_value: 10000 }); await policy(admin, { name: 'SG shield', policy_category: 'medishield_ip', payment_rail: 'cpf_medisave', premium_amount: 500 });
    expect((await summary()).premiums).toMatchObject({ cash: 360, medisave: 500, household: 860, savings: 144, protection: 716, cashValue: 3000 }); expect((await admin('GET', '/wealth')).netWorth.items.find((i: any) => i.group === 'Insurance cash value')).toMatchObject({ sgd: 3000 });
    const names = async (q: string) => (await admin('GET', `${P}?${q}`)).map((p: any) => p.name); expect(await names(`member_id=${wife.id}`)).toEqual(['MY life']); expect(await names('country=SG')).toEqual(['SG shield']); expect(await names('payment_rail=cash')).toEqual(['MY life']); expect(await names('payment_rail=cpf_medisave')).toEqual(['SG shield']); await admin('GET', `${P}?country=XX`, undefined, 400);
    const r = await audit(); expect(r.assumptions_json).toMatchObject({ fx_to_sgd: { MYR: 0.3 }, as_of: today }); await asSystem((c) => c.query('update fx_rate_cache set rate_to_sgd = 0.5')); expect((await admin('GET', '/v1/insurance/advisor/reviews'))[0].findings_json.premiums.cash).toBe(360); expect((await audit()).findings_json.premiums.cash).toBe(600);
  });
  it('challenges both too little and too much, and what happens if the job ends', async () => {
    await living(); const kid = await person('child', 'Wei', { date_of_birth: addMonths(today, -120) });
    await policy(admin, { name: 'Group life', policy_category: 'employer_group', benefit: 'life', sum_assured: 900000 }); await policy(admin, { name: 'Kid whole life', member_id: kid.id, policy_category: 'life_whole', sum_assured: 200000, premium_amount: 3000, savings_portion: 2500 });
    for (const name of ['IP One', 'IP Two']) await policy(admin, { name, member_id: kid.id, policy_category: 'medishield_ip', hospital_tier: 'private', payment_rail: 'cpf_medisave', premium_amount: 300 });
    await admin('POST', '/loans', { name: 'Home', kind: 'mortgage', outstanding: 500000, annual_rate_pct: 3, monthly_payment: 2000, remaining_months: 300, visibility: S });
    const out = await audit(admin, { exclude_employer_cover: true }), kept = await audit(admin, { exclude_employer_cover: false, max_premium_pct_of_income: 1 });
    expect(out.overall_verdict).toBe('UNDER_INSURED_GAP'); expect(codes(out)).toEqual(expect.arrayContaining(['life', 'ci', 'child_life', 'double', 'employer', 'disability'])); const life = (r: any) => r.findings_json.findings.find((f: any) => f.code.startsWith('life')); expect(life(out).verdict).toBe('UNDER_INSURED_GAP'); expect(life(kept).verdict).toBe('ADEQUATE');
    expect(out.findings_json.sizing.life).toMatchObject({ all: 900000, own: 0, counted: 0 }); expect(kept.findings_json.findings.find((f: any) => f.code === 'premium_share').verdict).toBe('OVER_INSURED_TRIM_CANDIDATE');
    for (const f of out.findings_json.findings) expect(f.tradeoff && f.next && f.title).toBeTruthy(); expect(out.findings_json).toMatchObject({ source: 'rules', challenges: [] });
  });
  it('keeps private cover, people and reviews to their owner and the admin', async () => {
    const secret = await person('child', 'SecretChild', { visibility: 'private' }); await policy(admin, { name: 'Shared term', policy_number: 'P1' }); const hid = await policy(admin, { name: 'SecretPolicy', member_id: secret.id, visibility: 'private', policy_category: 'life_term', sum_assured: 7e6 }); await audit();
    for (const path of ['/v1/insurance/summary', P, '/household-members', '/v1/insurance/advisor/reviews', '/export?format=json']) expect(JSON.stringify(await member('GET', path))).not.toMatch(/Secret/);
    expect(await member('GET', '/v1/insurance/advisor/reviews')).toEqual([]); expect(JSON.stringify(await audit(member))).not.toMatch(/Secret/); await member('PATCH', `${P}/${hid.id}`, { name: 'x' }, 404); await policy(member, { member_id: secret.id }, 422); await member('POST', `${P}/${hid.id}/link-sinking-fund`, undefined, 404);
    const own = await policy(member, { name: 'MemberOwn', visibility: 'private' }); expect((await admin('GET', P)).map((p: any) => p.name)).toContain('MemberOwn'); await admin('PATCH', `${P}/${own.id}`, { name: 'x' }, 404);
    await admin('POST', '/household-members', { relationship: 'self', display_name: 'Two' }, 409);
    for (const gone of ['/v1/protection/emergency', '/v1/protection/runway', '/emergency-vault-items']) await admin('GET', gone, undefined, 404);
  });
  it('plans an education goal', async () => {
    await admin('POST', '/education-goals', { child: 'Mei', milestone: 'University', cost_today: 12000, needed_by: addMonths(today, 12), cost_growth_pct: 0, return_pct: 0 });
    expect((await admin('GET', '/v1/education/plan')).goals[0].plan).toMatchObject({ monthly: 1000, monthsLeft: 12, futureCost: 12000 });
  });
});

describe('retirement plans', () => {
  const R = '/v1/retirement/plans', born = (years: number) => addMonths(today, -12 * years), next = addMonths(monthStart(today), 1);
  it('fills a plan in, saves a step at a time, and answers', async () => {
    await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 90000 }); await admin('POST', '/recurring-rules', { name: 'Pay', type: 'income', amount: 9000, category_id: cat('Salary'), anchor_date: next }); await admin('POST', '/recurring-rules', { name: 'Netflix', amount: 20, category_id: cat('Streaming'), anchor_date: next });
    await admin('POST', '/loans', { name: 'Home', kind: 'mortgage', outstanding: 300000, annual_rate_pct: 3, monthly_payment: 1500, remaining_months: 240 }); await admin('POST', '/assets', { name: 'ETF', kind: 'fund', quantity: 1, unit_price: 40000 }); await admin('POST', '/assets', { name: 'OA', kind: 'cpf_oa', quantity: 1, unit_price: 70000 });
    const me = (await admin('GET', '/household-members'))[0]; await admin('PATCH', `/household-members/${me.id}`, { date_of_birth: born(42) }); const kid = await admin('POST', '/household-members', { relationship: 'child', display_name: 'Wei', date_of_birth: born(9) }); await admin('POST', '/education-goals', { child: 'Wei', milestone: 'University', cost_today: 60000, needed_by: addMonths(today, 120) });
    await admin('POST', '/v1/insurance/policies', { name: 'Shield', policy_category: 'medishield_ip', payment_rail: 'cpf_medisave', premium_amount: 1000, cash_portion: 400 }); await admin('POST', '/v1/insurance/policies', { name: 'Group', policy_category: 'employer_group', benefit: 'life' });
    const p = await admin('POST', R); expect(p.inputs).toMatchObject({ family: { born: born(42) }, money: { pay: 108000, cash: 90000, investments: 40000, cpfBalance: 70000 }, loans: { items: [{ name: 'Home', monthly: 1500, monthsLeft: 240 }] }, bills: [{ name: 'Netflix', monthly: 20, must: false }], children: [{ name: 'Wei', eduCost: 60000, eduFrom: 19 }] });
    expect(p.inputs.policies).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Shield', yearly: 1000, medisavePct: 60, rises: 'medical' }), expect.objectContaining({ name: 'Group', yearly: 0, ends: 'job' })])); await admin('POST', R, undefined, 409);
    expect(await admin('GET', `${R}/${p.id}/result`)).toEqual({ ready: false, missing: ['what living in Singapore will cost after you stop'] });
    await admin('PATCH', `${R}/${p.id}`, { inputs: { living: { ...p.inputs.living, nowMust: 2500, sgMust: 2500 } } }); const r = await admin('GET', `${R}/${p.id}/result`); expect(r).toMatchObject({ ready: true, now: 42, kase: 'expected' }); expect(r.ages.expected.full).toBeGreaterThan(45); expect(r.lines.cautious).toHaveLength(r.years.length);
    expect((await admin('GET', `${R}/${p.id}/result?age=50&case=cautious`))).toMatchObject({ age: 50, kase: 'cautious' }); await admin('PATCH', `${R}/${p.id}`, { inputs: { money: { cash: -1 } } }, 400); expect((await admin('GET', R))[0].inputs.money.cash).toBe(90000);
    // New figures replace only what came from the records.
    await admin('PATCH', `${R}/${p.id}`, { inputs: { policies: p.inputs.policies.map((q: any) => ({ ...q, payout: 'lump', low: 5000 })) } }); await account(admin, { name: 'OCBC', kind: 'bank', opening_balance: 1000 }); await admin('DELETE', `/household-members/${kid.id}`);
    const ch = (await admin('GET', `${R}/${p.id}/latest`)).changes; expect(ch).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Cash', from: 90000, to: 91000 }), expect.objectContaining({ label: 'Wei', to: 'Removed' })])); expect((await admin('GET', R))[0].inputs.money.cash).toBe(90000);
    await admin('POST', `${R}/${p.id}/latest`); const now = (await admin('GET', R))[0].inputs; expect(now.money.cash).toBe(91000); expect(now.policies[0]).toMatchObject({ payout: 'lump', low: 5000 }); await admin('DELETE', `${R}/${p.id}`); expect(await admin('GET', R)).toEqual([]);
  });
  it('does not lose yearly bills, unrecorded loans or money to family, and counts each once', async () => {
    const y = addMonths(monthStart(today), 5), paid = addMonths(monthStart(today), -2);
    await admin('POST', '/sinking-funds', { name: 'Road tax', target_amount: 1200, category_id: cat('Road Tax'), due_date: y, cadence_months: 12 }); await admin('POST', '/reminder-policies', { title: 'Condo fee', category_id: cat('SG Mgmt Fee'), next_due_date: y, interval_months: 3, expected_amount: 900 });
    await admin('POST', '/recurring-rules', { name: 'Old loan', amount: 700, category_id: cat('Personal Loan'), anchor_date: next }); await admin('POST', '/transactions', { date: paid, description: 'LTA', amount: 1200, categoryId: cat('Road Tax') }); await admin('POST', '/transactions', { date: paid, description: 'FairPrice', amount: 600, categoryId: cat('Grocery') });
    const i = (await admin('POST', R)).inputs; expect(i.bills.map((b: any) => [b.name, b.monthly]).sort()).toEqual([['Condo fee', 300], ['Old loan', 700], ['Road tax', 100]]); expect(i.living).toMatchObject({ nowMust: 300, nowNice: 0 });
  });
  it('keeps plans private and never fills in another member’s private figures', async () => {
    await account(member, { name: 'Secret', kind: 'bank', opening_balance: 77777 }); const a = await admin('POST', R); expect(a.inputs.money.cash).toBe(0); expect((await admin('GET', `${R}/${a.id}/latest`)).changes).toEqual([]);
    expect(await member('GET', R)).toEqual([]); expect((await member('GET', '/audit')).filter((x: any) => x.table_name === 'retirement_plans')).toEqual([]); await member('GET', `${R}/${a.id}/result`, undefined, 404); await member('PATCH', `${R}/${a.id}`, { name: 'x' }, 404);
    const m = await member('POST', R); expect(m.inputs.money.cash).toBe(77777); expect((await admin('GET', R)).map((p: any) => p.id)).toEqual([a.id, m.id]); for (const x of ['', '/latest']) await admin(x ? 'POST' : 'PATCH', `${R}/${m.id}${x}`, {}, 404); await admin('DELETE', `${R}/${m.id}`, undefined, 404);
    await admin('PATCH', `${R}/${a.id}`, { visibility: 'shared_household' }); expect(await member('GET', R)).toHaveLength(2); await member('PATCH', `${R}/${a.id}`, { name: 'x' }, 404);
  });
});

describe('typed exchange rates', () => {
  afterEach(fakeMarket);
  const save = (b: any, expect = 200, c = admin) => c('POST', '/v1/fx/rates', { currency: 'MYR', date: day(-30), rate_to_sgd: 0.32, ...b }, expect), spend = (date: string, expect = 200) => admin('POST', '/transactions', { type: 'expense', date, description: 'Lunch', amount: 100, currency: 'MYR', categoryId: cat('Streaming') }, expect);
  it('fills in when the market has no rate, until the market returns', async () => {
    setMarketAdapter(null); expect((await spend(today, 422)).error).toMatch(/Settings/);
    await save({}); await spend(today); await spend(day(-31), 422); const sgd = async () => (await admin('GET', '/transactions')).map((t: any) => t.converted_sgd_amount); expect(await sgd()).toEqual([32]);
    expect(await admin('GET', '/v1/fx/rates')).toMatchObject({ current: [{ base: 'MYR', rate: 0.32, manual: true }], manual: [{ rate: 0.32, date: day(-30) }] });
    await save({ rate_to_sgd: 0.31 }); expect((await admin('GET', '/v1/fx/rates')).manual).toHaveLength(1); await save({ date: today, rate_to_sgd: 0.33 });
    setMarketAdapter({ name: 'fake', quote: async () => ({ date: today, value: 1, currency: 'SGD' }), fxToSgd: async () => [{ date: today, value: 0.3 }] });
    await spend(today); expect((await sgd()).sort()).toEqual([30, 32]); await save({ date: today }, 409);
    const [m] = (await admin('GET', '/v1/fx/rates')).manual; await member('DELETE', `/v1/fx/rates/${m.id}`, undefined, 403); await admin('DELETE', `/v1/fx/rates/${m.id}`); expect((await admin('GET', '/v1/fx/rates')).manual).toEqual([]);
  });
  it('refuses members, future dates and a rate the wrong way round', async () => { await save({}, 403, member); await save({ date: day(1) }, 422); await save({ rate_to_sgd: 3.2 }, 422); await save({ currency: 'SGD' }, 400); });
});

it('filters transactions by accounts or cards', async () => {
  const bank = await account(admin, { name: 'DBS', kind: 'bank' }), card = await account(admin, { name: 'Visa', kind: 'credit_card' }), id = (a: any) => a.id ?? a;
  const add = (description: string, b: any) => admin('POST', '/transactions', { type: 'expense', date: today, description, amount: 10, currency: 'SGD', categoryId: cat('Streaming'), ...b });
  await add('Giro', { accountId: id(bank) }); await add('Shop', { accountId: id(card) }); await add('Loose', {}); await add('Pay card', { type: 'transfer', accountId: id(bank), transferAccountId: id(card), categoryId: undefined });
  const names = async (q: string) => (await admin('GET', `/transactions?${q}`)).map((t: any) => t.description).sort();
  expect(await names('kind=account')).toEqual(['Giro', 'Pay card']); expect(await names('kind=card')).toEqual(['Pay card', 'Shop']); expect(await names(`account=${id(bank)}`)).toEqual(['Giro', 'Pay card']); expect(await names('')).toHaveLength(4);
});

it('returns as many transactions as asked for, in a steady order', async () => {
  const me = await admin('GET', '/auth/me'), hh = (await asSystem((c) => c.query('select id from households'))).rows[0].id;
  await asSystem((c) => c.query(`insert into transactions (household_id, owner_id, category_id, type, status, txn_date, description, original_amount, original_currency, fx_rate_to_sgd, converted_sgd_amount) select $1, $2, $4, 'expense', 'posted', $3, 'Row ' || n, 1, 'SGD', 1, 1 from generate_series(1, 260) n`, [hh, me.id, today, cat('Grocery')]));
  const ids = async (q: string) => (await admin('GET', `/transactions?${q}`)).map((t: any) => t.id), all = await ids('limit=300');
  expect(all).toHaveLength(260); expect(await ids('')).toHaveLength(200); expect(await ids('limit=51')).toEqual(all.slice(0, 51)); expect(await ids('limit=100&offset=51')).toEqual(all.slice(51, 151));
  await admin('GET', '/transactions?limit=0', undefined, 400);
});

it('words a sinking fund that is behind in plain money and dates', async () => {
  await admin('POST', '/sinking-funds', { name: 'Quit rent', target_amount: 1200, currency: 'MYR', saved_amount: 0, due_date: day(20), cadence_months: 12, auto_contribute: false });
  const a = (await admin('GET', '/dashboard')).actions.find((x: any) => x.title === 'Top up Quit rent');
  expect(a.detail).toMatch(/^RM[\d,]+ behind\. Due \d{1,2} [A-Z][a-z]{2,3} \d{4}\.$/);
});

describe('challenge my plan', () => {
  it('tests a plan against the forecast without changing anything', async () => {
    await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 50000 }); await admin('PATCH', '/settings', { cashFloor: 20000 }); const snap = async () => (await admin('GET', '/export?format=json')).accounts.length + (await admin('GET', '/transactions')).length, n = await snap();
    const say = (proposal: string, c = admin, history: any[] = []) => c('POST', '/v1/ai/challenge', { proposal, history });
    const bad = await say('Spend S$35k on a renovation'); expect(bad).toMatchObject({ verdict: 'does_not_hold_up', source: 'rules', check: { amount: 35000, sgd: 35000 } }); expect(bad.what_could_go_wrong[0]).toMatch(/S\$5,000 below your floor/); expect(await say('Buy a S$5,000 laptop')).toMatchObject({ verdict: 'holds_up_with_changes' });
    expect(await say('Should I retire at 55 or later?')).toMatchObject({ verdict: 'not_enough_information', check: null }); const vague = await say('But it is for safety', admin, [{ proposal: 'Spend S$35k on a renovation', answer: 'No' }]); expect(vague).toMatchObject({ check: null, what_could_go_wrong: [], assumptions: [], alternatives: [], questions: [] });
    expect(await say('Take a personal loan of S$20,000 for 5 years')).toMatchObject({ check: null, summary: expect.stringMatching(/Loans/) });
    expect((await say('Spend S$35k on a renovation', member)).check.lowestBefore.balance).toBe(0); expect(await snap()).toBe(n); await admin('POST', '/v1/ai/challenge', { proposal: 'hi' }, 400);
  });
});

describe('alerts', () => {
  const nine = new Date(`${today}T09:00:00+08:00`), keys = async (c = admin) => (await c('GET', '/alerts')).map((a: Alert) => a.key.split(':')[0]);
  it('spots a price rise but not a normal swing in a variable bill', async () => {
    const mk = async (name: string, mode: string, a: number, b: number) => { const r = await admin('POST', '/recurring-rules', { name, merchant_text: name, amount: a, posting_mode: mode, category_id: cat('Streaming'), anchor_date: day(-31), interval_months: 1 }); const { rows } = await asSystem((c) => c.query(`update transactions set status = 'posted' where recurring_rule_id = $1 returning id, txn_date`, [r.id])); const last = rows.sort((x, y) => x.txn_date < y.txn_date ? 1 : -1)[0]; await admin('PATCH', `/transactions/${last.id}`, { amount: b }); return rows.length; };
    expect(await mk('Netflix', 'auto', 20, 22)).toBeGreaterThan(1); await mk('Power', 'review', 100, 110); await mk('Water', 'review', 100, 130); await mk('Cheaper', 'auto', 20, 19);
    expect((await admin('GET', '/alerts')).filter((a: Alert) => a.key.startsWith('hike')).map((a: Alert) => a.title).sort()).toEqual(['Netflix went up', 'Water went up']);
  });
  it('shows the months behind each average, without one-offs or a first month that started late', async () => {
    const m = (n: number) => addMonths(monthStart(today), -n), add = (d: string, amount: number, c: string, extra = {}) => admin('POST', '/transactions', { date: d, description: 'x', amount, categoryId: cat(c), ...extra }), row = async (name: string) => { const d = await admin('GET', '/dashboard'); return { months: d.averageMonths, ...d.categories.find((k: any) => k.category === name) }; };
    await add(addDays(m(3), 19), 10, 'Grocery'); expect(await row('Grocery')).toMatchObject({ months: [m(3)], average: 10 });
    await add(addDays(m(2), 2), 300, 'Grocery'); await add(addDays(m(1), 2), 100, 'Grocery'); await add(addDays(m(1), 3), 900, 'Grocery', { irregular: true }); await add(today, 40, 'Telco');
    expect(await row('Grocery')).toMatchObject({ months: [m(2), m(1)], now: 0, average: 200, oneOffs: 900, past: [{ month: m(1), amount: 100 }, { month: m(2), amount: 300 }] }); expect(await row('Telco')).toMatchObject({ now: 40, average: 0 });
    // Usual spending not seen yet this month stays near the top, not cut off the end.
    expect((await admin('GET', '/dashboard')).categories.map((k: any) => k.category)).toEqual(['Grocery', 'Telco']);
  });
  it('flags everyday categories more than 15% above the 3-month average', async () => {
    const m0 = monthStart(today), spend = (date: string, amount: number, c: string) => admin('POST', '/transactions', { date, description: `${c} ${date}`, amount, categoryId: cat(c) });
    for (const k of [1, 2, 3]) { await spend(addMonths(m0, -k), 400, 'Grocery'); await spend(addMonths(m0, -k), 400, 'Foods – Restaurant'); }
    await spend(today, 500, 'Grocery'); await spend(today, 455, 'Foods – Restaurant');
    expect((await admin('GET', '/alerts')).filter((a: Alert) => a.key.startsWith('drift')).map((a: Alert) => a.title)).toEqual(['Grocery is 25% above usual']);
  });
  it('tells you when the ringgit reaches your rate', async () => {
    await admin('PATCH', '/alerts/settings', { notify: true, myr_per_sgd: 3.4 }); await seedMyr();
    expect(await keys()).not.toContain('fx'); await admin('PATCH', '/alerts/settings', { notify: true, myr_per_sgd: 3.3 }); expect(await keys()).toContain('fx'); expect(await keys(member)).not.toContain('fx');
  });
  it('sends each alert once, only what that person may see, and respects the switch', async () => {
    await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 100 }); await admin('POST', '/recurring-rules', { name: 'SecretLoan', amount: 900, category_id: cat('Personal Loan'), anchor_date: addMonths(monthStart(today), 1) });
    const got: [string, string][] = [], run = (at = nine) => runAlerts(at, async (u, a) => { got.push(...a.map((x): [string, string] => [u.email, x.key.split(':')[0]])); });
    await run(new Date(`${today}T07:00:00+08:00`)); expect(got).toEqual([]);
    await run(); expect(got).toContainEqual(['admin@test.sg', 'short']); expect(got.some(([e]) => e === 'member@test.sg')).toBe(false);
    const n = got.length; await run(); expect(got).toHaveLength(n);
    const short = (await admin('GET', '/alerts')).find((a: Alert) => a.key.startsWith('short')); await admin('POST', '/alerts/dismiss', { key: short.key }); expect(await keys()).not.toContain('short');
    await asSystem((c) => c.query('delete from alert_log')); await admin('PATCH', '/alerts/settings', { notify: false, myr_per_sgd: null }); await run(); expect(got).toHaveLength(n);
  });
});

describe('card bills', () => {
  // The bill was cut 6 days ago and is due in 9.
  const M = monthStart(day(-6)), N = addMonths(M, 1), dom = (n: number) => Number(day(n).slice(8));
  const buy = (c: Client, accountId: string, n: number, description: string, amount: number, o = {}) => c('POST', '/transactions', { date: day(n), description, amount, categoryId: cat('Grocery'), accountId, ...o });
  const setup = async (o = {}) => {
    const card = await account(admin, { name: 'UOB', statement_day: dom(-6), due_day: dom(9), ...o }), bank = await account(admin, { name: 'DBS', kind: 'bank', opening_balance: 5000 });
    const t = { old: await buy(admin, card.id, -20, 'Ikea', 300), mid: await buy(admin, card.id, -10, 'Cold Storage', 80), late: await buy(admin, card.id, -7, 'Klook', 120.5), cut: await buy(admin, card.id, -6, 'Shell', 45.25), after: await buy(admin, card.id, -5, 'Grab', 60) };
    return { card, bank, t, url: `/card-bills/${card.id}/${M}`, next: `/card-bills/${card.id}/${N}` };
  };
  it('totals each bill by cut-off and says when to pay', async () => {
    const { card, url } = await setup(); await buy(admin, card.id, -8, 'Refund', -20);
    const [k] = await admin('GET', '/card-bills'); expect(k.open).toBe(N); expect(k.bills.map((b: any) => [b.month, b.toPay, b.status])).toEqual([[M, 525.75, 'due'], [N, 60, 'open']]);
    expect(await admin('GET', url)).toMatchObject({ cutOff: day(-6), due: day(9), daysToDue: 9, bankAmount: null, difference: 0 });
    expect((await admin('GET', url)).items.filter((i: any) => i.near).map((i: any) => i.description)).toEqual(['Shell', 'Klook', 'Refund']);
  });
  it('spots a purchase settled after the cut-off and moves it to the next bill', async () => {
    const { t, url, next } = await setup();
    const b = await admin('PATCH', url, { bank_amount: 425.25 }); expect(b).toMatchObject({ toPay: 425.25, entries: 545.75, difference: 120.5, suggest: { to: N } }); expect(b.suggest.items.map((i: any) => i.id)).toEqual([t.late.id]);
    await admin('POST', `${next}/move`, { ids: [t.late.id] });
    expect(await admin('GET', url)).toMatchObject({ entries: 425.25, difference: 0 }); const n = await admin('GET', next); expect(n).toMatchObject({ entries: 180.5 }); expect(n.items.find((i: any) => i.id === t.late.id)).toMatchObject({ carried: true, date: day(-7) });
    expect((await admin('GET', `/dashboard?month=${monthStart(day(-7))}`)).outflow).toBeGreaterThan(0); // the purchase keeps its own date
    // Moved one too many: the app offers to bring it back.
    const c = await admin('PATCH', url, { bank_amount: 545.75 }); expect(c.suggest).toMatchObject({ to: M }); expect(c.suggest.items.map((i: any) => i.id)).toEqual([t.late.id]);
    await admin('POST', `${url}/move`, { ids: [t.late.id] }); expect(await admin('GET', url)).toMatchObject({ entries: 545.75, difference: 0 });
    await admin('POST', `${url}/move`, { ids: [t.after.id] }, 422); // bought after this bill was cut
  });
  it('lets one month have its own dates', async () => {
    const { url, next } = await setup(); const b = await admin('PATCH', url, { cut_off: day(-8), due_date: day(5) }); expect(b).toMatchObject({ entries: 380, due: day(5), usualDates: false }); expect((await admin('GET', next)).entries).toBe(225.75);
    await admin('PATCH', url, { due_date: day(-9) }, 422); await admin('PATCH', url, { cut_off: day(-60) }, 422);
    expect(await admin('PATCH', url, { cut_off: null, due_date: null })).toMatchObject({ entries: 545.75, due: day(9) });
  });
  it('settles bills from the bank’s own statement, and undoes it on roll back', async () => {
    const { card, t, url, next } = await setup(); const before = await admin('GET', url);
    const file = csv([[day(-20), 'IKEA', '300.00'], [day(-10), 'COLD STORAGE', '80.00'], [day(-6), 'SHELL', '45.25'], [day(-15), 'ANNUAL FEE NETFLIX', '20.00']]), imp = await upload(admin, card.id, 'b.csv', file, '', 200, M);
    await admin('PATCH', `/imports/${imp.id}/lines`, { ids: imp.lines.filter((l: any) => l.needs_review).map((l: any) => l.id), category_id: cat('Streaming') }).catch(() => {}); await admin('POST', `/imports/${imp.id}/commit`);
    const b = await admin('GET', url); expect(b.unlisted).toEqual([t.late.id]); expect(b.items.filter((i: any) => i.confirmed)).toHaveLength(4);
    await admin('POST', `${next}/move`, { ids: b.unlisted }); expect((await admin('GET', url)).entries).toBe(445.25);
    // The next month's file repeats a line already imported: it stays on the bill that listed it last.
    const again = await upload(admin, card.id, 'c.csv', file, '', 200, M); expect(again.lines.every((l: any) => l.action === 'skip')).toBe(true); await admin('POST', `/imports/${again.id}/commit`); expect((await admin('GET', url)).entries).toBe(445.25);
    await admin('POST', `/imports/${again.id}/rollback`); await admin('POST', `/imports/${imp.id}/rollback`); await admin('POST', `${url}/move`, { ids: [t.late.id] });
    expect((await admin('GET', url)).items).toEqual(before.items);
    const plain = await account(admin, { name: 'No dates' }); await upload(admin, plain.id, 'd.csv', file, '', 422, M);
  });
  it('tracks payments, including one made after the next cut-off', async () => {
    const { bank, card, url } = await setup();
    await admin('POST', '/transactions', { type: 'transfer', date: day(-2), description: 'Part payment', amount: 200, accountId: bank.id, transferAccountId: card.id }); expect(await admin('GET', url)).toMatchObject({ paid: 200, remaining: 345.75, status: 'due' });
    await admin('POST', `${url}/pay`, { amount: 345.75, date: day(1), fromAccountId: bank.id }, 422); await admin('POST', `${url}/pay`, { amount: 345.75, date: today, fromAccountId: card.id }, 422);
    await admin('POST', `${url}/pay`, { amount: 345.75, date: today, fromAccountId: bank.id }); expect(await admin('GET', url)).toMatchObject({ remaining: 0, status: 'paid' });
    expect((await admin('GET', '/balances')).find((a: any) => a.id === bank.id).balance).toBe(4454.25);
    // Payments typed on the bank side of an imported card file count too.
    const old = `/card-bills/${card.id}/${addMonths(M, -1)}`; await admin('PATCH', old, { bank_amount: 50 }); expect((await admin('GET', old)).status).toBe('late'); await admin('POST', `${old}/pay`, { amount: 50, date: today, fromAccountId: bank.id }); expect((await admin('GET', old)).status).toBe('paid'); expect((await admin('GET', url)).paid).toBe(545.75);
  });
  it('converts foreign purchases and leaves out drafts and split purchases', async () => {
    const { card, url } = await setup(); await buy(admin, card.id, -9, 'JB Lotus', 100, { currency: 'MYR' }); const big = await buy(admin, card.id, -9, 'TV', 1200); await admin('POST', `/transactions/${big.id}/installments`, { months: 12, fee: 0 });
    await asSystem((c) => c.query(`insert into transactions (household_id, owner_id, account_id, category_id, type, status, txn_date, description, original_amount, original_currency, fx_rate_to_sgd, converted_sgd_amount) select household_id, owner_id, id, $2, 'expense', 'pending_review', $3, 'Power', 99, 'SGD', 1, 0 from accounts where id = $1`, [card.id, cat('Utilities'), day(-9)]));
    const b = await admin('GET', url); expect(b.entries).toBe(545.75 + 30 + 100); expect(b.items.filter((i: any) => i.draft)).toHaveLength(1);
  });
  it('drops a move when the purchase changes card or date', async () => {
    const { t, card, url, next } = await setup(); await admin('POST', `${next}/move`, { ids: [t.late.id] }); await admin('PATCH', `/transactions/${t.late.id}`, { description: 'Klook tickets' }); expect((await admin('GET', next)).entries).toBe(180.5);
    await admin('PATCH', `/transactions/${t.late.id}`, { date: day(-8) }); expect((await admin('GET', url)).entries).toBe(545.75);
    const other = await account(admin, { name: 'Citi', statement_day: 1, due_day: 20 }); await admin('POST', `/card-bills/${other.id}/${N}/move`, { ids: [t.late.id] }, 404); expect(card.id).not.toBe(other.id);
  });
  it('reminds a week ahead and puts the bill on its due date in the forecast', async () => {
    const { url } = await setup({ due_day: dom(6) }); await admin('PATCH', url, { bank_amount: 545.75 });
    const a = (await admin('GET', '/alerts')).filter((x: Alert) => x.key.startsWith('card:')); expect(a).toHaveLength(1); expect(a[0]).toMatchObject({ title: 'UOB bill is due in 6 days', level: 'warn' }); expect(a[0].detail).toMatch(/^Pay S\$545\.75 by/); expect(a[0].detail).not.toMatch(/check it/);
    const items = (await admin('GET', '/v1/forecast/12m')).months.flatMap((m: any) => m.items).filter((i: any) => i.kind === 'card'); expect(items.map((i: any) => [i.date, i.amount]).slice(0, 1)).toEqual([[day(6), -545.75]]); expect(items.reduce((s: number, i: any) => s + i.amount, 0)).toBeCloseTo(-605.75, 2);
  });
  it('keeps a private card’s bills private', async () => {
    const { card, url, next, t } = await setup(); expect(await member('GET', '/card-bills')).toEqual([]); await member('GET', url, undefined, 404); await member('PATCH', url, { bank_amount: 1 }, 404); await member('POST', `${next}/move`, { ids: [t.late.id] }, 404);
    expect((await member('GET', '/alerts')).some((a: Alert) => a.key.startsWith('card:'))).toBe(false); expect(await member('GET', '/export?table=card_bills&format=csv')).toBeDefined();
    const mine = await account(member, { name: 'Hers', statement_day: dom(-6), due_day: dom(3) }); await buy(member, mine.id, -8, 'Shoes', 70); const view = `/card-bills/${mine.id}/${M}`;
    expect((await admin('GET', view)).entries).toBe(70); await admin('PATCH', view, { bank_amount: 1 }, 404); expect((await admin('GET', '/alerts')).some((a: Alert) => a.key.includes(mine.id))).toBe(false);
    await admin('PATCH', `/accounts/${card.id}`, { visibility: 'shared_household' }); expect((await member('GET', url)).entries).toBe(545.75);
  });
});
