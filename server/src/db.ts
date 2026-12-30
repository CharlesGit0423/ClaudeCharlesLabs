import pg from 'pg';
import { config } from './config.ts';

pg.types.setTypeParser(1082, (v) => v);              // date -> 'YYYY-MM-DD'
pg.types.setTypeParser(1700, (v) => Number(v));      // numeric
pg.types.setTypeParser(20, (v) => Number(v));        // bigint (counts)

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('error', (e) => console.error('Idle database client error:', e.message));

export type Db = pg.PoolClient;
export type Ctx = { userId: string; householdId: string; role: 'admin' | 'member'; timezone: string; today: string };

async function tx<T>(setup: (c: Db) => Promise<void>, fn: (c: Db) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('begin');
    await setup(c);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch((err) => { broken = err; });
    throw e;
  } finally {
    c.release(broken);
  }
}

const setCtx = (c: Db, x: Ctx) => c.query(
  `select set_config('app.user_id',$1,true), set_config('app.household_id',$2,true), set_config('app.role',$3,true), set_config('timezone',$4,true)`,
  [x.userId, x.householdId, x.role, x.timezone]);

const readAll = (c: Db) => c.query(`select set_config('app.read_all', 'on', true)`);

/** Run as the signed-in user. Row-level security applies to every statement. */
export const asUser = <T>(x: Ctx, fn: (c: Db) => Promise<T>) =>
  tx(async (c) => { await setCtx(c, x); await c.query('set local role fwc_app'); }, fn);

/** For read routes: like asUser, but the household admin also sees members' private records. Never use it to write their data. */
export const asReader = <T>(x: Ctx, fn: (c: Db) => Promise<T>) =>
  tx(async (c) => { await setCtx(c, x); await readAll(c); await c.query('set local role fwc_app'); }, fn);

/** What the AI advisers may read: the same records as asReader, in a transaction that cannot write. */
export const asAdvisor = <T>(x: Ctx, fn: (c: Db) => Promise<T>) =>
  tx(async (c) => { await setCtx(c, x); await readAll(c); await c.query('set local role fwc_app'); await c.query('set transaction read only'); }, fn);

/** Read-only variant for the AI Copilot: SELECT-only role, read-only transaction, short timeout. */
export const asCopilot = <T>(x: Ctx, fn: (c: Db) => Promise<T>) =>
  tx(async (c) => {
    await setCtx(c, x);
    await readAll(c);
    await c.query(`set local statement_timeout = '5s'`);
    await c.query('set local role fwc_copilot');
    await c.query('set transaction read only');
  }, fn);

/** Bypasses RLS. Only for auth, FX cache and background workers. */
export const asSystem = <T>(fn: (c: Db) => Promise<T>) => tx(async () => {}, fn);
