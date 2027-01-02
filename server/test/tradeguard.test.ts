import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { asReader, asSystem, asUser, type Ctx } from '../src/db.ts';
import { dueRuns, lastRuns, runDue, runWorker, setWorker, workerState, type Kind } from '../src/tradeguard/worker.ts';
import { config } from '../src/config.ts';
import { migrate } from '../src/migrate.ts';
import { boot, client, family, today, type Client } from './helpers.ts';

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

beforeAll(() => { (config as any).marketData = 'yahoo'; }); // every test here replaces the worker program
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

describe('API', () => {
  const T = '/v1/tradeguard', parts = { parts: [{ part: 'Trend', points: 40, max: 40, lines: [] }], missing: [] };
  const share = (symbol: string, market: string, currency: string, o: { score?: number | null; volume?: number; last?: string; close?: number } = {}) => asSystem(async (c) => {
    const { score = 50, volume = 1e6, last = '2026-12-30', close = 10 } = o;
    await c.query(`insert into tg_instruments (symbol, name, market, currency) values ($1, $1 || ' Ltd', $2, $3)`, [symbol, market, currency]);
    await c.query(`insert into tg_prices select $1, $2::date - n, $3, $3, $3, $3, $3, $4 from generate_series(0, 219) n`, [symbol, last, close, volume]);
    for (const rule of ['trade', 'long']) await c.query(`insert into tg_scores (symbol, trade_date, rule, score, status, regime, parts) values ($1, $2, $3, $4, $5, 'trending', $6)`, [symbol, last, rule, score, score === null ? 'not_enough_data' : 'ok', parts]);
  });
  const accept = () => admin('POST', `${T}/accept`);
  afterEach(() => setWorker(null));

  it('needs sign-in everywhere, then the disclaimer', async () => {
    const id = crypto.randomUUID(), all = [['GET', '/status'], ['POST', '/accept'], ['GET', '/markets/SG/top-setups'], ['GET', '/shares/D05.SI'], ['GET', '/shares/D05.SI/prices'], ['POST', '/shares'], ['GET', '/watchlists'], ['POST', '/watchlists'], ['PATCH', `/watchlists/${id}`], ['DELETE', `/watchlists/${id}`], ['POST', `/watchlists/${id}/items`], ['DELETE', `/watchlists/${id}/items/D05.SI`], ['POST', '/refresh']] as const;
    for (const [m, u] of all) await client()(m, T + u, undefined, 401);
    for (const [m, u] of all.slice(2)) expect((await admin(m, T + u, undefined, 403)).code).toBe('disclaimer');
    expect((await admin('GET', `${T}/status`)).accepted).toBe(false); await accept(); expect((await admin('GET', `${T}/status`)).accepted).toBe(true);
    await admin('GET', `${T}/watchlists`); await member('GET', `${T}/watchlists`, undefined, 403); // each person accepts for themselves
  });
  it('lists the best setups of a market', async () => {
    await accept(); await asSystem((c) => c.query(`insert into tg_fx values ('HKD', '2026-12-30', 0.17, 'x')`));
    await share('0002.HK', 'HK', 'HKD', { score: 70 }); await share('0001.HK', 'HK', 'HKD', { score: 70 }); await share('0003.HK', 'HK', 'HKD', { score: 90 });
    await share('0004.HK', 'HK', 'HKD', { score: 99, volume: 500_000 }); // S$850,000 a day
    await share('0005.HK', 'HK', 'HKD', { score: null }); await share('0006.HK', 'HK', 'HKD', { score: 95, last: '2026-11-01' }); await share('D05.SI', 'SG', 'SGD');
    const r = await admin('GET', `${T}/markets/HK/top-setups?min_score=60`);
    expect(r).toMatchObject({ market: 'HK', as_of_date: '2026-12-30', disclaimer_tag: 'INFORMATIVE_ONLY' });
    expect(r.items.map((i: any) => i.symbol)).toEqual(['0003.HK', '0001.HK', '0002.HK']); expect(r.items[0]).toMatchObject({ close_native: 10, close_sgd: 1.7, setup_score: 90 });
    expect((await admin('GET', `${T}/markets/HK/top-setups?limit=1&rule=long`)).items).toHaveLength(1);
    expect((await admin('GET', `${T}/markets/JP/top-setups`))).toMatchObject({ as_of_date: null, items: [] });
    await admin('GET', `${T}/markets/XX/top-setups`, undefined, 400);
  });
  it('shows a share with its working and averages', async () => {
    await accept(); await share('D05.SI', 'SG', 'SGD');
    expect(await admin('GET', `${T}/shares/D05.SI`)).toMatchObject({ symbol: 'D05.SI', close_native: 10, scores: { trade: { score: 50, parts: parts.parts }, long: { score: 50 } } });
    const p = await admin('GET', `${T}/shares/D05.SI/prices`); expect(p).toHaveLength(220); expect(p[0]).toMatchObject({ sma200: null, ema21: null }); expect(p.at(-1)).toMatchObject({ date: '2026-12-30', close: 10, sma50: 10, sma200: 10, ema21: 10 });
    await admin('GET', `${T}/shares/ZZZ`, undefined, 404);
  });
  it('adds a share only when it can be confirmed', async () => {
    await accept(); setWorker([process.execPath, '-e', 'process.exit(4)']);
    await admin('POST', `${T}/shares`, { symbol: 'NOPE' }, 422); await admin('POST', `${T}/shares`, { symbol: 'x;rm' }, 400);
    await share('0700.HK', 'HK', 'HKD'); expect(await admin('POST', `${T}/shares`, { symbol: '700.hk' })).toMatchObject({ symbol: '0700.HK' });
  });
  it('keeps watchlists', async () => {
    await accept(); await member('POST', `${T}/accept`); await share('D05.SI', 'SG', 'SGD', { score: 81 });
    const w = await member('POST', `${T}/watchlists`, { name: 'Banks' });
    await member('POST', `${T}/watchlists/${w.id}/items`, { symbol: 'D05.SI', rule: 'long', note: 'Dividend' }); await member('POST', `${T}/watchlists/${w.id}/items`, { symbol: 'D05.SI', rule: 'long', note: 'Yield' });
    await member('POST', `${T}/watchlists/${w.id}/items`, { symbol: 'NOPE' }, 404);
    expect((await member('GET', `${T}/watchlists`))[0]).toMatchObject({ name: 'Banks', mine: true, items: [{ symbol: 'D05.SI', note: 'Yield', rule: 'long', score: 81, close_native: 10 }] });
    expect((await admin('GET', `${T}/watchlists`))[0]).toMatchObject({ mine: false, owner: 'Member' });
    await admin('PATCH', `${T}/watchlists/${w.id}`, { name: 'X' }, 404); await admin('DELETE', `${T}/watchlists/${w.id}/items/D05.SI`, undefined, 404); await admin('POST', `${T}/watchlists/${w.id}/items`, { symbol: 'D05.SI' }, 404);
    await member('PATCH', `${T}/watchlists/${w.id}`, { name: 'Local banks' }); await member('DELETE', `${T}/watchlists/${w.id}/items/D05.SI`);
    expect((await member('GET', `${T}/watchlists`))[0]).toMatchObject({ name: 'Local banks', items: [] }); await member('DELETE', `${T}/watchlists/${w.id}`);
  });
  it('limits refreshing to once in 10 minutes', async () => {
    await accept(); setWorker([process.execPath, '-e', '']); await admin('POST', `${T}/refresh`);
    await asSystem((c) => c.query(`insert into tg_runs (kind) values ('asia')`)); await admin('POST', `${T}/refresh`, undefined, 429);
    await vi.waitFor(() => expect(workerState()).toBe('ready'), 5000); setWorker(['/nowhere/python']); await asSystem((c) => c.query('truncate tg_runs')); await admin('POST', `${T}/refresh`, undefined, 503);
  });
  it('reports how fresh each market is', async () => {
    await share('D05.SI', 'SG', 'SGD'); await asSystem((c) => c.query(`insert into tg_runs (kind, finished_at, ok, failed) values ('asia', now(), 1, '{"A17U.SI":"no data"}')`));
    const s = await admin('GET', `${T}/status`); expect(s.markets.SG).toMatchObject({ as_of_date: '2026-12-30', shares: 1 }); expect(s.markets.JP.as_of_date).toBeNull(); expect(s.runs.asia).toMatchObject({ ok: 1, failed: { 'A17U.SI': 'no data' } });
  });
  it('never tells anyone to buy, sell or hold', async () => {
    await accept(); await share('D05.SI', 'SG', 'SGD');
    for (const u of ['/status', '/markets/SG/top-setups', '/shares/D05.SI', '/watchlists']) expect(JSON.stringify(await admin('GET', T + u))).not.toMatch(/\b(buy|sell|hold)\b/i);
  });
});
describe('after the review', () => {
  afterEach(() => { setWorker(null); });
  it('tries again when most shares failed', async () => {
    const failed = (n: number) => JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`S${i}`, 'no data'])));
    await asSystem((c) => c.query(`insert into tg_runs (kind, finished_at, ok, failed) values ('asia', now(), 1, $1), ('us', now(), 95, $2)`, [failed(19), failed(5)]));
    const last = await lastRuns(); expect(last.asia).toBeNull(); expect(last.us).not.toBeNull();
    const s = await admin('GET', '/v1/tradeguard/status'); expect(s.runs.asia.complete).toBe(false); expect(s.runs.us.complete).toBe(true);
  });
  it('repairs access after a restore onto a new server', async () => {
    await asSystem((c) => c.query('revoke all on tg_prices, tg_scores from fwc_app, fwc_worker')); await migrate();
    const ok = await asSystem(async (c) => (await c.query(`select has_table_privilege('fwc_app', 'tg_prices', 'select') a, has_table_privilege('fwc_worker', 'tg_scores', 'insert') w, has_table_privilege('fwc_app', 'tg_prices', 'insert') no`)).rows[0]);
    expect(ok).toEqual({ a: true, w: true, no: false });
  });
  it('contacts nobody when market data is turned off', async () => {
    const was = config.marketData; (config as any).marketData = 'none'; setWorker([process.execPath, '-e', '']);
    try { expect(workerState()).toBe('off'); await admin('POST', '/v1/tradeguard/accept'); await admin('POST', '/v1/tradeguard/refresh', undefined, 503); await admin('POST', '/v1/tradeguard/shares', { symbol: 'NEW1' }, 503); } finally { (config as any).marketData = was; }
  });
});
describe('wording', () => {
  it('has no instruction to trade in the screens or the scores', () => {
    const disclaimer = /const DISCLAIMER = .*;\n/;
    for (const f of ['web/src/tradeguard.tsx', 'web/src/holdings.tsx', 'server/src/tradeguard/holdings.ts', 'web/src/pricechart.tsx', 'worker/tradeguard/sync.py', 'worker/tradeguard/fetch.py', 'worker/tradeguard/trade_score.py', 'worker/tradeguard/long_score.py']) expect(readFileSync(f, 'utf8').replace(disclaimer, ''), f).not.toMatch(/\b(buy|sell|hold)\b/i);
  });
});
