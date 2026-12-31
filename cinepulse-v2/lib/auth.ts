import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { runAfterResponse } from './background';
import { devAuthAllowed } from './auth/devAuth';
import { promisify } from 'node:util';
import type { User } from './types';
import { db, now, transaction, cacheSet, cacheGet } from './db';
import { bad, conflict, forbidden, HttpError, tooMany, unauthorized } from './errors';
import { uniqueViolation } from './db/client';
import { isSupabaseConfigured, createSupabaseClientFromRequest, supabaseAdmin, getSupabaseUrl } from './supabase';
import { generateOtp, sendOtpEmail, sendWelcomeEmail, sendLoginNotificationEmail } from './mailer';

const scrypt = promisify(scryptCb);
// "Remember this device" sessions last 90 days and slide forward (at most once a day) while
// the device keeps using CinePulse, so a returning visitor is not asked to sign in again.
// Unticking it gives a 24-hour session whose cookie also ends when the browser closes.
const SESSION_DAYS = 90;
const SHORT_SESSION_MS = 24 * 3600_000;
const RENEW_STEP_MS = 24 * 3600_000;
const attempts = new Map<string, {count:number; until:number}>();

function loginTimestamp(): string {
  return new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';
}

function userRow(row: any): User {
  let favIds: string[] | undefined = undefined;
  if (row.favorite_title_ids) {
    try {
      favIds = JSON.parse(row.favorite_title_ids);
    } catch {}
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
    isGoogle: Boolean(
      row.password_hash?.startsWith('oauth:google:') ||
      row.password_hash?.startsWith('oauth:supabase:')
    ),
    username: row.username || undefined,
    displayName: row.display_name || undefined,
    bio: row.bio || undefined,
    avatarUrl: row.avatar_url || undefined,
    profileVisibility: row.profile_visibility || 'public',
    isVerified: Boolean(row.is_verified),
    favoriteTitleIds: favIds,
    region: row.region || 'IN',
    isSeed: Boolean(row.is_seed),
    isAi: Boolean(row.is_ai),
    isDemo: Boolean(row.is_demo),
    aiPersonaId: row.ai_persona_id || undefined,
  };
}
function email(value: unknown): string { if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw bad('Email is invalid'); return value.trim().toLowerCase(); }
function name(value: unknown): string { if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 80) throw bad('Name is invalid'); return value.trim(); }
function password(value: unknown): string { if (typeof value !== 'string' || value.length < 10 || value.length > 200) throw bad('Password must be 10 to 200 characters'); return value; }
function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
async function generateUniqueUsername(d: any, baseName: string, fallbackEmail: string, userId: string): Promise<string> {
  const base = (baseName || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15) ||
               (fallbackEmail || '').split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15) ||
               `user_${userId.slice(0, 6)}`;
  let candidate = base;
  let counter = 1;
  // Skip names in use (any letter case) and names someone gave up in the last 30 days (held for them).
  const holdSince = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const unavailable = async (name: string) => Boolean(
    (await d.get('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)', name)) ||
    (await d.get('SELECT 1 FROM username_history WHERE LOWER(old_username) = LOWER(?) AND changed_at > ?', name, holdSince)),
  );
  while (await unavailable(candidate)) {
    candidate = `${base.slice(0, 12)}_${counter++}`;
    if (counter > 100) {
      candidate = `${base.slice(0, 10)}_${userId.slice(0, 5)}`;
      break;
    }
  }
  return candidate;
}
/**
 * When no email provider delivered the code, the code may only be handed back
 * to the caller in local development. In production that would let anyone sign
 * in as any email, so the request fails instead.
 */
function otpDeliveryResult(result: { devMode: boolean }, code: string): { devMode: boolean; code?: string } {
  const exposeCode = result.devMode && devAuthAllowed();
  if (result.devMode && !exposeCode) {
    throw new HttpError(503, "We couldn't send the verification email right now. Please try again in a few minutes.");
  }
  return { devMode: exposeCode, code: exposeCode ? code : undefined };
}

export async function hashPassword(value: string): Promise<string> { const salt=randomBytes(16).toString('hex'); const key=await scrypt(value,salt,64) as Buffer; return `scrypt:${salt}:${key.toString('hex')}`; }
async function checkPassword(value: string, stored: string): Promise<boolean> { const [,salt,hex]=stored.split(':'); if (!salt || !hex) return false; const key=await scrypt(value,salt,64) as Buffer; const expected=Buffer.from(hex,'hex'); return expected.length===key.length && timingSafeEqual(expected,key); }
export function sessionCookie(token: string, secure = false, remember = true): string { return `cinepulse_session=${token}; Path=/;${remember ? ` Max-Age=${SESSION_DAYS*86400};` : ''} HttpOnly; SameSite=Lax${secure?'; Secure':''}`; }
export function clearSessionCookie(secure = false): string { return `cinepulse_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure?'; Secure':''}`; }
export function oauthStateCookie(state: string, secure = false): string { return `cinepulse_oauth_state=${state}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure?'; Secure':''}`; }
export function clearOAuthStateCookie(secure = false): string { return `cinepulse_oauth_state=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure?'; Secure':''}`; }
export function tokenFromCookie(cookie: string | null): string | null { const match=cookie?.match(/(?:^|;\s*)cinepulse_session=([^;]+)/); if (!match) return null; try { return decodeURIComponent(match[1]); } catch { return null; } }
export function tokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return tokenFromCookie(request.headers.get('cookie'));
}
export async function currentUser(request: Request): Promise<User | null> {
  if (isSupabaseConfigured()) {
    const supabase = createSupabaseClientFromRequest(request);
    if (supabase) {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (user && !error) {
          const suspended = await db().get<{ suspended_at: string | null }>('SELECT suspended_at FROM users WHERE id = ?', user.id).catch(() => null);
          if (suspended?.suspended_at) return null;
          const meta = user.user_metadata || {};
          const isGoogle = user.app_metadata?.provider === 'google' || user.identities?.some(i => i.provider === 'google');
          return {
            id: user.id,
            name: (meta.name || meta.full_name || user.email?.split('@')[0] || 'Film Lover').slice(0, 80),
            email: (user.email || '').toLowerCase().trim(),
            createdAt: user.created_at,
            isGoogle: Boolean(isGoogle),
          };
        }
      } catch {}
    }
  }
  const token = tokenFromRequest(request);
  if (!token) return null;

  try {
    const row = (await db().get('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?', hashToken(token))) as any;
    if (row) {
      // Demo-crowd members can never be signed in, even if a session row somehow exists.
      if (row.expires_at <= now() || Number(row.is_demo) === 1) {
        (await db().run('DELETE FROM sessions WHERE token_hash=?', hashToken(token)));
        return null;
      }
      // A suspended member is signed out everywhere until an admin lifts the suspension.
      if (row.suspended_at) return null;
      return userRow(row);
    }
  } catch {}

  // Only a stored, unexpired session row signs a request in. (Older versions also accepted
  // self-signed `cps_` tokens and re-created missing users and sessions from them, which let
  // deleted accounts and logged-out sessions come back and, with the default signing key,
  // let anyone forge a session. Such tokens still work only while their session row exists.)
  return null;
}
export async function requireUser(request: Request): Promise<User> { const user=await currentUser(request); if (!user) throw unauthorized(); return user; }
function originOf(value: string | null): string | null {
  if (!value) return null;
  try { const url=new URL(value); if (url.protocol!=='http:' && url.protocol!=='https:') return null; return url.origin; } catch { return null; }
}
function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}
function normalizePort(port: string, protocol: string): string {
  if (port) return port;
  return protocol === 'https:' ? '443' : '80';
}
function originsMatch(originStr: string, targetStr: string): boolean {
  if (originStr === targetStr) return true;
  try {
    const o = new URL(originStr);
    const t = new URL(targetStr);
    if (o.protocol !== t.protocol) return false;
    if (o.host === t.host) return true;
    if (isLoopback(o.hostname) && isLoopback(t.hostname)) {
      return normalizePort(o.port, o.protocol) === normalizePort(t.port, t.protocol);
    }
  } catch {}
  return false;
}
export function effectiveOrigin(request: Request): string {
  const configured = process.env.APP_ORIGIN;
  if (configured) {
    const o = originOf(configured);
    if (o) return o;
  }
  const host = request.headers.get('host');
  if (host) {
    const proto = request.headers.get('x-forwarded-proto') || (request.url.startsWith('https:') ? 'https' : 'http');
    return `${proto}://${host}`;
  }
  return originOf(request.url) || 'http://127.0.0.1:3000';
}
/**
 * Origin used for the Google OAuth round trip and the redirect back into the app. It is
 * APP_ORIGIN, except in local development where APP_ORIGIN and the address in the browser are
 * both loopback hosts on the same port (127.0.0.1 vs localhost): then the browser's own host is
 * kept, so the OAuth state cookie and the new session cookie stay on the host the user is on.
 */
export function oauthOrigin(request: Request): string {
  const configured = originOf(process.env.APP_ORIGIN ?? null);
  const host = request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || (request.url.startsWith('https:') ? 'https' : 'http');
  const fromHost = host ? originOf(`${proto}://${host}`) : null;
  if (configured && fromHost) {
    const c = new URL(configured);
    const h = new URL(fromHost);
    if (isLoopback(c.hostname) && isLoopback(h.hostname) && normalizePort(c.port, c.protocol) === normalizePort(h.port, h.protocol)) {
      return fromHost;
    }
    return configured;
  }
  return configured || fromHost || originOf(request.url) || 'http://127.0.0.1:3000';
}
function trustedOrigin(request: Request): string | null {
  const configured=process.env.APP_ORIGIN;
  return configured ? originOf(configured) : originOf(request.url);
}
export function enforceOrigin(request: Request): void {
  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');
  const origin = originOf(originHeader) || originOf(refererHeader);
  const expected = trustedOrigin(request);
  const hostHeader = request.headers.get('host');

  if (!origin) throw forbidden('Cross-origin request blocked');

  if (expected && originsMatch(origin, expected)) return;

  if (hostHeader) {
    const proto = request.url.startsWith('https:') ? 'https:' : 'http:';
    const hostOrigin = originOf(`${proto}//${hostHeader}`);
    if (hostOrigin && originsMatch(origin, hostOrigin)) return;
  }

  throw forbidden('Cross-origin request blocked');
}
function rateLimit(key: string): void { const t=Date.now(); if (attempts.size > 10000) for (const [k,v] of attempts) if (v.until <= t) attempts.delete(k); const current=attempts.get(key); if (current && current.until > t && current.count >= 10) throw tooMany('Too many authentication attempts'); if (!current || current.until <= t) attempts.set(key,{count:1,until:t+15*60_000}); else current.count++; }
function isDuplicateEmailError(error: unknown): boolean {
  const key = uniqueViolation(error);
  return Boolean(key && /email|username/i.test(key));
}
export async function register(input: any): Promise<{user:User;token:string}> {
  const n=name(input?.name), e=email(input?.email), p=password(input?.password); rateLimit(`register:${e}`);
  
  if (isSupabaseConfigured()) {
    const admin = supabaseAdmin();
    if (admin) {
      const { data, error } = await admin.auth.admin.createUser({
        email: e,
        password: p,
        user_metadata: { name: n, full_name: n },
        email_confirm: true,
      });
      if (error) {
        if (error.message?.toLowerCase().includes('already') || (error as any).code === 'email_exists') {
          throw conflict('An account with this email already exists');
        }
        throw bad(error.message);
      }
      if (!data.user) throw bad('Failed to create account');
      const user: User = {
        id: data.user.id,
        name: n,
        email: e,
        createdAt: data.user.created_at,
        isGoogle: false,
      };
      await syncSupabaseUserToLocal(user);
      runAfterResponse('welcome email', () => sendWelcomeEmail({ to: user.email, name: user.name }));
      return { user, token: await createSession(user.id) };
    }
  }

  const d=db();
  if ((await d.get('SELECT 1 FROM users WHERE LOWER(email)=LOWER(?)', e))) throw conflict('An account with this email already exists');
  const user={id:randomUUID(),name:n,email:e,createdAt:now()}, hash=await hashPassword(p);
  // Two sign-ups can race between the check above and the insert. On a unique-key
  // collision: same email → a clean 409; only the generated username clashed → retry.
  for (let attempt = 0; ; attempt++) {
    const cleanUsername = (await generateUniqueUsername(d, n, e, user.id));
    try {
      (await d.run('INSERT INTO users(id,name,email,password_hash,created_at,username,display_name,profile_visibility) VALUES(?,?,?,?,?,?,?,?)', user.id,user.name,user.email,hash,user.createdAt,cleanUsername,user.name,'public'));
      break;
    } catch (error) {
      if (!isDuplicateEmailError(error)) throw error;
      if ((await d.get('SELECT 1 FROM users WHERE LOWER(email)=LOWER(?)', e)) || attempt >= 3) {
        throw conflict('An account with this email already exists');
      }
    }
  }
  runAfterResponse('welcome email', () => sendWelcomeEmail({ to: user.email, name: user.name }));
  auditAccount('account_created', user, { method: 'password' });
  return {user,token:await createSession(user.id)};
}

export async function requestEmailOtp(input: any): Promise<{ email: string; name: string; devMode: boolean; isRegister: boolean; code?: string; notice?: string }> {
  const e = email(input?.email);
  const isRegister = Boolean(input?.register);
  let n = typeof input?.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : '';
  const p = typeof input?.password === 'string' && input.password.length >= 8 ? input.password : '';
  rateLimit(`otp_req:${e}`);

  const d = db();
  const existingLocal = (await d.get('SELECT * FROM users WHERE email=?', e)) as any;

  if (isRegister && existingLocal) {
    throw conflict('An account with this email already exists. Please sign in.');
  }

  if (existingLocal && !n) {
    n = existingLocal.name;
  }
  if (!n) {
    n = e.split('@')[0];
  }

  const code = generateOtp();
  const codeHash = createHash('sha256').update(code).digest('hex');
  const pwdHash = p ? await hashPassword(p) : (existingLocal?.password_hash || await hashPassword(randomBytes(16).toString('hex')));
  const expiresAt = Date.now() + 10 * 60 * 1000;

  (await d.run(`
    INSERT INTO email_verifications(email, code_hash, name, password_hash, expires_at, attempts, created_at)
    VALUES(?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(email) DO UPDATE SET
      code_hash=excluded.code_hash,
      name=excluded.name,
      password_hash=excluded.password_hash,
      expires_at=excluded.expires_at,
      attempts=0,
      created_at=excluded.created_at
  `, e, codeHash, n, pwdHash, expiresAt, now()));

  const result = await sendOtpEmail({ to: e, name: n, code, purpose: isRegister ? 'register' : 'login' });
  return {
    email: e,
    name: n,
    isRegister,
    ...otpDeliveryResult(result, code),
    notice: result.notice,
  };
}

export async function verifyEmailOtp(input: any): Promise<{ user: User; token: string }> {
  const e = email(input?.email);
  const codeInput = typeof input?.code === 'string' ? input.code.trim().replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(codeInput)) {
    throw bad('Please enter a valid 6-digit verification code');
  }
  rateLimit(`otp_verify:${e}`);

  const d = db();
  const row = (await d.get('SELECT * FROM email_verifications WHERE email=?', e)) as any;
  if (!row) {
    throw bad('No pending verification found for this email, or code expired. Please request a new code.');
  }

  if (Number(row.expires_at) <= Date.now()) {
    (await d.run('DELETE FROM email_verifications WHERE email=?', e));
    throw bad('Verification code has expired. Please request a new code.');
  }

  if (Number(row.attempts) >= 5) {
    (await d.run('DELETE FROM email_verifications WHERE email=?', e));
    throw bad('Too many failed attempts. Please request a new verification code.');
  }

  const codeHash = createHash('sha256').update(codeInput).digest('hex');
  if (codeHash !== row.code_hash) {
    (await d.run('UPDATE email_verifications SET attempts = attempts + 1 WHERE email=?', e));
    const remaining = 5 - (Number(row.attempts) + 1);
    throw bad(`Invalid verification code. ${remaining > 0 ? `${remaining} attempts remaining.` : 'Code revoked. Please request a new code.'}`);
  }

  // Check if existing user is logging in
  const existingLocal = (await d.get('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', e)) as any;
  if (existingLocal) {
    (await d.run('DELETE FROM email_verifications WHERE email=?', e));
    try {
      await sendLoginNotificationEmail({ to: existingLocal.email, name: existingLocal.name, time: loginTimestamp() });
    } catch (e) {
      console.error(e);
    }
    return { user: userRow(existingLocal), token: await createSession(existingLocal.id) };
  }

  // If new user and Supabase configured (gracefully fall back to local SQLite if Supabase unreachable)
  if (isSupabaseConfigured()) {
    const admin = supabaseAdmin();
    if (admin) {
      try {
        const { data, error } = await admin.auth.admin.createUser({
          email: e,
          email_confirm: true,
          user_metadata: { name: row.name, full_name: row.name },
        });
        const alreadyRegistered = Boolean(error && error.message?.toLowerCase().includes('already'));
        if (error && !alreadyRegistered) {
          console.warn('[SUPABASE AUTH WARNING]', error.message);
        } else if (data?.user) {
          const userId = data.user.id;
          const user: User = {
            id: userId,
            name: row.name,
            email: e,
            createdAt: data.user.created_at || now(),
            isGoogle: false,
          };
          await syncSupabaseUserToLocal(user);
          (await d.run('DELETE FROM email_verifications WHERE email=?', e));
          
          if (alreadyRegistered) {
            try {
              await sendLoginNotificationEmail({ to: user.email, name: user.name, time: loginTimestamp() });
            } catch (e) {
              console.error(e);
            }
          } else {
            try {
              await sendWelcomeEmail({ to: user.email, name: user.name });
            } catch (e) {
              console.error(e);
            }
            try {
              await sendLoginNotificationEmail({ to: user.email, name: user.name, time: loginTimestamp() });
            } catch (e) {
              console.error(e);
            }
          }
          return { user, token: await createSession(user.id) };
        }
      } catch (sbErr) {
        console.warn('[SUPABASE AUTH NETWORK FALLBACK]:', (sbErr as Error).message);
      }
    }
  }

  const user: User = { id: randomUUID(), name: row.name, email: e, createdAt: now() };
  const cleanUsername = (await generateUniqueUsername(d, row.name, e, user.id));
  try {
    (await d.run('INSERT INTO users(id, name, email, password_hash, created_at, username, display_name, profile_visibility) VALUES(?, ?, ?, ?, ?, ?, ?, ?)', user.id, user.name, user.email, row.password_hash, user.createdAt, cleanUsername, user.name, 'public'));
    auditAccount('account_created', user, { method: 'email code' });
    try {
      await sendWelcomeEmail({ to: user.email, name: user.name });
    } catch (e) {
      console.error(e);
    }
    try {
      await sendLoginNotificationEmail({ to: user.email, name: user.name, time: loginTimestamp() });
    } catch (e) {
      console.error(e);
    }
  } catch (error) {
    if (isDuplicateEmailError(error)) throw conflict('An account with this email already exists');
    throw error;
  }

  (await d.run('DELETE FROM email_verifications WHERE email=?', e));
  return { user, token: await createSession(user.id) };
}

export async function resendEmailOtp(input: any): Promise<{ ok: boolean; devMode: boolean; code?: string; notice?: string }> {
  const e = email(input?.email);
  rateLimit(`otp_resend:${e}`);

  const d = db();
  const row = (await d.get('SELECT * FROM email_verifications WHERE email=?', e)) as any;
  if (!row) {
    throw bad('No pending verification found for this email. Please submit the sign-up form.');
  }

  const code = generateOtp();
  const codeHash = createHash('sha256').update(code).digest('hex');
  const expiresAt = Date.now() + 10 * 60 * 1000;

  (await d.run('UPDATE email_verifications SET code_hash=?, expires_at=?, attempts=0 WHERE email=?', codeHash, expiresAt, e));

  const result = await sendOtpEmail({ to: e, name: row.name, code, purpose: 'login' });
  return { ok: true, ...otpDeliveryResult(result, code), notice: result.notice };
}

/** Notes an account event in the admin audit log after the response, so it never slows or blocks it. */
function auditAccount(action: string, actor: { id: string; email?: string | null }, detail: Record<string, unknown> = {}) {
  runAfterResponse(`audit ${action}`, async () => (await import('./adminInsights')).recordAudit('account', action, actor, null, detail));
}
export async function login(input: any, _request: Request): Promise<{user:User;token:string}> {
  const rawId = String(input?.email || input?.username || '').trim();
  if (!rawId) throw bad('Email or username is required');
  const p = password(input?.password);
  rateLimit(`login:${rawId.toLowerCase()}`);
  
  if (isSupabaseConfigured()) {
    const admin = supabaseAdmin();
    if (admin) {
      const { data, error } = await admin.auth.signInWithPassword({ email: rawId, password: p });
      if (!error && data.user) {
        const meta = data.user.user_metadata || {};
        const user: User = {
          id: data.user.id,
          name: meta.name || meta.full_name || rawId.split('@')[0],
          email: rawId,
          createdAt: data.user.created_at,
          isGoogle: data.user.app_metadata?.provider === 'google',
        };
        await syncSupabaseUserToLocal(user);
        try {
          await sendLoginNotificationEmail({ to: user.email, name: user.name, time: loginTimestamp() });
        } catch (e) {
          console.error(e);
        }
        return { user, token: await createSession(user.id) };
      }
    }
  }

  const row = (await db().get('SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)', rawId, rawId)) as any;
  if (!row || Number(row.is_demo) === 1 || !(await checkPassword(p, row.password_hash))) {
    // Only for accounts that exist: whatever else was typed into the box is never stored.
    if (row && Number(row.is_demo) !== 1) auditAccount('sign_in_failed', { id: row.id, email: row.email });
    throw unauthorized();
  }
  try {
    await sendLoginNotificationEmail({ to: row.email, name: row.name, time: loginTimestamp() });
  } catch (e) {
    console.error(e);
  }
  return {user:userRow(row), token:await createSession(row.id)};
}
export async function syncSupabaseUserToLocal(user: User): Promise<void> {
  const d = db();
  const existing = (await d.get('SELECT id FROM users WHERE id=?', user.id));
  if (!existing) {
    const cleanUsername = (await generateUniqueUsername(d, user.name, user.email || '', user.id));
    (await d.run('INSERT INTO users(id,name,email,password_hash,created_at,username,display_name,profile_visibility) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email', user.id, user.name, user.email, 'oauth:supabase:' + user.id, user.createdAt, cleanUsername, user.name || cleanUsername, 'public'));
    auditAccount('account_created', user, { method: user.isGoogle ? 'google' : 'email' });
  }
}
export async function createSession(userId: string): Promise<string> {
  // Every sign-in path (password, email code, Google) ends here: demo-crowd members have no
  // password or deliverable email, and this makes sure no route can ever sign one in.
  const target = await db().get<{ is_demo: number | null }>('SELECT is_demo FROM users WHERE id = ?', userId);
  if (Number(target?.is_demo) === 1) throw forbidden('Demo members cannot sign in');
  const status = await db().get<{ suspended_at: string | null }>('SELECT suspended_at FROM users WHERE id = ?', userId);
  if (status?.suspended_at) throw forbidden('This account is suspended. Contact the CinePulse team if you think this is a mistake.');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  // Opaque random token; only its SHA-256 hash is stored.
  const token = randomBytes(32).toString('base64url');
  (await db().run('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)', hashToken(token), userId, expires, now()));
  // Audit trail for the admin dashboard. Awaited: on serverless, work left running after the
  // response can be frozen and never happen. recordAudit swallows its own errors, so a failed
  // write still never blocks the sign-in.
  try {
    const u = await db().get<{ email: string | null }>('SELECT email FROM users WHERE id = ?', userId);
    await (await import('./adminInsights')).recordAudit('account', 'sign_in', { id: userId, email: u?.email ?? null });
  } catch { /* never blocks the sign-in */ }
  return token;
}
/** Turns a freshly created session into a short one (the user unticked "remember this device"). */
export async function shortenSession(token: string): Promise<void> {
  const expires = new Date(Date.now() + SHORT_SESSION_MS).toISOString();
  (await db().run('UPDATE sessions SET expires_at=? WHERE token_hash=?', expires, hashToken(token)));
}
/**
 * Slides a remembered session forward to a full SESSION_DAYS window (at most once a day).
 * Returns the token when the cookie should be re-issued, otherwise null. Short sessions
 * (lifetime under two days) are never extended.
 */
export async function renewRememberedSession(request: Request): Promise<string | null> {
  const token = tokenFromRequest(request);
  if (!token) return null;
  try {
    const row = (await db().get('SELECT created_at, expires_at FROM sessions WHERE token_hash=?', hashToken(token))) as
      | { created_at: string; expires_at: string }
      | undefined;
    if (!row) return null;
    const created = Date.parse(row.created_at);
    const expires = Date.parse(row.expires_at);
    if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= Date.now()) return null;
    if (expires - created < 2 * 86400_000) return null;
    const full = Date.now() + SESSION_DAYS * 86400_000;
    if (full - expires < RENEW_STEP_MS) return null;
    (await db().run('UPDATE sessions SET expires_at=? WHERE token_hash=?', new Date(full).toISOString(), hashToken(token)));
    return token;
  } catch {
    return null;
  }
}
export async function rotateSession(request: Request, userId: string): Promise<string> { const token=tokenFromRequest(request); if (token) (await db().run('DELETE FROM sessions WHERE token_hash=?', hashToken(token))); return createSession(userId); }
export async function logout(request: Request): Promise<void> { const token=tokenFromRequest(request); if (token) (await db().run('DELETE FROM sessions WHERE token_hash=?', hashToken(token))); }
export function secureCookie(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto');
  if (proto === 'https') return true;
  return trustedOrigin(request)?.startsWith('https://') === true || request.url.startsWith('https://');
}
export async function requestDeleteOtp(user: User): Promise<void> {
  rateLimit(`delete_req:${user.email}`);
  const code = generateOtp();
  const codeHash = createHash('sha256').update(code).digest('hex');
  (await cacheSet(`delete_otp:${user.email}`, { codeHash, attempts: 0 }, 10 * 60 * 1000));
  const result = await sendOtpEmail({ to: user.email, name: user.name, code, purpose: 'delete' });
  otpDeliveryResult(result, code);
}
export async function deleteAccountWithOtp(user: User, otp: unknown): Promise<void> {
  rateLimit(`delete_verify:${user.email}`);
  const codeInput = typeof otp === 'string' ? otp.trim().replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(codeInput)) throw bad('Please enter a valid 6-digit verification code');

  const cacheKey = `delete_otp:${user.email}`;
  const cached = (await cacheGet<{ codeHash: string; attempts: number }>(cacheKey));
  if (!cached) throw bad('No pending deletion code found, or code expired. Please request a new code.');

  if (cached.attempts >= 5) {
    (await cacheSet(cacheKey, null, 0));
    throw bad('Too many failed attempts. Please request a new code.');
  }

  const codeHash = createHash('sha256').update(codeInput).digest('hex');
  if (codeHash !== cached.codeHash) {
    cached.attempts += 1;
    (await cacheSet(cacheKey, cached, 10 * 60 * 1000));
    const remaining = 5 - cached.attempts;
    throw bad(`Invalid code. ${remaining > 0 ? `${remaining} attempts remaining.` : 'Code revoked.'}`);
  }

  (await cacheSet(cacheKey, null, 0));

  if (isSupabaseConfigured()) {
    const admin = supabaseAdmin();
    if (admin) {
      try { await admin.auth.admin.deleteUser(user.id); } catch {}
    }
  }
  (await transaction(async () => {
    try {
      (await db().run('DELETE FROM interest_feedback_events WHERE user_id=?', user.id));
      (await db().run('DELETE FROM interest_feedback WHERE user_id=?', user.id));
      (await db().run('DELETE FROM user_affinity WHERE user_id=?', user.id));
    } catch {}
    (await db().run('DELETE FROM users WHERE id=?', user.id));
  }));
  // No email here: the person asked to be gone, so only the username they went by is noted.
  auditAccount('account_deleted', { id: user.id }, user.username ? { username: user.username } : {});
}
export async function exportAccount(user: User): Promise<any> {
  const d=db(); const library=(await d.all('SELECT title_json,status,rating,updated_at FROM library WHERE user_id=? ORDER BY updated_at DESC', user.id)) as any[];
  const forecasts=(await d.all('SELECT title_id,choice,confidence,reason,created_at,updated_at FROM forecasts WHERE user_id=? ORDER BY updated_at DESC', user.id)) as any[];
  const reviews=(await d.all('SELECT id,title_id,title_name,body,rating,spoiler,kind,created_at FROM reviews WHERE user_id=? ORDER BY created_at DESC', user.id)) as any[];
  const forecastHistory=(await d.all('SELECT title_id,choice,confidence,reason,created_at,first_submission,release_date FROM forecast_events WHERE user_id=? ORDER BY created_at DESC', user.id));
  let interestFeedback: any[] = [];
  let userAffinities: any[] = [];
  let releaseReminders: any[] = [];
  let notificationPrefs: any = null;
  let streamingServices: string[] = [];
  const verificationRequests = (await d.all('SELECT category, statement, link, status, created_at, decided_at, note FROM verification_requests WHERE user_id=? ORDER BY created_at DESC', user.id)) as any[];
  try {
    releaseReminders = (await d.all('SELECT title_id, title_json, release_date, source, created_at, notified_at FROM release_reminders WHERE user_id=? ORDER BY release_date ASC', user.id)) as any[];
    notificationPrefs = (await d.get('SELECT watchlist_reminders, email_reminders, updated_at FROM notification_prefs WHERE user_id=?', user.id)) ?? null;
    const svc = (await d.get('SELECT services FROM user_services WHERE user_id=?', user.id)) as any;
    streamingServices = svc?.services ? JSON.parse(svc.services) : [];
  } catch {}
  try {
    interestFeedback = (await d.all('SELECT title_id, signal, reason, surface, created_at, updated_at FROM interest_feedback WHERE user_id=? ORDER BY updated_at DESC', user.id)) as any[];
    userAffinities = (await d.all('SELECT feature_type, feature_value, weight, updated_at FROM user_affinity WHERE user_id=? ORDER BY weight DESC', user.id)) as any[];
  } catch {}
  return {
    user,
    library: library.map(x => ({ title: JSON.parse(x.title_json), status: x.status, rating: x.rating, updatedAt: x.updated_at })),
    forecasts,
    forecastHistory,
    reviews: reviews.map(x => ({ ...x, spoiler: Boolean(x.spoiler) })),
    interestFeedback,
    userAffinities,
    releaseReminders: releaseReminders.map((x) => ({ titleId: x.title_id, title: (() => { try { return JSON.parse(x.title_json); } catch { return null; } })(), releaseDate: x.release_date, source: x.source, createdAt: x.created_at, notifiedAt: x.notified_at })),
    streamingServices,
    verificationRequests: verificationRequests.map((x) => ({ category: x.category, statement: x.statement, link: x.link, status: x.status, createdAt: x.created_at, decidedAt: x.decided_at, note: x.note })),
    notificationPrefs: notificationPrefs ? { watchlistReminders: Number(notificationPrefs.watchlist_reminders) === 1, emailReminders: Number(notificationPrefs.email_reminders) === 1, updatedAt: notificationPrefs.updated_at } : null,
  };
}

// ─── Google OAuth Integration ───────────────────────────────────────────────
export interface GoogleUserInfo {
  sub: string;
  name: string;
  email: string;
  picture?: string;
}

export function isGoogleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function getGoogleOAuthUrl(request: Request, state: string, loginHint?: string | null): string {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw bad('Google OAuth is not configured');
  const redirectUri = `${oauthOrigin(request)}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
    access_type: 'online',
    include_granted_scopes: 'true'
  });
  if (loginHint && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginHint)) params.set('login_hint', loginHint.slice(0, 254));
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleCode(request: Request, code: string): Promise<GoogleUserInfo> {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw bad('Google OAuth credentials not configured');

  const redirectUri = `${oauthOrigin(request)}/api/auth/google/callback`;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    signal: AbortSignal.timeout(8000),
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    }).toString()
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    let code = '';
    try { code = String(JSON.parse(errText)?.error || ''); } catch { /* not JSON */ }
    console.error('Google token exchange error:', tokenRes.status, code || errText.slice(0, 200));
    const err = bad(code === 'invalid_grant'
      ? 'That Google sign-in link was already used or expired. Please try again.'
      : code === 'redirect_uri_mismatch'
        ? 'Google sign-in is misconfigured for this address (redirect URI). Please contact support.'
        : `Google sign-in failed (${tokenRes.status}). Please try again.`) as Error & { googleError?: string };
    err.googleError = code;
    throw err;
  }

  const tokenData = await tokenRes.json();
  const accessToken = tokenData.access_token;
  if (!accessToken) throw bad('Google did not return an access token');

  const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!userRes.ok) throw bad('Failed to retrieve user profile from Google');

  const profile = await userRes.json();
  if (!profile.email) throw bad('Google profile did not provide an email');
  // Linking by email is only safe when Google has verified the address.
  if (profile.email_verified === false) throw bad('Your Google account email is not verified yet');

  return {
    sub: profile.sub,
    name: profile.name || profile.email.split('@')[0],
    email: profile.email.toLowerCase().trim(),
    picture: profile.picture
  };
}

export async function loginOrRegisterGoogleUser(profile: GoogleUserInfo): Promise<{ user: User; token: string; isNew: boolean }> {
  const d = db();
  const e = email(profile.email);
  let row = (await d.get('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', e)) as any;
  const isNew = !row;
  const picture = typeof profile.picture === 'string' && profile.picture.startsWith('https://') ? profile.picture.slice(0, 500) : null;
  if (!row) {
    const u: User = {
      id: randomUUID(),
      name: (profile.name || e.split('@')[0]).slice(0, 80),
      email: e,
      createdAt: now(),
      isGoogle: true
    };
    const cleanUsername = (await generateUniqueUsername(d, u.name, e, u.id));
    (await d.run('INSERT INTO users(id, name, email, password_hash, created_at, username, display_name, profile_visibility) VALUES(?,?,?,?,?,?,?,?)', u.id, u.name, u.email, `oauth:google:${profile.sub}`, u.createdAt, cleanUsername, u.name, 'public'));
    auditAccount('account_created', u, { method: 'google' });
    row = { id: u.id, name: u.name, email: u.email, created_at: u.createdAt, password_hash: `oauth:google:${profile.sub}` };
    if (picture) {
      try { (await d.run('UPDATE users SET avatar_url=? WHERE id=? AND avatar_url IS NULL', picture, u.id)); row.avatar_url = picture; } catch {}
    }
    try {
      await sendWelcomeEmail({ to: u.email, name: u.name });
    } catch (e) {
      console.error(e);
    }
    try {
      await sendLoginNotificationEmail({ to: u.email, name: u.name, time: loginTimestamp() });
    } catch (e) {
      console.error(e);
    }
  } else {
    if (picture && !row.avatar_url) {
      try { (await d.run('UPDATE users SET avatar_url=? WHERE id=?', picture, row.id)); row.avatar_url = picture; } catch {}
    }
    try {
      await sendLoginNotificationEmail({ to: row.email, name: row.name, time: loginTimestamp() });
    } catch (e) {
      console.error(e);
    }
  }
  const token = await createSession(row.id);
  return { user: userRow(row), token, isNew };
}

export async function demoGoogleLogin(customEmail?: string, customName?: string): Promise<{ user: User; token: string }> {
  if (!devAuthAllowed()) throw new HttpError(404, 'Not found');
  const e = customEmail && customEmail.includes('@') ? customEmail.trim().toLowerCase() : 'demo@cinepulse.local';
  const n = customName?.trim() || 'Demo Cinephile';
  return loginOrRegisterGoogleUser({
    sub: 'demo-google-' + hashToken(e).slice(0, 16),
    name: n,
    email: e
  });
}

export async function requestGoogleOtp(input: any): Promise<{ email: string; name: string; devMode: boolean; code?: string; notice?: string }> {
  const e = email(input?.email);
  let n = typeof input?.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : '';
  if (!n) {
    n = e.split('@')[0];
  }

  rateLimit(`google_otp_req:${e}`);

  const code = generateOtp();
  const codeHash = createHash('sha256').update(code).digest('hex');
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const d = db();

  (await d.run(`
    INSERT INTO email_verifications(email, code_hash, name, password_hash, expires_at, attempts, created_at)
    VALUES(?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(email) DO UPDATE SET
      code_hash=excluded.code_hash,
      name=excluded.name,
      password_hash=excluded.password_hash,
      expires_at=excluded.expires_at,
      attempts=0,
      created_at=excluded.created_at
  `, e, codeHash, n, `oauth:google:pending`, expiresAt, now()));

  const result = await sendOtpEmail({
    to: e,
    name: n,
    code,
    purpose: 'login'
  });

  return {
    email: e,
    name: n,
    ...otpDeliveryResult(result, code),
    notice: result.notice,
  };
}

export async function verifyGoogleOtp(input: any): Promise<{ user: User; token: string }> {
  const e = email(input?.email);
  const codeInput = typeof input?.code === 'string' ? input.code.trim().replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(codeInput)) {
    throw bad('Please enter a complete 6-digit Google verification code');
  }
  rateLimit(`google_otp_verify:${e}`);

  const d = db();
  const row = (await d.get('SELECT * FROM email_verifications WHERE email=?', e)) as any;
  if (!row) {
    throw bad('No pending verification found for this Google account, or code expired. Please request a new code.');
  }

  if (Number(row.expires_at) <= Date.now()) {
    (await d.run('DELETE FROM email_verifications WHERE email=?', e));
    throw bad('Google verification code has expired. Please request a new code.');
  }

  if (Number(row.attempts) >= 5) {
    (await d.run('DELETE FROM email_verifications WHERE email=?', e));
    throw bad('Too many failed verification attempts. Please request a new code.');
  }

  const codeHash = createHash('sha256').update(codeInput).digest('hex');
  if (codeHash !== row.code_hash) {
    (await d.run('UPDATE email_verifications SET attempts = attempts + 1 WHERE email=?', e));
    const remaining = 5 - (Number(row.attempts) + 1);
    throw bad(`Invalid verification code. ${remaining > 0 ? `${remaining} attempts remaining.` : 'Code revoked. Please request a new code.'}`);
  }

  (await d.run('DELETE FROM email_verifications WHERE email=?', e));

  return loginOrRegisterGoogleUser({
    sub: 'google-' + hashToken(e).slice(0, 16),
    name: row.name || e.split('@')[0],
    email: e
  });
}

