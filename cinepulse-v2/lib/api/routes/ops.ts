/**
 * /api/cron, /api/admin (announce, reports, ai-community, demo-crowd)
 * Moved verbatim from the former catch-all route; returns null when no branch matches.
 */

import { requireCron } from '../../auth/cron';
import { resolvePendingCalls } from '../../cron/resolveCalls';
import { snapshotUpcomingTitles } from '../../cron/snapshotHype';
import { requireAdmin } from '../../auth/guards';
import type { ApiContext } from '../http';
import { body, json, param } from '../http';

async function runReminders() {
  const { runReleaseReminders } = await import('../../reminders');
  const { titleById } = await import('../../catalog');
  const { sendReleaseReminderEmail } = await import('../../mailer');
  return runReleaseReminders({ loadTitle: titleById, sendEmail: sendReleaseReminderEmail });
}

/**
 * Vercel stops a function at 300 s. The jobs before the forecast warm-up take anything from seconds
 * to minutes, so the warm-up gets what is left (with room for its last title to finish) instead of
 * a fixed slot: that fixed slot is what used to run past the limit.
 */
const CRON_LIMIT_MS = 300_000;
const CRON_RESERVE_MS = 60_000;
export function warmBudget(startedAt: number, wanted: number, at = Date.now()): number {
  return Math.max(0, Math.min(wanted, CRON_LIMIT_MS - CRON_RESERVE_MS - (at - startedAt)));
}
const WARMED_KEY = 'cron:predictions-warmed';
async function warmIfDue(startedAt: number, wanted: number, force: boolean) {
  const { cacheGet, cacheSet } = await import('../../db');
  // The AI tick can run every 20 minutes; forecasts are kept 12 hours, so once per 10 is plenty.
  if (!force && (await cacheGet<string>(WARMED_KEY))) return { skipped: 'warmed recently' };
  const budgetMs = warmBudget(startedAt, wanted);
  if (budgetMs < 10_000) return { skipped: 'no time left' };
  const result = await (await import('../../prediction/warm')).warmPredictions({ budgetMs, crew: true });
  await cacheSet(WARMED_KEY, new Date().toISOString(), 10 * 3_600_000);
  return result;
}

/** "Now on your services" alerts; bounded per run (lib/streamingAlerts.ts) and never fatal to other jobs. */
async function runStreamingAlertsJob() {
  const { runStreamingAlerts } = await import('../../streamingAlerts');
  return runStreamingAlerts({ limitUsers: 500 });
}

export async function handleOps({ request, parts, method, query }: ApiContext): Promise<Response | null> {
  if (parts[0] === 'cron' && parts[1] === 'resolve-calls' && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    const startedAt = Date.now();
    const summary = await resolvePendingCalls();
    // The daily run also sends release-day reminders (India's morning; the 12:00 UTC run covers the US).
    const reminders = await runReminders().catch((e: Error) => ({ error: e.message }));
    const streamingAlerts = await runStreamingAlertsJob().catch((e: Error) => ({ error: e.message }));
    // Expiry dates (real ones only) for India and the US, then 'leaving soon' alerts for watchlists.
    const leavingSoon = await import('../../fetchers/streaming-availability')
      .then(async (m) => ({ synced: (await m.syncStreamingExpiry('in')) + (await m.syncStreamingExpiry('us')) }))
      .then(async (s) => ({ ...s, ...(await import('../../leavingSoonAlerts').then((x) => x.runLeavingSoonAlerts())) }))
      .catch((e: Error) => ({ error: e.message }));
    // New projects from the cast and crew members follow.
    const people = await import('../../people').then((m) => m.runPersonAlerts({ deadline: startedAt + 150_000 })).catch((e: Error) => ({ error: e.message }));
    // Today's popularity reading for the Hype Radar (one cheap catalog read for all upcoming titles).
    const hypePulse = await import('../../hypeBoard').then((m) => m.recordPopularityPulse()).catch((e: Error) => ({ error: e.message }));
    // Pre-compute upcoming calls so Predict and the calendar open instantly.
    const predictions = await warmIfDue(startedAt, 180_000, true).catch((e: Error) => ({ error: e.message }));
    return json({ ok: true, ...summary, reminders, streamingAlerts, leavingSoon, people, hypePulse, predictions });
  }

  // ─── "Now on your services" alerts (also run from the daily job above and every AI tick) ───
  if (parts[0] === 'cron' && parts[1] === 'streaming-alerts' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    return json({ ok: true, ...(await runStreamingAlertsJob()) });
  }

  // ─── Release-day reminders (also run from the daily jobs above and below) ───
  if (parts[0] === 'cron' && parts[1] === 'release-reminders' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    return json({ ok: true, ...(await runReminders()) });
  }

  // ─── Track L3: Hype Snapshot Cron ────────────────────────────────────────────
  if (parts[0] === 'cron' && parts[1] === 'snapshot' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    const result = await snapshotUpcomingTitles();
    // Nothing saved means something is broken: say so, or the schedule shows a success that did nothing.
    return json({ ok: result.saved > 0, ...result }, result.saved > 0 ? 200 : 502);
  }

  // ─── Track L3b: Cache Prewarm Cron ──────────────────────────────────────────
  if (parts[0] === 'cron' && parts[1] === 'prewarm' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    const { prewarmOmdbCache } = await import('../../fetchers/omdb');
    const { batchFetchUpcomingNews } = await import('../../fetchers/news');
    const { batchBackfillTitleEmbeddings } = await import('../../fetchers/huggingface');
    const { catalog } = await import('../../catalog');
    const upcoming = await catalog({ media: 'all', collection: 'upcoming', page: 1 })
      .then((c) => c.items)
      .catch(() => []);
    const omdbResult = await prewarmOmdbCache();
    const newsResult = await batchFetchUpcomingNews(upcoming);
    const embResult = await batchBackfillTitleEmbeddings(upcoming);
    return json({ ok: true, omdb: omdbResult, news: newsResult, embeddings: embResult });
  }

  // ─── Track X: AI Community Tick Cron ─────────────────────────────────────────
  if (parts[0] === 'cron' && parts[1] === 'ai-tick' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
    requireCron(request);
    // Cheap when nothing is due (one indexed query), so every tick can deliver reminders on time.
    const reminders = await runReminders().catch((e: Error) => ({ error: e.message }));
    const startedAt = Date.now();
    // Runs alongside the AI tick (provider lookups are cached and capped per run).
    const alerts = runStreamingAlertsJob().catch((e: Error) => ({ error: e.message }));
    const { runAiTick } = await import('../../ai/runner');
    const result = await runAiTick().finally(() => alerts);
    // Demo crowd: a few labelled sample-member actions a day (capped; a no-op until an admin seeds it).
    const demoCrowd = await import('../../demoCrowdEngine').then((m) => m.runDemoTick()).catch((e: Error) => ({ error: e.message }));
    // AI Pulse Crew: labelled takes on a few real trending / in-cinemas / upcoming titles.
    const crewReviews = await import('../../ai/crewReviews').then((m) => m.crewReviewTick(4)).catch((e: Error) => ({ error: e.message }));
    const predictions = await warmIfDue(startedAt, 120_000, false).catch((e: Error) => ({ error: e.message }));
    return json({ ...(result as object), reminders, streamingAlerts: await alerts, demoCrowd, crewReviews, predictions });
  }

  // ─── Presence heartbeat + app installs (anyone; feeds the admin dashboard) ───
  if (parts[0] === 'presence' && parts.length === 1 && method === 'POST') {
    const { recordPresence } = await import('../../adminInsights');
    const { currentUser } = await import('../../auth');
    const viewer = await currentUser(request).catch(() => null);
    return json({ ok: await recordPresence(await body(request, 1024), viewer?.id ?? null) }, 200, { 'Cache-Control': 'private, no-store' });
  }
  if (parts[0] === 'telemetry' && parts[1] === 'install' && parts.length === 2 && method === 'POST') {
    const { recordInstall } = await import('../../adminInsights');
    const { currentUser } = await import('../../auth');
    const viewer = await currentUser(request).catch(() => null);
    return json({ ok: await recordInstall(await body(request, 1024), viewer?.id ?? null) }, 200, { 'Cache-Control': 'private, no-store' });
  }

  // ─── Admin dashboard: GET /api/admin/check (am I an admin?), GET /api/admin/overview ───
  if (parts[0] === 'admin' && parts[1] === 'check' && parts.length === 2 && method === 'GET') {
    const { currentUser } = await import('../../auth');
    const { isAdminUser } = await import('../../auth/guards');
    // A failed session lookup (slow database) is "couldn't check" (503, the client retries), never
    // "not an admin": that used to hide the dashboard link for the whole visit.
    let viewer;
    try { viewer = await currentUser(request); } catch { return json({ error: 'Could not check right now' }, 503, { 'Cache-Control': 'no-store' }); }
    return json({ admin: isAdminUser(viewer) }, 200, { 'Cache-Control': 'private, no-store' });
  }
  if (parts[0] === 'admin' && parts[1] === 'overview' && parts.length === 2 && method === 'GET') {
    await requireAdmin(request);
    const { getAdminOverview } = await import('../../adminInsights');
    return json(await getAdminOverview(Number(query.get('days')) || 14), 200, { 'Cache-Control': 'private, no-store' });
  }

  // ─── Site notice: the banner every visitor sees (set from the admin console) ───
  if (parts[0] === 'site-notice' && parts.length === 1 && method === 'GET') {
    const { getSiteNotice } = await import('../../adminExtras');
    return json({ notice: await getSiteNotice() }, 200, { 'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=300' });
  }

  // ─── Admin console, part three: attention inbox, blue-tick queue, growth, bulk actions, notes ───
  if (parts[0] === 'admin' && (['attention', 'verification', 'growth'].includes(parts[1] ?? '') || (parts[1] === 'members' && (parts[2] === 'bulk' || parts[2] === 'export.csv' || parts[3] === 'notes')))) {
    const admin = await requireAdmin(request);
    const p = await import('../../adminPower');
    const noStore = { 'Cache-Control': 'private, no-store' };
    if (parts[1] === 'attention' && parts.length === 2 && method === 'GET') return json(await p.getAttention(), 200, noStore);
    if (parts[1] === 'growth' && parts.length === 2 && method === 'GET') return json(await p.getGrowth(Number(query.get('days')) || 30), 200, noStore);
    if (parts[1] === 'verification') {
      const v = await import('../../verification');
      if (parts.length === 2 && method === 'GET') return json(await v.listVerification(query.get('view')), 200, noStore);
      if (parts.length === 3 && method === 'POST') return json(await v.decideVerification(admin, param(parts, 2, 'id'), await body(request, 2048)), 200, noStore);
    }
    if (parts[1] === 'members' && parts.length === 3 && parts[2] === 'bulk' && method === 'POST') return json(await p.bulkMembers(admin, await body(request, 8192)), 200, noStore);
    if (parts[1] === 'members' && parts.length === 3 && parts[2] === 'export.csv' && method === 'GET') {
      const text = await p.membersCsv(admin, { q: query.get('q'), sort: query.get('sort'), status: query.get('status') });
      return new Response(text, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cinepulse-members-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'private, no-store' } });
    }
    if (parts[1] === 'members' && parts[3] === 'notes') {
      const id = param(parts, 2, 'id');
      if (parts.length === 4 && method === 'GET') return json(await p.memberNotes(id), 200, noStore);
      if (parts.length === 4 && method === 'POST') return json(await p.addNote(admin, id, await body(request, 8192)), 200, noStore);
      if (parts.length === 5 && method === 'DELETE') return json(await p.removeNote(admin, id, param(parts, 4, 'note')), 200, noStore);
    }
  }

  // ─── Admin console, part two: member depth + actions, insights, records, system ───
  if (parts[0] === 'admin' && ['insights', 'records', 'system'].includes(parts[1] ?? '') || (parts[0] === 'admin' && parts[1] === 'members' && parts.length >= 4 && ['deep', 'profile', 'verify', 'session', 'export', 'delete'].includes(parts[3] ?? ''))) {
    const admin = await requireAdmin(request);
    const x = await import('../../adminExtras');
    const noStore = { 'Cache-Control': 'private, no-store' };
    if (parts[1] === 'members') {
      const id = param(parts, 2, 'id');
      if (parts[3] === 'deep' && method === 'GET') return json(await x.memberDeep(id), 200, noStore);
      if (parts[3] === 'export' && method === 'GET') {
        const data = await x.exportMember(admin, id);
        return new Response(JSON.stringify(data, null, 2), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="cinepulse-member-${id.slice(0, 8)}.json"`, 'Cache-Control': 'private, no-store' } });
      }
      if (method === 'POST') {
        const b = await body(request, 4096);
        if (parts[3] === 'profile') return json(await x.updateMemberProfile(admin, id, b), 200, noStore);
        if (parts[3] === 'verify') return json(await (await import('../../verification')).setVerified(admin, id, !!b.verified, b.note), 200, noStore);
        if (parts[3] === 'session') return json(await x.revokeSession(admin, id, b.session), 200, noStore);
        if (parts[3] === 'delete') return json(await x.deleteMember(admin, id, b.confirm), 200, noStore);
      }
    }
    if (parts[1] === 'insights' && method === 'GET') return json(await x.getInsights(Number(query.get('days')) || 30), 200, noStore);
    if (parts[1] === 'records' && parts.length === 2 && method === 'GET') {
      const kind = query.get('kind') || 'calls';
      return json({ kinds: x.recordKinds(), ...(await x.listRecords(kind, query.get('q'), query.get('offset'))) }, 200, noStore);
    }
    if (parts[1] === 'system' && parts.length === 2 && method === 'GET') return json(await x.getSystemHealth(), 200, noStore);
    if (parts[1] === 'system' && parts.length === 3 && method === 'POST') {
      const b = await body(request, 4096);
      if (parts[2] === 'ai') return json(await x.setAiCommunity(admin, !!b.enabled), 200, noStore);
      if (parts[2] === 'crew') return json(await x.runCrewForTitle(admin, b.titleId), 200, noStore);
      if (parts[2] === 'purge-cache') return json(await x.purgeExpiredCache(admin), 200, noStore);
      if (parts[2] === 'notice') return json(await x.setSiteNotice(admin, b), 200, noStore);
    }
  }

  // ─── Admin console: members, content, audit log, activity (admins only; every action audited) ───
  if (parts[0] === 'admin' && ['members', 'content', 'audit', 'activity'].includes(parts[1] ?? '')) {
    const admin = await requireAdmin(request);
    const c = await import('../../adminConsole');
    const noStore = { 'Cache-Control': 'private, no-store' };
    if (parts[1] === 'members' && parts.length === 2 && method === 'GET') {
      return json(await c.listMembers({ q: query.get('q'), sort: query.get('sort'), status: query.get('status'), offset: query.get('offset'), limit: query.get('limit') ?? undefined }), 200, noStore);
    }
    if (parts[1] === 'members' && parts.length === 3 && method === 'GET') {
      const m = await c.memberDetail(param(parts, 2, 'id'));
      return m ? json(m, 200, noStore) : json({ error: 'Member not found' }, 404);
    }
    if (parts[1] === 'members' && parts.length === 4 && method === 'POST') {
      const id = param(parts, 2, 'id');
      if (parts[3] === 'suspend') return json(await c.setSuspended(admin, id, true, (await body(request, 1024)).reason), 200, noStore);
      if (parts[3] === 'unsuspend') return json(await c.setSuspended(admin, id, false), 200, noStore);
      if (parts[3] === 'signout') return json(await c.signOutEverywhere(admin, id), 200, noStore);
    }
    if (parts[1] === 'content' && parts.length === 2 && method === 'GET') {
      return json(await c.listContent({ type: query.get('type'), q: query.get('q'), state: query.get('state'), offset: query.get('offset') }), 200, noStore);
    }
    if (parts[1] === 'content' && parts[2] === 'hide' && method === 'POST') {
      const b = await body(request, 1024);
      return json(await c.setHidden(admin, b.type, b.id, !!b.hidden), 200, noStore);
    }
    const auditFilters = { category: query.get('category'), action: query.get('action'), actor: query.get('actor'), target: query.get('target'), q: query.get('q'), range: query.get('range') };
    if (parts[1] === 'audit' && parts.length === 2 && method === 'GET') {
      const before = query.get('before');
      const [page, summary] = await Promise.all([c.listAudit({ ...auditFilters, before }), before ? undefined : c.auditSummary(auditFilters)]);
      return json({ ...page, summary }, 200, noStore);
    }
    if (parts[1] === 'audit' && parts[2] === 'export.csv' && method === 'GET') {
      const { items } = await c.listAudit({ ...auditFilters, limit: 5000 });
      await import('../../adminInsights').then((m) => m.recordAudit('admin', 'audit_exported', admin, null, { rows: items.length }));
      return new Response(c.auditCsv(items), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cinepulse-audit-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'private, no-store' } });
    }
    const activityFilters = { type: query.get('type'), user: query.get('user'), title: query.get('title'), q: query.get('q'), range: query.get('range') };
    if (parts[1] === 'activity' && parts.length === 2 && method === 'GET') {
      const before = query.get('before');
      const [page, summary] = await Promise.all([c.listActivity({ ...activityFilters, before }), before || query.get('summary') === '0' ? undefined : c.activitySummary(activityFilters)]);
      return json({ ...page, summary }, 200, noStore);
    }
    if (parts[1] === 'activity' && parts[2] === 'export.csv' && method === 'GET') {
      const rows = await c.listActivity({ ...activityFilters, limit: 5000 });
      await import('../../adminInsights').then((m) => m.recordAudit('admin', 'activity_exported', admin, null, { rows: rows.items.length }));
      return new Response(c.activityCsv(rows), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cinepulse-activity-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'private, no-store' } });
    }
    if (parts[1] === 'activity' && parts[2] === 'title' && parts.length === 4 && method === 'GET') {
      const film = await c.titleActivity(param(parts, 3, 'id'));
      return film ? json(film, 200, noStore) : json({ error: 'This film isn’t in the catalogue any more.' }, 404);
    }
  }

  // ─── Demo crowd (admins only): GET status, POST seed / tick / remove ───
  if (parts[0] === 'admin' && parts[1] === 'demo-crowd') {
    const admin = await requireAdmin(request);
    const { recordAudit } = await import('../../adminInsights');
    if (method === 'POST' && parts[2]) await recordAudit('admin', `demo_crowd_${parts[2]}`, admin);
    const engine = await import('../../demoCrowdEngine');
    const noStore = { 'Cache-Control': 'private, no-store' };
    if (parts.length === 2 && method === 'GET') return json(await engine.demoCrowdStatus(), 200, noStore);
    if (parts.length === 3 && parts[2] === 'seed' && method === 'POST') return json(await engine.seedDemoCrowd(), 200, noStore);
    if (parts.length === 3 && parts[2] === 'tick' && method === 'POST') {
      const tick = await engine.runDemoTick({ force: true, maxActions: 4 });
      return json({ ...tick, status: await engine.demoCrowdStatus() }, 200, noStore);
    }
    if (parts.length === 3 && parts[2] === 'remove' && method === 'POST') {
      const b = await body(request, 512);
      if (b.confirm !== 'REMOVE') return json({ error: 'Confirmation missing.' }, 400);
      const removed = await engine.removeDemoCrowd();
      return json({ ...removed, status: await engine.demoCrowdStatus() }, 200, noStore);
    }
  }

  // ─── Announcement email (admins only): stats, preview, test, send a batch, retry failures ───
  if (parts[0] === 'admin' && parts[1] === 'announce') {
    const admin = await requireAdmin(request);
    if (method === 'POST' && parts[2]) await import('../../adminInsights').then((m) => m.recordAudit('admin', `announce_${parts[2]}`, admin));
    const a = await import('../../announce');
    const { deliverAnnouncement } = await import('../../mailer');
    const origin = (process.env.APP_ORIGIN || new URL(request.url).origin).replace(/\/$/, '');
    const noStore = { 'Cache-Control': 'private, no-store' };
    if (parts.length === 2 && method === 'GET') return json({ ...(await a.campaignStats()), setup: a.mailSetup(), sends: await a.campaignSends() }, 200, noStore);
    if (parts.length === 3 && parts[2] === 'preview' && method === 'GET') {
      return new Response(a.previewHtml(origin, (admin.displayName || admin.name || 'Asha').split(' ')[0]), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'" } });
    }
    if (parts.length === 3 && parts[2] === 'test' && method === 'POST') {
      const ok = await a.sendTest(deliverAnnouncement, origin, { email: admin.email, name: admin.displayName || admin.name || '' });
      return json({ ok, to: admin.email }, ok ? 200 : 502, noStore);
    }
    if (parts.length === 3 && parts[2] === 'send' && method === 'POST') {
      const b = await body(request, 512);
      if (b.confirm !== 'SEND') return json({ error: 'Confirmation missing.' }, 400);
      return json(await a.sendBatch(deliverAnnouncement, origin, { limit: 20 }), 200, noStore);
    }
    if (parts.length === 3 && parts[2] === 'retry' && method === 'POST') return json({ reset: await a.retryFailed() }, 200, noStore);
  }

  // ─── One-click unsubscribe from product news: GET (link) or POST (List-Unsubscribe-Post) ───
  if (parts[0] === 'email' && parts[1] === 'unsubscribe' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
    const { unsubscribe } = await import('../../announce');
    const ok = await unsubscribe(String(query.get('t') || ''));
    if (method === 'POST') return json({ ok }, ok ? 200 : 404);
    const page = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · CinePulse</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0e12;color:#f4f6f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;text-align:center;padding:24px}main{max-width:420px}h1{font-size:26px;margin:0 0 10px}p{color:#9db0a8;line-height:1.6}a{display:inline-block;margin-top:14px;padding:12px 22px;border-radius:12px;background:#b3f3d5;color:#0f2a1d;font-weight:800;text-decoration:none}</style></head><body><main><h1>${title}</h1><p>${text}</p><a href="/">Back to CinePulse</a></main></body></html>`;
    return new Response(ok ? page('You’re unsubscribed', 'You won’t get product news from CinePulse anymore. Account emails such as sign-in codes and reminders you turned on still arrive. You can switch product news back on in your profile → Privacy → Notifications.') : page('Link not recognised', 'This unsubscribe link is invalid or has expired. You can turn product news off in your profile → Privacy → Notifications.'),
      { status: ok ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  // ─── Moderation queue: GET /api/admin/reports, POST /api/admin/reports/resolve ───
  if (parts[0] === 'admin' && parts[1] === 'reports') {
    const admin = await requireAdmin(request);
    const m = await import('../../moderation');
    if (parts.length === 2 && method === 'GET') return json({ reports: await m.listOpenReports() }, 200, { 'Cache-Control': 'private, no-store' });
    if (parts.length === 3 && parts[2] === 'resolve' && method === 'POST') {
      const b = await body(request, 2048);
      // Resolve first (it validates the action and target), then record what was actually done.
      const result = await m.resolveReports(admin.email, b);
      await import('../../adminInsights').then((x) => x.recordAudit('admin', `report_${String(b.action)}`, admin, `${String(b.targetType).slice(0, 20)}:${String(b.targetId).slice(0, 120)}`));
      return json(result);
    }
  }

  // ─── Track X: Admin AI Community Dashboard ──────────────────────────────────
  if (parts[0] === 'admin' && parts[1] === 'ai-community' && parts.length === 2) {
    await requireAdmin(request);
    if (method === 'GET') {
      const { isAiCommunityEnabled } = await import('../../ai/config');
      const { db } = await import('../../db');
      const d = db();
      const enabled = await isAiCommunityEnabled();
      const readyQueue = (await d.get("SELECT COUNT(*) as count FROM ai_content_queue WHERE status = 'ready'")) as any;
      const publishedQueue = (await d.get("SELECT COUNT(*) as count FROM ai_content_queue WHERE status = 'published'")) as any;
      const rejectedQueue = (await d.get("SELECT COUNT(*) as count FROM ai_content_queue WHERE status = 'rejected'")) as any;
      const recentActions = (await d.all('SELECT * FROM ai_activity_log ORDER BY created_at DESC LIMIT 100')) as any[];

      return json({
        enabled,
        queue: {
          ready: readyQueue?.count || 0,
          published: publishedQueue?.count || 0,
          rejected: rejectedQueue?.count || 0,
        },
        recentActions,
      });
    }

    if (method === 'POST') {
      const { setAiCommunityPaused } = await import('../../ai/config');
      const b = (await body(request)) as any;
      const paused = Boolean(b.paused);
      await setAiCommunityPaused(paused);
      return json({ ok: true, paused });
    }
  }
  return null;
}
