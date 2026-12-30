import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { asSystem } from '../src/db.ts';
import { outbox } from '../src/mail.ts';
import { setMarketAdapter } from '../src/market.ts';
import { migrate } from '../src/migrate.ts';
import { addDays } from '../src/util.ts';

export let app: FastifyInstance;
export const PW = 'correct horse battery';
export const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(new Date());
export const day = (n: number) => addDays(today, n);
let myr = 0.3;
export const setMyr = (r: number) => { myr = r; };

export const fakeMarket = () => setMarketAdapter({ name: 'fake', quote: async () => ({ date: today, value: 1, currency: 'SGD' }), fxToSgd: async (b, from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push({ date: d, value: b === 'MYR' ? myr : 1.3 }); return out; } });

export async function boot() {
  if (!/fwc_test|_test$/.test(process.env.DATABASE_URL!)) throw new Error('Tests wipe the database, so its name must end in _test');
  await migrate();
  await asSystem((c) => c.query('truncate households, fx_rate_cache cascade'));
  myr = 0.3;
  fakeMarket();
  app = await buildApp();
}
export type Client = ((method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: any, expect?: number) => Promise<any>) & { cookie: string };
export function client(): Client {
  const f: any = async (method: string, url: string, body?: any, expect = 200) => {
    const isForm = body?.__form;
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: f.cookie, ...(isForm ? { 'content-type': `multipart/form-data; boundary=XX` } : {}) }, payload: isForm ?? (body as any) });
    const set = r.cookies.find((c) => c.name === 'fwc_session');
    if (set) f.cookie = `fwc_session=${set.value}`;
    if (r.statusCode !== expect) throw new Error(`${method} ${url} → ${r.statusCode} (expected ${expect}): ${r.body.slice(0, 400)}`);
    return r.headers['content-type']?.toString().includes('json') ? r.json() : r.body;
  };
  f.cookie = '';
  return f;
}
export async function family() {
  const admin = client(), member = client();
  await admin('POST', '/auth/signup', { household: 'Tan', name: 'Admin', email: 'admin@test.sg', password: PW });
  await admin('POST', '/members', { name: 'Member', email: 'member@test.sg' });
  await member('POST', '/auth/password/reset', { token: outbox.at(-1)!.links![0].url.split('#')[1], password: PW });
  const cats = await admin('GET', '/categories');
  const cat = (n: string) => cats.find((c: any) => c.name === n).id;
  return { admin, member, cat };
}
export async function upload(c: Client, accountId: string, name: string, data: string | Buffer, password = '', expect = 200, billMonth = '') {
  const part = (n: string, v: string) => `--XX\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
  const __form = Buffer.concat([Buffer.from(part('accountId', accountId) + part('password', password) + (billMonth ? part('billMonth', billMonth) : '') + `--XX\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.from(data), Buffer.from('\r\n--XX--\r\n')]);
  const r = await c('POST', '/imports', { __form }, expect);
  return expect === 200 ? c('GET', `/imports/${r.id}`) : r;
}
export const dmy = (d: string) => d.split('-').reverse().join('/');
