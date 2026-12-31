/**
 * Verified members (the blue tick).
 *
 * A member asks for it from their profile with a short reason and, ideally, a link that proves who
 * they are; an admin approves or declines, or grants / removes the tick directly. Every decision is
 * audited and the member is told. The tick vouches for a name, so changing the display name or
 * username takes it away and files a re-check. AI personas and demo members can never hold it.
 */
import { randomUUID } from 'node:crypto';
import { db, now, realUsersOnly, transaction } from './db';
import { bad, conflict, forbidden, notFound, tooMany } from './errors';
import { isAdminUser } from './auth/guards';
import { recordAudit } from './adminInsights';

type Admin = { id: string; email?: string | null };
export type VerificationStatus = 'pending' | 'approved' | 'declined' | 'withdrawn';
export const VERIFICATION_CATEGORIES = {
  creator: 'Creator',
  critic: 'Critic or journalist',
  industry: 'Works in film or TV',
  public_figure: 'Public figure',
  organisation: 'Organisation',
} as const;
export type VerificationCategory = keyof typeof VERIFICATION_CATEGORIES;

/** After a "no", a member can ask again once this many days have passed. */
export const REAPPLY_DAYS = 30;
/** Asking, taking it back and asking again is fine, but only so often. */
const MAX_REQUESTS_30D = 5;
const DAY_MS = 86_400_000;
const num = (v: unknown) => Number(v || 0);
const isCategory = (v: unknown): v is VerificationCategory => typeof v === 'string' && Object.hasOwn(VERIFICATION_CATEGORIES, v);

interface RequestRow {
  id: string; user_id: string; category: string; statement: string; link: string | null; status: VerificationStatus;
  recheck: number; created_at: string; decided_at: string | null; decided_by: string | null; note: string | null;
}

/** An https link to a page that shows who the member is. Shown to admins only. */
function parseLink(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`); } catch { throw bad('That link doesn’t look right. Use a full address like https://example.com/you'); }
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password || url.href.length > 300) throw bad('Use an https:// link of up to 300 characters');
  return url.href;
}

const publicRequest = (r: RequestRow) => ({
  id: r.id, category: r.category, statement: r.statement, link: r.link, status: r.status, recheck: num(r.recheck) === 1,
  createdAt: r.created_at, decidedAt: r.decided_at, note: r.note,
});

const latestRequest = (userId: string) => db().get<RequestRow>('SELECT * FROM verification_requests WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', userId);

function reapplyAt(r: RequestRow | undefined, nowMs = Date.now()): string | null {
  if (r?.status !== 'declined' || !r.decided_at) return null;
  const at = Date.parse(r.decided_at) + REAPPLY_DAYS * DAY_MS;
  return at > nowMs ? new Date(at).toISOString() : null;
}

/** GET /api/verification: the signed-in member's own tick and latest request. */
export async function verificationState(userId: string) {
  const [user, request] = await Promise.all([
    db().get<{ is_verified: number; verified_at: string | null }>('SELECT is_verified, verified_at FROM users WHERE id = ?', userId),
    latestRequest(userId),
  ]);
  const verified = num(user?.is_verified) === 1;
  return {
    verified,
    verifiedAt: verified ? user?.verified_at ?? null : null,
    request: request ? publicRequest(request) : null,
    canApplyAt: reapplyAt(request),
    categories: Object.entries(VERIFICATION_CATEGORIES).map(([key, label]) => ({ key, label })),
  };
}

/** POST /api/verification { category, statement, link? } */
export async function requestVerification(userId: string, input: Record<string, unknown>) {
  if (!isCategory(input.category)) throw bad('Pick what describes you best');
  const statement = typeof input.statement === 'string' ? input.statement.trim().replace(/\s+/g, ' ') : '';
  if (statement.length < 20) throw bad('Tell us a little more: at least 20 characters');
  if (statement.length > 500) throw bad('Keep it under 500 characters');
  const link = parseLink(input.link);
  const user = await db().get<{ is_verified: number; sample: number }>('SELECT is_verified, COALESCE(is_ai, 0) + COALESCE(is_demo, 0) + COALESCE(is_seed, 0) AS sample FROM users WHERE id = ?', userId);
  if (!user) throw notFound('Account not found');
  if (num(user.sample)) throw forbidden('This account can’t be verified');
  if (num(user.is_verified)) throw conflict('You’re already verified');
  const last = await latestRequest(userId);
  if (last?.status === 'pending') throw conflict('Your request is already with the team');
  const wait = reapplyAt(last);
  if (wait) throw tooMany(`You can ask again from ${new Date(wait).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  const recent = num((await db().get<{ n: number }>('SELECT COUNT(*) AS n FROM verification_requests WHERE user_id = ? AND created_at >= ?', userId, new Date(Date.now() - 30 * DAY_MS).toISOString()))?.n);
  if (recent >= MAX_REQUESTS_30D) throw tooMany('You’ve asked a few times this month. Try again later');
  // The partial unique index (one pending request per member) settles two taps at once.
  const res = await db().run(
    `INSERT INTO verification_requests (id, user_id, category, statement, link, status, recheck, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT DO NOTHING`,
    randomUUID(), userId, input.category, statement, link, now(),
  );
  if (!res.changes) throw conflict('Your request is already with the team');
  return verificationState(userId);
}

/** DELETE /api/verification: take back a request that hasn't been decided. */
export async function withdrawVerification(userId: string) {
  await db().run("UPDATE verification_requests SET status = 'withdrawn', decided_at = ? WHERE user_id = ? AND status = 'pending'", now(), userId);
  return verificationState(userId);
}

/**
 * Called inside the profile update when a member changes the name others see. A verified member
 * loses the tick (it vouched for the old name) and goes back in the queue. Returns whether it did.
 */
export async function recheckAfterRename(userId: string, from: { displayName: string | null; username: string | null }, to: { displayName: string | null; username: string | null }): Promise<boolean> {
  const d = db();
  const cleared = await d.run('UPDATE users SET is_verified = 0, verified_at = NULL WHERE id = ? AND is_verified = 1', userId);
  if (!cleared.changes) return false;
  const last = await d.get<RequestRow>("SELECT * FROM verification_requests WHERE user_id = ? AND status = 'approved' ORDER BY created_at DESC LIMIT 1", userId);
  const line = `Renamed from ${from.displayName || '–'} (@${from.username || '–'}) to ${to.displayName || '–'} (@${to.username || '–'}).`;
  await d.run(
    `INSERT INTO verification_requests (id, user_id, category, statement, link, status, recheck, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', 1, ?) ON CONFLICT DO NOTHING`,
    randomUUID(), userId, last?.category ?? 'creator', line, last?.link ?? null, now(),
  );
  return true;
}

/** GET /api/verified: who wears the tick. Public (it is on their profile already) and cached. */
export async function verifiedMembers(): Promise<Array<{ id: string; username: string | null }>> {
  return db().all<{ id: string; username: string | null }>(
    `SELECT id, username FROM users
     WHERE is_verified = 1 AND suspended_at IS NULL AND ${realUsersOnly()}
     ORDER BY id LIMIT 5000`,
  );
}

// ─── Admin side ──────────────────────────────────────────────────────────────

/** Tells the member. No name is attached: it reads as coming from the CinePulse team. */
async function notify(userId: string, type: 'verified' | 'verification_declined', requestId: string | null) {
  await db().run("DELETE FROM notifications WHERE user_id = ? AND type IN ('verified', 'verification_declined')", userId);
  await db().run('INSERT INTO notifications (user_id, actor_id, type, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', userId, userId, type, 'user', requestId ?? userId, now());
}

async function member(id: string) {
  const u = await db().get<{ id: string; email: string | null; username: string | null; is_verified: number; sample: number }>(
    'SELECT id, email, username, COALESCE(is_verified, 0) AS is_verified, COALESCE(is_ai, 0) + COALESCE(is_demo, 0) + COALESCE(is_seed, 0) AS sample FROM users WHERE id = ?', id);
  if (!u) throw bad('Member not found');
  return u;
}

/** Give or take the tick directly. Giving it also settles any open request from that member. */
export async function setVerified(admin: Admin, id: string, verified: boolean, note?: unknown) {
  const u = await member(id);
  if (verified && num(u.sample)) throw forbidden('AI personas and demo members can’t be verified: the tick means a real person or organisation.');
  const why = typeof note === 'string' ? note.trim().slice(0, 300) || null : null;
  const stamp = now();
  const changed = await transaction(async () => {
    const d = db();
    const res = verified
      ? await d.run('UPDATE users SET is_verified = 1, verified_at = ? WHERE id = ? AND COALESCE(is_verified, 0) = 0', stamp, id)
      : await d.run('UPDATE users SET is_verified = 0, verified_at = NULL WHERE id = ? AND COALESCE(is_verified, 0) = 1', id);
    if (verified) await d.run("UPDATE verification_requests SET status = 'approved', decided_at = ?, decided_by = ?, note = ? WHERE user_id = ? AND status = 'pending'", stamp, admin.id, why, id);
    if (res.changes && verified) await notify(id, 'verified', null);
    return res.changes > 0;
  });
  if (changed) await recordAudit('admin', verified ? 'member_verified' : 'member_unverified', admin, `user:${id}`, { email: u.email, note: why || undefined });
  return { ok: true, verified, changed };
}

/** POST /api/admin/verification/:id { approve, note? } */
export async function decideVerification(admin: Admin, requestId: string, input: Record<string, unknown>) {
  if (typeof input.approve !== 'boolean') throw bad('Say whether to approve or decline');
  const r = await db().get<RequestRow>('SELECT * FROM verification_requests WHERE id = ?', requestId);
  if (!r) throw notFound('Request not found');
  if (r.status !== 'pending') throw conflict('This request has already been settled');
  if (input.approve) return setVerified(admin, r.user_id, true, input.note);
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) || null : null;
  const u = await member(r.user_id);
  const res = await db().run("UPDATE verification_requests SET status = 'declined', decided_at = ?, decided_by = ?, note = ? WHERE id = ? AND status = 'pending'", now(), admin.id, note, requestId);
  if (!res.changes) throw conflict('This request has already been settled');
  await notify(r.user_id, 'verification_declined', requestId);
  await recordAudit('admin', 'verification_declined', admin, `user:${r.user_id}`, { email: u.email, note: note || undefined });
  return { ok: true, verified: false, changed: true };
}

export async function pendingVerifications(): Promise<number> {
  return num((await db().get<{ n: number }>("SELECT COUNT(*) AS n FROM verification_requests WHERE status = 'pending'"))?.n);
}

/** GET /api/admin/verification?view=pending|verified|decided */
export async function listVerification(view: string | null) {
  const d = db();
  const who = `u.id AS uid, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.email, u.avatar_url, u.created_at AS joined,
    (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id) AS reviews,
    (SELECT COUNT(*) FROM forecasts f WHERE f.user_id = u.id) AS calls,
    (SELECT COUNT(*) FROM follows fl WHERE fl.followee_id = u.id AND fl.status = 'accepted') AS followers`;
  const person = (r: any) => ({
    id: r.uid as string, username: r.username as string | null, name: r.name as string, email: r.email as string, avatarUrl: (r.avatar_url as string) || null,
    joinedAt: r.joined as string, reviews: num(r.reviews), calls: num(r.calls), followers: num(r.followers), admin: isAdminUser({ email: r.email }),
  });
  const [counts, rows] = await Promise.all([
    d.get<{ pending: number; verified: number }>("SELECT (SELECT COUNT(*) FROM verification_requests WHERE status = 'pending') AS pending, (SELECT COUNT(*) FROM users WHERE is_verified = 1) AS verified"),
    view === 'verified'
      ? d.all(`SELECT ${who}, u.verified_at FROM users u WHERE u.is_verified = 1 ORDER BY COALESCE(u.verified_at, '') DESC, u.created_at DESC LIMIT 200`)
      : d.all(`SELECT ${who}, q.*, (SELECT COALESCE(NULLIF(a.display_name, ''), a.name) FROM users a WHERE a.id = q.decided_by) AS decider
               FROM verification_requests q JOIN users u ON u.id = q.user_id
               WHERE ${view === 'decided' ? "q.status <> 'pending' ORDER BY COALESCE(q.decided_at, q.created_at) DESC" : "q.status = 'pending' ORDER BY q.created_at ASC"} LIMIT 100`),
  ]) as [{ pending: number; verified: number } | undefined, any[]];
  return {
    view: view === 'verified' || view === 'decided' ? view : 'pending',
    counts: { pending: num(counts?.pending), verified: num(counts?.verified) },
    items: rows.map((r): { member: ReturnType<typeof person>; verifiedAt?: string | null; request?: ReturnType<typeof publicRequest> & { categoryLabel: string; decidedBy: string | null } } => ({
      member: person(r),
      ...(view === 'verified' ? { verifiedAt: (r.verified_at as string) || null } : {
        request: { ...publicRequest(r as RequestRow), categoryLabel: isCategory(r.category) ? VERIFICATION_CATEGORIES[r.category as VerificationCategory] : r.category, decidedBy: (r.decider as string) || null },
      }),
    })),
  };
}
