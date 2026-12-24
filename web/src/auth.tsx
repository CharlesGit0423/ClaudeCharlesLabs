import { startAuthentication } from '@simplewebauthn/browser';
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { outbox, post, useData, localDate } from './api';
import { Err, Form, Icon, useToast, type Me } from './ui';

const Gate = ({ title, note, children }: any) => <div className="gate"><div><Icon n="wealth" /><h1>{title}</h1>{note && <p className="muted">{note}</p>}{children}</div></div>;
const PW = { minLength: 10, autoComplete: 'new-password' }, PIN = { pattern: '\\d{4,6}', inputMode: 'numeric', maxLength: 6, autoComplete: 'off' };

export function SignIn({ onDone }: { onDone: () => void }) {
  const cfg = useData('/auth/config'), [mode, setMode] = useState<'in' | 'up' | 'forgot' | 'pin'>('in'), [sent, setSent] = useState(''), toast = useToast();
  useEffect(() => { if (cfg.data?.signupOpen) setMode('up'); }, [cfg.data]);
  const back = <button className="link" onClick={() => setMode('in')}>Back to sign in</button>, email = { k: 'email', label: 'Email', type: 'email' as const, attrs: { autoComplete: 'username' } };
  if (mode === 'up') return <Gate title="Set up your household" note="You will be the household admin. You can invite family afterwards."><Form key="up" submit="Create household" onSubmit={async (v) => { await post('/auth/signup', { ...v, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }); onDone(); }} fields={[{ k: 'household', label: 'Household name' }, { k: 'name', label: 'Your name' }, email, { k: 'password', label: 'Password', type: 'password', hint: 'At least 10 characters', attrs: PW }]} />{back}</Gate>;
  if (mode === 'forgot') return <Gate title="Reset your password" note="We will email you a link that works for 15 minutes.">{sent ? <p>If {sent} has an account, the link is on its way.</p> : <Form key="f" submit="Email me a link" onSubmit={async (v) => { await post('/auth/password/forgot', v); setSent(v.email); }} fields={[email]} />}{back}</Gate>;
  if (mode === 'pin') return <PinReset email="" onDone={onDone} back={back} />;
  return <Gate title="Sign in"><Form key="in" submit="Sign in" onSubmit={async (v) => { await post('/auth/login', v); onDone(); }} fields={[email, { k: 'password', label: 'Password', type: 'password', attrs: { autoComplete: 'current-password' } }]} />
    <div className="links"><button className="link" onClick={() => setMode('forgot')}>Forgot password</button><button className="link" onClick={() => setMode('pin')}>Forgot PIN</button>{cfg.data?.signupOpen && <button className="link" onClick={() => setMode('up')}>Create household</button>}</div></Gate>;
}
function PinReset({ email, onDone, back }: { email: string; onDone: () => void; back: any }) {
  const [to, setTo] = useState('');
  return <Gate title="Reset your PIN" note="Your data stays as it is.">{!to ? <Form key="a" submit="Email me a code" initial={{ email }} onSubmit={async (v) => { await post('/auth/pin/forgot', v); setTo(v.email); }} fields={[{ k: 'email', label: 'Email', type: 'email' }]} />
    : <><p className="muted">If {to} has an account, a 6-digit code is on its way. It works for 15 minutes.</p><Form key="b" submit="Set new PIN" onSubmit={async (v) => { await post('/auth/pin/reset', { ...v, email: to }); onDone(); }} fields={[{ k: 'otp', label: 'Code from email', attrs: { inputMode: 'numeric', autoComplete: 'one-time-code', pattern: '\\d{6}' } }, { k: 'pin', label: 'New PIN (4–6 digits)', type: 'password', attrs: PIN }]} /></>}{back}</Gate>;
}
export function Lock({ me, onDone }: { me: Me; onDone: () => void }) {
  const [err, setErr] = useState(''), [forgot, setForgot] = useState(false);
  const bio = async () => { setErr(''); try { await post('/auth/biometric/unlock', await startAuthentication({ optionsJSON: await post('/auth/biometric/options') })); onDone(); } catch (e: any) { setErr(e.name === 'NotAllowedError' ? 'Biometric unlock was cancelled. Use your PIN.' : e.message); } };
  if (forgot) return <PinReset email={me.email} onDone={onDone} back={<button className="link" onClick={() => setForgot(false)}>Back</button>} />;
  return <Gate title={`Hello, ${me.name}`} note="Enter your PIN to continue."><Form submit="Unlock" onSubmit={async (v) => { try { await post('/auth/unlock', v); } finally { onDone(); } }} fields={[{ k: 'pin', label: 'PIN', type: 'password', attrs: { ...PIN, autoFocus: true } }]} />
    {me.hasBiometric && <button onClick={bio}>Use Face ID or fingerprint</button>}<Err>{err}</Err><div className="links"><button className="link" onClick={() => setForgot(true)}>Forgot PIN</button><button className="link" onClick={async () => { await post('/auth/logout'); onDone(); }}>Sign out</button></div></Gate>;
}
export function ResetPassword({ onDone }: { onDone: () => void }) {
  const [, go] = useLocation(), token = location.hash.slice(1);
  return <Gate title="Choose your password"><Form submit="Save and sign in" onSubmit={async (v) => { await post('/auth/password/reset', { ...v, token }); go('/', { replace: true }); onDone(); }} fields={[{ k: 'password', label: 'New password', type: 'password', hint: 'At least 10 characters', attrs: PW }]} /></Gate>;
}
export function ResetPin({ onDone }: { onDone: () => void }) {
  const [, go] = useLocation(), token = location.hash.slice(1);
  return <Gate title="Choose a new PIN" note="Your data stays as it is."><Form submit="Save PIN" onSubmit={async (v) => { await post('/auth/pin/reset', { ...v, token }); go('/', { replace: true }); onDone(); }} fields={[{ k: 'pin', label: 'New PIN (4–6 digits)', type: 'password', attrs: PIN }]} /></Gate>;
}
/** Email and notification links land here. Nothing changes until the button is pressed. */
export function ReminderLink() {
  const token = location.hash.slice(1), [s, set] = useState<any>(null), [err, setErr] = useState('');
  useEffect(() => { post('/reminder-link', { token }).then(set, (e) => setErr(e.message)); }, []);
  const verb = s?.action === 'pay' ? 'Mark as paid' : 'Snooze 3 days';
  return <Gate title={s?.title ?? 'Reminder'} note={s && `Due ${s.occurrence}`}><Err>{err}</Err>{s && (s.done ? <p>{s.confirmed ? (s.action === 'pay' ? 'Marked as paid.' : 'Snoozed for 3 days.') : 'This bill is already settled.'}</p> : <button className="primary" onClick={async () => { try { set({ ...await post('/reminder-link', { token, confirm: true }), confirmed: true }); } catch (e: any) { setErr(e.message); } }}>{verb}</button>)}<a href="/radar">Open Radar</a></Gate>;
}
/** Shown when the app starts without a connection. Your figures are not stored on the device, so only capture works. */
export function OfflineCapture({ retry }: { retry: () => void }) {
  const userId = localStorage.getItem('uid'), [n, setN] = useState(0), toast = useToast(), [k, setK] = useState(0);
  useEffect(() => { if (userId) outbox.all(userId).then((q) => setN(q.length)); }, [k]);
  return <Gate title="You are offline" note={userId ? 'Capture spending now. It is added when you reconnect and unlock.' : 'Connect to the internet to sign in.'}>{userId && <><Form key={k} submit="Save for later" fields={[{ k: 'text', label: 'What did you spend?', hint: 'For example: JB Lotus 245 myr', attrs: { maxLength: 200 } }]} onSubmit={async (v) => { await outbox.add({ id: crypto.randomUUID(), userId, text: v.text, on: localDate() }); toast('Saved on this device'); setK(k + 1); }} /><p className="muted">{n} waiting to be added.</p></>}<button onClick={retry}>Try to reconnect</button></Gate>;
}
