/**
 * Admin console, part two: everything about one member (library, lists, follows, sessions,
 * sign-ins, reports, feedback), deeper member actions (edit profile, verify, revoke a session,
 * export, delete), site insights, a read-only browser for the site's records, system health and
 * controls (AI switches, cache purge, a site-wide notice). Every action is written to the audit log.
 * Secrets never leave the server: integrations are reported as configured or not, never by value.
 */
import { db, now, realUsersOnly } from './db';
import { bad, forbidden } from './errors';
import { isAdminUser } from './auth/guards';
import { recordAudit } from './adminInsights';
import { titleCards } from './adminTrail';

type Admin = { id: string; email?: string | null };
const num = (v: unknown) => Number(v || 0);
const parse = <T,>(s: unknown, fallback: T): T => { try { return typeof s === 'string' ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };
const clampInt = (v: unknown, min: number, max: number, dflt: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt; };
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`).toLowerCase()}%`;

/** SQL reading a text field out of a JSON text column, for either database. */
function jsonText(column: string, key: string): string {
  if (!/^[a-z_][a-z0-9_.]*$/i.test(column) || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new Error('jsonText: unsafe identifier');
  return db().dialect === 'postgres' ? `(${column}::jsonb ->> '${key}')` : `json_extract(${column}, '$.${key}')`;
}

// ─── One member, in depth ────────────────────────────────────────────────────

export async function memberDeep(id: string) {
  const d = db();
  const [library, libraryCounts, lists, followers, following, sessions, signIns, reportsBy, reportsAgainst, feedback, notif, verified] = await Promise.all([
    d.all('SELECT title_id, title_json, status, rating, updated_at FROM library WHERE user_id = ? ORDER BY updated_at DESC LIMIT 24', id),
    d.all('SELECT status, COUNT(*) AS n FROM library WHERE user_id = ? GROUP BY status', id),
    d.all('SELECT id, title, visibility, items_json, created_at FROM user_lists WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', id),
    d.all(`SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, f.created_at FROM follows f JOIN users u ON u.id = f.follower_id
           WHERE f.followee_id = ? AND f.status = 'accepted' ORDER BY f.created_at DESC LIMIT 30`, id),
    d.all(`SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, f.created_at FROM follows f JOIN users u ON u.id = f.followee_id
           WHERE f.follower_id = ? AND f.status = 'accepted' ORDER BY f.created_at DESC LIMIT 30`, id),
    d.all('SELECT token_hash, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 20', id, now()),
    d.all("SELECT created_at FROM audit_log WHERE actor_id = ? AND action = 'sign_in' ORDER BY created_at DESC LIMIT 20", id),
    d.all('SELECT target_type, target_id, reason, created_at, resolved_at FROM content_reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 20', id),
    d.all(`SELECT cr.target_type, cr.target_id, cr.reason, cr.created_at, cr.resolved_at FROM content_reports cr
           LEFT JOIN reviews r ON cr.target_type = 'review' AND r.id = cr.target_id
           LEFT JOIN comments c ON cr.target_type = 'comment' AND CAST(c.id AS TEXT) = cr.target_id
           WHERE COALESCE(r.user_id, c.user_id) = ? ORDER BY cr.created_at DESC LIMIT 20`, id),
    d.all('SELECT signal, COUNT(*) AS n FROM interest_feedback WHERE user_id = ? GROUP BY signal', id),
    d.get('SELECT COUNT(*) AS total, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread FROM notifications WHERE user_id = ?', id),
    d.get('SELECT COALESCE(is_verified, 0) AS v FROM users WHERE id = ?', id),
  ]) as [any[], any[], any[], any[], any[], any[], any[], any[], any[], any[], any, any];
  const person = (r: any) => ({ id: r.id, username: r.username, name: r.name, since: r.created_at });
  return {
    verified: num(verified?.v) === 1,
    library: {
      counts: Object.fromEntries(libraryCounts.map((r) => [String(r.status), num(r.n)])),
      items: library.map((r) => { const t = parse<any>(r.title_json, {}); return { titleId: r.title_id, title: t.title || r.title_id, poster: t.poster || null, status: r.status, rating: r.rating, at: r.updated_at }; }),
    },
    lists: lists.map((l) => ({ id: l.id, title: l.title, visibility: l.visibility || 'public', items: parse<unknown[]>(l.items_json, []).length, createdAt: l.created_at })),
    followers: followers.map(person),
    following: following.map(person),
    // Only a short prefix of the session's token hash is shown; it identifies the session to
    // revoke and can't be used to sign in (the server stores hashes, never tokens).
    sessions: sessions.map((s) => ({ id: String(s.token_hash).slice(0, 16), createdAt: s.created_at, expiresAt: s.expires_at })),
    signIns: signIns.map((s) => s.created_at),
    reportsBy: reportsBy.map((r) => ({ type: r.target_type, id: r.target_id, reason: r.reason, at: r.created_at, resolved: !!r.resolved_at })),
    reportsAgainst: reportsAgainst.map((r) => ({ type: r.target_type, id: r.target_id, reason: r.reason, at: r.created_at, resolved: !!r.resolved_at })),
    feedback: Object.fromEntries(feedback.map((r) => [String(r.signal), num(r.n)])),
    notifications: { total: num(notif?.total), unread: num(notif?.unread) },
  };
}

async function target(admin: Admin, id: string, opts: { allowAdmins?: boolean } = {}) {
  const t = await db().get<{ id: string; email: string | null; username: string | null; display_name: string | null; name: string; bio: string | null }>(
    'SELECT id, email, username, display_name, name, bio FROM users WHERE id = ?', id);
  if (!t) throw bad('Member not found');
  if (!opts.allowAdmins && (t.id === admin.id || isAdminUser({ email: t.email }))) throw forbidden('This can’t be done to an admin account from here.');
  return t;
}

export async function updateMemberProfile(admin: Admin, id: string, input: Record<string, unknown>) {
  const t = await target(admin, id, { allowAdmins: true });
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const sets: string[] = [];
  const params: unknown[] = [];
  if (typeof input.displayName === 'string') {
    const v = input.displayName.trim().slice(0, 80);
    if (!v) throw bad('Display name can’t be empty');
    if (v !== (t.display_name || t.name)) { sets.push('display_name = ?'); params.push(v); changes.displayName = { from: t.display_name || t.name, to: v }; }
  }
  if (typeof input.username === 'string') {
    const v = input.username.trim().toLowerCase();
    if (!/^[a-z0-9._]{3,30}$/.test(v)) throw bad('Username: 3–30 letters, numbers, dots or underscores');
    if (v !== t.username) {
      const taken = await db().get('SELECT 1 FROM users WHERE LOWER(username) = ? AND id <> ?', v, id);
      if (taken) throw bad('That username is taken');
      sets.push('username = ?'); params.push(v); changes.username = { from: t.username, to: v };
    }
  }
  if (typeof input.bio === 'string') {
    const v = input.bio.trim().slice(0, 300);
    if (v !== (t.bio || '')) { sets.push('bio = ?'); params.push(v); changes.bio = { from: (t.bio || '').slice(0, 60), to: v.slice(0, 60) }; }
  }
  if (!sets.length) return { ok: true, changed: 0 };
  await db().run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  await recordAudit('admin', 'member_profile_edited', admin, `user:${id}`, { email: t.email, ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, `${String(v.from ?? '')} → ${String(v.to ?? '')}`])) });
  return { ok: true, changed: sets.length };
}

export async function revokeSession(admin: Admin, id: string, sessionId: unknown) {
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{16}$/i.test(sessionId)) throw bad('Unknown session');
  const t = await target(admin, id, { allowAdmins: id === admin.id });
  const res = await db().run('DELETE FROM sessions WHERE user_id = ? AND token_hash LIKE ?', id, `${sessionId}%`);
  await recordAudit('admin', 'session_revoked', admin, `user:${id}`, { email: t.email, session: sessionId.slice(0, 8) });
  return { ok: true, revoked: res.changes };
}

export async function exportMember(admin: Admin, id: string) {
  const t = await target(admin, id, { allowAdmins: true });
  const row = await db().get<any>('SELECT * FROM users WHERE id = ?', id);
  const { exportAccount } = await import('./auth');
  const data = await exportAccount({ id, email: t.email || '', name: row?.name || t.name, createdAt: row?.created_at } as never);
  await recordAudit('admin', 'member_exported', admin, `user:${id}`, { email: t.email });
  return { exportedAt: new Date().toISOString(), exportedBy: admin.email ?? null, member: { id, email: t.email, username: t.username, name: t.display_name || t.name }, data };
}

/** Permanent. The admin must type the member's username (or email) to confirm. */
export async function deleteMember(admin: Admin, id: string, confirm: unknown) {
  const t = await target(admin, id);
  const typed = typeof confirm === 'string' ? confirm.trim().toLowerCase() : '';
  if (!typed || (typed !== (t.username || '').toLowerCase() && typed !== (t.email || '').toLowerCase())) throw bad('Type the member’s username exactly to confirm.');
  await recordAudit('admin', 'member_deleted', admin, `user:${id}`, { email: t.email, username: t.username });
  const { isSupabaseConfigured, supabaseAdmin } = await import('./supabase');
  if (isSupabaseConfigured()) { try { await supabaseAdmin()?.auth.admin.deleteUser(id); } catch { /* local account still goes */ } }
  const d = db();
  await d.transaction(async () => {
    for (const sql of ['DELETE FROM interest_feedback_events WHERE user_id = ?', 'DELETE FROM interest_feedback WHERE user_id = ?', 'DELETE FROM user_affinity WHERE user_id = ?', 'DELETE FROM presence WHERE user_id = ?']) {
      try { await d.run(sql, id); } catch { /* optional tables */ }
    }
    await d.run('DELETE FROM users WHERE id = ?', id);
  });
  return { ok: true };
}

// ─── Insights ────────────────────────────────────────────────────────────────

export async function getInsights(rangeDays = 30) {
  const d = db();
  const days = [7, 30, 90].includes(rangeDays) ? rangeDays : 30;
  const t = Date.now();
  const dayStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const since = new Date(t - days * 86_400_000).toISOString();
  const sinceSql = since.replace('T', ' ').slice(0, 19); // analytics_events uses "YYYY-MM-DD HH:MM:SS"
  const real = realUsersOnly('u');
  const [active, returning, devices, platforms, inApp, topTitles, topSearches, signupMethods, topMembers, events] = await Promise.all([
    d.get(`SELECT
      (SELECT COUNT(DISTINCT visitor_id) FROM visitor_days WHERE day = ?) AS dau,
      (SELECT COUNT(DISTINCT visitor_id) FROM visitor_days WHERE day >= ?) AS wau,
      (SELECT COUNT(DISTINCT visitor_id) FROM visitor_days WHERE day >= ?) AS mau,
      (SELECT COUNT(DISTINCT user_id) FROM visitor_days WHERE day >= ? AND user_id IS NOT NULL) AS signed_mau`,
      dayStr(t), dayStr(t - 6 * 86_400_000), dayStr(t - 29 * 86_400_000), dayStr(t - 29 * 86_400_000)),
    d.get(`SELECT COUNT(*) AS n FROM (SELECT visitor_id FROM visitor_days WHERE day >= ? GROUP BY visitor_id HAVING COUNT(*) >= 2) x`, dayStr(t - 6 * 86_400_000)),
    d.all('SELECT device, COUNT(*) AS n FROM presence WHERE last_seen >= ? GROUP BY device ORDER BY n DESC', t - days * 86_400_000),
    d.all('SELECT platform, COUNT(*) AS n FROM presence WHERE last_seen >= ? GROUP BY platform ORDER BY n DESC LIMIT 8', t - days * 86_400_000),
    d.get('SELECT COUNT(*) AS n FROM presence WHERE last_seen >= ? AND standalone = 1', t - days * 86_400_000),
    d.all(`SELECT ${jsonText('metadata_json', 'titleId')} AS title_id, COUNT(*) AS n FROM analytics_events
           WHERE event_type = 'movie_opened' AND created_at >= ? GROUP BY ${jsonText('metadata_json', 'titleId')} ORDER BY n DESC LIMIT 10`, sinceSql),
    d.all(`SELECT LOWER(${jsonText('metadata_json', 'query')}) AS q, COUNT(*) AS n FROM analytics_events
           WHERE event_type = 'search_submitted' AND created_at >= ? GROUP BY LOWER(${jsonText('metadata_json', 'query')}) ORDER BY n DESC LIMIT 12`, sinceSql),
    d.get(`SELECT SUM(CASE WHEN u.password_hash LIKE 'oauth:%' THEN 1 ELSE 0 END) AS google, SUM(CASE WHEN u.password_hash NOT LIKE 'oauth:%' THEN 1 ELSE 0 END) AS email FROM users u WHERE ${real}`),
    // Wrapped so the ORDER BY can add up the computed columns (Postgres won't on aliases directly).
    d.all(`SELECT * FROM (SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.created_at,
             (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id AND r.created_at >= ?) AS reviews,
             (SELECT COUNT(*) FROM forecasts f WHERE f.user_id = u.id AND f.created_at >= ?) AS calls,
             (SELECT COUNT(*) FROM library l WHERE l.user_id = u.id AND l.updated_at >= ?) AS saves
           FROM users u WHERE ${real}) x ORDER BY x.reviews + x.calls + x.saves DESC, x.created_at DESC LIMIT 10`, since, since, since),
    d.all('SELECT event_type, COUNT(*) AS n FROM analytics_events WHERE created_at >= ? GROUP BY event_type ORDER BY n DESC', sinceSql),
  ]) as [any, any, any[], any[], any, any[], any[], any, any[], any[]];

  // Title names for the most-opened list (cached catalogue lookups, bounded).
  const cards = await titleCards(topTitles.map((r) => r.title_id));
  const named = topTitles.filter((r) => r.title_id).map((r) => ({ titleId: String(r.title_id), title: cards[r.title_id]?.name ?? String(r.title_id), opens: num(r.n) }));
  return {
    days,
    active: { dau: num(active?.dau), wau: num(active?.wau), mau: num(active?.mau), signedInMau: num(active?.signed_mau), returning7d: num(returning?.n) },
    devices: devices.map((r) => ({ key: r.device || 'desktop', n: num(r.n) })),
    platforms: platforms.map((r) => ({ key: r.platform || 'Other', n: num(r.n) })),
    inApp: num(inApp?.n),
    topTitles: named,
    topSearches: topSearches.filter((r) => r.q).map((r) => ({ q: String(r.q).slice(0, 60), n: num(r.n) })),
    signupMethods: { google: num(signupMethods?.google), email: num(signupMethods?.email) },
    topMembers: topMembers.filter((m) => num(m.reviews) + num(m.calls) + num(m.saves) > 0).map((m) => ({ id: m.id, username: m.username, name: m.name, reviews: num(m.reviews), calls: num(m.calls), saves: num(m.saves) })),
    events: events.map((r) => ({ type: r.event_type, n: num(r.n) })),
  };
}

// ─── Records browser (read-only) ─────────────────────────────────────────────

const RECORDS: Record<string, { label: string; sql: (where: string) => string; search: string; columns: string[] }> = {
  calls: {
    label: 'Calls (hit / flop)', columns: ['member', 'title', 'choice', 'confidence', 'reason', 'updated'], search: 'LOWER(f.title_id) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(f.reason) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, f.title_id AS title, f.choice, f.confidence, f.reason, f.updated_at AS updated FROM forecasts f JOIN users u ON u.id = f.user_id ${w} ORDER BY f.updated_at DESC`,
  },
  library: {
    label: 'Library saves', columns: ['member', 'title', 'status', 'rating', 'updated'], search: 'LOWER(l.title_id) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(l.title_json) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, l.title_json AS title, l.status, l.rating, l.updated_at AS updated FROM library l JOIN users u ON u.id = l.user_id ${w} ORDER BY l.updated_at DESC`,
  },
  lists: {
    label: 'Lists', columns: ['member', 'list', 'visibility', 'items', 'created'], search: 'LOWER(ul.title) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(COALESCE(ul.description, \'\')) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, ul.title AS list, ul.visibility, ul.items_json AS items, ul.created_at AS created FROM user_lists ul JOIN users u ON u.id = ul.user_id ${w} ORDER BY ul.created_at DESC`,
  },
  follows: {
    label: 'Follows', columns: ['member', 'follows', 'status', 'since'], search: 'LOWER(COALESCE(a.username, \'\')) LIKE ? OR LOWER(COALESCE(b.username, \'\')) LIKE ? OR LOWER(fl.status) LIKE ?',
    sql: (w) => `SELECT a.id AS uid, a.username AS member, b.username AS follows, fl.status, fl.created_at AS since FROM follows fl JOIN users a ON a.id = fl.follower_id JOIN users b ON b.id = fl.followee_id ${w} ORDER BY fl.created_at DESC`,
  },
  feedback: {
    label: 'Recommendation feedback', columns: ['member', 'title', 'signal', 'reason', 'surface', 'updated'], search: 'LOWER(i.title_id) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(i.signal) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, i.title_json AS title, i.signal, i.reason, i.surface, i.updated_at AS updated FROM interest_feedback i JOIN users u ON u.id = i.user_id ${w} ORDER BY i.updated_at DESC`,
  },
  reports: {
    label: 'Reports', columns: ['member', 'target', 'reason', 'note', 'reported', 'resolved'], search: 'LOWER(cr.reason) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(COALESCE(cr.note, \'\')) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, cr.target_type || ':' || cr.target_id AS target, cr.reason, cr.note, cr.created_at AS reported, COALESCE(cr.resolution, '') AS resolved FROM content_reports cr JOIN users u ON u.id = cr.reporter_id ${w} ORDER BY cr.created_at DESC`,
  },
  notifications: {
    label: 'Notifications', columns: ['member', 'from', 'type', 'target', 'read', 'sent'], search: 'LOWER(n.type) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(COALESCE(a.username, \'\')) LIKE ?',
    sql: (w) => `SELECT u.id AS uid, u.username AS member, a.username AS "from", n.type, COALESCE(n.target_type, '') || ':' || COALESCE(n.target_id, '') AS target, CASE WHEN n.read_at IS NULL THEN 'no' ELSE 'yes' END AS "read", n.created_at AS sent FROM notifications n JOIN users u ON u.id = n.user_id JOIN users a ON a.id = n.actor_id ${w} ORDER BY n.created_at DESC`,
  },
};

export function recordKinds() { return Object.entries(RECORDS).map(([key, r]) => ({ key, label: r.label })); }

export async function listRecords(kind: string, q: string | null, offset: unknown) {
  const r = RECORDS[kind];
  if (!r) throw bad('Unknown record type');
  const off = clampInt(offset, 0, 100_000, 0);
  const query = (q || '').trim().slice(0, 80);
  const where = query ? `WHERE (${r.search.replace(/LIKE \?/g, "LIKE ? ESCAPE '\\'")})` : '';
  const params = query ? [like(query), like(query), like(query)] : [];
  const rows = (await db().all(`${r.sql(where)} LIMIT 51 OFFSET ?`, ...params, off)) as any[];
  // Calls are stored by film id: show the film's name.
  const names = r.columns.includes('title') ? await titleCards(rows.slice(0, 50).map((row) => row.title).filter((t) => typeof t === 'string' && !t.startsWith('{'))) : {};
  const cell = (k: string, v: unknown) => {
    if (k === 'title' && typeof v === 'string' && names[v]) return names[v].name;
    if ((k === 'title') && typeof v === 'string' && v.startsWith('{')) return parse<any>(v, {}).title || '';
    if (k === 'items' && typeof v === 'string') return String(parse<unknown[]>(v, []).length);
    return v === null || v === undefined ? '' : String(v).slice(0, 140);
  };
  return {
    kind, label: r.label, columns: r.columns, hasMore: rows.length > 50,
    rows: rows.slice(0, 50).map((row) => ({ memberId: row.uid as string, cells: r.columns.map((c) => cell(c, row[c])) })),
  };
}

// ─── System ──────────────────────────────────────────────────────────────────

const INTEGRATIONS: Array<[string, string, string[]]> = [
  ['catalog', 'TMDB catalogue', ['TMDB_READ_TOKEN']],
  ['omdb', 'OMDb ratings', ['OMDB_API_KEY']],
  ['youtube', 'YouTube trailer stats', ['YOUTUBE_API_KEY']],
  ['trakt', 'Trakt', ['TRAKT_CLIENT_ID']],
  ['fanart', 'Fanart logos', ['FANART_API_KEY']],
  ['watchmode', 'Watchmode streaming', ['WATCHMODE_API_KEY']],
  ['streaming', 'Streaming Availability', ['STREAMING_AVAIL_KEY']],
  ['news', 'GNews', ['GNEWS_API_KEY']],
  ['gemini', 'Gemini (AI)', ['GEMINI_API_KEY']],
  ['groq', 'Groq (AI)', ['GROQ_API_KEY']],
  ['cloudflare', 'Cloudflare AI', ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']],
  ['email', 'Email delivery', ['RESEND_API_KEY']],
  ['smtp', 'SMTP', ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']],
  ['turnstile', 'Turnstile bot check', ['TURNSTILE_SECRET_KEY', 'NEXT_PUBLIC_TURNSTILE_SITE_KEY']],
  ['supabase', 'Supabase auth', ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']],
  ['google', 'Google sign-in', ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']],
  ['redis', 'Upstash Redis', ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']],
  ['cron', 'Cron secret', ['CRON_SECRET']],
];
/** Services with some of their settings filled in but not all: these fail in confusing ways. Names only, never values. */
export function partialIntegrations(): Array<{ key: string; label: string; missing: string[] }> {
  return INTEGRATIONS.flatMap(([key, label, vars]) => {
    const missing = vars.filter((v) => !process.env[v]);
    return missing.length && missing.length < vars.length ? [{ key, label, missing }] : [];
  });
}
const COUNT_TABLES = ['users', 'sessions', 'reviews', 'comments', 'forecasts', 'library', 'follows', 'user_lists', 'notifications', 'analytics_events', 'audit_log', 'presence', 'api_cache', 'predictions_log'];

export async function getSystemHealth() {
  const d = db();
  const t0 = Date.now();
  await d.get('SELECT 1 AS ok');
  const latency = Date.now() - t0;
  const counts: Record<string, number> = {};
  const row = (await d.get(`SELECT ${COUNT_TABLES.map((tb) => `(SELECT COUNT(*) FROM ${tb}) AS ${tb}`).join(', ')}`)) as Record<string, unknown> | undefined;
  for (const tb of COUNT_TABLES) counts[tb] = num(row?.[tb]);
  let schema = '';
  try {
    schema = d.dialect === 'postgres'
      ? String((await d.get<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1'))?.name ?? '')
      : `SQLite v${String((await d.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? '')}`;
  } catch { schema = 'unknown'; }
  const expired = num((await d.get<{ n: number }>('SELECT COUNT(*) AS n FROM api_cache WHERE expires_at < ?', Date.now()))?.n);
  const aiReviews = num((await d.get<{ n: number }>('SELECT COUNT(*) AS n FROM reviews r JOIN users u ON u.id = r.user_id WHERE COALESCE(u.is_ai, 0) = 1'))?.n);
  const { isAiCommunityEnabled } = await import('./ai/config');
  const env = process.env;
  return {
    database: { dialect: d.dialect, latencyMs: latency, schema, expiredCacheRows: expired },
    counts,
    runtime: {
      region: env.VERCEL_REGION || (env.VERCEL ? 'vercel' : 'local'),
      commit: (env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
      commitMessage: (env.VERCEL_GIT_COMMIT_MESSAGE || '').split('\n')[0].slice(0, 90) || null,
      node: process.version,
      env: env.VERCEL_ENV || env.NODE_ENV || 'development',
    },
    integrations: INTEGRATIONS.map(([key, label, vars]) => {
      const set = vars.filter((v) => !!env[v]).length;
      return { key, label, status: set === vars.length ? 'on' : set === 0 ? 'off' : 'partial' };
    }),
    ai: { communityEnabled: await isAiCommunityEnabled(), crewReviews: aiReviews },
    notice: await getSiteNotice(),
  };
}

export async function setAiCommunity(admin: Admin, enabled: boolean) {
  const { setAiCommunityPaused } = await import('./ai/config');
  await setAiCommunityPaused(!enabled);
  await recordAudit('admin', enabled ? 'ai_community_resumed' : 'ai_community_paused', admin);
  return { ok: true, enabled };
}

export async function runCrewForTitle(admin: Admin, titleId: unknown) {
  if (typeof titleId !== 'string' || !/^(movie|tv)-[1-9][0-9]*$/.test(titleId)) throw bad('Use a title id like movie-123');
  const { titleById } = await import('./catalog');
  const { ensureCrewReviews } = await import('./ai/crewReviews');
  const res = await ensureCrewReviews(await titleById(titleId), { force: true, useCap: false });
  await recordAudit('admin', 'crew_reviews_run', admin, `title:${titleId}`, { status: res.status, created: res.created });
  return res;
}

export async function purgeExpiredCache(admin: Admin) {
  const res = await db().run('DELETE FROM api_cache WHERE expires_at < ?', Date.now());
  await recordAudit('admin', 'cache_purged', admin, null, { rows: res.changes });
  return { ok: true, removed: res.changes };
}

// ─── Site notice (a banner every visitor sees) ───────────────────────────────

export interface SiteNotice { id: string; text: string; tone: 'info' | 'warn' | 'success'; link: string | null; setAt: string }
const NOTICE_KEY = 'site_notice';

export async function getSiteNotice(): Promise<SiteNotice | null> {
  const row = await db().get<{ value: string; expires_at: number }>('SELECT value, expires_at FROM api_cache WHERE cache_key = ?', NOTICE_KEY);
  if (!row || row.expires_at < Date.now()) return null;
  return parse<SiteNotice | null>(row.value, null);
}

export async function setSiteNotice(admin: Admin, input: Record<string, unknown>) {
  const text = typeof input.text === 'string' ? input.text.trim().slice(0, 240) : '';
  if (!text) {
    await db().run('DELETE FROM api_cache WHERE cache_key = ?', NOTICE_KEY);
    await recordAudit('admin', 'site_notice_cleared', admin);
    return { ok: true, notice: null };
  }
  const tone = input.tone === 'warn' || input.tone === 'success' ? input.tone : 'info';
  const link = typeof input.link === 'string' && /^(https:\/\/|\/)[^\s"<>]{0,300}$/.test(input.link.trim()) ? input.link.trim() : null;
  const hours = clampInt(input.hours, 1, 24 * 30, 24 * 7);
  const notice: SiteNotice = { id: `n${Date.now().toString(36)}`, text, tone, link, setAt: new Date().toISOString() };
  await db().run(
    `INSERT INTO api_cache(cache_key, value, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
    NOTICE_KEY, JSON.stringify(notice), Date.now() + hours * 3600_000,
  );
  await recordAudit('admin', 'site_notice_set', admin, null, { text: text.slice(0, 80), tone, hours });
  return { ok: true, notice };
}
