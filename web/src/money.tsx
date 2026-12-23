import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { authEvents, del, localDate, money, monthName, nice, outbox, patch, pct, post, syncOutbox, toTxn, useData, type Queued } from './api';
import { CategoryBars, TrendChart } from './charts';
import { catOpts, CUR, Dialog, Empty, Err, Form, Icon, Options, Section, Tag, useMe, useToast, VIS } from './ui';

export function QuickAdd({ onAdded }: { onAdded: () => void }) {
  const { me } = useMe(), toast = useToast(), cats = useData('/categories').data, accounts = useData('/accounts').data, presets = useData('/quick-add/presets');
  const [text, setText] = useState(''), [p, setP] = useState<any>(null), [cat, setCat] = useState(''), [acct, setAcct] = useState(() => localStorage.getItem('acct') ?? ''), [err, setErr] = useState(''), [queue, setQueue] = useState<Queued[]>([]), [qid, setQid] = useState<string | null>(null);
  const loadQ = () => outbox.all(me.id).then(setQueue).catch(() => {});
  useEffect(() => { loadQ(); const sync = () => syncOutbox(me.id).then((n) => { if (n) { toast(`${n} offline ${n > 1 ? 'entries' : 'entry'} added`); onAdded(); } loadQ(); }); sync(); addEventListener('online', sync); authEvents.addEventListener('outbox', loadQ); return () => { removeEventListener('online', sync); authEvents.removeEventListener('outbox', loadQ); }; }, []);
  const mine = (accounts ?? []).filter((a: any) => !a.archived), validAcct = mine.some((a: any) => a.id === acct) ? acct : '';
  const parse = async (t: string, q?: Queued) => {
    setErr('');
    try { const r = await post('/quick-add/parse', { text: t, on: q?.on }); setP(r); setCat(r.categoryId ?? ''); setQid(q?.id ?? null); }
    catch (e: any) { if (e.code !== 'offline') return setErr(e.message); await outbox.add({ id: crypto.randomUUID(), userId: me.id, text: t, on: localDate() }); setText(''); toast('Saved on this device. It will be added when you are online.'); }
  };
  const save = async (body: any) => {
    try { const t = await post('/transactions', body); if (qid) await outbox.remove(qid); setP(null); setText(''); setQid(null); onAdded(); presets.reload(); toast(`Added ${money(t.original_amount, t.original_currency)} to ${cats?.find((c: any) => c.id === t.category_id)?.name}`, async () => { await del(`/transactions/${t.id}`); onAdded(); }); } catch (e: any) { setErr(e.message); }
  };
  const [sgd, setSgd] = useState(''); useEffect(() => setSgd(''), [p]);
  return <section className="card quick" aria-label="Quick add"><form onSubmit={(e) => { e.preventDefault(); parse(text); }}><input aria-label="What did you spend?" placeholder="JB Lotus 245 myr" value={text} onChange={(e) => { setText(e.target.value); setP(null); }} required maxLength={200} /><button className="primary">Add</button></form>
    {p ? <form className="confirm" onSubmit={(e) => { e.preventDefault(); localStorage.setItem('acct', validAcct); save(toTxn(p, qid ?? crypto.randomUUID(), cat, { accountId: validAcct || null, ...(sgd ? { sgdAmount: Number(sgd) } : {}) })); }}>
      <div><b>{p.description}</b><br /><span>{money(p.amount, p.currency)}{p.currency !== 'SGD' && p.sgd ? ` ≈ ${money(p.sgd)}` : ''}</span><small> on {nice(p.date)}</small></div>
      <div className="field"><label htmlFor="qc">Category</label><select id="qc" required value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Choose…</option><Options opts={catOpts(cats, 'expense')} /></select></div>
      <div className="field"><label htmlFor="qa">Paid from</label><select id="qa" value={validAcct} onChange={(e) => setAcct(e.target.value)}><option value="">Not set</option><Options opts={mine.map((a: any) => [a.id, a.name])} /></select></div>
      {p.currency !== 'SGD' && !p.sgd && <div className="field"><label htmlFor="qs">SGD charged</label><input id="qs" required type="number" step="0.01" value={sgd} onChange={(e) => setSgd(e.target.value)} /></div>}
      <button className="primary">Save</button></form>
      : presets.data?.length > 0 && <div className="chips" aria-label="Malaysia presets">{presets.data.map((x: any) => <button key={x.description} onClick={() => save({ id: crypto.randomUUID(), date: me.today, description: x.description, amount: x.amount, currency: x.currency, categoryId: x.category_id, accountId: x.account_id, country: 'MY', origin: 'quick_add' })}>{x.description} {money(x.amount, x.currency, 0)}</button>)}</div>}
    <Err>{err}</Err>
    {queue.map((q) => <div className="row" key={q.id}><div className="t">{q.text}<small>{q.error ?? (q.needsCategory ? 'Captured offline. Choose a category.' : 'Waiting for a connection')}</small></div><div className="btns">{q.needsCategory && <button onClick={() => { setText(q.text); parse(q.text, q); }}>Finish</button>}<button className="ghost" onClick={() => outbox.remove(q.id)}>Discard</button></div></div>)}
  </section>;
}

const LIGHT = { green: ['good', 'On track'], amber: ['warn', 'Needs attention'], red: ['bad', 'At risk'] } as const;
export function Home() {
  const [month, setMonth] = useState(''), { data: d, error, reload } = useData(`/dashboard${month ? `?month=${month}` : ''}`), { me } = useMe();
  if (!d) return <><Err>{error}</Err><p className="muted">Loading…</p></>;
  const [s, label] = LIGHT[d.health.status as keyof typeof LIGHT], shift = (n: number) => { const [y, m] = d.month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  const blank = !d.netWorth.items.length && !d.trend.some((t: any) => t.income || t.outflow);
  return <><div className="head"><h1>{monthName(d.month, true)}</h1><div><button onClick={() => setMonth(shift(-1))}>Previous</button> <button disabled={d.isNow} onClick={() => setMonth(shift(1))}>Next</button></div></div>
    <QuickAdd onAdded={reload} />
    {!me.hasPin && <div className="banner"><span>Add a PIN so this device locks after 15 minutes.</span><Link href="/settings">Set a PIN</Link></div>}
    {blank ? <Section title="Start here"><ol><li><Link href="/settings">Add your bank accounts and cards</Link></li><li><Link href="/plans">Set up recurring bills once</Link></li><li><Link href="/import">Import a card statement</Link></li><li><Link href="/wealth">Add property, loans, CPF and stocks</Link></li></ol></Section> : <>
      <section className="card hero"><div><p className="muted">Net worth</p><p className="big">{money(d.netWorth.net, 'SGD', 0)}</p><p className="muted">{money(d.netWorth.assets, 'SGD', 0)} assets, {money(d.netWorth.liabilities, 'SGD', 0)} liabilities</p>{d.netWorth.missingFx.length > 0 && <Err>No FX rate for {d.netWorth.missingFx.join(', ')} yet, so those balances are left out.</Err>}
        <p style={{ marginTop: 14 }}><Tag s={s}>{label}</Tag> <b>Health score {d.health.score}</b><small> out of 100</small></p>
        <details><summary>How it is scored</summary><dl className="kv">{d.health.parts.map((p: any) => [<dt key={p.name}>{p.name}</dt>, <dd key={p.name + 1}>{p.score === null ? 'No data yet' : p.score}</dd>])}</dl></details></div>
        <div className="stats">
          <div className="stat"><span>Income</span><b>{money(d.income, 'SGD', 0)}</b>{d.income !== d.baselineIncome && <small>{money(d.baselineIncome, 'SGD', 0)} without one-offs</small>}</div>
          <div className="stat"><span>Spending</span><b>{money(d.outflow, 'SGD', 0)}</b><small>{money(d.smoothedOutflow, 'SGD', 0)} with bills smoothed</small></div>
          <div className="stat"><span>Savings rate</span><b>{pct(d.savingsRate)}</b><small>{d.isNow ? 'projected, ' : ''}excludes bonuses</small></div>
          <div className="stat"><span>Fixed costs</span><b>{pct(d.fixedRatio)}</b><small>of income</small></div>
          <div className="stat"><span>Spending pace</span><b>{d.pace === null ? '–' : `${d.pace}×`}</b><small>{d.pace === null ? 'needs one past month' : 'of your usual'}</small></div>
          <div className="stat"><span>Sinking funds</span><b>{pct(d.sinkingReadiness)}</b><small>ready</small></div></div></section>
      <div className="grid2"><Section title={d.isNow ? 'Three things to do' : 'Suggested actions'}><ul className="actions">{d.actions.map((a: any) => <li key={a.title}><Link href={a.link}><b>{a.title}</b><small>{a.detail}</small></Link></li>)}</ul></Section>
        <Section title="Income and spending"><TrendChart data={d.trend} /></Section></div>
      <Section title="Spending by category">{d.categories.length ? <CategoryBars data={d.categories.slice(0, 12)} /> : <Empty title="No spending this month" />}</Section></>}
  </>;
}

export function TxnForm({ t, onDone }: { t?: any; onDone: () => void }) {
  const cats = useData('/categories').data, accounts = useData('/accounts').data, props = useData('/properties').data, funds = useData('/sinking-funds').data, { me } = useMe(), toast = useToast();
  if (!cats || !accounts || !props || !funds) return <p>Loading…</p>;
  const acc = accounts.map((a: any) => [a.id, `${a.name} (${a.currency})`]), draft = t?.status === 'pending_review', salary = (v: any) => !t && v.type === 'income' && /Salary|Bonus/.test(cats.find((c: any) => c.id === v.categoryId)?.name ?? '');
  const nt = (v: any) => v.type !== 'transfer';
  return <Form submit={draft ? 'Confirm' : 'Save'} initial={t ? { type: t.type, date: t.txn_date, description: t.description, amount: t.original_amount, currency: t.original_currency, accountId: t.account_id, transferAccountId: t.transfer_account_id, categoryId: t.category_id, propertyId: t.property_id, sinkingFundId: t.sinking_fund_id, sgdAmount: t.fx_source === 'manual' && t.original_currency !== 'SGD' ? t.converted_sgd_amount : '', irregular: t.is_irregular, visibility: t.visibility } : { date: me.today }}
    fields={[{ k: 'type', label: 'Type', type: 'select', def: 'expense', opts: [['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer or card payment']] }, { k: 'description', label: 'Description' }, { k: 'amount', label: 'Amount', type: 'number', hint: 'Use a negative expense for a refund.' }, { k: 'currency', label: 'Currency', type: 'select', def: 'SGD', opts: CUR },
      { k: 'sgdAmount', label: 'SGD actually charged', type: 'number', optional: true, show: (v) => v.currency !== 'SGD', hint: t ? `Now ${money(t.converted_sgd_amount)} at ${t.fx_rate_to_sgd}. The rate stays locked unless you change this.` : 'Leave blank to use the market rate for that day.' },
      { k: 'date', label: 'Date', type: 'date' }, { k: 'categoryId', label: 'Category', type: 'select', opts: catOpts(cats), show: nt }, { k: 'accountId', label: t || true ? 'Account' : '', type: 'select', opts: acc, optional: true }, { k: 'transferAccountId', label: 'To account', type: 'select', opts: acc, show: (v) => v.type === 'transfer', optional: true },
      { k: 'gross', label: 'Gross salary', type: 'number', show: salary }, { k: 'employeeCpf', label: 'Your CPF', type: 'number', show: salary, def: 0 }, { k: 'employerCpf', label: 'Employer CPF', type: 'number', show: salary, def: 0 },
      ...(props.length ? [{ k: 'propertyId', label: 'Property', type: 'select' as const, optional: true, opts: props.map((p: any) => [p.id, p.name]), show: nt }] : []), ...(funds.length ? [{ k: 'sinkingFundId', label: 'Paid from sinking fund', type: 'select' as const, optional: true, opts: funds.map((p: any) => [p.id, p.name]), show: (v: any) => v.type === 'expense' }] : []),
      { k: 'irregular', label: 'One-off', type: 'check', hint: 'Leave out of the monthly baseline.', show: nt }, VIS]}
    extra={(v, set) => salary(v) && <div><button type="button" onClick={() => { const g = Number(v.gross) || 0, base = /Salary/.test(cats.find((c: any) => c.id === v.categoryId)?.name) ? Math.min(g, 8000) : g, tot = Math.round(base * .37), ee = Math.floor(base * .2); set({ employeeCpf: ee, employerCpf: tot - ee, amount: +(g - ee).toFixed(2) }); }}>Estimate CPF</button><small> Uses 20% + 17% up to S$8,000 a month (age 55 and below). Check against your payslip.</small></div>}
    onSubmit={async (v) => {
      const { gross, employeeCpf, employerCpf, sgdAmount, ...b } = v; const bonus = /Bonus/.test(cats.find((c: any) => c.id === v.categoryId)?.name ?? '');
      const sgdChanged = sgdAmount && !(t && t.converted_sgd_amount === sgdAmount && t.original_amount === v.amount);
      const body = { ...b, irregular: !!v.irregular, ...(sgdChanged ? { sgdAmount } : {}), ...(gross ? { salary: { gross, employeeCpf: employeeCpf ?? 0, employerCpf: employerCpf ?? 0, isBonus: bonus } } : {}) };
      t ? await patch(`/transactions/${t.id}`, { ...body, ...(t.installment_plan_id ? { type: undefined } : {}), ...(draft ? { status: 'posted' } : {}) }) : await post('/transactions', body); toast('Saved'); onDone();
    }} />;
}
export function Transactions() {
  const search = new URLSearchParams(useSearch()), [, go] = useLocation(), [month, setMonth] = useState(''), [q, setQ] = useState(''), [acct, setAcct] = useState(''), status = search.get('status') ?? '';
  const p = new URLSearchParams(); if (status) p.set('status', status); if (month) p.set('month', `${month}-01`); if (q) p.set('q', q); if (acct) p.set('account', acct);
  const { data, reload, error } = useData(`/transactions?${p}`), accounts = useData('/accounts').data, [open, setOpen] = useState<any>(null), [split, setSplit] = useState<any>(null), toast = useToast();
  const act = async (fn: () => Promise<any>, m: string) => { try { await fn(); toast(m); setOpen(null); setSplit(null); reload(); } catch (e: any) { toast(e.message); } };
  return <><div className="head"><h1>Transactions</h1><button className="primary" onClick={() => setOpen({})}>New entry</button></div><QuickAdd onAdded={reload} />
    <section className="card"><div className="filters"><input aria-label="Search" type="search" placeholder="Search description" value={q} onChange={(e) => setQ(e.target.value)} /><input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /><select aria-label="Account" value={acct} onChange={(e) => setAcct(e.target.value)}><option value="">All accounts</option><Options opts={(accounts ?? []).map((a: any) => [a.id, a.name])} /></select><select aria-label="Status" value={status} onChange={(e) => go(`/transactions${e.target.value ? `?status=${e.target.value}` : ''}`)}><option value="">All entries</option><option value="pending_review">Drafts to confirm</option></select></div><Err>{error}</Err>
      <div className="rows" style={{ marginTop: 8 }}>{data?.map((t: any) => <button className="row" key={t.id} onClick={() => setOpen(t)}><div className="t">{t.description} {t.status === 'pending_review' && <Tag s="warn">Confirm amount</Tag>} {t.is_installment_parent && <Tag>Split over {t.plan_months} months</Tag>} {t.visibility === 'private' && <Tag><Icon n="lock" />Private</Tag>}<small>{nice(t.txn_date, true)} · {t.type === 'transfer' ? `Transfer${t.transfer_account ? ` to ${t.transfer_account}` : ''}` : t.category ?? 'No category'}{t.account ? ` · ${t.account}` : ''}{t.reconciled_at ? ' · matched to statement' : ''}</small></div><div className="n">{t.type === 'income' ? '+' : ''}{money(t.original_amount, t.original_currency)}{t.original_currency !== 'SGD' && <small>{money(t.converted_sgd_amount)}</small>}</div></button>)}</div>
      {data && !data.length && <Empty title="Nothing here yet">Add an entry above or import a statement.</Empty>}{data?.length === 200 && <p className="muted">Showing the latest 200. Use the filters to find older entries.</p>}</section>
    {open && <Dialog title={open.id ? (open.status === 'pending_review' ? 'Confirm this bill' : 'Edit entry') : 'New entry'} onClose={() => setOpen(null)}><TxnForm t={open.id ? open : undefined} onDone={() => { setOpen(null); reload(); }} />
      {open.id && <div className="chips">{open.type === 'expense' && open.status === 'posted' && !open.installment_plan_id && <button onClick={() => { setSplit(open); setOpen(null); }}>Split into installments</button>}{!open.installment_plan_id && <button className="danger" onClick={() => confirm('Delete this entry?') && act(() => del(`/transactions/${open.id}`), 'Deleted')}>Delete</button>}</div>}</Dialog>}
    {split && <Dialog title="Split into installments" onClose={() => setSplit(null)}><p className="muted">{split.description}, {money(split.original_amount, split.original_currency)}. Each month counts one slice. The rest shows as a liability.</p><Form submit="Split" fields={[{ k: 'months', label: 'Months', type: 'select', def: '12', opts: [3, 6, 12, 18, 24, 36].map((n) => [String(n), `${n} months`]) }, { k: 'fee', label: 'One-time fee', type: 'number', def: 0 }]} onSubmit={(v) => act(() => post(`/transactions/${split.id}/installments`, { months: Number(v.months), fee: v.fee ?? 0 }), 'Installment plan created')} /></Dialog>}</>;
}

export function Import() {
  const accounts = useData('/accounts').data, list = useData('/imports'), [id, setId] = useState<string | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), toast = useToast();
  if (id) return <Review id={id} onBack={() => { setId(null); list.reload(); }} />;
  return <><h1>Import a statement</h1><Section title="Upload" note="PDF, CSV or Excel. Files are read in memory and never stored; PDF passwords are used once."><form className="form" onSubmit={async (e) => {
    e.preventDefault(); setErr(''); setBusy(true); const f = new FormData(e.currentTarget), body = new FormData(); for (const k of ['accountId', 'password', 'file']) body.append(k, f.get(k)!); // fields before the file
    try { setId((await post('/imports', body)).id); } catch (x: any) { setErr(x.message); } setBusy(false); }}>
    <div className="field"><label htmlFor="ia">Account</label><select id="ia" name="accountId" required><option value="">Choose…</option><Options opts={(accounts ?? []).map((a: any) => [a.id, a.name])} /></select>{accounts?.length === 0 && <small><Link href="/settings">Add an account first</Link></small>}</div>
    <div className="field"><label htmlFor="if">Statement file</label><input id="if" name="file" type="file" required accept=".pdf,.csv,.xlsx,.txt" /></div><div className="field"><label htmlFor="ip">PDF password <em>optional</em></label><input id="ip" name="password" type="password" autoComplete="off" /></div><Err>{err}</Err><button className="primary" disabled={busy}>{busy ? 'Reading…' : 'Read statement'}</button></form></Section>
    <Section title="Past imports">{list.data?.length ? <div className="rows">{list.data.map((i: any) => <div className="row" key={i.id}><div className="t">{i.file_name}<small>{i.account} · {i.lines} lines · {nice(i.created_at.slice(0, 10), true)}</small></div><div className="n"><Tag s={i.status === 'committed' ? 'good' : i.status === 'staged' ? 'warn' : 'plain'}>{{ staged: 'Waiting for review', committed: 'Added', rolled_back: 'Rolled back' }[i.status as 'staged']}</Tag></div><div className="btns">{i.status !== 'rolled_back' && <button onClick={() => setId(i.id)}>{i.status === 'staged' ? 'Review' : 'View'}</button>}{i.status !== 'rolled_back' && <button className="danger" onClick={async () => { if (!confirm(i.status === 'staged' ? 'Discard this import?' : 'Undo this import? Entries it created are removed and matched entries go back to how they were.')) return; try { await post(`/imports/${i.id}/rollback`); toast('Rolled back'); } catch (e: any) { toast(e.message); } list.reload(); }}>{i.status === 'staged' ? 'Discard' : 'Roll back'}</button>}</div></div>)}</div> : <Empty title="No imports yet" />}</Section></>;
}
function Review({ id, onBack }: { id: string; onBack: () => void }) {
  const { data: d, reload, error } = useData(`/imports/${id}`), cats = useData('/categories').data, [only, setOnly] = useState(true), [err, setErr] = useState(''), toast = useToast();
  if (!d) return <><Err>{error}</Err><p>Loading…</p></>;
  const staged = d.status === 'staged', need = d.lines.filter((l: any) => l.needs_review), ready = need.filter((l: any) => l.category_id || l.action !== 'create' || l.type === 'transfer'), show = staged && only && need.length ? need : d.lines;
  const edit = async (ids: string[], b: any) => { setErr(''); try { await patch(`/imports/${id}/lines`, { ids, ...b }); reload(); } catch (e: any) { setErr(e.message); } };
  const count = (a: string) => d.lines.filter((l: any) => l.action === a).length;
  return <><div className="head"><h1>{d.file_name}</h1><button onClick={onBack}>All imports</button></div>
    <section className="card"><div className="stats"><div className="stat"><span>New</span><b>{count('create')}</b></div><div className="stat"><span>Matched to existing</span><b>{count('merge')}</b></div><div className="stat"><span>Skipped</span><b>{count('skip')}</b></div><div className="stat"><span>Need review</span><b>{need.length}</b></div></div>
      {staged && <div className="chips"><button className="primary" disabled={need.length > 0} onClick={async () => { try { const r = await post(`/imports/${id}/commit`); toast(`${r.created} added, ${r.merged} matched`); onBack(); } catch (e: any) { setErr(e.message); } }}>Add to ledger</button>{ready.length > 0 && <button onClick={() => edit(ready.map((l: any) => l.id), { approve: true })}>Approve {ready.length} suggestion{ready.length > 1 ? 's' : ''}</button>}{need.length > 0 && <button className="ghost" onClick={() => setOnly(!only)}>{only ? 'Show all lines' : 'Show only lines to review'}</button>}</div>}<Err>{err}</Err></section>
    <section className="card scroll"><table><thead><tr><th>Date</th><th>Statement line</th><th className="n">Amount ({d.currency})</th><th>Category</th><th>What happens</th></tr></thead><tbody>{show.map((l: any) => <tr key={l.id} className={staged && l.needs_review ? 'review' : ''}><td className="n" style={{ textAlign: 'left' }}>{nice(l.txn_date)}</td><td>{l.description}{l.foreign_amount && <><br /><small>{money(l.foreign_amount, l.foreign_currency)}</small></>}</td><td className="n">{l.amount < 0 ? '+' : ''}{Math.abs(l.amount).toFixed(2)}</td>
      <td>{l.type === 'transfer' ? <small>Transfer</small> : staged && l.action === 'create' && !l.installment_plan_id ? <select aria-label={`Category for ${l.description}`} value={l.category_id ?? ''} onChange={(e) => edit([l.id], { category_id: e.target.value })}><option value="" disabled>Choose…</option><Options opts={catOpts(cats, l.type)} /></select> : <small>{cats?.find((c: any) => c.id === l.category_id)?.name ?? '–'}</small>}</td>
      <td>{l.action === 'merge' ? `Match: ${l.match_description ?? 'existing entry'}` : l.action === 'skip' ? 'Skip' : 'Add'}<br /><small>{l.reason}{l.action !== 'skip' && l.confidence > 0 && ` (${Math.round(l.confidence * 100)}% sure)`}</small>
        {staged && <div className="chips" style={{ marginTop: 4 }}>{l.needs_review && (l.category_id || l.action !== 'create') && <button onClick={() => edit([l.id], { approve: true })}>Approve</button>}{l.action !== 'create' && <button onClick={() => edit([l.id], { action: 'create' })}>Add as new</button>}{l.action !== 'skip' && <button className="ghost" onClick={() => edit([l.id], { action: 'skip' })}>Skip</button>}{l.action === 'create' && l.type === 'expense' && l.amount >= 100 && !l.installment_plan_id && <select aria-label="Installments" style={{ width: 'auto', minWidth: 0 }} value={l.ipp_months ?? ''} onChange={(e) => edit([l.id], { ipp_months: e.target.value ? Number(e.target.value) : null })}><option value="">Pay in full</option>{[3, 6, 12, 24].map((n) => <option key={n} value={n}>Split {n} months</option>)}</select>}</div>}</td></tr>)}</tbody></table></section></>;
}
