/** Fills an empty database with made-up data so you can look around. Sign in: demo@example.com / demo-password-123 */
export {};
process.env.ALLOW_SIGNUP = 'true';
const { buildApp } = await import('../server/src/app.ts');
const { asSystem, pool } = await import('../server/src/db.ts');
const { migrate } = await import('../server/src/migrate.ts');
const { addDays, addMonths, monthStart } = await import('../server/src/util.ts');
const { settle } = await import('../server/src/tradeguard/sync.ts');
const { config } = await import('../server/src/config.ts');

if (config.production) throw new Error('Demo data is for development only.');
await migrate();
if ((await asSystem((c) => c.query('select 1 from households limit 1'))).rowCount) { console.error('The database already has a household. Demo data only goes into an empty one.'); process.exit(1); }
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(new Date());
await asSystem(async (c) => { for (let i = 0; i < 420; i++) for (const [b, r] of [['MYR', .305], ['USD', 1.29]] as const) await c.query(`insert into fx_rate_cache (base, rate_date, rate_to_sgd, source) values ($1,$2,$3,'demo') on conflict do nothing`, [b, addDays(today, -i), (r * (1 + Math.sin(i / 25) * .012)).toFixed(6)]); });

const app = await buildApp(); let cookie = '';
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: any) => { const r = await app.inject({ method, url: `/api${url}`, headers: { cookie }, payload }); const s = r.cookies[0]; if (s) cookie = `${s.name}=${s.value}`; if (r.statusCode !== 200) throw new Error(`${url}: ${r.body}`); return r.json(); };
await call('POST', '/auth/signup', { household: 'Demo Family', name: 'Demo Admin', email: 'demo@example.com', password: 'demo-password-123' });
const cats = await call('GET', '/categories'), cat = (n: string) => cats.find((c: any) => c.name === n).id, S = 'shared_household';
const bank = await call('POST', '/accounts', { name: 'DBS Multiplier', kind: 'bank', opening_balance: 42000, visibility: S }), card = await call('POST', '/accounts', { name: 'UOB One Card', kind: 'credit_card', visibility: S }), mbb = await call('POST', '/accounts', { name: 'Maybank MY', kind: 'bank', currency: 'MYR', opening_balance: 18000, visibility: S });
const m0 = addMonths(monthStart(today), -5), on = (d: number) => addDays(m0, d - 1);
const sg = await call('POST', '/properties', { name: 'SG Home', country: 'SG', currency: 'SGD', market_value: 1480000, imputed_monthly_rent: 4600, expected_growth_pct: 2.5, visibility: S }), my = await call('POST', '/properties', { name: 'JB Condo', country: 'MY', currency: 'MYR', usage: 'rental', market_value: 680000, expected_growth_pct: 1, selling_cost_pct: 3, visibility: S });
await call('POST', '/loans', { name: 'SG home loan', property_id: sg.id, outstanding: 720000, annual_rate_pct: 3.1, monthly_payment: 3450, remaining_months: 300, benchmark: 'SORA_3M', lock_in_end: addDays(today, 71), clawback_amount: 10800, switching_fees: 2500, offer_rate_pct: 2.4, visibility: S });
await call('POST', '/loans', { name: 'JB condo loan', property_id: my.id, currency: 'MYR', outstanding: 390000, annual_rate_pct: 4.3, monthly_payment: 2420, remaining_months: 240, benchmark: 'OPR', visibility: S });
for (const [name, amount, c, d, extra] of [['SG home loan', 3450, 'SG Home Loan', 1, { property_id: sg.id }], ['Singtel broadband', 49.9, 'Broadband', 5, { account_id: card.id }], ['Netflix', 22.98, 'Streaming', 8, { account_id: card.id }], ['Math tuition', 480, 'External Tuition', 3, {}], ['Family insurance', 620, 'Insurance', 10, {}], ['JB condo loan', 2420, 'MY Home Loan', 2, { currency: 'MYR', property_id: my.id, account_id: mbb.id }], ['JB mgmt fee', 380, 'MY Mgmt Fee', 4, { currency: 'MYR', property_id: my.id, account_id: mbb.id }], ['Salary', 9800, 'Salary', 1, { type: 'income' }], ['JB condo rent', 2900, 'Rental Income', 5, { type: 'income', currency: 'MYR', property_id: my.id, account_id: mbb.id }], ['SP Services', 165, 'Utilities', 15, { posting_mode: 'review' }]] as [string, number, string, number, any][])
  await call('POST', '/recurring-rules', { name, amount, category_id: cat(c), anchor_date: on(d), account_id: bank.id, visibility: S, ...extra });
const drafts = await call('GET', '/transactions?status=pending_review'); for (const t of drafts.slice(1)) await call('PATCH', `/transactions/${t.id}`, { status: 'posted' });
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
for (let d = m0; d <= today; d = addDays(d, 1)) {
  const add = (description: string, amount: number, c: string, extra = {}) => call('POST', '/transactions', { date: d, description, amount: +amount.toFixed(2), categoryId: cat(c), accountId: card.id, ...extra }), wd = new Date(d + 'T00:00:00Z').getUTCDay();
  if (wd === 6) { await add('JB Lotus', 180 + rnd() * 120, 'Grocery', { currency: 'MYR' }); await add('Petronas JB', 90 + rnd() * 30, 'Petrol', { currency: 'MYR' }); await add('Restoran Hua Mui', 60 + rnd() * 50, 'Foods – Restaurant', { currency: 'MYR' }); }
  if (wd === 3) await add('FairPrice', 70 + rnd() * 60, 'Grocery'); if (wd === 5) await add('Din Tai Fung', 80 + rnd() * 60, 'Foods – Restaurant'); if (wd === 1) await add('SimplyGo', 18 + rnd() * 8, 'Transport');
  if (d.endsWith('-20')) await call('POST', '/transactions', { type: 'transfer', date: d, description: 'UOB card bill', amount: 1400, accountId: bank.id, transferAccountId: card.id });
}
const tv = await call('POST', '/transactions', { date: addDays(today, -40), description: 'Courts fridge', amount: 1800, categoryId: cat('Shopping & Other'), accountId: card.id }); await call('POST', `/transactions/${tv.id}/installments`, { months: 12, fee: 0 });
for (const f of [['Car insurance', 1500, 'Car Insurance', 120, 12, 900], ['Road tax', 742, 'Road Tax', 60, 6, 300], ['SG property tax', 1900, 'SG Property Tax', 38, 12, 1700]] as const) await call('POST', '/sinking-funds', { name: f[0], target_amount: f[1], category_id: cat(f[2]), due_date: addDays(today, f[3]), cadence_months: f[4], saved_amount: f[5], visibility: S });
for (const p of [['SG condo fee', 'SG Mgmt Fee', 13, 3, 990, 'SGD'], ['JB quit rent', 'Quit Rent / Assessment', 3, 6, 420, 'MYR']] as const) await call('POST', '/reminder-policies', { title: p[0], category_id: cat(p[1]), next_due_date: addDays(today, p[2]), interval_months: p[3], expected_amount: p[4], currency: p[5], channels: ['email'], visibility: S });
for (const a of [{ name: 'DBS Group', kind: 'stock', symbol: 'D05.SI', quantity: 400, unit_cost: 34, unit_price: 52 }, { name: 'Maybank', kind: 'stock', symbol: '1155.KL', quantity: 3000, unit_cost: 8.6, unit_price: 9.9, currency: 'MYR' }, { name: 'CPF OA', kind: 'cpf_oa', unit_price: 98000 }, { name: 'CPF SA', kind: 'cpf_sa', unit_price: 71000 }, { name: 'CPF MA', kind: 'cpf_ma', unit_price: 46000 }]) await call('POST', '/assets', a);
const [earner] = await call('GET', '/household-members'), person = (display_name: string, relationship: string, years: number, residency_country = 'SG') => call('POST', '/household-members', { display_name, relationship, residency_country, date_of_birth: addMonths(today, -12 * years - 4) });
await call('PATCH', `/household-members/${earner.id}`, { date_of_birth: addMonths(today, -500) }); const spouse = await person('Demo Spouse', 'spouse', 39, 'MY'), son = await person('Demo Son', 'child', 11), daughter = await person('Demo Daughter', 'child', 7);
for (const p of [
  { name: 'Demo Shield plan', member_id: earner.id, policy_category: 'medishield_ip', hospital_tier: 'private', payment_rail: 'cpf_medisave', premium_amount: 980, cash_portion: 380, medisave_limit: 600, renewal_date: addDays(today, 48) }, { name: 'Demo Shield rider', member_id: earner.id, policy_category: 'medishield_ip', hospital_tier: 'rider', premium_amount: 720, renewal_date: addDays(today, 48) },
  { name: 'Demo term life', member_id: earner.id, policy_category: 'life_term', sum_assured: 500000, premium_amount: 95, billing_frequency: 'monthly', renewal_date: addDays(today, 12) }, { name: 'Demo critical illness', member_id: earner.id, policy_category: 'critical_illness', sum_assured: 200000, premium_amount: 1450, renewal_date: addDays(today, 130) },
  { name: 'Company group life', member_id: earner.id, policy_category: 'employer_group', benefit: 'life', sum_assured: 300000 }, { name: 'Company medical', member_id: earner.id, policy_category: 'employer_group', benefit: 'hospital', shared_with_family: true },
  { name: 'Demo medical card', member_id: spouse.id, policy_category: 'medical_my', country: 'MY', currency: 'MYR', payment_rail: 'cash_myr', premium_amount: 260, billing_frequency: 'monthly', renewal_date: addDays(today, 9) },
  { name: 'Demo child whole life', member_id: son.id, policy_category: 'life_whole', sum_assured: 150000, premium_amount: 2600, savings_portion: 2100, cash_value: 7400, renewal_date: addDays(today, 75) }, { name: 'Demo child Shield plan', member_id: son.id, policy_category: 'medishield_ip', hospital_tier: 'ward_a', payment_rail: 'cpf_medisave', premium_amount: 240, renewal_date: addDays(today, 90) }, { name: 'Demo child medical card', member_id: son.id, policy_category: 'medical_my', country: 'MY', currency: 'MYR', payment_rail: 'cash_myr', premium_amount: 900, renewal_date: addDays(today, 100) },
]) await call('POST', '/v1/insurance/policies', p);
const plan = await call('POST', '/v1/retirement/plans'), pi = plan.inputs;
await call('PATCH', `/v1/retirement/plans/${plan.id}`, { visibility: S, inputs: {
  family: { ...pi.family, hope: 60 }, medical: { monthly: 80, reserve: 50000, newCover: 2500 }, money: { ...pi.money, investPct: 50, cpfPayouts: [{ stopAge: 55, monthly: 1500 }, { stopAge: 65, monthly: 2100 }] },
  living: { ...pi.living, nowMust: 2200, nowNice: 1100, sgMust: 1900, sgNice: 900, myMust: 3500, myNice: 1500, homeSg: 150, homeMy: 200, travelBetween: 900, tripCost: 2500, tripsAYear: 2, stages: [{ years: 5, myPct: 0 }, { years: null, myPct: 80 }] },
  policies: pi.policies.map((p: any) => p.name === 'Demo child whole life' ? { ...p, pay: 'age', payUntil: 60, payout: 'cash', payoutAge: 62, low: 30000, mid: 42000, high: 55000 } : p) } });
// A watchlist without prices: made-up prices under real names would mislead. The first TradeGuard update fills them in.
await asSystem(async (c) => {
  await c.query(`insert into tg_instruments (symbol, name, market, currency) values ('D05.SI', 'DBS Group Holdings Ltd', 'SG', 'SGD'), ('0700.HK', 'Tencent Holdings Limited', 'HK', 'HKD'), ('AAPL', 'Apple Inc.', 'US', 'USD') on conflict do nothing`);
  await c.query(`with w as (insert into tg_watchlists (household_id, owner_id, name) select household_id, id, 'Demo watchlist' from users where email = 'demo@example.com' returning id) insert into tg_watchlist_items (watchlist_id, symbol, rule) select w.id, s, r from w, (values ('D05.SI', 'long'), ('0700.HK', 'trade'), ('AAPL', 'long')) v (s, r)`);
});
// Two invented companies, marked inactive so that nobody asks Yahoo for them.
const at = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
await asSystem(async (c) => {
  await c.query(`insert into tg_instruments (symbol, name, market, currency, lot_size, active, full_history) values ('DEMO-T', 'Demo Tools Inc. (invented)', 'US', 'USD', 1, false, true), ('DEMO-B', 'Demo Bank Ltd (invented)', 'SG', 'SGD', 100, false, true) on conflict do nothing`);
  await c.query(`insert into tg_prices select s, d::date, p, p * 1.012, p * .988, p * (1 + .006 * sin(n)), p, 1000000 from (values ('DEMO-T', 40.0, .05), ('DEMO-B', 12.0, .008)) v (s, base, slope), generate_series(0, 400) n, lateral (select current_date - 400 + n as d, base + slope * n + base * .05 * sin(n / 17.0) as p) x where extract(isodow from d) < 6 on conflict do nothing`);
  await c.query(`insert into tg_actions values ('DEMO-B', $1, 'dividend', 0.35) on conflict do nothing`, [at(60)]);
  await c.query(`insert into tg_settings (user_id, household_id, accepted_at, spare_cash_sgd) select id, household_id, null, 20000 from users where email = 'demo@example.com' on conflict do nothing`);
});
const demo = await asSystem(async (c) => (await c.query(`select id, household_id from users where email = 'demo@example.com'`)).rows[0]);
for (const [symbol, name, cur, tag, why, trades] of [
  ['DEMO-T', 'Demo Tools', 'USD', 'trade', 'Orders fall for two quarters in a row.', [['bought', 120, 60, 53, 1.3, 5], ['bought', 70, 40, 57, 1.29, 5], ['sold', 20, 30, 61, 1.28, 5]]],
  ['DEMO-B', 'Demo Bank', 'SGD', 'long', 'Bad loans rise above 2% and the dividend is cut.', [['bought', 200, 1000, 13.4, 1, 41]]],
] as const) await asSystem(async (c) => {
  const own = [demo.household_id, demo.id], { rows: [a] } = await c.query(`insert into assets (household_id, owner_id, kind, name, symbol, currency, quantity) values ($1,$2,'stock',$3,$4,$5,0) returning id`, [...own, name, symbol, cur]), { rows: [h] } = await c.query('insert into tg_holdings (household_id, owner_id, asset_id, symbol, tag, wrong_if) values ($1,$2,$3,$4,$5,$6) returning id', [...own, a.id, symbol, tag, why]);
  for (const [kind, ago, units, price, fx, fee] of trades) await c.query('insert into tg_events (household_id, owner_id, holding_id, kind, event_date, units, price, fx_rate, fees_sgd) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [...own, h.id, kind, at(ago), units, price, fx, fee]);
  await settle(c, h.id);
});
console.log('Demo ready. Sign in with demo@example.com / demo-password-123');
await app.close(); await pool.end();
