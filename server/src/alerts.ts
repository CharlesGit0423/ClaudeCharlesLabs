import { cardBills } from './bills.ts';
import { config } from './config.ts';
import { asReader, asSystem, type Ctx, type Db } from './db.ts';
import { loadBaseline, outlook, project } from './forecast.ts';
import { sendMail } from './mail.ts';
import { runway } from './protection.ts';
import { pushTo } from './reminders.ts';
import { addMonths, localParts, monthStart } from './util.ts';

export type Alert = { key: string; level: 'bad' | 'warn' | 'info'; title: string; detail: string; link: string };
const cash = (n: number, cur = 'SGD', d = 0) => `${{ SGD: 'S$', MYR: 'RM', USD: 'US$' }[cur]}${Math.abs(n).toLocaleString('en-SG', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const dayLabel = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A charge that went up since the cycle before. Bills that vary need a bigger jump. */
export const isHike = (now: number, before: number, varies: boolean) => before > 0 && now - before > 0.009 && now > before * (varies ? 1.15 : 1);

async function hikes(c: Db, today: string): Promise<Alert[]> {
  const { rows } = await c.query(`
    with linked as (
      select t.id, r.name, t.original_amount now, t.original_currency cur, t.txn_date, r.posting_mode = 'review' as varies, r.interval_months, lead(t.original_amount) over w as before, lead(t.original_currency) over w as bcur, row_number() over w as n
      from transactions t join recurring_rules r on r.id = t.recurring_rule_id where t.status = 'posted' and t.type = 'expense' and t.original_amount > 0 window w as (partition by r.id order by t.txn_date desc)),
    -- Subscriptions and fixed bills that only ever arrive on a statement: one charge a month from the same place.
    loose as (
      select (array_agg(t.id))[1] id, max(t.description) name, max(t.original_amount) now, max(t.original_currency::text) cur, max(t.txn_date) txn_date, count(*) n, date_trunc('month', t.txn_date)::date m, t.merchant_key, t.account_id, bool_or(coalesce(k.builtin_key, k.name) in ('Utilities','Telco')) as varies
      from transactions t join categories k on k.id = t.category_id where t.status = 'posted' and t.type = 'expense' and t.original_amount > 0 and t.recurring_rule_id is null and t.installment_plan_id is null and t.merchant_key <> '' and k.is_fixed and not k.sinking_eligible and t.txn_date > $1::date - 100 group by m, t.merchant_key, t.account_id)
    select id, name, now, cur, before, varies from linked where n = 1 and bcur = cur and txn_date > $1::date - 45
    union all select a.id, a.name, a.now, a.cur, b.now, a.varies from loose a join loose b on b.merchant_key = a.merchant_key and b.account_id is not distinct from a.account_id and b.cur = a.cur and b.m = (a.m - interval '1 month')::date where a.n = 1 and b.n = 1 and a.txn_date > $1::date - 45`, [today]);
  return rows.filter((r) => isHike(r.now, r.before, r.varies)).map((r) => ({ key: `hike:${r.id}`, level: 'warn', title: `${r.name} went up`, detail: `${cash(r.now, r.cur, 2)}, was ${cash(r.before, r.cur, 2)} last time.`, link: '/plans' }));
}
async function drift(c: Db, today: string): Promise<Alert[]> {
  const m0 = monthStart(today), { rows } = await c.query(`select category, month, sum(amount_sgd) s from v_ledger where type = 'expense' and not is_fixed and not is_irregular and sinking_fund_id is null and txn_date >= $1 and txn_date <= $2 group by 1,2`, [addMonths(m0, -3), today]);
  return [...new Set<string>(rows.map((r) => r.category))].flatMap((cat): Alert[] => {
    const own = rows.filter((r) => r.category === cat), now = own.find((r) => r.month === m0)?.s ?? 0, past = own.filter((r) => r.month !== m0), active = new Set(rows.filter((r) => r.month !== m0).map((r) => r.month)).size;
    const avg = active ? past.reduce((a, r) => a + r.s, 0) / active : 0;
    return avg > 0 && now > avg * 1.15 && now - avg > 20 ? [{ key: `drift:${cat}:${m0}`, level: 'warn', title: `${cat} is ${Math.round((now / avg - 1) * 100)}% above usual`, detail: `${cash(now)} so far this month. Your 3-month average is ${cash(avg)}.`, link: '/transactions' }] : [];
  });
}

/** Everything worth telling this person about right now. Worked out live, so solved problems disappear by themselves. */
export async function currentAlerts(c: Db, x: Ctx): Promise<Alert[]> {
  const l = await loadBaseline(c, x), months = project(l.base), { shortfall } = outlook(months), out: Alert[] = [];
  const hasData = l.rules.length > 0 || l.base.cash !== 0;
  if (hasData && shortfall) out.push({ key: `short:${shortfall.month}`, level: 'bad', title: `Cash runs short in ${monthLabel(shortfall.month)}`, detail: l.base.floor > 0 ? `Projected at ${shortfall.balance < 0 ? '−' : ''}${cash(shortfall.balance)}, which is ${cash(shortfall.amount)} below your floor of ${cash(l.base.floor)}.` : `Projected ${cash(shortfall.balance)} overdrawn.`, link: '/forecast' });
  for (const f of l.fundWarnings) out.push({ key: `fund:${f.id}:${f.dueDate}:${f.level}`, level: f.level === 30 ? 'bad' : 'warn', title: `${f.name} is due in ${f.days} day${f.days === 1 ? '' : 's'}`, detail: `${cash(f.missing, f.currency)} still to set aside of ${cash(f.target, f.currency)}. ${f.level === 30 ? 'Set it aside now.' : `Set aside ${cash(f.monthlyTopUp, f.currency)} a month.`}`, link: '/forecast' });
  for (const { card, bills } of await cardBills(c, x)) if (card.owner_id === x.userId || card.visibility === 'shared_household') for (const b of bills) {
    if (!(b.status === 'due' && b.daysToDue <= 7 || b.status === 'late' && b.daysToDue >= -5)) continue;
    const tier = b.status === 'late' ? 'late' : b.daysToDue <= 1 ? 1 : 7, when = b.daysToDue === 0 ? 'today' : b.daysToDue === 1 ? 'tomorrow' : `in ${b.daysToDue} days`;
    out.push({ key: `card:${card.id}:${b.month}:${tier}`, level: tier === 7 ? 'warn' : 'bad', title: b.status === 'late' ? `${card.name} bill was due ${dayLabel(b.due)}` : `${card.name} bill is due ${when}`, link: `/cards?card=${card.id}&month=${b.month}`,
      detail: b.status === 'late' ? `No payment is recorded for ${cash(b.remaining, card.currency, 2)}.` : `Pay ${cash(b.remaining, card.currency, 2)} by ${dayLabel(b.due)}.${b.bankAmount === null ? ' This is worked out from your entries, so check it against the bank’s bill.' : ''}` });
  }
  if (hasData) {
    const r = await runway(c, x, l);
    if (r.status === 'red' || r.status === 'amber') out.push({ key: `runway:${r.status}:${monthStart(x.today)}`, level: r.status === 'red' ? 'bad' : 'warn', title: `Emergency buffer covers ${r.months} months`, detail: `The target is at least ${r.target[0]} months of essentials. ${cash(r.toReachMinimum!)} more gets you there.`, link: '/protection' });
  }
  out.push(...await hikes(c, x.today), ...await drift(c, x.today));
  const want = (await c.query('select myr_per_sgd from alert_settings where user_id = app_user()')).rows[0]?.myr_per_sgd, r = l.sgd(1, 'MYR'), rate = r > 0 ? Math.round(1e4 / r) / 1e4 : null;
  if (want && rate && rate >= want) out.push({ key: `fx:${want}:${monthStart(x.today)}`, level: 'info', title: `S$1 now buys RM${rate.toFixed(4)}`, detail: `You asked to know at RM${want} or better. A good time to top up your Malaysian accounts.`, link: '/plans' });
  const rank = { bad: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
export const dismissed = async (c: Db) => new Set((await c.query('select key from alert_log where user_id = app_user() and dismissed_at is not null')).rows.map((r) => r.key));

export type AlertSender = (user: { id: string; email: string }, alerts: Alert[]) => Promise<void>;
const send: AlertSender = async (user, alerts) => {
  const title = alerts.length === 1 ? alerts[0].title : `${alerts.length} things need a look`, open = config.appUrl;
  const rs = await Promise.allSettled([sendMail({ to: user.email, subject: title, text: alerts.map((a) => `${a.title}\n${a.detail}`).join('\n\n'), links: [{ label: 'Open the app', url: open }] }), pushTo(user.id, { title, body: alerts.length === 1 ? alerts[0].detail : alerts.map((a) => a.title).join('. '), open })]);
  if (rs.every((r) => r.status === 'rejected')) throw (rs[0] as PromiseRejectedResult).reason;
};
/** Once a day from 08:00 local time: one message with whatever is new. Each alert is sent once. */
export async function runAlerts(now = new Date(), sender: AlertSender = send) {
  const users = await asSystem(async (c) => (await c.query(`select u.* from users u left join alert_settings s on s.user_id = u.id where u.password_hash is not null and coalesce(s.notify, true)`)).rows);
  let sent = 0;
  for (const u of users) {
    const { date: today, hour } = localParts(u.timezone, now); if (hour < 8) continue;
    const x: Ctx = { userId: u.id, householdId: u.household_id, role: u.role, timezone: u.timezone, today };
    try {
      const fresh = await asReader(x, async (c) => {
        const { rows } = await c.query('select key from alert_log where user_id = app_user() and (sent_at is not null or dismissed_at is not null)'), seen = new Set(rows.map((r) => r.key));
        return (await currentAlerts(c, x)).filter((a) => !seen.has(a.key));
      });
      if (!fresh.length) continue;
      await sender({ id: u.id, email: u.email }, fresh);
      await asSystem((c) => c.query('insert into alert_log (user_id, key, sent_at) select $1, k, now() from unnest($2::text[]) k on conflict (user_id, key) do update set sent_at = now()', [u.id, fresh.map((a) => a.key)]));
      sent += fresh.length;
    } catch (e) { console.warn(`Alerts for one member are waiting: ${(e as Error).message}`); } // retried next hour
  }
  return sent;
}
