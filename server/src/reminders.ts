import * as webpush from 'web-push';
import { config } from './config.ts';
import { asSystem, type Db } from './db.ts';
import { advancePolicy, autoResolveReminders } from './ledger.ts';
import { sendMail } from './mail.ts';
import { addDays, AppError, diffDays, localParts, signLink, verifyLink } from './util.ts';

const pushOn = !!(config.vapid.publicKey && config.vapid.privateKey);
if (pushOn) webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
export const validPushEndpoint = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && PUSH_HOSTS.test(x.hostname); } catch { return false; } };

export type Sender = (channel: 'email' | 'web_push', user: { id: string; email: string }, msg: { title: string; body: string; pay: string; snooze: string; open: string }) => Promise<void>;
const send: Sender = async (channel, user, m) => {
  if (channel === 'email') return sendMail({ to: user.email, subject: m.title, text: m.body, links: [{ label: 'Mark paid', url: m.pay }, { label: 'Snooze 3 days', url: m.snooze }, { label: 'Open Radar', url: m.open }] });
  return pushTo(user.id, m);
};
/** Sends to every browser this person has subscribed. */
export async function pushTo(userId: string, m: { title: string; body: string; open: string }) {
  if (!pushOn) throw new Error('Web push keys are not configured');
  const subs = await asSystem(async (c) => (await c.query('select * from push_subscriptions where user_id = $1', [userId])).rows);
  if (!subs.length) throw new Error('No browser is subscribed');
  let ok = 0, last = '';
  for (const s of subs) {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(m), { TTL: 86400 }); ok++; }
    catch (e: any) {
      last = e.message;
      if (e.statusCode === 404 || e.statusCode === 410) await asSystem((c) => c.query('delete from push_subscriptions where id = $1', [s.id]));
    }
  }
  if (!ok) throw new Error(last);
}

/** Which reminder (days before due; negative = overdue) falls on `today`, if any. */
export function dueOffset(p: { next_due_date: string; lead_days: number[]; overdue_escalation: boolean; snoozed_until: string | null }, today: string): number | null {
  const off = diffDays(p.next_due_date, today);
  if (p.snoozed_until) { if (today < p.snoozed_until) return null; if (today === p.snoozed_until) return off; }
  if (off >= 0) return p.lead_days.includes(off) ? off : null;
  return p.overdue_escalation && off >= -3 ? off : null;
}

/** Hourly. Evaluates each policy from 08:00 in its owner's timezone; the unique key makes repeats harmless. */
export async function runReminders(now = new Date(), sender: Sender = send) {
  const c0 = await asSystem(async (c) => (await c.query(`select p.*, u.email, u.timezone, h.id as hid from reminder_policies p join users u on u.id = p.owner_id join households h on h.id = p.household_id where p.active`)).rows);
  let sent = 0;
  for (const p of c0) {
    const { date: today, hour } = localParts(p.timezone, now);
    if (hour < 8) continue;
    const off = dueOffset(p, today);
    if (off !== null) await asSystem(async (c) => {
      for (const ch of p.channels) await c.query('insert into reminder_deliveries (policy_id, occurrence_date, offset_days, channel) values ($1,$2,$3,$4) on conflict do nothing', [p.id, p.next_due_date, off, ch]);
    });
    // Claim one at a time (attempt is counted first), retrying failures up to 3 times within a day.
    for (;;) {
      const d = await asSystem(async (c) => (await c.query(
        `update reminder_deliveries set attempts = attempts + 1, status = 'pending', sent_at = now() where id = (select id from reminder_deliveries where policy_id = $1 and attempts < 3 and created_at > now() - interval '1 day'
           and (status = 'pending' and (attempts = 0 or sent_at < now() - interval '10 minutes') or status = 'failed' and sent_at < now() - interval '30 minutes') limit 1 for update skip locked) returning *`, [p.id])).rows[0]);
      if (!d) break;
      const days = d.offset_days, when = days > 0 ? `due in ${days} day${days > 1 ? 's' : ''}` : days === 0 ? 'due today' : `overdue by ${-days} day${days < -1 ? 's' : ''}`;
      const link = (action: string) => `${config.appUrl}/reminder#${signLink({ p: p.id, o: d.occurrence_date, action, exp: now.getTime() + 30 * 864e5 })}`;
      const amt = p.expected_amount ? ` (about ${p.currency} ${p.expected_amount.toFixed(2)})` : '';
      try {
        await sender(d.channel, { id: p.owner_id, email: p.email }, { title: `${p.title} is ${when}`, body: `${p.title}${amt} is ${when}: ${d.occurrence_date}.`, pay: link('pay'), snooze: link('snooze'), open: `${config.appUrl}/radar` });
        await asSystem((c) => c.query(`update reminder_deliveries set status = 'sent', sent_at = now(), error = null where id = $1`, [d.id]));
        sent++;
      } catch (e) {
        await asSystem((c) => c.query(`update reminder_deliveries set status = 'failed', error = $2 where id = $1`, [d.id, (e as Error).message.slice(0, 300)]));
      }
    }
  }
  return sent;
}

export async function markPaid(c: Db, policyId: string, occurrence: string) {
  const { rows: [p] } = await c.query('select * from reminder_policies where id = $1', [policyId]);
  if (!p) throw new AppError(404, 'Reminder not found.');
  if (p.recurring_rule_id) { // confirm the waiting draft for this bill, if there is one
    const { rows: [t] } = await c.query(`update transactions set status = 'posted' where recurring_rule_id = $1 and occurrence_date = $2 and status = 'pending_review' and category_id is not null returning *`, [p.recurring_rule_id, occurrence]);
    if (t) await autoResolveReminders(c, t);
  }
  await advancePolicy(c, policyId, occurrence);
}
export const snooze = (c: Db, policyId: string, today: string) => c.query('update reminder_policies set snoozed_until = $2 where id = $1', [policyId, addDays(today, 3)]);

/** Signed email/push link. Opening it changes nothing; the page posts here when the user confirms. */
export async function linkAction(token: string, confirm: boolean) {
  const l = verifyLink<{ p: string; o: string; action: 'pay' | 'snooze' }>(token);
  return asSystem(async (c) => {
    const { rows: [p] } = await c.query('select p.title, p.next_due_date, p.active, u.timezone from reminder_policies p join users u on u.id = p.owner_id where p.id = $1', [l.p]);
    if (!p) throw new AppError(404, 'This reminder no longer exists.');
    const done = !p.active || p.next_due_date > l.o;
    if (confirm && !done) l.action === 'pay' ? await markPaid(c, l.p, l.o) : await snooze(c, l.p, localParts(p.timezone).date);
    return { title: p.title, occurrence: l.o, action: l.action, done: done || confirm };
  });
}
