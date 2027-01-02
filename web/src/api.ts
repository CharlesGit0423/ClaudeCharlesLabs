import { useCallback, useEffect, useState } from 'react';

export class ApiError extends Error { constructor(m: string, public code: string, public status: number) { super(m); } }
export const authEvents = new EventTarget();

export async function api<T = any>(method: string, path: string, body?: unknown, background = false): Promise<T> {
  let r: Response;
  const form = body instanceof FormData;
  try {
    r = await fetch(`/api${path}`, { method, headers: { ...(body && !form ? { 'content-type': 'application/json' } : {}), ...(background ? { 'x-background': '1' } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError('You are offline.', 'offline', 0); }
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (r.ok) return j;
  const e = new ApiError(j?.error ?? 'The server is unavailable. Try again.', j?.code ?? 'error', r.status);
  // Not for /auth/me itself: the listener calls it, so that would loop while signed out.
  if (['locked', 'signed_out'].includes(e.code) && path !== '/auth/me') authEvents.dispatchEvent(new Event('change'));
  throw e;
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b);
export const patch = <T = any>(p: string, b?: unknown) => api<T>('PATCH', p, b);
export const del = (p: string) => api('DELETE', p);

export function useData<T = any>(path: string | null) {
  const [s, set] = useState<{ data?: T; error?: string }>({});
  const [n, bump] = useState(0);
  useEffect(() => { if (!path) return; let live = true; get<T>(path).then((data) => live && set({ data }), (e) => live && set((o) => ({ ...o, error: e.message }))); return () => { live = false; }; }, [path, n]);
  const reload = useCallback(() => bump((x) => x + 1), []);
  return { ...s, reload };
}

export const money = (n: number | null | undefined, cur = 'SGD', digits = 2) => n === null || n === undefined ? '–' : `${n < 0 ? '−' : ''}${{ SGD: 'S$', MYR: 'RM', USD: 'US$', HKD: 'HK$', JPY: '¥' }[cur] ?? cur}${Math.abs(n).toLocaleString('en-SG', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const compact = (n: number) => Math.abs(n) >= 1e4 ? `${n < 0 ? '−' : ''}${new Intl.NumberFormat('en-SG', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.abs(n))}` : n.toLocaleString('en-SG', { maximumFractionDigits: 0 });
export const pct = (n: number | null | undefined) => n === null || n === undefined ? '–' : `${Math.round(n * 100)}%`;
export const nice = (d: string, year = false) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
export const monthName = (d: string, long = false) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-SG', { month: long ? 'long' : 'short', ...(long ? { year: 'numeric' } : {}), timeZone: 'UTC' });
/** crypto.randomUUID only exists on HTTPS or localhost; the app is also used over plain HTTP on a home network. */
export const newId = () => {
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
};
export const localDate = () => new Intl.DateTimeFormat('en-CA').format(new Date());

// ── Offline outbox: only the text you typed is kept on the device, tagged with whose it is ──
export type Queued = { id: string; userId: string; text: string; on: string; needsCategory?: boolean; error?: string };
const store = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => new Promise<T>((res, rej) => {
  const o = indexedDB.open('fwc', 1);
  o.onupgradeneeded = () => o.result.createObjectStore('outbox', { keyPath: 'id' });
  o.onerror = () => rej(o.error);
  o.onsuccess = () => { const t = o.result.transaction('outbox', mode), r = fn(t.objectStore('outbox')); t.oncomplete = () => { res(r.result); o.result.close(); }; t.onerror = () => rej(t.error); };
});
const changed = () => authEvents.dispatchEvent(new Event('outbox'));
export const outbox = {
  all: async (userId: string) => (await store<Queued[]>('readonly', (s) => s.getAll())).filter((q) => q.userId === userId),
  add: async (q: Queued) => { await store('readwrite', (s) => s.put(q)); changed(); },
  remove: async (id: string) => { await store('readwrite', (s) => s.delete(id)); changed(); },
};
let syncing = false;
export async function syncOutbox(userId: string) {
  if (syncing) return 0; syncing = true; let n = 0;
  try {
    for (const q of await outbox.all(userId)) {
      if (q.needsCategory) continue;
      try {
        const p = await post('/quick-add/parse', { text: q.text, on: q.on });
        if (!p.categoryId) { await outbox.add({ ...q, needsCategory: true }); continue; }
        await post('/transactions', toTxn(p, q.id)); await outbox.remove(q.id); n++; // the id makes a repeat harmless
      } catch (e: any) { if (e.status === 0 || e.status === 401 || e.status === 423) break; await outbox.add({ ...q, needsCategory: true, error: e.message }); }
    }
  } finally { syncing = false; }
  return n;
}
export const toTxn = (p: any, id: string, categoryId = p.categoryId, extra = {}) => ({ id, type: 'expense', date: p.date, description: p.description, amount: p.amount, currency: p.currency, country: p.country, categoryId, origin: 'quick_add', ...extra });
