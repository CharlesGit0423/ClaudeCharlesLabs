import { createHash, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { config } from './config.ts';

export class AppError extends Error {
  constructor(public status: number, message: string, public code = 'error') { super(message); }
}
export const round2 = (n: number) => Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100 + 1e-7) / 100;
export const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));

// Dates are plain 'YYYY-MM-DD' strings; arithmetic is done in UTC.
const toUtc = (d: string) => new Date(d + 'T00:00:00Z');
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => { const x = toUtc(d); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
export const diffDays = (a: string, b: string) => Math.round((toUtc(a).getTime() - toUtc(b).getTime()) / 864e5);
/** n months after d, clamped to month end (31 Jan + 1 = 28/29 Feb). Always step from the anchor to avoid drift. */
export function addMonths(d: string, n: number) {
  const x = toUtc(d), day = x.getUTCDate();
  const t = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return iso(t);
}
export const monthStart = (d: string) => d.slice(0, 7) + '-01';
export const daysInMonth = (d: string) => Number(addDays(addMonths(monthStart(d), 1), -1).slice(8));
export const monthsBetween = (a: string, b: string) =>
  (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
/** First occurrence of anchor + k*interval strictly after `after`. */
export function nextOccurrence(anchor: string, interval: number, after: string) {
  let k = Math.max(0, Math.floor(monthsBetween(anchor, after) / interval) - 1);
  while (addMonths(anchor, k * interval) <= after) k++;
  return addMonths(anchor, k * interval);
}
export function isDate(s: string) { return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+toUtc(s)) && iso(toUtc(s)) === s; }
export function localParts(tz: string, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
const mac = (s: string) => createHmac('sha256', config.secret).update(s).digest('base64url');
export const signLink = (payload: object) => { const b = Buffer.from(JSON.stringify(payload)).toString('base64url'); return `${b}.${mac(b)}`; };
export function verifyLink<T>(token: string): T {
  const [b, m] = token.split('.');
  const e = Buffer.from(mac(b ?? '')), g = Buffer.from(m ?? '');
  if (e.length !== g.length || !timingSafeEqual(e, g)) throw new AppError(400, 'This link is not valid.');
  const p = JSON.parse(Buffer.from(b, 'base64url').toString());
  if (p.exp < Date.now()) throw new AppError(400, 'This link has expired.');
  return p;
}
const NOISE = /\b(PTE|LTD|SDN|BHD|PRIVATE|LIMITED|SINGAPORE|MALAYSIA|SG|SGP|MY|MYS|JOHOR BAHRU|KUALA LUMPUR|WWW|COM|HTTPS?)\b/g;
/** Stable key for a merchant: drops reference numbers, legal suffixes and locations. */
export function merchantKey(s: string) {
  const up = s.toUpperCase().replace(/[’']/g, '');
  const k = up.replace(/\b(?=[A-Z]*\d)[A-Z0-9]{4,}\b/g, ' ').replace(/[^A-Z0-9& ]+/g, ' ').replace(NOISE, ' ')
    .replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');
  return k || up.replace(/[^A-Z0-9]+/g, ' ').trim().slice(0, 40);
}
export const keysMatch = (a: string, b: string) => !!a && !!b && (a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));
