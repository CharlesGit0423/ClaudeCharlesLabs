import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asReader, asSystem, asUser, type Ctx } from '../src/db.ts';
import { loadBaseline } from '../src/forecast.ts';
import { fxToSgd, yahoo } from '../src/market.ts';
import { boot, day, family, today, type Client } from './helpers.ts';

let admin: Client, member: Client, A: Ctx, M: Ctx;
beforeAll(boot);
beforeEach(async () => {
  await asSystem((c) => c.query('truncate households, fx_rate_cache, tg_instruments, tg_benchmarks, tg_fx, tg_runs cascade'));
  ({ admin, member } = await family());
  const users = await asSystem(async (c) => (await c.query('select * from users')).rows);
  const ctx = (role: string): Ctx => { const u = users.find((u) => u.role === role); return { userId: u.id, householdId: u.household_id, role: u.role, timezone: u.timezone, today }; };
  A = ctx('admin'); M = ctx('member');
  for (const [b, r] of [['USD', 1.3], ['HKD', .17], ['JPY', .008], ['MYR', .3]] as const) await rate(b, '2020-01-01', r);
});
const sys = <T = any>(sql: string, args: any[] = []) => asSystem(async (c) => (await c.query(sql, args)).rows as T[]);
const rate = (base: string, date: string, r: number) => sys(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ($1,$2,$3,'yahoo') on conflict (base, rate_date) do update set rate_to_sgd = excluded.rate_to_sgd`, [base, date, r]);

describe('Hong Kong dollars and yen', () => {
  const share = (o = {}) => admin('POST', '/assets', { kind: 'stock', name: 'HSBC', symbol: '0005.HK', currency: 'HKD', quantity: 10, unit_price: 100, unit_cost: 90, price_date: today, ...o });
  it('counts a share in HKD everywhere assets are counted', async () => {
    await share({ is_liquid: true });
    const w = await admin('GET', '/wealth');
    expect(w.netWorth.net).toBe(170); expect(w.netWorth.missingFx).toEqual([]);
    expect(await asReader(A, async (c) => (await loadBaseline(c, A)).sgd(1000, 'HKD'))).toBe(170);
  });
  it('says which rate is missing', async () => {
    await sys(`delete from fx_rate_cache where base = 'JPY'`);
    await share({ symbol: '7203.T', currency: 'JPY' });
    expect((await admin('GET', '/wealth')).netWorth.missingFx).toEqual(['JPY']);
  });
  it('keeps them out of everything that is not a share', async () => {
    await admin('POST', '/accounts', { name: 'HK', kind: 'bank', currency: 'HKD' }, 400);
    await admin('POST', '/loans', { name: 'HK', kind: 'other', currency: 'HKD', outstanding: 1 }, 400);
    await admin('POST', '/assets', { name: 'Cash', kind: 'other', currency: 'HKD', quantity: 1, unit_price: 1 }, 422);
    const a = await admin('POST', '/assets', { name: 'Cash', kind: 'other', currency: 'SGD', quantity: 1, unit_price: 1 });
    await admin('PATCH', `/assets/${a.id}`, { currency: 'HKD' }, 422);
    const cols = await sys(`select c.table_name t, c.column_name k from information_schema.columns c join information_schema.tables b using (table_schema, table_name) where c.domain_name = 'currency_code' and b.table_type = 'BASE TABLE' and c.table_name not in ('assets','fx_rate_cache')`);
    expect(cols.length).toBeGreaterThan(9);
    const checks = await sys(`select conrelid::regclass::text t, pg_get_constraintdef(oid) d from pg_constraint where contype = 'c'`);
    for (const { t, k } of cols) expect(checks.some((x) => x.t === t && x.d.includes(`(${k})::text = ANY`) && x.d.includes('MYR') && !x.d.includes('HKD')), `${t}.${k}`).toBe(true);
    await expect(asUser(A, (c) => c.query(`insert into accounts (household_id, owner_id, name, kind, currency) values ($1,$2,'HK','bank','HKD')`, [A.householdId, A.userId]))).rejects.toMatchObject({ code: '23514' });
  });
  it('refuses a typed rate that is the wrong way round', async () => {
    await admin('POST', '/v1/fx/rates', { currency: 'HKD', date: '2019-01-01', rate_to_sgd: 5.9 }, 422);
    await admin('POST', '/v1/fx/rates', { currency: 'HKD', date: '2019-01-01', rate_to_sgd: .171 });
  });
  describe('past yen rates', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('come from Frankfurter when Yahoo has none', async () => {
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (u: string) => { asked.push(u); return Response.json(u.includes('frankfurter') ? { rates: { '2024-03-01': { SGD: .00895 } } } : { chart: { result: [{ meta: {}, timestamp: [], indicators: { quote: [{}] } }] } }); });
      expect(await yahoo.fxToSgd('JPY', '2024-02-24', '2024-03-02')).toEqual([{ date: '2024-03-01', value: .00895 }]);
      expect(asked[1]).toContain('api.frankfurter.dev/v1/2024-02-24..2024-03-02');
    });
  });
  it('looks up a rate for the day of a trade', async () => { expect((await fxToSgd('HKD', day(-3))).rate).toBe(1.3); }); // 1.3 is the fake market's rate for anything but MYR
});
