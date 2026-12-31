/**
 * Admin console: members (search, detail, suspend / unsuspend, sign out everywhere), content
 * moderation (any review or comment, hide / restore), the full audit log (filters, paging, CSV) and
 * the activity stream. Every action an admin takes here is written to the audit log.
 */
import { db, now, realUsersOnly } from './db';
import { bad, forbidden } from './errors';
import { isAdminUser } from './auth/guards';
import { recordAudit } from './adminInsights';

type Admin = { id: string; email?: string | null };
const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`).toLowerCase()}%`;
const num = (v: unknown) => Number(v || 0);

// ─── Members ─────────────────────────────────────────────────────────────────

export async function listMembers(opts: { q?: string | null; sort?: string | null; status?: string | null; offset?: unknown; limit?: unknown }) {
  const d = db();
  const limit = clampInt(opts.limit, 1, 100, 40);
  const offset = clampInt(opts.offset, 0, 100_000, 0);
  const q = (opts.q || '').trim().slice(0, 80);
  const where = [realUsersOnly('u')];
  const params: unknown[] = [];
  if (q) {
    where.push(`(LOWER(u.name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(u.username, '')) LIKE ? ESCAPE '\\' OR LOWER(u.email) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(u.display_name, '')) LIKE ? ESCAPE '\\')`);
    params.push(like(q), like(q), like(q), like(q));
  }
  if (opts.status === 'suspended') where.push('u.suspended_at IS NOT NULL');
  if (opts.status === 'verified') where.push('u.is_verified = 1');
  if (opts.status === 'google') where.push(`u.password_hash LIKE 'oauth:%'`);
  // The list is wrapped in a subquery so every sort can use the computed columns (Postgres can't
  // use output aliases inside ORDER BY expressions such as COALESCE).
  const order = opts.sort === 'active' ? 'COALESCE(x.last_seen, 0) DESC, x.created_at DESC'
    : opts.sort === 'reviews' ? 'x.reviews DESC, x.created_at DESC'
    : opts.sort === 'followers' ? 'x.followers DESC, x.created_at DESC'
    : 'x.created_at DESC';
  const rows = (await d.all(
    `SELECT * FROM (SELECT u.id, u.name, u.display_name, u.username, u.email, u.avatar_url, u.created_at, u.suspended_at, COALESCE(u.is_verified, 0) AS is_verified,
            u.password_hash LIKE 'oauth:%' AS oauth,
            (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id) AS reviews,
            (SELECT COUNT(*) FROM forecasts f WHERE f.user_id = u.id) AS calls,
            (SELECT COUNT(*) FROM follows fl WHERE fl.followee_id = u.id AND fl.status = 'accepted') AS followers,
            (SELECT MAX(p.last_seen) FROM presence p WHERE p.user_id = u.id) AS last_seen
     FROM users u WHERE ${where.join(' AND ')}) x
     ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, limit + 1, offset,
  )) as any[];
  const total = (await d.get<{ n: number | string }>(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`, ...params))?.n;
  return {
    total: num(total),
    hasMore: rows.length > limit,
    members: rows.slice(0, limit).map((r) => ({
      id: r.id, name: r.display_name || r.name, username: r.username, email: r.email, avatarUrl: r.avatar_url || null,
      createdAt: r.created_at, google: !!num(r.oauth), suspended: !!r.suspended_at, verified: num(r.is_verified) === 1,
      reviews: num(r.reviews), calls: num(r.calls), followers: num(r.followers), lastSeen: r.last_seen ? num(r.last_seen) : null,
      admin: isAdminUser({ email: r.email }),
    })),
  };
}

export async function memberDetail(id: string) {
  const d = db();
  const u = (await d.get(
    `SELECT id, name, display_name, username, email, avatar_url, bio, region, created_at, suspended_at, suspended_reason, COALESCE(is_verified, 0) AS is_verified, verified_at,
            profile_visibility, password_hash LIKE 'oauth:%' AS oauth, COALESCE(is_ai, 0) AS is_ai, COALESCE(is_demo, 0) AS is_demo
     FROM users WHERE id = ?`, id,
  )) as any;
  if (!u) return null;
  const [counts, reviews, calls, audit, devices, installs] = await Promise.all([
    d.get(`SELECT
      (SELECT COUNT(*) FROM reviews WHERE user_id = ?) AS reviews,
      (SELECT COUNT(*) FROM forecasts WHERE user_id = ?) AS calls,
      (SELECT COUNT(*) FROM library WHERE user_id = ?) AS library,
      (SELECT COUNT(*) FROM follows WHERE followee_id = ? AND status = 'accepted') AS followers,
      (SELECT COUNT(*) FROM follows WHERE follower_id = ? AND status = 'accepted') AS following,
      (SELECT COUNT(*) FROM sessions WHERE user_id = ? AND expires_at > ?) AS sessions`, id, id, id, id, id, id, now()),
    d.all('SELECT id, title_id, title_name, rating, kind, body, hidden_at, created_at FROM reviews WHERE user_id = ? ORDER BY created_at DESC LIMIT 12', id),
    d.all('SELECT title_id, choice, confidence, created_at FROM forecasts WHERE user_id = ? ORDER BY created_at DESC LIMIT 12', id),
    d.all('SELECT id, category, action, actor_email, target, created_at FROM audit_log WHERE actor_id = ? OR target = ? ORDER BY created_at DESC LIMIT 30', id, `user:${id}`),
    d.all('SELECT device, platform, standalone, path, view, first_seen, last_seen, pings FROM presence WHERE user_id = ? ORDER BY last_seen DESC LIMIT 10', id),
    d.all('SELECT platform, device, source, installed_at, last_open, opens FROM app_installs WHERE user_id = ? ORDER BY installed_at DESC LIMIT 10', id),
  ]) as [any, any[], any[], any[], any[], any[]];
  return {
    id: u.id, name: u.display_name || u.name, username: u.username, email: u.email, avatarUrl: u.avatar_url || null, bio: u.bio || '',
    region: u.region || null, createdAt: u.created_at, visibility: u.profile_visibility || 'public', google: !!num(u.oauth),
    isAi: !!num(u.is_ai), isDemo: !!num(u.is_demo), verified: num(u.is_verified) === 1, verifiedAt: num(u.is_verified) === 1 ? u.verified_at || null : null, admin: isAdminUser({ email: u.email }),
    suspended: u.suspended_at ? { at: u.suspended_at, reason: u.suspended_reason || null } : null,
    counts: { reviews: num(counts?.reviews), calls: num(counts?.calls), library: num(counts?.library), followers: num(counts?.followers), following: num(counts?.following), sessions: num(counts?.sessions) },
    reviews: reviews.map((r) => ({ id: r.id, titleId: r.title_id, titleName: r.title_name, rating: r.rating, kind: r.kind, body: String(r.body || '').slice(0, 280), hidden: !!r.hidden_at, createdAt: r.created_at })),
    calls: calls.map((c) => ({ titleId: c.title_id, choice: c.choice, confidence: num(c.confidence), createdAt: c.created_at })),
    audit: audit.map((a) => ({ id: a.id, category: a.category, action: a.action, actor: a.actor_email, target: a.target, at: a.created_at })),
    devices: devices.map((p) => ({ device: p.device, platform: p.platform, inApp: num(p.standalone) === 1, view: p.view, firstSeen: num(p.first_seen), lastSeen: num(p.last_seen), pings: num(p.pings) })),
    installs: installs.map((i) => ({ platform: i.platform, device: i.device, source: i.source, installedAt: num(i.installed_at), lastOpen: num(i.last_open), opens: num(i.opens) })),
  };
}

async function guardTarget(admin: Admin, id: string) {
  if (id === admin.id) throw forbidden('You can’t do this to your own account.');
  const target = await db().get<{ email: string | null; is_ai: number | null }>('SELECT email, COALESCE(is_ai, 0) AS is_ai FROM users WHERE id = ?', id);
  if (!target) throw bad('Member not found');
  if (isAdminUser({ email: target.email })) throw forbidden('Admins can’t be suspended or signed out from here.');
  return target;
}

export async function setSuspended(admin: Admin, id: string, suspend: boolean, reason?: unknown) {
  const target = await guardTarget(admin, id);
  const why = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  if (suspend) {
    await db().run('UPDATE users SET suspended_at = COALESCE(suspended_at, ?), suspended_reason = ? WHERE id = ?', now(), why || null, id);
    await db().run('DELETE FROM sessions WHERE user_id = ?', id);
  } else {
    await db().run('UPDATE users SET suspended_at = NULL, suspended_reason = NULL WHERE id = ?', id);
  }
  await recordAudit('admin', suspend ? 'member_suspended' : 'member_unsuspended', admin, `user:${id}`, { email: target.email, reason: why || undefined });
  return { ok: true, suspended: suspend };
}

export async function signOutEverywhere(admin: Admin, id: string) {
  const target = await guardTarget(admin, id);
  const res = await db().run('DELETE FROM sessions WHERE user_id = ?', id);
  await recordAudit('admin', 'member_signed_out', admin, `user:${id}`, { email: target.email, sessions: res.changes });
  return { ok: true, sessions: res.changes };
}

// ─── Content ─────────────────────────────────────────────────────────────────

export async function listContent(opts: { type?: string | null; q?: string | null; state?: string | null; offset?: unknown }) {
  const type = opts.type === 'comments' ? 'comments' : 'reviews';
  const offset = clampInt(opts.offset, 0, 100_000, 0);
  const q = (opts.q || '').trim().slice(0, 80);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) { where.push(`LOWER(c.body) LIKE ? ESCAPE '\\'`); params.push(like(q)); }
  if (opts.state === 'hidden') where.push('c.hidden_at IS NOT NULL');
  if (opts.state === 'visible') where.push('c.hidden_at IS NULL');
  const extra = type === 'reviews' ? 'c.title_id, c.title_name, c.rating, c.kind' : `c.target_type, c.target_id, c.deleted_at`;
  const rows = (await db().all(
    `SELECT c.id, c.user_id, c.body, c.hidden_at, c.created_at, ${extra},
            u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, COALESCE(u.is_ai, 0) AS is_ai,
            (SELECT COUNT(*) FROM content_reports cr WHERE cr.target_type = ? AND cr.target_id = ${type === 'reviews' ? 'c.id' : 'CAST(c.id AS TEXT)'}) AS reports
     FROM ${type} c JOIN users u ON u.id = c.user_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY c.created_at DESC LIMIT 41 OFFSET ?`,
    type === 'reviews' ? 'review' : 'comment', ...params, offset,
  )) as any[];
  return {
    type,
    hasMore: rows.length > 40,
    items: rows.slice(0, 40).map((r) => ({
      id: String(r.id), userId: r.user_id, name: r.name, username: r.username, isAi: !!num(r.is_ai),
      body: String(r.body || '').slice(0, 500), hidden: !!r.hidden_at, createdAt: r.created_at, reports: num(r.reports),
      titleId: r.title_id ?? null, titleName: r.title_name ?? null, rating: r.rating ?? null, kind: r.kind ?? (r.target_type ? `on ${r.target_type}` : null),
      deleted: !!r.deleted_at,
    })),
  };
}

export async function setHidden(admin: Admin, type: unknown, id: unknown, hidden: unknown) {
  const table = type === 'comment' || type === 'comments' ? 'comments' : type === 'review' || type === 'reviews' ? 'reviews' : null;
  if (!table || (typeof id !== 'string' && typeof id !== 'number')) throw bad('Unknown content');
  const res = hidden
    ? await db().run(`UPDATE ${table} SET hidden_at = COALESCE(hidden_at, ?) WHERE id = ?`, now(), id)
    : await db().run(`UPDATE ${table} SET hidden_at = NULL WHERE id = ?`, id);
  if (!res.changes) throw bad('Content not found');
  await recordAudit('admin', hidden ? 'content_hidden' : 'content_restored', admin, `${table === 'reviews' ? 'review' : 'comment'}:${id}`);
  return { ok: true, hidden: !!hidden };
}

// ─── Audit log + activity ────────────────────────────────────────────────────

export async function listAudit(opts: { category?: string | null; q?: string | null; before?: string | null; limit?: unknown }) {
  const limit = clampInt(opts.limit, 1, 1000, 100);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.category === 'account' || opts.category === 'admin') { where.push('category = ?'); params.push(opts.category); }
  const q = (opts.q || '').trim().slice(0, 80);
  if (q) { where.push(`(LOWER(action) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(actor_email, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(target, '')) LIKE ? ESCAPE '\\')`); params.push(like(q), like(q), like(q)); }
  if (opts.before && /^\d{4}-\d{2}-\d{2}T/.test(opts.before)) { where.push('created_at < ?'); params.push(opts.before); }
  const rows = (await db().all(
    `SELECT id, category, action, actor_id, actor_email, target, detail_json, created_at FROM audit_log
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`, ...params, limit + 1,
  )) as any[];
  const items = rows.slice(0, limit).map((r) => {
    let detail: Record<string, unknown> = {};
    try { detail = JSON.parse(r.detail_json || '{}'); } catch {}
    return { id: r.id, category: r.category, action: r.action, actorId: r.actor_id, actor: r.actor_email, target: r.target, detail, at: r.created_at };
  });
  return { items, nextBefore: rows.length > limit ? items[items.length - 1]?.at ?? null : null };
}

export function csv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    // Spreadsheet-safe: quote everything, and neutralise leading = + - @ so cells can't run formulas.
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  return [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\r\n');
}

export function auditCsv(items: Awaited<ReturnType<typeof listAudit>>['items']): string {
  return csv(['time', 'category', 'action', 'actor', 'target', 'detail'], items.map((a) => [a.at, a.category, a.action, a.actor, a.target, a.detail]));
}

export async function listActivity(opts: { type?: string | null; before?: string | null }) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.type && /^[a-z_]{2,40}$/.test(opts.type)) { where.push('e.event_type = ?'); params.push(opts.type); }
  if (opts.before && /^\d{4}-\d{2}-\d{2}/.test(opts.before)) { where.push('e.created_at < ?'); params.push(opts.before); }
  const rows = (await db().all(
    `SELECT e.id, e.event_type, e.metadata_json, e.user_id, e.created_at, u.username FROM analytics_events e LEFT JOIN users u ON u.id = e.user_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.created_at DESC LIMIT 101`, ...params,
  )) as any[];
  const items = rows.slice(0, 100).map((r) => {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(r.metadata_json || '{}'); } catch {}
    return { id: r.id, type: r.event_type, userId: r.user_id, username: r.username || null, meta, at: r.created_at };
  });
  return { items, nextBefore: rows.length > 100 ? items[items.length - 1]?.at ?? null : null };
}
