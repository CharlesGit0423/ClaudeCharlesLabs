import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, Redirect, Route, Switch, useLocation, useParams } from 'wouter';
import { del, money, nice, patch, post, useData } from './api';
import { Dialog, Empty, Err, Form, Section, Tag, useToast } from './ui';

const PriceChart = lazy(() => import('./pricechart'));
// Required wording, from section 1.3 of the original specification.
const DISCLAIMER = "Informational & Analytical Tool Only. This application provides automated technical calculations, historical data, and aggregated news strictly for general informational and educational purposes. It does not constitute financial, investment, tax, or legal advice, nor is it a recommendation, solicitation, or offer to buy, sell, or hold any security. All alerts, scores, and thresholds are generated solely from user-configured parameters and mathematical formulas without regard to any individual's financial situation or objectives. Data is sourced from third-party public feeds and may be delayed or inaccurate; corporate actions and FX figures should be independently verified with your broker. Past performance and technical setups do not guarantee future results.";
const MARKETS = [['US', 'US'], ['SG', 'Singapore'], ['HK', 'Hong Kong'], ['JP', 'Japan']] as const, RULES = [['trade', 'Trade'], ['long', 'Long-term']] as const;
const price = (n: number | null, cur: string) => n === null ? '–' : cur === 'JPY' ? `¥${n.toLocaleString('en-SG', { maximumFractionDigits: 1 })}` : cur === 'HKD' ? `HK$${n.toFixed(2)}` : money(n, cur);
const REGIME: Record<string, string> = { trending: 'Trending', sideways: 'Sideways' };
const href = (symbol: string) => `/tradeguard/shares/${encodeURIComponent(symbol)}`;

function Pick<T extends string>({ label, value, set, opts }: { label: string; value: T; set: (v: T) => void; opts: readonly (readonly [T, string])[] }) {
  return <div className="seg" role="group" aria-label={label}>{opts.map(([v, l]) => <button key={v} aria-pressed={v === value} onClick={() => set(v)}>{l}</button>)}</div>;
}
/** Remembers the last choice on this device. */
function useSticky<T extends string>(key: string, def: T) { const [v, set] = useState<T>(() => (localStorage.getItem(key) as T) || def); return [v, (x: T) => { localStorage.setItem(key, x); set(x); }] as const; }
const Scored = ({ x }: { x: any }) => <><b>{x.setup_score ?? x.score ?? '–'}</b><small>{x.status === 'not_enough_data' || (x.setup_score ?? x.score) == null ? 'Not enough data' : x.valuation_label ?? REGIME[x.regime] ?? ''}</small></>;

export function TradeGuard() {
  const s = useData('/v1/tradeguard/status'), [loc] = useLocation(), [err, setErr] = useState('');
  // Look again now and then, more often while prices are being fetched. Scores arrive after prices, so pages reload when a run ends, not when the price date changes.
  const seen = encodeURIComponent(Object.values<any>(s.data?.runs ?? {}).map((r) => r.finished_at ?? '').sort().at(-1) ?? '');
  useEffect(() => { const t = setInterval(s.reload, s.data?.worker === 'running' ? 10e3 : 60e3); return () => clearInterval(t); }, [s.data?.worker]);
  const body = !s.data ? <Err>{s.error}</Err> : !s.data.accepted ? <Section title="Before you start"><p>{DISCLAIMER}</p><Err>{err}</Err><div className="chips"><button className="primary" onClick={() => post('/v1/tradeguard/accept').then(s.reload, (e) => setErr(e.message))}>I understand</button></div></Section> : <>
    <nav className="tabs" aria-label="TradeGuard">{[['/tradeguard', 'Setups'], ['/tradeguard/watchlists', 'Watchlists']].map(([h, l]) => <Link key={h} href={h} aria-current={loc === h ? 'page' : undefined}>{l}</Link>)}</nav>
    <Freshness s={s.data} reload={s.reload} />
    <Switch><Route path="/tradeguard"><Setups s={s.data} seen={seen} /></Route><Route path="/tradeguard/watchlists"><Watchlists seen={seen} /></Route><Route path="/tradeguard/shares/:symbol"><Share seen={seen} /></Route><Route><Redirect to="/tradeguard" replace /></Route></Switch></>;
  return <><h1>TradeGuard</h1>{body}{s.data?.accepted && <footer className="muted disclaimer"><small>{DISCLAIMER}</small></footer>}</>;
}

function Freshness({ s, reload }: { s: any; reload: () => void }) {
  const toast = useToast(), missed = Object.values<any>(s.runs).flatMap((r) => Object.entries<string>(r.failed ?? {})), broken = Object.values<any>(s.runs).some((r) => r.error || (r.finished_at && !r.complete));
  if (s.worker === 'not_installed') return <Section title="One more step"><p>TradeGuard needs Python 3.11 or later to fetch prices. On the computer the app runs on, run <code>npm run setup:trade</code>, then restart the app.</p></Section>;
  if (s.worker === 'off') return <p className="muted">Market data is turned off on this computer (MARKET_DATA=none), so prices do not update.</p>;
  const dates = MARKETS.map(([m, l]) => `${l} ${s.markets[m].as_of_date ? nice(s.markets[m].as_of_date) : 'not yet'}`).join(', ');
  return <div className="fresh"><div className="muted"><span role="status">{s.worker === 'running' ? 'Updating prices now. The first time takes several minutes. ' : ''}</span>Prices as of: {dates}.
    {broken && s.worker !== 'running' && <p><Tag s="warn">The last update did not finish</Tag> The saved prices are still shown. It tries again every hour.</p>}
    {missed.length > 0 && <details><summary>{missed.length} not updated</summary><ul className="notes">{missed.slice(0, 40).map(([k, why], i) => <li key={i}>{k}: {why}</li>)}</ul></details>}</div>
    {s.worker !== 'running' && <button onClick={() => post('/v1/tradeguard/refresh').then(() => { toast('Updating prices'); setTimeout(reload, 1500); }, (e) => toast(e.message))}>Refresh now</button>}</div>;
}

function Setups({ s, seen }: { s: any; seen: string }) {
  const [market, setMarket] = useSticky<'US' | 'SG' | 'HK' | 'JP'>('tg-market', 'SG'), [rule, setRule] = useSticky<'trade' | 'long'>('tg-rule', 'trade'), as = s.markets[market].as_of_date;
  const d = useData(`/v1/tradeguard/markets/${market}/top-setups?rule=${rule}&seen=${seen}`), fresh = d.data?.market === market && d.data?.rule === rule;
  return <Section title={`Top setups, ${MARKETS.find((m) => m[0] === market)![1]}`} note={rule === 'trade' ? 'Scored for weeks to months: trend, momentum, volume and volatility.' : 'Scored for years: valuation against similar companies, business health and long-term trend.'}>
    <div className="picks"><Pick label="Market" value={market} set={setMarket} opts={MARKETS} /><Pick label="Score" value={rule} set={setRule} opts={RULES} /></div>
    <Err>{d.error}</Err>{!fresh ? !d.error && <p className="muted">Loading…</p> : d.data.items.length ? <div className="rows">{d.data.items.map((x: any) => <Link className="row" key={x.symbol} href={href(x.symbol)}><div className="t">{x.name}<small>{x.symbol} · {price(x.close_native, x.currency)}{x.currency !== 'SGD' && x.close_sgd !== null && ` (${money(x.close_sgd)})`}</small></div><div className="n score"><Scored x={x} /></div></Link>)}</div>
      : as && s.worker === 'running' ? <Empty title="Scores are being worked out">This page fills in when they are ready.</Empty> : as ? <Empty title="No scores to show">None of the shares followed here has enough data and trading volume yet.</Empty> : <Empty title="No prices yet">{s.worker === 'running' ? 'They are being fetched now.' : s.worker !== 'ready' ? 'They appear once TradeGuard can fetch them.' : 'They are fetched after the market closes, or when you choose Refresh now.'}</Empty>}
    <p className="muted">A high score means more of the listed conditions are met. The points are a starting choice and are not proven to predict returns.</p></Section>;
}

const shareFields = [{ k: 'rule', label: 'Show which score', type: 'select' as const, def: 'trade', opts: RULES.map(([a, b]) => [a, b] as [string, string]) }, { k: 'note', label: 'Note', optional: true, attrs: { maxLength: 500 } }];
function Watchlists({ seen }: { seen: string }) {
  const d = useData(`/v1/tradeguard/watchlists?seen=${seen}`), [name, setName] = useState<any>(null), [add, setAdd] = useState<any>(null), [edit, setEdit] = useState<any>(null), toast = useToast(), T = '/v1/tradeguard/watchlists';
  const run = (p: Promise<unknown>, said: string) => p.then(() => { toast(said); setEdit(null); setName(null); d.reload(); }, (e) => toast(e.message));
  return <><div className="head"><p className="muted">Shares you follow. Any US, Singapore, Hong Kong or Japan share can be added.</p><button className="primary" onClick={() => setName({})}>New watchlist</button></div><Err>{d.error}</Err>
    {d.data?.length === 0 && <section className="card"><Empty title="No watchlists yet">Make one, then add shares by their Yahoo symbol.</Empty></section>}
    {d.data?.map((w: any) => <Section key={w.id} title={w.name} note={w.mine ? undefined : `${w.owner}’s list. You can view it but not change it.`} action={w.mine && <div className="chips" style={{ marginTop: 0 }}><button onClick={() => setName(w)}>Rename</button><button onClick={() => setAdd(w)}>Add a share</button></div>}>
      {w.items.length ? <div className="rows">{w.items.map((x: any) => <div className="row" key={x.symbol}><div className="t"><Link href={href(x.symbol)}>{x.name}</Link><small>{x.symbol} · {price(x.close_native, x.currency)} · {x.rule === 'long' ? 'long-term' : 'trade'}</small>{x.note && <small>{x.note}</small>}{w.mine && <button className="link" aria-label={`Edit ${x.name}`} onClick={() => setEdit({ ...x, list: w.id })}>Edit</button>}</div><div className="n score"><Scored x={x} /></div></div>)}</div> : <Empty title="Nothing here yet" />}</Section>)}
    {name && <Dialog title={name.id ? 'Rename watchlist' : 'New watchlist'} onClose={() => setName(null)}><Form submit="Save" initial={name} fields={[{ k: 'name', label: 'Name', attrs: { maxLength: 80 } }]} onSubmit={async (v) => { await (name.id ? patch(`${T}/${name.id}`, v) : post(T, v)); setName(null); d.reload(); }} />
      {name.id && <div className="chips"><button className="danger" onClick={() => confirm(`Delete “${name.name}” and its ${name.items.length} shares from your lists?`) && run(del(`${T}/${name.id}`), 'Watchlist deleted')}>Delete watchlist</button></div>}</Dialog>}
    {add && <Dialog title={`Add to ${add.name}`} onClose={() => setAdd(null)}><Form submit="Add" fields={[{ k: 'symbol', label: 'Yahoo symbol', hint: 'US AAPL, Singapore D05.SI, Hong Kong 0700.HK, Japan 7203.T. A share not followed yet takes up to a minute to look up.', attrs: { autoCapitalize: 'characters', maxLength: 15 } }, ...shareFields]} onSubmit={async ({ symbol, ...v }) => { const s = await post('/v1/tradeguard/shares', { symbol }); await post(`${T}/${add.id}/items`, { symbol: s.symbol, ...v }); toast(`${s.name} added`); setAdd(null); d.reload(); }} /></Dialog>}
    {edit && <Dialog title={edit.name} onClose={() => setEdit(null)}><Form submit="Save" initial={edit} fields={shareFields} onSubmit={async (v) => { await post(`${T}/${edit.list}/items`, { symbol: edit.symbol, ...v }); setEdit(null); d.reload(); }} /><div className="chips"><button className="danger" onClick={() => run(del(`${T}/${edit.list}/items/${encodeURIComponent(edit.symbol)}`), 'Removed from the list')}>Remove from list</button></div></Dialog>}</>;
}

function Working({ title, s, note, extra }: { title: string; s: any; note: string; extra?: ReactNode }) {
  if (!s) return <Section title={title}><Empty title="Not scored yet" /></Section>;
  return <Section title={title} note={note}><p className="verdict">{s.status === 'ok' ? <>{s.score} <small>of 100</small> <Tag>{s.valuation_label ?? `${REGIME[s.regime]} market type`}</Tag></> : 'Not enough data'}</p>{s.valuation_label && <p className="muted">“{s.valuation_label}” is compared with similar companies. It is not an estimate of true worth.</p>}
    {s.parts?.map((p: any) => <details className="month" key={p.part}><summary><span>{p.part}</span><span className="n">{p.points} of {p.max}</span></summary><dl className="kv">{p.lines.map((l: any) => <div key={l.label} style={{ display: 'contents' }}><dt>{l.label}{l.value !== null && <small> · {l.value}{/yield|equity|price against|growing|%/i.test(l.label) ? '%' : ''}</small>}</dt><dd>{l.points} of {l.max}</dd></div>)}</dl></details>)}
    {s.missing?.length > 0 && <p className="muted">Missing: {s.missing.join(', ')}.</p>}{extra}</Section>;
}
function Share({ seen }: { seen: string }) {
  const symbol = decodeURIComponent(useParams<{ symbol: string }>().symbol), u = `/v1/tradeguard/shares/${encodeURIComponent(symbol)}`, d = useData(`${u}?seen=${seen}`), p = useData(`${u}/prices?seen=${seen}`), lists = useData('/v1/tradeguard/watchlists'), [add, setAdd] = useState(false), toast = useToast();
  const x = d.data, mine = lists.data?.filter((w: any) => w.mine) ?? [], on = mine.filter((w: any) => w.items.some((i: any) => i.symbol === symbol));
  if (!x) return d.error ? <Section title={symbol}><Err>{d.error}</Err><Link href="/tradeguard/watchlists">Add it to a watchlist</Link></Section> : <p className="muted">Loading…</p>;
  return <><Section title={x.name} note={[x.symbol, x.sector, x.industry].filter(Boolean).join(' · ')} action={mine.length ? <button onClick={() => setAdd(true)}>Add to watchlist</button> : <Link href="/tradeguard/watchlists">Make a watchlist</Link>}>
      <p className="verdict">{price(x.close_native, x.currency)}{x.currency !== 'SGD' && x.close_sgd !== null && <small>{money(x.close_sgd)}</small>}</p><p className="muted">Close on {x.trade_date ? nice(x.trade_date, true) : 'no date'}, adjusted for splits.{on.length > 0 && ` On ${on.map((w: any) => w.name).join(', ')}.`}</p>
      <Err>{p.error}</Err>{p.data?.length > 0 && <Suspense fallback={<p className="muted">Loading the chart…</p>}><PriceChart data={p.data} name={x.name} format={(n) => price(n, x.currency)} /></Suspense>}</Section>
    <div className="grid2"><Working title="Trade score" s={x.scores.trade} note="For weeks to months." /><Working title="Long-term score" s={x.scores.long} note="For years." extra={x.figures_as_of && <p className="muted">Newest company report: {nice(x.figures_as_of, true)}.</p>} /></div>
    <p className="muted">Averages inside the scores also adjust for dividends, so they can differ slightly from the chart. The points are a starting choice and are not proven to predict returns.</p>
    {add && <Dialog title={`Add ${x.name}`} onClose={() => setAdd(false)}><Form submit="Add" fields={[{ k: 'id', label: 'Watchlist', type: 'select', def: mine[0].id, opts: mine.map((w: any) => [w.id, w.name]) }, ...shareFields]} onSubmit={async ({ id, ...v }) => { await post(`/v1/tradeguard/watchlists/${id}/items`, { symbol, ...v }); toast('Added'); setAdd(false); lists.reload(); }} /></Dialog>}</>;
}
