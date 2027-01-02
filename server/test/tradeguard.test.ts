import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asReader, asSystem, asUser, type Ctx } from '../src/db.ts';
import { boot, family, today, type Client } from './helpers.ts';

let admin: Client, member: Client, A: Ctx, M: Ctx;
beforeAll(boot);
beforeEach(async () => {
  await asSystem((c) => c.query('truncate households, tg_instruments, tg_benchmarks, tg_fx, tg_runs cascade'));
  ({ admin, member } = await family());
  const users = await asSystem(async (c) => (await c.query('select * from users')).rows);
  const ctx = (role: string): Ctx => { const u = users.find((u) => u.role === role); return { userId: u.id, householdId: u.household_id, role: u.role, timezone: u.timezone, today }; };
  A = ctx('admin'); M = ctx('member');
});
const asWorker = <T>(sql: string, args: any[] = []) => asSystem(async (c) => { await c.query('set local role fwc_worker'); return (await c.query(sql, args)).rows as T[]; });

describe('who can reach what', () => {
  const list = () => asUser(M, async (c) => (await c.query(`insert into tg_watchlists (household_id, owner_id, name) values ($1, $2, 'Mine') returning *`, [M.householdId, M.userId])).rows[0]);
  it('keeps a watchlist to its owner; the admin can view but not change it', async () => {
    const w = await list();
    expect(await asUser(A, async (c) => (await c.query('select * from tg_watchlists')).rows)).toEqual([]);
    expect(await asReader(A, async (c) => (await c.query('select * from tg_watchlists')).rows)).toHaveLength(1);
    expect((await asUser(A, (c) => c.query(`update tg_watchlists set name = 'X' where id = $1`, [w.id]))).rowCount).toBe(0);
    expect((await asReader(A, (c) => c.query('delete from tg_watchlists where id = $1', [w.id]))).rowCount).toBe(0);
  });
  it('guards the shares on a list the same way', async () => {
    const w = await list();
    await asWorker(`insert into tg_instruments (symbol, name, market, currency) values ('D05.SI', 'DBS', 'SG', 'SGD')`);
    const add = (x: Ctx) => asUser(x, (c) => c.query(`insert into tg_watchlist_items (watchlist_id, symbol) values ($1, 'D05.SI')`, [w.id]));
    await expect(add(A)).rejects.toMatchObject({ code: '42501' });
    await add(M);
    expect(await asUser(A, async (c) => (await c.query('select * from tg_watchlist_items')).rows)).toEqual([]);
  });
  it('limits the worker to market tables', async () => {
    for (const t of ['users', 'assets', 'tg_watchlists', 'tg_watchlist_items', 'tg_settings', 'fx_rate_cache']) await expect(asWorker(`select * from ${t}`), t).rejects.toMatchObject({ code: '42501' });
    await asWorker(`insert into tg_instruments (symbol, name, market, currency) values ('AAPL', 'Apple', 'US', 'USD')`);
    await asWorker(`insert into tg_prices (symbol, trade_date, open, high, low, close, adj_close, volume) values ('AAPL', '2027-01-01', 1, 2, 1, 2, 2, 5)`);
    await asWorker(`insert into tg_fx (base, rate_date, rate_to_sgd, source) values ('CNY', '2027-01-01', 0.18, 'x')`);
  });
  it('lets members read market facts but not change them', async () => {
    await asUser(M, (c) => c.query('select * from tg_scores'));
    await expect(asUser(M, (c) => c.query('delete from tg_scores'))).rejects.toMatchObject({ code: '42501' });
  });
  it('still refuses a bank account in Hong Kong dollars', async () => { await admin('POST', '/accounts', { name: 'HK', kind: 'bank', currency: 'HKD' }, 400); await expect(asUser(A, (c) => c.query(`insert into accounts (household_id, owner_id, name, kind, currency) values ($1,$2,'HK','bank','HKD')`, [A.householdId, A.userId]))).rejects.toThrow(); });
  it('includes personal lists in the export', async () => { await list(); expect((await member('GET', '/export')).tg_watchlists).toHaveLength(1); });
});
