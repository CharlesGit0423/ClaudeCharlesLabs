import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useData } from './api';

export const Toast = createContext<(m: string, undo?: () => void) => void>(() => {});
export const useToast = () => useContext(Toast);
export type Me = { id: string; name: string; email: string; role: 'admin' | 'member'; household: string; hasPin: boolean; hasBiometric: boolean; locked: boolean; today: string };
export const MeCtx = createContext<{ me: Me; refresh: () => void }>(null as any);
export const useMe = () => useContext(MeCtx);

const PATHS: Record<string, string> = {
  sun: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8', home: 'M3 11 12 4l9 7v9h-6v-6H9v6H3z', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', upload: 'M12 16V4M7 9l5-5 5 5M4 20h16', cycle: 'M4 9a8 8 0 0 1 14-3l2 2M20 4v4h-4M20 15a8 8 0 0 1-14 3l-2-2M4 20v-4h4', bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  card: 'M3 6h18v12H3zM3 10h18M7 15h3', trend: 'M3 17l6-6 4 4 8-9M15 6h6v6', scale: 'M12 4v16M7 20h10M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6z', help: 'M12 8v8M8 12h8M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  candles: 'M7 3v4M7 15v6M4 7h6v8H4zM17 3v6M17 17v4M14 9h6v8h-6z', wealth: 'M4 20V10M10 20V4M16 20v-7M21 20H3', chat: 'M4 5h16v11H9l-5 4z', cog: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6', lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3', ok: 'M5 12l5 5 9-10', warn: 'M12 4 2.5 20h19zM12 10v4M12 17h.01', bad: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v6M12 16h.01', more: 'M5 12h.01M12 12h.01M19 12h.01',
};
export const Icon = ({ n }: { n: string }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[n]} /></svg>;

const STATUS = { good: 'ok', warn: 'warn', bad: 'bad', plain: '' } as const;
export const Tag = ({ s = 'plain', children }: { s?: keyof typeof STATUS; children: ReactNode }) => <span className={`tag ${s}`}>{STATUS[s] && <Icon n={STATUS[s]} />}{children}</span>;
export const Err = ({ children }: { children?: ReactNode }) => children ? <p className="err" role="alert">{children}</p> : null;
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>;
export const Section = ({ title, action, children, note }: { title: string; action?: ReactNode; note?: ReactNode; children: ReactNode }) => <section className="card"><header><div><h2>{title}</h2>{note && <p className="muted">{note}</p>}</div>{action}</header>{children}</section>;
export const Meter = ({ value, label }: { value: number; label: string }) => <div className="meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}><i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} /></div>;

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()} aria-label={title}><div className="sheet"><header><h2>{title}</h2><button className="ghost" onClick={() => ref.current?.close()}>Close</button></header>{children}</div></dialog>;
}

export type Field = { k: string; label: string | ((v: any) => string); type?: 'text' | 'number' | 'date' | 'select' | 'check' | 'email' | 'password' | 'multi' | 'area'; opts?: [string, string][] | { group: string; items: [string, string][] }[]; hint?: string | ((v: any) => string); /** Other values to change when this one does. */ on?: (v: any) => any; optional?: boolean; def?: any; show?: (v: any) => boolean; attrs?: Record<string, any> };
/** Small form engine: numbers are sent as numbers, blank optional fields as null. */
export function Form({ fields, initial = {}, submit, onSubmit, extra, quiet }: { fields: Field[]; initial?: any; submit: string; /** Outlined, where another form on the page is the main one. */ quiet?: boolean; onSubmit: (v: any) => Promise<unknown>; extra?: (v: any, set: (p: any) => void) => ReactNode }) {
  const [v, set] = useState<any>(() => Object.fromEntries(fields.map((f) => [f.k, initial[f.k] ?? f.def ?? (f.type === 'check' ? false : f.type === 'multi' ? [] : '')])));
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), uid = useId();
  const up = (p: any) => set((o: any) => { const n = { ...o, ...p }, f = fields.find((f) => f.on && f.k in p); return f ? { ...n, ...f.on!(n) } : n; }), text = (s: any) => typeof s === 'function' ? s(v) as string : s as string;
  const shown = fields.filter((f) => !f.show || f.show(v)).map((f) => ({ ...f, label: text(f.label), hint: f.hint && text(f.hint) }));
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await onSubmit(Object.fromEntries(shown.map((f) => [f.k, f.type === 'number' ? (v[f.k] === '' ? null : Number(v[f.k])) : v[f.k] === '' ? null : v[f.k]]))); } catch (x: any) { setErr(x.message); }
    setBusy(false);
  };
  return <form onSubmit={go} className="form">
    {shown.map((f) => {
      const id = uid + f.k, common = { id, required: !f.optional && f.type !== 'check', 'aria-describedby': f.hint ? id + 'h' : undefined, ...f.attrs };
      if (f.type === 'check') return <label key={f.k} className="check"><input type="checkbox" checked={!!v[f.k]} onChange={(e) => up({ [f.k]: e.target.checked })} /><span>{f.label}{f.hint && <small>{f.hint}</small>}</span></label>;
      if (f.type === 'multi') return <fieldset key={f.k}><legend>{f.label}</legend>{(f.opts as [string, string][]).map(([val, l]) => <label key={val} className="check"><input type="checkbox" checked={v[f.k].includes(val)} onChange={(e) => up({ [f.k]: e.target.checked ? [...v[f.k], val] : v[f.k].filter((z: string) => z !== val) })} /><span>{l}</span></label>)}</fieldset>;
      return <div key={f.k} className="field"><label htmlFor={id}>{f.label}{f.optional && <em> optional</em>}</label>
        {f.type === 'select' ? <select {...common} value={v[f.k]} onChange={(e) => up({ [f.k]: e.target.value })}><option value="">{f.optional ? 'None' : 'Choose…'}</option><Options opts={f.opts ?? []} /></select>
          : f.type === 'area' ? <textarea {...common} value={v[f.k]} onChange={(e) => up({ [f.k]: e.target.value })} /> : <input {...common} type={f.type ?? 'text'} step={f.type === 'number' ? 'any' : undefined} inputMode={f.type === 'number' ? 'decimal' : undefined} value={v[f.k]} onChange={(e) => up({ [f.k]: e.target.value })} />}
        {f.hint && <small id={id + 'h'}>{f.hint}</small>}</div>;
    })}
    {extra?.(v, up)}
    <Err>{err}</Err><button className={quiet ? 'add submit' : 'primary submit'} disabled={busy}>{busy ? 'Saving…' : submit}</button>
  </form>;
}
export const Options = ({ opts }: { opts: NonNullable<Field['opts']> }) => <>{opts.map((o) => Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <optgroup key={o.group} label={o.group}>{o.items.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</optgroup>)}</>;
/** Hidden categories are left out, except `keep`, the one a record already uses. */
export const catOpts = (cats: any[] = [], /** Blank: spending and income, not transfers. */ kind?: string, keep?: string | null) => { const m = new Map<string, [string, string][]>(); for (const c of cats) if ((kind ? c.kind === kind : c.kind !== 'transfer') && (!c.archived || c.id === keep)) m.set(c.group_name, [...(m.get(c.group_name) ?? []), [c.id, c.name]]); return [...m].map(([group, items]) => ({ group, items })); };
/** Rates are quoted the usual way round, such as 1 SGD = 3.18 MYR, whichever way the money goes. */
export const quote = (from: string, to: string) => { const o = ['USD', 'SGD', 'MYR'], fwd = o.indexOf(from) < o.indexOf(to); return { base: fwd ? from : to, other: fwd ? to : from, land: (a: number, r: number) => +(fwd ? a * r : a / r).toFixed(2), rate: (a: number, got: number) => +(fwd ? got / a : a / got).toFixed(4) }; };
export const CUR: [string, string][] = [['SGD', 'SGD'], ['MYR', 'MYR'], ['USD', 'USD']];
export const SHARE_CUR: [string, string][] = [...CUR, ['HKD', 'HKD'], ['JPY', 'JPY']];
/** "UOB One ••8765" */
/** Accounts and cards as two groups, closed ones last. */
export const acctGroups = (list: any[] = []) => ([['Accounts', false], ['Credit cards', true]] as const).map(([group, card]) => ({ group, items: list.filter((a) => (a.kind === 'credit_card') === card).sort((a, b) => Number(!!a.archived) - Number(!!b.archived)).map((a) => [a.id, acctName(a) + (a.archived ? ' (closed)' : '')] as [string, string]) })).filter((g) => g.items.length);
export const acctName = (a: any) => a.last4 ? `${a.name} ••${a.last4}` : a.name;
export const PAY: [string, string][] = [['card', 'Card'], ['giro', 'GIRO'], ['transfer', 'Online transfer (PayNow, FAST)'], ['cash', 'Cash'], ['cheque', 'Cheque'], ['other', 'Other']];
export const payName = (m?: string | null) => PAY.find((p) => p[0] === m)?.[1].replace(/ \(.*/, '');
export const visField = (me: Me): Field => ({ k: 'visibility', label: 'Who can see this', type: 'select', def: 'private', opts: [['private', me.role === 'admin' ? 'Only me' : 'Me and the household admin'], ['shared_household', 'Whole household']] });
/** The admin can see members' private records but not change them. `mine` says whether a record can be used here; `open` edits it or explains why not. */
export function useAccess() {
  const { me } = useMe(), toast = useToast(), members = useData(me.role === 'admin' ? '/members' : null).data;
  const mine = (r: any) => !r.owner_id || r.owner_id === me.id || r.visibility === 'shared_household', who = (r: any) => members?.find((m: any) => m.id === r.owner_id)?.name ?? 'a member';
  return { mine, open: (r: any, edit: (r: any) => void) => mine(r) ? edit(r) : toast(`Private to ${who(r)}. You can view it but not change it.`), tag: (r: any) => mine(r) ? null : <Tag><Icon n="lock" />Private to {who(r)}</Tag> };
}
