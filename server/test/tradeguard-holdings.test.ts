import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.ts';
import { asReader, asSystem, asUser, type Ctx } from '../src/db.ts';
import { loadBaseline } from '../src/forecast.ts';
import { fxToSgd, refreshStockPrices, setMarketAdapter, yahoo } from '../src/market.ts';
import { sizeLimit } from '../src/tradeguard/holdings.ts';
import { syncHoldings } from '../src/tradeguard/sync.ts';
import { runWorker, setWorker } from '../src/tradeguard/worker.ts';
import { boot, client, day, fakeMarket, family, today, type Client } from './helpers.ts';

let admin: Client, member: Client, A: Ctx, M: Ctx;
beforeAll(boot);
beforeEach(async () => {
  await asSystem((c) => c.query('truncate households, fx_rate_cache, tg_instruments, tg_benchmarks, tg_fx, tg_runs cascade'));
  ({ admin, member } = await family());
  const users = await asSystem(async (c) => (await c.query('select * from users')).rows);
  const ctx = (role: string): Ctx => { const u = users.find((u) => u.role === role); return { userId: u.id, householdId: u.household_id, role: u.role, timezone: u.timezone, today }; };
  A = ctx('admin'); M = ctx('member'); fakeMarket();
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

const T = '/v1/tradeguard', WHY = 'Margins fall two quarters in a row';
const inst = (symbol: string, market: string, currency: string, lot = 1) => sys(`insert into tg_instruments (symbol, name, market, currency, lot_size, full_history) values ($1, $1 || ' Ltd', $2, $3, $4, true)`, [symbol, market, currency, lot]);
/** Closes for the days up to `last`, newest at the end. */
const prices = async (symbol: string, closes: number[], last = today, spread = 0) => { await sys('delete from tg_prices where symbol = $1', [symbol]); for (const [i, p] of closes.entries()) await sys('insert into tg_prices values ($1, $2::date - $3::int, $4::float8, $4::float8 + $5::float8, $4::float8, $4::float8, $4::float8, 1000)', [symbol, last, closes.length - 1 - i, p, spread]); };
const action = (symbol: string, kind: string, date: string, value: number) => sys('insert into tg_actions values ($1,$2,$3,$4) on conflict (symbol, action_date, kind) do update set value = excluded.value', [symbol, date, kind, value]);
const trade = (o: any = {}, expect = 200, who = admin) => who('POST', `${T}/trades`, { symbol: 'NVDA', tag: 'trade', side: 'bought', date: day(-20), units: 10, price: 100, fees_sgd: 5, fx_rate: 1.3, wrong_if: WHY, ...o }, expect);
const one = async (id: string, who = admin) => who('GET', `${T}/holdings/${id}`), list = (who = admin) => who('GET', `${T}/holdings`);
const events = async (id: string, kind: string) => (await one(id)).events.filter((e: any) => e.kind === kind);
const net = async () => (await admin('GET', '/wealth')).netWorth.net;
const ready = async () => { await admin('POST', `${T}/accept`); await member('POST', `${T}/accept`); await inst('NVDA', 'US', 'USD'); await prices('NVDA', [100, 100, 100]); };

describe('after prices arrive', () => {
  beforeEach(ready);
  it('changes units and price together when a share splits', async () => {
    const { holding_id: id } = await trade(); expect(await net()).toBe(1300);
    await action('NVDA', 'split', today, 10); await prices('NVDA', [10, 10, 10]);
    setMarketAdapter({ name: 'x', quote: async () => ({ date: today, value: 10, currency: 'USD' }), fxToSgd: async () => [] });
    await sys(`update tg_prices set trade_date = trade_date`); await refreshStockPrices(); expect(await net()).toBe(1300); // the hourly price must wait for the units
    await syncHoldings(); await syncHoldings(); fakeMarket();
    expect(await net()).toBe(1300); expect(await one(id)).toMatchObject({ units: 100, avg_price: 10, cost_sgd: 1305 }); expect(await events(id, 'split')).toHaveLength(1);
  });
  it('updates holdings after a worker run, even one that failed', async () => {
    const { holding_id: id } = await trade(); await prices('NVDA', [120, 120]); (config as any).marketData = 'yahoo';
    try { setWorker([process.execPath, '-e', '']); await runWorker('us'); expect((await one(id)).unit_price).toBe(120); await prices('NVDA', [130, 130]); setWorker([process.execPath, '-e', 'process.exit(1)']); await expect(runWorker('us')).rejects.toThrow(); expect((await one(id)).unit_price).toBe(130); }
    finally { setWorker(null); (config as any).marketData = 'none'; }
  });
  it('leaves units bought after the split alone, and a back-dated purchase gets it', async () => {
    await action('NVDA', 'split', day(-10), 10); const { holding_id: id } = await trade({ date: day(-5) }); expect((await one(id)).units).toBe(10);
    expect(await trade({ date: day(-15) })).toMatchObject({ holding_id: id, units: 110 });
  });
  it('can be undone for good', async () => {
    await action('NVDA', 'split', day(-10), 10); const { holding_id: id } = await trade(); const [s] = await events(id, 'split');
    await admin('PATCH', `${T}/events/${s.id}`, { status: 'undone' }); await syncHoldings(); expect((await one(id)).units).toBe(10);
    await admin('PATCH', `${T}/events/${s.id}`, { status: 'applied' }); expect((await one(id)).units).toBe(100);
  });
  it('counts a split once when it was typed first, or when Yahoo moves its date', async () => {
    const { holding_id: id } = await trade(); await admin('POST', `${T}/holdings/${id}/events`, { kind: 'split', date: day(-10), ratio: 10 });
    await action('NVDA', 'split', day(-7), 10); await syncHoldings(); expect((await one(id)).units).toBe(100);
    await admin('POST', `${T}/holdings/${id}/events`, { kind: 'split', date: day(-9), ratio: 10 }, 409);
    await action('NVDA', 'split', day(-1), 3); await action('NVDA', 'split', today, 3); await syncHoldings(); expect((await one(id)).units).toBe(300);
  });
  it('asks when a split does not fit the trades', async () => {
    const { holding_id: id } = await trade(); await trade({ side: 'sold', date: day(-2), units: 8 });
    await action('NVDA', 'split', day(-10), .1); await syncHoldings();
    expect(await one(id)).toMatchObject({ units: 2 }); expect((await list()).questions).toMatchObject([{ kind: 'split', status: 'pending', holding_id: id }]);
  });
  it('suggests a dividend from before a split at its real size', async () => {
    await action('NVDA', 'split', '2024-06-10', 10); await action('NVDA', 'dividend', '2024-03-05', .004); await action('NVDA', 'dividend', '2024-02-01', .004);
    const { holding_id: id } = await trade({ date: '2024-02-01' });
    const d = await events(id, 'dividend'); expect(d).toHaveLength(1); expect(d[0]).toMatchObject({ event_date: '2024-03-05', gross: .4, tax_withheld: .12, status: 'pending' }); // 10 × 0.04, less 30%
    expect((await one(id)).dividends_sgd).toBe(0);
    await admin('PATCH', `${T}/events/${d[0].id}`, { status: 'applied', fx_rate: 1.34 }); expect((await one(id)).dividends_sgd).toBe(.38);
    await syncHoldings(); expect((await events(id, 'dividend'))[0]).toMatchObject({ status: 'applied' });
  });
  it('does not scale a dividend by a split that was left out, or twice when Yahoo moved its date', async () => {
    await action('NVDA', 'split', day(-7), 10); await action('NVDA', 'dividend', day(-10), .004); const { holding_id: id } = await trade({ units: 100, price: 10 });
    const gross = async () => (await events(id, 'dividend'))[0].gross; expect(await gross()).toBe(4); // 100 × 0.04
    await action('NVDA', 'split', day(-5), 10); await syncHoldings(); expect(await gross()).toBe(4);
    await admin('PATCH', `${T}/events/${(await events(id, 'split'))[0].id}`, { status: 'undone' }); expect(await gross()).toBe(.4); // typed in today's units
  });
  it('answers many questions sent at once', async () => {
    for (let i = 2; i < 14; i++) await action('NVDA', 'dividend', day(-i), 1); const { holding_id: id } = await trade();
    await Promise.all([...(await events(id, 'dividend')).map((e: any) => admin('PATCH', `${T}/events/${e.id}`, { status: 'applied', fx_rate: 1 })), syncHoldings(), syncHoldings()]); expect((await one(id)).dividends_sgd).toBe(84);
  });
  it('forgets what Yahoo reported once no trade is left', async () => {
    await action('NVDA', 'split', day(-10), 10); await action('NVDA', 'dividend', day(-3), 1); await prices('NVDA', [100, 50, 50]); const a = await trade(), id = a.holding_id;
    expect((await list()).questions).toHaveLength(2); await admin('PATCH', `${T}/events/${(await events(id, 'split'))[0].id}`, { status: 'undone' });
    await admin('DELETE', `${T}/events/${a.event_id}`); expect((await one(id)).events).toEqual([]);
    expect((await trade()).units).toBe(100);
    await trade({ side: 'sold', date: day(-4), units: 100 }); expect((await list()).questions).toEqual([]);
  });
  it('mentions a dividend typed by hand next to the same one from Yahoo', async () => {
    await action('NVDA', 'dividend', day(-10), 1); const { holding_id: id } = await trade(); expect((await list()).questions[0].typed).toBeNull();
    await admin('POST', `${T}/holdings/${id}/events`, { kind: 'dividend', date: day(-2), gross: 10, fx_rate: 1 }); expect((await list()).questions[0].typed).toMatchObject({ event_date: day(-2), gross: 10 });
  });
  it('confirms several at once, and updates or drops a suggestion when trades change', async () => {
    await action('NVDA', 'dividend', day(-10), 1); await action('NVDA', 'dividend', day(-5), 1); const { holding_id: id } = await trade();
    const extra = await trade({ date: day(-15), units: 5 }); expect((await events(id, 'dividend')).map((e: any) => e.gross)).toEqual([15, 15]);
    await admin('DELETE', `${T}/events/${extra.event_id}`); await trade({ side: 'sold', date: day(-7), units: 10 }); expect((await events(id, 'dividend')).map((e: any) => e.gross)).toEqual([10]);
    await admin('PATCH', `${T}/holdings/${id}/dividends`, { status: 'applied' }); expect((await one(id)).dividends_sgd).toBe(9.1); // 7 × 1.3
  });
  it('starts tax at the usual rate of each market', async () => {
    for (const [s, m, c] of [['7203.T', 'JP', 'JPY'], ['0005.HK', 'HK', 'HKD'], ['H78.SI', 'SG', 'USD']]) { await inst(s, m, c); await prices(s, [100, 100]); await action(s, 'dividend', day(-3), 1000); const t = await trade({ symbol: s, units: 1, fx_rate: 1 }); expect((await events(t.holding_id, 'dividend'))[0].tax_withheld, s).toBe({ JP: 153.15, HK: 0, SG: 0 }[m]); }
  });
  it('asks about a fall of more than 25% and not about 24%', async () => {
    await prices('NVDA', [100, 76, 76]); const { holding_id: id } = await trade(); expect((await list()).questions).toEqual([]);
    await prices('NVDA', [100, 74, 74]); await syncHoldings(); const [q] = (await list()).questions; expect(q).toMatchObject({ kind: 'fall', event_date: day(-1), holding_id: id });
    await admin('PATCH', `${T}/events/${q.id}`, { status: 'dismissed' }); await syncHoldings(); expect((await list()).questions).toEqual([]); expect((await one(id)).units).toBe(10);
  });
  it('drops the fall question once the split is recorded', async () => {
    await prices('NVDA', [100, 50, 50]); const { holding_id: id } = await trade(); expect((await list()).questions).toHaveLength(1);
    await admin('POST', `${T}/holdings/${id}/events`, { kind: 'split', date: day(-1), ratio: 2 }); expect((await list()).questions).toEqual([]); expect(await one(id)).toMatchObject({ units: 20 });
  });
});

describe('who sees trades', () => {
  beforeEach(ready);
  it('shows them to the owner, and to the admin without letting them change anything', async () => {
    const { holding_id: id } = await trade({}, 200, member); const [a] = await member('GET', '/assets');
    await member('PATCH', `/assets/${a.id}`, { visibility: 'shared_household' });
    expect((await list()).items).toMatchObject([{ mine: false, owner: 'Member' }]); expect((await list()).totals.value_sgd).toBe(0); await one(id);
    for (const [m, u, b] of [['PATCH', `/holdings/${id}`, { wrong_if: WHY }], ['DELETE', `/holdings/${id}`], ['POST', `/holdings/${id}/events`, { kind: 'split', date: day(-1), ratio: 2 }], ['DELETE', `/events/${(await events(id, 'bought'))[0].id}`]] as const) await admin(m, T + u, b, 404);
    await admin('PATCH', `/assets/${a.id}`, { quantity: 5 }, 409);
    await trade(); expect((await list(member)).items).toHaveLength(1);
    expect(await asUser(M, async (c) => (await c.query('select * from tg_events where owner_id <> $1', [M.userId])).rows)).toEqual([]);
  });
  it('audits trades privately and exports them', async () => {
    await trade(); expect((await admin('GET', '/export')).tg_events).toHaveLength(1);
    const seen = async (x: Ctx) => asUser(x, async (c) => (await c.query(`select * from audit_logs where table_name in ('tg_events','tg_holdings')`)).rowCount); expect(await seen(A)).toBe(2); expect(await seen(M)).toBe(0);
  });
  it('needs sign-in and the notice on every route', async () => {
    await sys('truncate tg_settings'); const id = crypto.randomUUID();
    for (const [m, u] of [['GET', '/holdings'], ['GET', `/holdings/${id}`], ['GET', '/holdings/untagged'], ['POST', '/holdings/adopt'], ['POST', '/trades'], ['POST', '/trades/preview'], ['POST', `/holdings/${id}/events`], ['PATCH', `/holdings/${id}/dividends`], ['PATCH', `/events/${id}`], ['DELETE', `/events/${id}`], ['PATCH', `/holdings/${id}`], ['DELETE', `/holdings/${id}`], ['GET', '/settings'], ['PATCH', '/settings']] as const) { await client()(m, T + u, undefined, 401); expect((await admin(m, T + u, undefined, 403)).code).toBe('disclaimer'); }
  });
  it('removes everything with the household', async () => { await trade(); await sys('delete from households'); expect(await sys('select 1 from tg_events')).toEqual([]); });
});

describe('trades', () => {
  beforeEach(ready);
  it('needs a reason on the first purchase only', async () => {
    await trade({ wrong_if: ' 123456789 ' }, 400); await trade({ wrong_if: undefined }, 422); expect((await admin('GET', '/assets'))).toEqual([]);
    const a = await trade({ wrong_if: '1234567890' }), b = await trade({ wrong_if: undefined }); expect(b).toMatchObject({ holding_id: a.holding_id, units: 20 });
  });
  it('refuses what cannot be right', async () => {
    await trade({ date: day(1) }, 422); await trade({ units: 0 }, 400); await trade({ symbol: 'NOPE' }, 422); await trade({ side: 'sold' }, 422);
    await trade(); expect((await trade({ side: 'sold', units: 11 }, 422)).error).toContain('more units'); expect((await list()).items[0].units).toBe(10);
  });
  it('fills in the rate of the day and the usual fee', async () => {
    expect(await trade({ fx_rate: undefined, fees_sgd: undefined, units: 100 })).toMatchObject({ fx_rate: 1.3, fees_sgd: 39 }); // 0.3% of S$13,000
    expect(await trade({ fees_sgd: undefined, units: 1 })).toMatchObject({ fees_sgd: 5 });
    setMarketAdapter(null); try { await inst('0005.HK', 'HK', 'HKD'); await sys(`delete from fx_rate_cache where base = 'HKD'`); expect((await trade({ symbol: '0005.HK', fx_rate: undefined }, 422)).code).toBe('fx_unavailable'); } finally { fakeMarket(); }
  });
  it('values a holding at today’s rate at once, even when only an old one was saved', async () => {
    await inst('0005.HK', 'HK', 'HKD'); await prices('0005.HK', [100, 100]); await trade({ symbol: '0005.HK', date: '2024-03-01', units: 1, fx_rate: .17 }); expect(await net()).toBe(130); // the fake market says 1.3 today
  });
  it('keeps a trade and a long-term holding of one share apart', async () => {
    const a = await trade(), b = await trade({ tag: 'long' }); expect(b.holding_id).not.toBe(a.holding_id); expect((await list()).items).toHaveLength(2);
    await admin('PATCH', `${T}/holdings/${a.holding_id}`, { tag: 'long' }, 409); await admin('DELETE', `${T}/holdings/${b.holding_id}`);
    await admin('PATCH', `${T}/holdings/${a.holding_id}`, { tag: 'long' }); expect(await events(a.holding_id, 'tag')).toMatchObject([{ tag: 'long', event_date: today }]); expect(await admin('GET', '/assets')).toHaveLength(1);
  });
  it('counts two sent at once', async () => {
    const { holding_id: id } = await trade(); await Promise.all([trade(), trade(), trade()]); expect((await one(id)).units).toBe(40);
    await admin('DELETE', `${T}/holdings/${id}`); await Promise.all([trade(), trade()]); expect((await list()).items).toMatchObject([{ units: 20 }]);
  });
  it('works out a sale, then keeps the holding at zero and out of net worth', async () => {
    const { holding_id: id } = await trade(); expect(await trade({ side: 'sold', date: day(-1), units: 10, price: 120, fees_sgd: 5 })).toMatchObject({ units: 0, profit_sgd: 250 }); // 1560 − 5 − 1305
    expect(await net()).toBe(0); expect(await one(id)).toMatchObject({ units: 0, realised_sgd: 250 });
    await trade({ wrong_if: undefined, units: 1 }); expect((await one(id)).units).toBe(1);
  });
  it('refuses to delete a purchase a later sale needs', async () => { const a = await trade(); await trade({ side: 'sold', date: day(-1), units: 10 }); await admin('DELETE', `${T}/events/${a.event_id}`, undefined, 422); });
  it('corrects units, keeping the SGD cost of each unit', async () => {
    const { holding_id: id } = await trade(); await admin('POST', `${T}/holdings/${id}/events`, { kind: 'adjustment', date: today, units: 11, price: 100 }); expect(await one(id)).toMatchObject({ units: 11, cost_sgd: 1435 });
  });
  it('previews without saving', async () => {
    await action('NVDA', 'split', day(-10), 10); await prices('NVDA', Array(30).fill(10));
    expect(await admin('POST', `${T}/trades/preview`, { symbol: 'NVDA', tag: 'trade', side: 'bought', date: day(-20), units: 10, price: 100, wrong_if: WHY })).toMatchObject({ units: 100, units_today: 100, splits: [{ ratio: 10 }], restated: false });
    expect(await admin('POST', `${T}/trades/preview`, { symbol: 'NVDA', tag: 'trade', side: 'bought', date: day(-20), units: 100, price: 10, wrong_if: WHY })).toMatchObject({ restated: true });
    expect((await list()).items).toEqual([]); expect(await admin('GET', '/assets')).toEqual([]);
  });
  it('asks about today’s units when there is no price to check against', async () => {
    await action('NVDA', 'split', '2024-06-10', 10); const old = { symbol: 'NVDA', tag: 'long', side: 'bought', date: '2024-03-01', units: 100, price: 80, wrong_if: WHY };
    expect(await admin('POST', `${T}/trades/preview`, old)).toMatchObject({ units_today: 1000, restated: true, price_known: false }); expect(await admin('POST', `${T}/trades/preview`, { ...old, date: '2024-07-01' })).toMatchObject({ restated: false });
  });
  it('comes back to whole units after a 3-for-1 split', async () => {
    await action('NVDA', 'split', day(-10), 3); expect((await trade({ units: 33.33333333 })).units).toBe(100); expect((await trade({ side: 'sold', date: day(-1), units: 100 })).units).toBe(0);
  });
});

describe('Wealth', () => {
  beforeEach(ready);
  const put = (o = {}) => admin('POST', '/assets', { kind: 'stock', name: 'Nvidia', symbol: 'NVDA', currency: 'USD', quantity: 10, unit_cost: 50, unit_price: 90, price_date: today, ...o });
  it('offers shares from the four markets only', async () => {
    await put(); await put({ symbol: '1155.KL', currency: 'MYR' }); await put({ kind: 'fund', symbol: 'SPY' }); await put({ symbol: 'AAPL', quantity: 0 });
    expect((await admin('GET', `${T}/holdings/untagged`)).map((a: any) => a.symbol)).toEqual(['NVDA']);
  });
  it('takes one over with its units and cost', async () => {
    const a = await put(), h = await admin('POST', `${T}/holdings/adopt`, { asset_id: a.id, tag: 'long', wrong_if: WHY });
    expect(await one(h.holding_id)).toMatchObject({ units: 10, avg_price: 50, cost_sgd: 650, cost_estimated: true, events: [{ kind: 'opening', event_date: today }] }); expect(await net()).toBe(1300);
    await admin('POST', `${T}/holdings/adopt`, { asset_id: a.id, tag: 'trade', wrong_if: WHY }, 409); expect(await admin('GET', `${T}/holdings/untagged`)).toEqual([]);
  });
  it('treats today’s units as today’s when an earlier date is given', async () => {
    await action('NVDA', 'split', day(-10), 10); const a = await put(), h = await admin('POST', `${T}/holdings/adopt`, { asset_id: a.id, tag: 'long', wrong_if: WHY, date: day(-20), fx_rate: 1.4 });
    expect(await one(h.holding_id)).toMatchObject({ units: 10, avg_price: 50, cost_sgd: 700, cost_estimated: false });
  });
  it('asks for a missing cost, and refuses a mismatched currency', async () => {
    const a = await put({ unit_cost: null }), b = { asset_id: a.id, tag: 'long', wrong_if: WHY }; await admin('POST', `${T}/holdings/adopt`, b, 422); await admin('POST', `${T}/holdings/adopt`, { ...b, unit_cost: 40 });
    const s = await put({ currency: 'SGD' }); await admin('POST', `${T}/holdings/adopt`, { asset_id: s.id, tag: 'trade', wrong_if: WHY }, 422);
  });
  it('does not let a share already under Wealth count twice', async () => {
    const a = await put(); for (const side of ['bought', 'sold']) expect((await trade({ side }, 409)).error).toContain('Needs a tag'); expect(await net()).toBe(1170);
    await admin('POST', `${T}/holdings/adopt`, { asset_id: a.id, tag: 'trade', wrong_if: WHY }); expect((await trade({ date: today })).units).toBe(20);
    const b = await put(); expect((await trade({ date: today })).warnings.join()).toContain('without a tag'); expect((await admin('POST', `${T}/holdings/adopt`, { asset_id: b.id, tag: 'trade', wrong_if: WHY }, 409)).error).toContain('already have a trade holding');
    await put({ symbol: 'SPY', kind: 'fund' }); await inst('SPY', 'US', 'USD'); await prices('SPY', [1, 1]); expect((await trade({ symbol: 'SPY' })).warnings.join()).toContain('without a tag');
  });
  it('uses a split once when Yahoo moved its date', async () => {
    await action('NVDA', 'split', day(-10), 10); await action('NVDA', 'split', day(-8), 10); const a = await put(), h = await admin('POST', `${T}/holdings/adopt`, { asset_id: a.id, tag: 'long', wrong_if: WHY, date: day(-20) }); expect((await one(h.holding_id)).units).toBe(10);
  });
  it('keeps the trades of a shared holding out of the other member’s history', async () => {
    await trade({}, 200, member); const [a] = await member('GET', '/assets'); await member('PATCH', `/assets/${a.id}`, { visibility: 'shared_household' }); await trade({}, 200, member);
    expect(await sys(`select visibility from audit_logs where row_id = $1 and (new_row->>'quantity')::numeric = 20`, [a.id])).toEqual([{ visibility: 'private' }]);
  });
  it('cannot change the figures of a TradeGuard holding', async () => {
    await trade(); const [a] = await admin('GET', '/assets');
    for (const b of [{ quantity: 1 }, { unit_cost: 1 }, { unit_price: 1 }, { symbol: 'AAPL' }, { currency: 'SGD' }, { kind: 'fund' }, { price_date: day(-1) }]) expect((await admin('PATCH', `/assets/${a.id}`, b, 409)).error).toContain('TradeGuard');
    expect((await admin('DELETE', `/assets/${a.id}`, undefined, 409)).error).toContain('TradeGuard');
    await admin('PATCH', `/assets/${a.id}`, { name: 'My Nvidia', visibility: 'shared_household' }); await trade(); expect((await list()).items[0].units).toBe(20);
  });
});

describe('limits', () => {
  beforeEach(ready);
  const set = (b: any, e = 200) => admin('PATCH', `${T}/settings`, b, e), preview = (o: any = {}) => admin('POST', `${T}/trades/preview`, { symbol: 'NVDA', tag: 'trade', side: 'bought', date: today, units: 10, price: 100, fx_rate: 1.3, fees_sgd: 5, wrong_if: WHY, ...o });
  it('works out how many units stay within the limit', () => {
    const a = { capital: 100000, riskPct: 1.5, atr: 5, fx: 1.3 }; expect(sizeLimit({ ...a, lot: 1 })).toBe(115); expect(sizeLimit({ ...a, lot: 100 })).toBe(100); expect(sizeLimit({ ...a, atr: 50, lot: 100 })).toBe(0);
  });
  it('warns about size and still records', async () => {
    await set({ spare_cash_sgd: 100000 }); await prices('NVDA', Array(40).fill(100), today, 5); // high − low is 5 every day, so ATR is 5
    expect(await preview()).toMatchObject({ limit: { units: 115, capital_sgd: 100000, lot: 1 }, warnings: [] });
    const r = await trade({ date: today, units: 116 }); expect(r.warnings.join()).toContain('115'); expect(r.units).toBe(116); expect(await net()).toBe(15080); // spare cash is not net worth
  });
  it('uses TradeGuard holdings alone when no spare cash is entered, and shows no limit without enough prices', async () => {
    expect((await preview()).limit).toBeNull(); await prices('NVDA', Array(40).fill(100), today, 5); await trade({ units: 100 }); expect((await preview()).limit).toMatchObject({ capital_sgd: 13000, spare_cash_entered: false, units: 15 });
  });
  it('shows a long-term purchase as a part of capital', async () => { await set({ spare_cash_sgd: 13000 }); expect(await preview({ tag: 'long' })).toMatchObject({ limit: null, share_of_capital_pct: 10 }); });
  it('warns on the fourth trade of a day and past the daily loss', async () => {
    for (let i = 0; i < 3; i++) expect((await trade({ date: day(-3) })).warnings).toEqual([]);
    expect((await trade({ date: day(-3) })).warnings.join()).toContain('4 trades');
    const out = (price: number) => trade({ side: 'sold', date: day(-1), units: 10, price, fees_sgd: 0, fx_rate: 1 }); // each 10 units cost S$1,305
    const a = await out(805); expect(a.profit_sgd).toBe(6745); await admin('DELETE', `${T}/events/${a.event_id}`);
    const b = await out(80.5); expect(b).toMatchObject({ profit_sgd: -500, warnings: [] }); await admin('DELETE', `${T}/events/${b.event_id}`);
    const c = await out(80.4); expect(c).toMatchObject({ profit_sgd: -501 }); expect(c.warnings.join()).toContain('S$501');
  });
  it('keeps settings in range and to their owner', async () => {
    expect(await admin('GET', `${T}/settings`)).toMatchObject({ risk_pct: 1.5, trades_per_day: 3, day_loss_sgd: 500, spare_cash_sgd: null, fees: { JP: { pct: .3, min: 5 } } });
    await set({ risk_pct: 0 }, 400); await set({ risk_pct: 2, fees: { US: { pct: .1, min: 1 }, SG: { pct: .3, min: 5 }, HK: { pct: .3, min: 5 }, JP: { pct: .3, min: 5 } } }); expect((await member('GET', `${T}/settings`)).risk_pct).toBe(1.5); expect(await admin('GET', `${T}/settings`)).toMatchObject({ risk_pct: 2, fees: { US: { min: 1 } } });
  });
  it('agrees with net worth to the cent in every currency', async () => {
    for (const [s, m, c, p] of [['D05.SI', 'SG', 'SGD', 61.63], ['0005.HK', 'HK', 'HKD', 122.2], ['7203.T', 'JP', 'JPY', 3627.5]] as const) { await inst(s, m, c); await prices(s, [p, p]); await trade({ symbol: s, units: 7.333, price: p, fx_rate: 1 }); }
    await trade({ units: 3.137 }); expect((await list()).totals.value_sgd).toBe(await net());
    await sys(`delete from fx_rate_cache where base = 'JPY'`); const l = await list(); expect(l.missing_fx).toEqual(['JPY']); expect(l.items.find((i: any) => i.symbol === '7203.T').value_sgd).toBeNull();
  });
  it('compares with the index, and says when a price is old', async () => {
    for (const [d, p] of [[day(-20), 1000], [today, 1100]]) await sys(`insert into tg_benchmarks values ('^GSPC', $1, $2, $2, $2, $2, $2, 1)`, [d, p]);
    const { holding_id: id } = await trade(); expect(await one(id)).toMatchObject({ against_index: { name: 'S&P 500', share: 0, index: 100 }, stale: false });
    await prices('NVDA', [100], day(-12)); await syncHoldings(); expect((await one(id)).stale).toBe(true);
  });
  it('never tells anyone to buy, sell or hold', async () => {
    const { holding_id: id } = await trade({ units: 5000 }); for (const u of ['/holdings', `/holdings/${id}`, '/settings', '/holdings/untagged']) expect(JSON.stringify(await admin('GET', T + u)), u).not.toMatch(/\b(buy|sell|hold)\b/i); expect(JSON.stringify(await preview({ units: 9999 }))).not.toMatch(/\b(buy|sell|hold)\b/i);
  });
});
