import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asReader, asSystem, asUser } from '../src/db.ts';
import { outbox } from '../src/mail.ts';
import { runRecurring } from '../src/recurring.ts';
import { runReminders, type Sender } from '../src/reminders.ts';
import { addMonths, monthStart } from '../src/util.ts';
import { app, boot, client, day, dmy, family, PW, setMyr, today, upload, type Client } from './helpers.ts';

let admin: Client, member: Client, cat: (n: string) => string;
beforeAll(boot);
beforeEach(async () => { await asSystem((c) => c.query('truncate households, fx_rate_cache cascade')); setMyr(0.3); ({ admin, member, cat } = await family()); });
const account = (c: Client, b: any) => c('POST', '/accounts', { name: 'Card', kind: 'credit_card', ...b });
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
    const m2 = addMonths(today, -2);
    await admin('POST', '/recurring-rules', { name: 'Broadband', amount: 50, category_id: cat('Broadband'), anchor_date: m2 });
    const v = await admin('POST', '/recurring-rules', { name: 'SP Services', amount: 100, category_id: cat('Utilities'), anchor_date: addMonths(today, -1), posting_mode: 'review' });
    await Promise.all([runRecurring(), runRecurring()]);
    let t = await admin('GET', '/transactions');
    expect(t.filter((x: any) => x.description === 'Broadband')).toHaveLength(3);
    const drafts = t.filter((x: any) => x.recurring_rule_id === v.id); expect(drafts).toHaveLength(2);
    expect(await allSpend()).toMatchObject({ s: 150 });
    const last = drafts.find((d: any) => d.txn_date === today);
    await admin('PATCH', `/transactions/${last.id}`, { amount: 133.4, status: 'posted' });
    await runRecurring(new Date(Date.parse(addMonths(today, 1) + 'T04:00:00Z')));
    t = await admin('GET', '/transactions?status=pending_review');
    expect(t.find((x: any) => x.txn_date === addMonths(today, 1)).original_amount).toBe(133.4);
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
    expect(await admin('POST', `/imports/${imp.id}/commit`)).toEqual({ created: 4, merged: 5, skipped: 0 });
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
