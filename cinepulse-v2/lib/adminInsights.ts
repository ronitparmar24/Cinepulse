/**
 * Admin dashboard data: who is on the site right now, daily visitors, app installs, the audit log
 * (sign-ins and admin actions) and recent activity.
 *
 * Visitors are counted by a random id kept on their device (no fingerprinting, no IP). Signed-in
 * visitors are linked to their account; guests stay anonymous. Presence rows older than 30 days
 * and audit entries older than 180 days are pruned.
 */
import { randomUUID } from 'node:crypto';
import { db, now, realUsersOnly } from './db';
import { isDummyOrTestEmail } from './mailer';

const LIVE_WINDOW_MS = 2 * 60_000;
const VISITOR_ID = /^[a-zA-Z0-9_-]{12,64}$/;
const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

export type DeviceKind = 'phone' | 'tablet' | 'desktop';
function deviceOf(v: unknown): DeviceKind { return v === 'phone' || v === 'tablet' ? v : 'desktop'; }

/** Heartbeat from an open tab (about once a minute while visible). */
export async function recordPresence(input: Record<string, unknown>, userId: string | null): Promise<boolean> {
  const visitorId = typeof input.visitorId === 'string' && VISITOR_ID.test(input.visitorId) ? input.visitorId : null;
  if (!visitorId) return false;
  const t = Date.now();
  const d = db();
  await d.run(
    `INSERT INTO presence (visitor_id, user_id, path, view, device, platform, standalone, first_seen, last_seen, pings)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(visitor_id) DO UPDATE SET user_id = COALESCE(excluded.user_id, presence.user_id), path = excluded.path, view = excluded.view,
       device = excluded.device, platform = excluded.platform, standalone = excluded.standalone, last_seen = excluded.last_seen, pings = presence.pings + 1`,
    visitorId, userId, clip(input.path, 160), clip(input.view, 40), deviceOf(input.device), clip(input.platform, 24), input.standalone ? 1 : 0, t, t,
  );
  await d.run(
    `INSERT INTO visitor_days (day, visitor_id, user_id) VALUES (?, ?, ?)
     ON CONFLICT(day, visitor_id) DO UPDATE SET user_id = COALESCE(excluded.user_id, visitor_days.user_id)`,
    day(t), visitorId, userId,
  );
  return true;
}

/** The app was installed (browser prompt accepted) or opened as an installed app. */
export async function recordInstall(input: Record<string, unknown>, userId: string | null): Promise<boolean> {
  const visitorId = typeof input.visitorId === 'string' && VISITOR_ID.test(input.visitorId) ? input.visitorId : null;
  if (!visitorId) return false;
  const t = Date.now();
  const source = input.source === 'prompt' ? 'prompt' : 'standalone';
  await db().run(
    `INSERT INTO app_installs (visitor_id, user_id, platform, device, source, installed_at, last_open, opens)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(visitor_id) DO UPDATE SET user_id = COALESCE(excluded.user_id, app_installs.user_id), last_open = excluded.last_open,
       opens = app_installs.opens + CASE WHEN excluded.source = 'standalone' THEN 1 ELSE 0 END`,
    visitorId, userId, clip(input.platform, 24), deviceOf(input.device), source, t, t,
  );
  return true;
}

/** One audit entry: 'account' (sign-ins) or 'admin' (actions taken from admin tools). */
export async function recordAudit(category: 'account' | 'admin', action: string, actor: { id?: string | null; email?: string | null } | null, target: string | null = null, detail: Record<string, unknown> = {}): Promise<void> {
  try {
    await db().run(
      'INSERT INTO audit_log (id, category, action, actor_id, actor_email, target, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      randomUUID(), category, action.slice(0, 60), actor?.id ?? null, actor?.email ?? null, target ? target.slice(0, 160) : null, JSON.stringify(detail).slice(0, 2000), now(),
    );
  } catch { /* the audit log never blocks the action itself */ }
}

const num = (v: unknown) => Number(v || 0);

let lastPrune = 0;

export async function getAdminOverview(rangeDays = 14) {
  const span = [7, 14, 30].includes(rangeDays) ? rangeDays : 14;
  const d = db();
  const t = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  // Each part is timed and allowed to fail on its own: a slow section shows as empty instead of
  // taking the whole dashboard down, and slow runs are logged with what was slow.
  const timings: Record<string, number> = {};
  const failed: string[] = [];
  const timed = async <T,>(label: string, p: Promise<T>, fallback: T): Promise<T> => {
    const s0 = Date.now();
    try { return await p; } catch { failed.push(label); return fallback; } finally { timings[label] = Date.now() - s0; }
  };
  // Housekeeping (cheap, indexed): old presence rows and old audit entries, at most every 10 minutes.
  if (t - lastPrune > 10 * 60_000) {
    lastPrune = t;
    await timed('prune', Promise.all([
      d.run('DELETE FROM presence WHERE last_seen < ?', t - 30 * 86_400_000),
      d.run('DELETE FROM visitor_days WHERE day < ?', day(t - 120 * 86_400_000)),
      d.run('DELETE FROM audit_log WHERE created_at < ?', iso(t - 180 * 86_400_000)),
    ]).then(() => true), false);
  }

  const real = realUsersOnly('u');
  // All headline numbers in one round trip (they used to be twelve queries queued on two connections).
  const k = (await timed('kpis', d.get(
    `SELECT
       (SELECT COUNT(*) FROM users u WHERE ${real}) AS members,
       (SELECT COUNT(*) FROM users u WHERE ${real} AND u.created_at >= ?) AS new24,
       (SELECT COUNT(*) FROM users u WHERE ${real} AND u.created_at >= ?) AS new7,
       (SELECT COUNT(*) FROM presence WHERE last_seen >= ?) AS live,
       (SELECT COUNT(*) FROM presence WHERE last_seen >= ? AND user_id IS NOT NULL) AS live_signed,
       (SELECT COUNT(*) FROM presence WHERE last_seen >= ? AND standalone = 1) AS live_app,
       (SELECT COUNT(*) FROM visitor_days WHERE day = ?) AS today,
       (SELECT COUNT(*) FROM app_installs) AS installs,
       (SELECT COUNT(*) FROM app_installs WHERE installed_at >= ?) AS installs7,
       (SELECT COUNT(*) FROM forecasts f JOIN users u ON u.id = f.user_id WHERE ${real} AND f.created_at >= ?) AS forecasts24,
       (SELECT COUNT(*) FROM reviews r JOIN users u ON u.id = r.user_id WHERE ${real} AND r.created_at >= ?) AS reviews24,
       (SELECT COUNT(*) FROM follows f JOIN users u ON u.id = f.follower_id WHERE ${real} AND f.status = 'accepted' AND f.created_at >= ?) AS follows24`,
    iso(t - 86_400_000), iso(t - 7 * 86_400_000), t - LIVE_WINDOW_MS, t - LIVE_WINDOW_MS, t - LIVE_WINDOW_MS, day(t),
    t - 7 * 86_400_000, iso(t - 86_400_000), iso(t - 86_400_000), iso(t - 86_400_000),
  ), undefined)) as Record<string, number | string> | undefined;
  const one = (key: string) => ({ n: k?.[key] ?? 0 });
  const [members, new24, new7, live, liveSigned, liveApp, today, installs, installs7, forecasts24, reviews24, follows24] =
    ['members', 'new24', 'new7', 'live', 'live_signed', 'live_app', 'today', 'installs', 'installs7', 'forecasts24', 'reviews24', 'follows24'].map(one);

  const [liveRows, installRows, signupRows, auditRows, eventRows, eventCounts, visitorDays, signupDays] = await Promise.all([
    timed('live', d.all(`SELECT p.visitor_id, p.user_id, p.path, p.view, p.device, p.platform, p.standalone, p.first_seen, p.last_seen, p.pings,
                  u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.avatar_url
           FROM presence p LEFT JOIN users u ON u.id = p.user_id
           WHERE p.last_seen >= ? ORDER BY p.last_seen DESC LIMIT 100`, t - 15 * 60_000), [] as any[]),
    timed('installs', d.all(`SELECT a.visitor_id, a.user_id, a.platform, a.device, a.source, a.installed_at, a.last_open, a.opens, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name
           FROM app_installs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.installed_at DESC LIMIT 60`), [] as any[]),
    timed('signups', d.all(`SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.email, u.created_at, u.password_hash LIKE 'oauth:%' AS oauth
           FROM users u WHERE ${real} ORDER BY u.created_at DESC LIMIT 120`), [] as any[]),
    timed('audit', d.all('SELECT id, category, action, actor_email, target, detail_json, created_at FROM audit_log ORDER BY created_at DESC LIMIT 120'), [] as any[]),
    timed('events', d.all(`SELECT e.event_type, e.metadata_json, e.created_at, u.username FROM analytics_events e LEFT JOIN users u ON u.id = e.user_id
           ORDER BY e.created_at DESC LIMIT 60`), [] as any[]),
    timed('eventCounts', d.all('SELECT event_type, COUNT(*) AS n FROM analytics_events WHERE created_at >= ? GROUP BY event_type ORDER BY n DESC LIMIT 12', iso(t - 86_400_000).replace('T', ' ').slice(0, 19)), [] as any[]),
    timed('visitorDays', d.all('SELECT day, COUNT(*) AS n FROM visitor_days WHERE day >= ? GROUP BY day ORDER BY day', day(t - (span - 1) * 86_400_000)), [] as any[]),
    timed('signupDays', d.all(`SELECT SUBSTR(u.created_at, 1, 10) AS day, COUNT(*) AS n FROM users u WHERE ${real} AND u.created_at >= ? GROUP BY SUBSTR(u.created_at, 1, 10) ORDER BY day`, iso(t - (span - 1) * 86_400_000).slice(0, 10)), [] as any[]),
  ]) as Array<any[]>;

  const total = Date.now() - t;
  if (total > 4000 || failed.length) console.warn('[admin-overview] slow or partial', JSON.stringify({ total, timings, failed }));

  const days = Array.from({ length: span }, (_, i) => day(t - (span - 1 - i) * 86_400_000));
  const byDay = (rows: any[]) => new Map(rows.map((r) => [String(r.day), num(r.n)]));
  const v = byDay(visitorDays);
  const s = byDay(signupDays);

  return {
    generatedAt: iso(t),
    partial: failed,
    kpis: {
      members: num(members?.n), newToday: num(new24?.n), newWeek: num(new7?.n),
      liveNow: num(live?.n), liveSignedIn: num(liveSigned?.n), liveInApp: num(liveApp?.n),
      visitorsToday: num(today?.n), installs: num(installs?.n), installsWeek: num(installs7?.n),
      forecasts24h: num(forecasts24?.n), reviews24h: num(reviews24?.n), follows24h: num(follows24?.n),
    },
    trend: days.map((dd) => ({ day: dd, visitors: v.get(dd) ?? 0, signups: s.get(dd) ?? 0 })),
    live: liveRows.map((r) => ({
      visitor: String(r.visitor_id).slice(0, 6), userId: r.user_id || null, name: r.name || null, username: r.username || null, avatarUrl: r.avatar_url || null,
      path: r.path || '/', view: r.view || null, device: r.device || 'desktop', platform: r.platform || null, inApp: num(r.standalone) === 1,
      since: num(r.first_seen), lastSeen: num(r.last_seen), pings: num(r.pings), active: num(r.last_seen) >= t - LIVE_WINDOW_MS,
    })),
    installs: installRows.map((r) => ({
      visitor: String(r.visitor_id).slice(0, 6), userId: r.user_id || null, name: r.name || null, username: r.username || null, platform: r.platform || null,
      device: r.device || 'desktop', source: r.source, installedAt: num(r.installed_at), lastOpen: num(r.last_open), opens: num(r.opens),
    })),
    // Test / placeholder addresses are left out of the newest-members list.
    signups: signupRows.filter((r) => !isDummyOrTestEmail(String(r.email || ''))).slice(0, 25).map((r) => ({ id: r.id, name: r.name, username: r.username, email: r.email, createdAt: r.created_at, google: !!num(r.oauth) })),
    audit: auditRows.map((r) => {
      let detail: Record<string, unknown> = {};
      try { detail = JSON.parse(r.detail_json || '{}'); } catch {}
      return { id: r.id, category: r.category, action: r.action, actor: r.actor_email || null, target: r.target || null, detail, at: r.created_at };
    }),
    activity: eventRows.map((r) => {
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(r.metadata_json || '{}'); } catch {}
      return { type: r.event_type, username: r.username || null, meta, at: r.created_at };
    }),
    activityCounts: eventCounts.map((r) => ({ type: r.event_type, n: num(r.n) })),
  };
}
