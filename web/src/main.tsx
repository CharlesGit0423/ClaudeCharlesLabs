import { Component, StrictMode, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { api, authEvents, post } from './api';
import { Lock, OfflineCapture, ReminderLink, ResetPassword, ResetPin, SignIn } from './auth';
import { Home, Import, Transactions } from './money';
import { Forecast, Loans } from './phase2';
import { Insurance } from './insurance';
import { Retirement } from './retirement';
import { TradeGuard } from './tradeguard';
import { CardBills } from './cards';
import { Copilot, Plans, Radar, Settings, Wealth } from './more';
import { Icon, MeCtx, Toast, type Me } from './ui';
import './style.css';

/** The 1s are the tabs along the bottom of a phone; the rest are under More. */
const NAV = [['', [['/', 'Home', 'home', 1]]],
  ['Day to day', [['/transactions', 'Transactions', 'list', 1], ['/import', 'Import', 'upload', 1], ['/cards', 'Card bills', 'card', 0], ['/radar', 'Bill radar', 'bell', 0]]],
  ['Planning', [['/plans', 'Plans', 'cycle', 0], ['/forecast', 'Forecast', 'trend', 0], ['/insurance', 'Insurance', 'shield', 0], ['/retirement', 'Retirement', 'sun', 0]]],
  ['Growing money', [['/wealth', 'Wealth', 'wealth', 1], ['/tradeguard', 'TradeGuard', 'candles', 0], ['/loans', 'Loan checks', 'scale', 0]]],
  ['Help and setup', [['/ask', 'Ask', 'chat', 0], ['/settings', 'Settings', 'cog', 0]]]] as const;
const IDLE_MS = 15 * 60e3;

function App() {
  const [me, setMe] = useState<Me | null | 'offline' | undefined>(), [loc, go] = useLocation(), [t, setT] = useState<{ m: string; undo?: () => void } | null>(null), timer = useRef<any>(0), last = useRef(Date.now());
  const toast = useCallback((m: string, undo?: () => void) => { clearTimeout(timer.current); setT({ m, undo }); timer.current = setTimeout(() => setT(null), undo ? 7000 : 4000); }, []);
  const check = useCallback(() => { api<Me>('GET', '/auth/me', undefined, true).then((m) => { localStorage.setItem('uid', m.id); setMe(m); }, (e) => setMe((o) => e.status === 401 ? null : e.status === 0 ? (o && o !== 'offline' ? o : 'offline') : o === undefined ? null : o)); }, []);
  useEffect(() => {
    check(); authEvents.addEventListener('change', check);
    const seen = () => { last.current = Date.now(); }, back = () => { if (document.visibilityState === 'visible') check(); };
    for (const e of ['pointerdown', 'keydown']) addEventListener(e, seen); document.addEventListener('visibilitychange', back);
    return () => { authEvents.removeEventListener('change', check); for (const e of ['pointerdown', 'keydown']) removeEventListener(e, seen); document.removeEventListener('visibilitychange', back); };
  }, []);
  const live = me && me !== 'offline' && !me.locked && me.hasPin;
  useEffect(() => { if (!live) return; const i = setInterval(() => { if (Date.now() - last.current > IDLE_MS) { setMe({ ...(me as Me), locked: true }); post('/auth/lock').catch(() => {}); } }, 15e3); return () => clearInterval(i); }, [live]);
  useEffect(() => { document.querySelector('main')?.scrollIntoView?.(); }, [loc]);

  const here = (h: string) => loc === h || h === '/tradeguard' && loc.startsWith('/tradeguard/');
  const inMore = loc === '/more' || NAV.some(([, items]) => items.some(([h, , , major]) => !major && here(h)));
  const page = () => {
    if (loc === '/reminder') return <ReminderLink />;
    if (loc === '/reset-password') return <ResetPassword onDone={check} />;
    if (loc === '/reset-pin') return <ResetPin onDone={check} />;
    if (me === undefined) return null;
    if (me === 'offline') return <OfflineCapture retry={check} />;
    if (!me) return <SignIn onDone={check} />;
    if (me.locked) return <Lock me={me} onDone={check} />;
    return <MeCtx.Provider value={{ me, refresh: check }}><div className="shell"><nav aria-label="Main"><div className="brand">{me.household}<small>{me.name}</small></div>{NAV.map(([g, items]) => <div key={g} className="navg" role={g ? 'group' : undefined} aria-label={g || undefined}>{g && <p aria-hidden="true">{g}</p>}{items.map(([h, l, i, major]) => <Link key={h} href={h} className={`${here(h) ? 'on' : ''}${major ? '' : ' minor'}`} aria-current={here(h) ? 'page' : undefined}><Icon n={i} />{l}</Link>)}</div>)}<Link href="/more" className={`only-m ${inMore ? 'on' : ''}`} aria-current={loc === '/more' ? 'page' : inMore ? 'true' : undefined}><Icon n="more" />More</Link></nav>
      <main><Switch><Route path="/" component={Home} /><Route path="/transactions" component={Transactions} /><Route path="/import" component={Import} /><Route path="/cards" component={CardBills} /><Route path="/plans" component={Plans} /><Route path="/radar" component={Radar} /><Route path="/wealth" component={Wealth} /><Route path="/forecast" component={Forecast} /><Route path="/loans" component={Loans} /><Route path="/tradeguard/*?" component={TradeGuard} /><Route path="/insurance" component={Insurance} /><Route path="/retirement" component={Retirement} /><Route path="/protection"><Redirect to="/insurance" replace /></Route><Route path="/ask" component={Copilot} /><Route path="/settings" component={Settings} />
        <Route path="/more"><h1>More</h1>{NAV.filter(([g]) => g).map(([g, items]) => <nav className="card more" aria-label={g} key={g}><h2>{g}</h2>{items.filter((n) => !n[3]).map(([h, l, i]) => <Link key={h} href={h}><Icon n={i} />{l}</Link>)}</nav>)}</Route><Route><h1>Page not found</h1><p><Link href="/">Go home</Link></p></Route></Switch></main></div></MeCtx.Provider>;
  };
  return <Toast.Provider value={toast}>{page()}{t && <div className="toast" role="status">{t.m}{t.undo && <button onClick={() => { t.undo!(); setT(null); }}>Undo</button>}</div>}</Toast.Provider>;
}
/** A page that fails shows this instead of going blank. The usual cause is an update while the old server still runs. */
class Guard extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    return this.state.error ? <main style={{ maxWidth: 520, margin: '15vh auto', padding: 16 }}><h1>This page could not open</h1><p>Your data is safe. If you have just updated, the old version may still be running: close every Family Wealth Copilot window, start the app again, then reload.</p><div className="chips"><button className="primary" onClick={() => location.reload()}>Reload</button><button onClick={() => { location.href = '/settings'; }}>Open Settings</button></div><p><small>Details: {this.state.error.message}</small></p></main> : this.props.children;
  }
}
createRoot(document.getElementById('root')!).render(<StrictMode><Guard><App /></Guard></StrictMode>);

if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').then(async () => {
  const reg = await navigator.serviceWorker.ready; // keep this build's files for offline start
  reg.active?.postMessage({ assets: [...document.querySelectorAll<HTMLElement>('script[src],link[rel=stylesheet]')].map((e) => e.getAttribute('src') ?? e.getAttribute('href')) });
});
