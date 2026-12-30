import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hash, verify } from '@node-rs/argon2'; // argon2id
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { z } from 'zod';
import { config } from './config.ts';
import { asSystem, asUser, type Ctx, type Db } from './db.ts';
import { sendMail } from './mail.ts';
import { seedCategories } from './taxonomy.ts';
import { AppError, localParts, newToken, sha256 } from './util.ts';

const COOKIE = 'fwc_session';
const IDLE = '15 minutes';
const Email = z.string().trim().toLowerCase().pipe(z.email());
const Password = z.string().min(10, 'Use at least 10 characters').max(200);
const Pin = z.string().regex(/^\d{4,6}$/, 'PIN must be 4–6 digits');
const Timezone = z.string().refine((t) => { try { new Intl.DateTimeFormat('en', { timeZone: t }); return true; } catch { return false; } }, 'Unknown timezone');
const origin = new URL(config.appUrl);
const strict = { config: { rateLimit: { max: process.env.VITEST ? 1e5 : 10, timeWindow: '1 minute' } } };

type Session = { id: string; user: any; locked: boolean };
declare module 'fastify' { interface FastifyRequest { session?: Session; ctx: Ctx } }

async function startSession(c: Db, reply: FastifyReply, userId: string) {
  const token = newToken();
  await c.query(`insert into sessions (user_id, token_hash, unlocked_until, expires_at) values ($1,$2,now() + $3::interval, now() + interval '30 days')`, [userId, sha256(token), IDLE]);
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.appUrl.startsWith('https:'), maxAge: 30 * 86400 });
}

async function loadSession(req: FastifyRequest): Promise<Session | undefined> {
  const token = req.cookies[COOKIE];
  if (!token) return;
  return asSystem(async (c) => {
    const { rows: [r] } = await c.query(
      `select s.id sid, s.unlocked_until > now() as unlocked, u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`, [sha256(token)]);
    if (!r) return;
    const locked = !!r.pin_hash && !r.unlocked;
    // Background polling must not keep the session open, so only real requests extend it.
    if (!locked && !req.headers['x-background']) await c.query(`update sessions set unlocked_until = now() + $2::interval where id = $1`, [r.sid, IDLE]);
    return { id: r.sid, user: r, locked };
  });
}
export async function requireSession(req: FastifyRequest) {
  req.session = await loadSession(req);
  if (!req.session) throw new AppError(401, 'Please sign in.', 'signed_out');
}
export async function requireUnlocked(req: FastifyRequest) {
  await requireSession(req);
  const { user, locked } = req.session!;
  if (locked) throw new AppError(423, 'Enter your PIN to continue.', 'locked');
  req.ctx = { userId: user.id, householdId: user.household_id, role: user.role, timezone: user.timezone, today: localParts(user.timezone).date };
}
export const requireAdmin = async (req: FastifyRequest) => { if (req.ctx.role !== 'admin') throw new AppError(403, 'Only the household admin can do this.'); };

async function issueToken(c: Db, userId: string, purpose: string, ttl: string, otp?: string) {
  await c.query(`update auth_tokens set used_at = now() where user_id = $1 and purpose = $2 and used_at is null`, [userId, purpose]);
  const token = newToken();
  await c.query(`insert into auth_tokens (user_id, purpose, token_hash, otp_hash, expires_at) values ($1,$2,$3,$4, now() + $5::interval)`,
    [userId, purpose, sha256(token), otp ? await hash(otp) : null, ttl]);
  return token;
}
async function consumeToken(c: Db, token: string, purposes: string[]) {
  const { rows: [t] } = await c.query(`update auth_tokens set used_at = now() where token_hash = $1 and purpose = any($2) and used_at is null and expires_at > now() returning user_id`, [sha256(token), purposes]);
  if (!t) throw new AppError(400, 'This link has expired or was already used. Request a new one.');
  return t.user_id as string;
}
let dummy: Promise<string> | undefined;

export default async function authRoutes(app: FastifyInstance) {
  app.get('/auth/config', async () => {
    const { rows: [r] } = await asSystem((c) => c.query('select exists(select 1 from households) as has'));
    return { signupOpen: config.allowSignup || !r.has, vapidPublicKey: config.vapid.publicKey };
  });

  app.post('/auth/signup', strict, async (req, reply) => {
    const b = z.object({ household: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(80), email: Email, password: Password, timezone: Timezone.default('Asia/Singapore') }).parse(req.body);
    const pw = await hash(b.password);
    await asSystem(async (c) => {
      await c.query('select pg_advisory_xact_lock(727002)');
      if (!config.allowSignup && (await c.query('select 1 from households limit 1')).rowCount) throw new AppError(403, 'Sign-up is closed. Ask your household admin for an invite.');
      if ((await c.query('select 1 from users where email = $1', [b.email])).rowCount) throw new AppError(409, 'That email is already registered.');
      const { rows: [h] } = await c.query('insert into households (name) values ($1) returning id', [b.household]);
      const { rows: [u] } = await c.query(`insert into users (household_id, email, display_name, role, password_hash, timezone) values ($1,$2,$3,'admin',$4,$5) returning id`, [h.id, b.email, b.name, pw, b.timezone]);
      await seedCategories(c, h.id);
      await c.query(`insert into household_members (household_id, owner_id, user_id, display_name, relationship) values ($1,$2,$2,$3,'self')`, [h.id, u.id, b.name]);
      await startSession(c, reply, u.id);
    });
    return { ok: true };
  });

  app.post('/auth/login', strict, async (req, reply) => {
    const b = z.object({ email: Email, password: z.string().max(200) }).parse(req.body);
    const { rows: [u] } = await asSystem((c) => c.query('select id, password_hash from users where email = $1', [b.email]));
    const ok = await verify(u?.password_hash ?? await (dummy ??= hash('no-such-user')), b.password);
    if (!u?.password_hash || !ok) throw new AppError(401, 'Email or password is incorrect.');
    await asSystem(async (c) => {
      await c.query('update users set pin_failed_attempts = 0 where id = $1', [u.id]);
      await startSession(c, reply, u.id);
    });
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    const t = req.cookies[COOKIE];
    if (t) await asSystem((c) => c.query('delete from sessions where token_hash = $1', [sha256(t)]));
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: requireSession }, async (req) => {
    const { user: u, locked } = req.session!;
    const { rows: [x] } = await asSystem((c) => c.query(`select h.name, exists(select 1 from webauthn_credentials w where w.user_id = $2) as bio from households h where h.id = $1`, [u.household_id, u.id]));
    return { id: u.id, name: u.display_name, email: u.email, role: u.role, timezone: u.timezone, household: x.name, hasPin: !!u.pin_hash, hasBiometric: x.bio, locked, today: localParts(u.timezone).date };
  });
  app.post('/auth/lock', { preHandler: requireSession }, async (req) => {
    if (!req.session!.user.pin_hash) throw new AppError(422, 'Set a PIN first.');
    await asSystem((c) => c.query('update sessions set unlocked_until = null where id = $1', [req.session!.id]));
    return { ok: true };
  });

  // ── PIN ──
  app.post('/auth/pin', { ...strict, preHandler: requireUnlocked }, async (req) => {
    const b = z.object({ pin: Pin, password: z.string() }).parse(req.body);
    if (!await verify(req.session!.user.password_hash, b.password)) throw new AppError(403, 'Password is incorrect.');
    const h = await hash(b.pin);
    await asSystem((c) => c.query('update users set pin_hash = $2, pin_failed_attempts = 0 where id = $1', [req.ctx.userId, h]));
    return { ok: true };
  });
  app.post('/auth/unlock', { ...strict, preHandler: requireSession }, async (req, reply) => {
    const { pin } = z.object({ pin: Pin }).parse(req.body);
    const u = req.session!.user;
    if (!u.pin_hash) throw new AppError(422, 'No PIN is set.');
    // Count the attempt before checking it, so parallel guesses cannot exceed the limit.
    const { rows: [a] } = await asSystem((c) => c.query('update users set pin_failed_attempts = pin_failed_attempts + 1 where id = $1 and pin_failed_attempts < 5 returning pin_failed_attempts n', [u.id]));
    if (a && await verify(u.pin_hash, pin)) {
      await asSystem(async (c) => {
        await c.query('update users set pin_failed_attempts = 0 where id = $1', [u.id]);
        await c.query(`update sessions set unlocked_until = now() + $2::interval where id = $1`, [req.session!.id, IDLE]);
      });
      return { ok: true };
    }
    if (!a || a.n >= 5) {
      await asSystem((c) => c.query('delete from sessions where user_id = $1', [u.id]));
      reply.clearCookie(COOKIE, { path: '/' });
      throw new AppError(401, 'Too many wrong PINs. Sign in with your password.', 'signed_out');
    }
    throw new AppError(403, `Wrong PIN. ${5 - a.n} attempt${a.n === 4 ? '' : 's'} left.`);
  });
  app.post('/auth/pin/forgot', strict, async (req) => {
    const { email } = z.object({ email: Email }).parse(req.body);
    const otp = String(randomInt(0, 1e6)).padStart(6, '0');
    const sent = await asSystem(async (c) => {
      const { rows: [u] } = await c.query('select id from users where email = $1 and password_hash is not null', [email]);
      return u && issueToken(c, u.id, 'pin_reset', '15 minutes', otp);
    });
    if (sent) await sendMail({ to: email, subject: 'Reset your PIN', text: `Your PIN reset code is ${otp}. It works for 15 minutes. Your data is not affected.\nIf you did not ask for this, ignore this email.`, links: [{ label: 'Reset PIN', url: `${config.appUrl}/reset-pin#${sent}` }] });
    return { ok: true };
  });
  app.post('/auth/pin/reset', strict, async (req, reply) => {
    const b = z.object({ pin: Pin, token: z.string().optional(), email: Email.optional(), otp: z.string().regex(/^\d{6}$/).optional() }).parse(req.body);
    const pin = await hash(b.pin);
    let userId: string;
    if (b.token) userId = await asSystem((c) => consumeToken(c, b.token!, ['pin_reset']));
    else {
      if (!b.email || !b.otp) throw new AppError(400, 'Enter the code from your email.');
      // Separate transactions: the attempt counter must survive a failed check.
      const { rows: [t] } = await asSystem((c) => c.query(
        `update auth_tokens set otp_attempts = otp_attempts + 1 where id = (select t.id from auth_tokens t join users u on u.id = t.user_id where u.email = $1 and t.purpose = 'pin_reset' and t.used_at is null and t.expires_at > now() order by t.created_at desc limit 1) and otp_attempts < 5 returning id, user_id, otp_hash`, [b.email]));
      if (!t || !await verify(t.otp_hash, b.otp)) throw new AppError(400, 'That code is wrong or has expired.');
      const used = await asSystem((c) => c.query('update auth_tokens set used_at = now() where id = $1 and used_at is null', [t.id]));
      if (!used.rowCount) throw new AppError(400, 'That code was already used.');
      userId = t.user_id;
    }
    await asSystem(async (c) => {
      await c.query('update users set pin_hash = $2, pin_failed_attempts = 0 where id = $1', [userId, pin]);
      await c.query('delete from sessions where user_id = $1', [userId]);
      await startSession(c, reply, userId);
    });
    return { ok: true };
  });

  // ── Password reset & invites ──
  app.post('/auth/password/forgot', strict, async (req) => {
    const { email } = z.object({ email: Email }).parse(req.body);
    const token = await asSystem(async (c) => {
      const { rows: [u] } = await c.query('select id from users where email = $1 and password_hash is not null', [email]);
      return u && issueToken(c, u.id, 'password_reset', '15 minutes');
    });
    if (token) await sendMail({ to: email, subject: 'Reset your password', text: 'Use this link within 15 minutes to choose a new password. If you did not ask for this, ignore this email.', links: [{ label: 'Choose a new password', url: `${config.appUrl}/reset-password#${token}` }] });
    return { ok: true };
  });
  app.post('/auth/password/reset', strict, async (req, reply) => {
    const b = z.object({ token: z.string(), password: Password }).parse(req.body);
    const pw = await hash(b.password);
    await asSystem(async (c) => {
      const id = await consumeToken(c, b.token, ['password_reset', 'invite']);
      await c.query('update users set password_hash = $2, pin_failed_attempts = 0 where id = $1', [id, pw]);
      await c.query('delete from sessions where user_id = $1', [id]);
      await startSession(c, reply, id);
    });
    return { ok: true };
  });
  app.post('/members', { preHandler: [requireUnlocked, requireAdmin] }, async (req) => {
    const b = z.object({ name: z.string().trim().min(1).max(80), email: Email }).parse(req.body);
    const token = await asSystem(async (c) => {
      const { rows: [ex] } = await c.query('select id, household_id, password_hash from users where email = $1', [b.email]);
      if (ex && (ex.household_id !== req.ctx.householdId || ex.password_hash)) throw new AppError(409, 'That email is already registered.');
      const id = ex?.id ?? (await c.query(`insert into users (household_id, email, display_name, role, timezone) values ($1,$2,$3,'member',$4) returning id`, [req.ctx.householdId, b.email, b.name, req.ctx.timezone])).rows[0].id;
      return issueToken(c, id, 'invite', '7 days');
    });
    await sendMail({ to: b.email, subject: 'You are invited to the family wealth app', text: `${req.session!.user.display_name} invited you to join the household. Other members cannot see accounts you mark private, but the household admin can view them.`, links: [{ label: 'Accept and set password', url: `${config.appUrl}/reset-password#${token}` }] });
    return { ok: true };
  });
  app.get('/members', { preHandler: requireUnlocked }, async (req) => asUser(req.ctx, async (c) => (await c.query('select id, display_name as name, email, role from users order by created_at')).rows));

  // ── Face ID / fingerprint (WebAuthn) ──
  const setChallenge = (req: FastifyRequest, ch: string) => asSystem((c) => c.query('update sessions set webauthn_challenge = $2 where id = $1', [req.session!.id, ch]));
  const takeChallenge = async (req: FastifyRequest) => {
    const { rows: [r] } = await asSystem((c) => c.query('update sessions s set webauthn_challenge = null from sessions o where s.id = $1 and o.id = s.id returning o.webauthn_challenge ch', [req.session!.id]));
    if (!r?.ch) throw new AppError(400, 'Biometric request expired. Try again.');
    return r.ch as string;
  };
  app.post('/auth/biometric/register/options', { preHandler: requireUnlocked }, async (req) => {
    const u = req.session!.user;
    const o = await generateRegistrationOptions({ rpName: 'Family Wealth Copilot', rpID: origin.hostname, userID: new TextEncoder().encode(u.id), userName: u.email, authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' } });
    await setChallenge(req, o.challenge);
    return o;
  });
  app.post('/auth/biometric/register', { preHandler: requireUnlocked }, async (req) => {
    if (!req.session!.user.pin_hash) throw new AppError(422, 'Set a PIN first, as a fallback.');
    const v = await verifyRegistrationResponse({ response: req.body as any, expectedChallenge: await takeChallenge(req), expectedOrigin: origin.origin, expectedRPID: origin.hostname, requireUserVerification: true })
      .catch(() => { throw new AppError(400, 'Biometric setup failed.'); });
    if (!v.verified || !v.registrationInfo) throw new AppError(400, 'Biometric setup failed.');
    const k = v.registrationInfo.credential;
    await asSystem((c) => c.query('insert into webauthn_credentials (id, user_id, public_key, counter, transports) values ($1,$2,$3,$4,$5)', [k.id, req.ctx.userId, Buffer.from(k.publicKey), k.counter, k.transports ?? []]));
    return { ok: true };
  });
  app.post('/auth/biometric/options', { preHandler: requireSession }, async (req) => {
    const { rows } = await asSystem((c) => c.query('select id, transports from webauthn_credentials where user_id = $1', [req.session!.user.id]));
    const o = await generateAuthenticationOptions({ rpID: origin.hostname, userVerification: 'required', allowCredentials: rows });
    await setChallenge(req, o.challenge);
    return o;
  });
  app.post('/auth/biometric/unlock', { ...strict, preHandler: requireSession }, async (req) => {
    const res = req.body as any;
    const expectedChallenge = await takeChallenge(req);
    const { rows: [k] } = await asSystem((c) => c.query('select * from webauthn_credentials where id = $1 and user_id = $2', [String(res?.id), req.session!.user.id]));
    if (!k) throw new AppError(403, 'This device is not registered.');
    const v = await verifyAuthenticationResponse({ response: res, expectedChallenge, expectedOrigin: origin.origin, expectedRPID: origin.hostname, requireUserVerification: true, credential: { id: k.id, publicKey: new Uint8Array(k.public_key), counter: k.counter, transports: k.transports } })
      .catch(() => { throw new AppError(403, 'Biometric check failed.'); });
    if (!v.verified) throw new AppError(403, 'Biometric check failed.');
    await asSystem(async (c) => {
      await c.query('update webauthn_credentials set counter = $2 where id = $1', [k.id, v.authenticationInfo.newCounter]);
      await c.query('update users set pin_failed_attempts = 0 where id = $1', [k.user_id]);
      await c.query(`update sessions set unlocked_until = now() + $2::interval where id = $1`, [req.session!.id, IDLE]);
    });
    return { ok: true };
  });
}
