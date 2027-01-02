import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asReader, asSystem, asUser, type Ctx } from '../src/db.ts';
import { dueRuns, lastRuns, runDue, runWorker, setWorker, workerState, type Kind } from '../src/tradeguard/worker.ts';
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

const sg = (d: string, t: string) => new Date(`${d}T${t}:00+08:00`);
describe('when to fetch', () => {
  const at = (now: Date, l: Partial<Record<Kind, Date | null>> = {}) => dueRuns(now, { asia: now, us: now, figures: now, ...l });
  // 28 Dec 2026 is a Monday.
  it('fetches Asia at 18:30 from Monday to Friday', () => {
    const done = sg('2026-12-28', '18:40');
    expect(at(sg('2026-12-29', '18:29'), { asia: done })).toEqual([]);
    expect(at(sg('2026-12-29', '18:30'), { asia: done })).toEqual(['asia']);
    expect(at(sg('2027-01-03', '20:00'), { asia: sg('2027-01-01', '18:31') })).toEqual([]); // Sunday, and Friday is done
  });
  it('fetches the US at 06:30 from Tuesday to Saturday', () => {
    expect(at(sg('2026-12-28', '09:00'), { us: sg('2026-12-26', '06:35') })).toEqual([]);
    expect(at(sg('2026-12-29', '06:30'), { us: sg('2026-12-26', '06:35') })).toEqual(['us']);
  });
  it('catches up once after being off, and does not repeat', () => {
    expect(at(sg('2026-12-30', '10:00'), { asia: sg('2026-12-25', '18:31') })).toEqual(['asia']);
    expect(at(sg('2026-12-30', '11:00'), { asia: sg('2026-12-30', '10:05') })).toEqual([]);
  });
  it('fetches everything the first time', () => { expect(dueRuns(sg('2026-12-30', '10:00'), { asia: null, us: null, figures: null })).toEqual(['asia', 'us', 'figures']); });
});
describe('running the worker', () => {
  const stub = (code: string) => setWorker([process.execPath, '-e', code]);
  afterEach(() => setWorker(null));
  it('runs one at a time', async () => {
    stub('setTimeout(() => {}, 400)'); const first = runWorker('asia'); expect(workerState()).toBe('running');
    await expect(runWorker('us')).rejects.toMatchObject({ status: 409 }); await first; expect(workerState()).toBe('ready');
  });
  it('explains a busy database lock and an unknown share', async () => {
    stub('process.exit(3)'); await expect(runWorker('asia')).rejects.toMatchObject({ status: 409 });
    stub('process.exit(4)'); await expect(runWorker('share', 'NOPE')).rejects.toMatchObject({ status: 422 });
    stub('process.exit(1)'); await expect(runWorker('asia')).rejects.toMatchObject({ status: 502 });
  });
  it('passes on the database address but no other secrets', async () => {
    process.env.SMTP_URL = 'smtps://secret'; stub('process.exit(process.env.DATABASE_URL && !process.env.SMTP_URL && !process.env.APP_SECRET && !process.env.ANTHROPIC_API_KEY ? 0 : 1)'); await runWorker('asia'); process.env.SMTP_URL = '';
  });
  it('says when Python is missing and leaves the other jobs alone', async () => {
    setWorker(['/nowhere/python']); expect(workerState()).toBe('not_installed'); await runDue();
  });
  it('marks a run that never finished as failed, then tries again', async () => {
    await asSystem((c) => c.query(`insert into tg_runs (kind, started_at, finished_at, ok) values ('us', now(), now(), 5), ('figures', now(), now(), 5), ('asia', now() - interval '2 hours', null, 0)`));
    stub('process.exit(0)'); await runDue();
    const { rows: [r] } = await asSystem((c) => c.query(`select error, finished_at from tg_runs where kind = 'asia'`)); expect(r.error).toContain('stopped'); expect(r.finished_at).toBeTruthy();
    expect(await lastRuns()).toMatchObject({ asia: null });
  });
});
