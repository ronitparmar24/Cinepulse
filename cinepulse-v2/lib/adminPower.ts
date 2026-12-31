/**
 * Admin console, part three: the "needs attention" inbox, bulk member actions, members CSV, private
 * notes on a member, and growth (this period against the last one, the sign-up funnel, weekly
 * retention). Everything is counted live from the database; anything that changes data is audited.
 */
import { randomUUID } from 'node:crypto';
import { db, now, realUsersOnly } from './db';
import { bad } from './errors';
import { recordAudit } from './adminInsights';
import { csv, listMembers, setSuspended, signOutEverywhere } from './adminConsole';
import { partialIntegrations } from './adminExtras';
import { pendingVerifications, setVerified } from './verification';

type Admin = { id: string; email?: string | null };
const DAY_MS = 86_400_000;
const num = (v: unknown) => Number(v || 0);

// ─── Needs attention ─────────────────────────────────────────────────────────

export interface AttentionItem { key: string; tone: 'urgent' | 'warn' | 'info'; title: string; detail: string; tab?: 'verification' | 'system' | 'members' | 'content'; href?: string }

const SLOW_MS = 800;

/** What is waiting for an admin right now. Empty means nothing is. */
export async function getAttention() {
  const d = db();
  const t0 = Date.now();
  await d.get('SELECT 1 AS ok');
  const latency = Date.now() - t0;
  const [reports, pending, failed] = await Promise.all([
    d.get<{ items: number; oldest: string | null }>("SELECT COUNT(DISTINCT target_type || ':' || target_id) AS items, MIN(created_at) AS oldest FROM content_reports WHERE resolved_at IS NULL"),
    pendingVerifications(),
    d.get<{ n: number }>("SELECT COUNT(*) AS n FROM email_campaign_sends WHERE status = 'failed'"),
  ]);
  const items: AttentionItem[] = [];
  const openReports = num(reports?.items);
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  if (openReports) {
    const waiting = reports?.oldest ? Math.floor((Date.now() - Date.parse(reports.oldest)) / DAY_MS) : 0;
    items.push({ key: 'reports', tone: 'urgent', title: `${plural(openReports, 'reported post')} to review`, detail: waiting >= 1 ? `The oldest has waited ${plural(waiting, 'day')}` : 'Reported today', href: '/admin/reports' });
  }
  if (pending) items.push({ key: 'verification', tone: 'urgent', title: `${plural(pending, 'verification request')} waiting`, detail: 'Approve or decline the blue tick', tab: 'verification' });
  if (num(failed?.n)) items.push({ key: 'email', tone: 'warn', title: `${plural(num(failed?.n), 'announcement email')} failed`, detail: 'Retry them from Announce', href: '/admin/announce' });
  for (const p of partialIntegrations()) items.push({ key: `setup-${p.key}`, tone: 'warn', title: `${p.label} is half set up`, detail: `Missing: ${p.missing.join(', ')}`, tab: 'system' });
  if (latency > SLOW_MS) items.push({ key: 'database', tone: 'warn', title: 'The database is answering slowly', detail: `A simple question took ${latency} ms`, tab: 'system' });
  return { items, counts: { reports: openReports, verification: pending }, checkedAt: now() };
}

// ─── Members: bulk actions and CSV ───────────────────────────────────────────

const BULK = ['verify', 'unverify', 'suspend', 'unsuspend', 'signout'] as const;
export const BULK_MAX = 50;

/** One action on up to 50 members. Each is checked and audited like a single action; one refusal doesn't stop the rest. */
export async function bulkMembers(admin: Admin, input: Record<string, unknown>) {
  const action = BULK.find((a) => a === input.action);
  if (!action) throw bad('Unknown action');
  const ids = [...new Set(Array.isArray(input.ids) ? input.ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 120) : [])];
  if (!ids.length) throw bad('Pick at least one member');
  if (ids.length > BULK_MAX) throw bad(`Up to ${BULK_MAX} members at a time`);
  const failed: Array<{ id: string; error: string }> = [];
  let done = 0;
  for (const id of ids) {
    try {
      if (action === 'verify' || action === 'unverify') await setVerified(admin, id, action === 'verify');
      else if (action === 'signout') await signOutEverywhere(admin, id);
      else await setSuspended(admin, id, action === 'suspend', input.reason);
      done++;
    } catch (e) {
      failed.push({ id, error: e instanceof Error ? e.message : 'Failed' });
    }
  }
  return { ok: failed.length === 0, done, failed };
}

/** The member list as a spreadsheet, with the same search and filters as the screen. */
export async function membersCsv(admin: Admin, opts: { q?: string | null; sort?: string | null; status?: string | null }) {
  const rows: Awaited<ReturnType<typeof listMembers>>['members'] = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const page = await listMembers({ ...opts, offset, limit: 100 });
    rows.push(...page.members);
    if (!page.hasMore) break;
  }
  await recordAudit('admin', 'members_exported', admin, null, { rows: rows.length });
  return csv(
    ['username', 'name', 'email', 'joined', 'sign_in', 'status', 'verified', 'reviews', 'calls', 'followers', 'last_seen'],
    rows.map((m) => [m.username, m.name, m.email, m.createdAt, m.google ? 'Google' : 'Email', m.suspended ? 'suspended' : 'active', m.verified ? 'yes' : 'no', m.reviews, m.calls, m.followers, m.lastSeen ? new Date(m.lastSeen).toISOString() : '']),
  );
}

// ─── Private notes ───────────────────────────────────────────────────────────

export async function memberNotes(id: string) {
  const rows = await db().all<any>('SELECT id, author_email, body, created_at FROM admin_notes WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50', id);
  return { notes: rows.map((n) => ({ id: n.id as string, author: (n.author_email as string) || 'Admin', body: n.body as string, at: n.created_at as string })) };
}

export async function addNote(admin: Admin, id: string, input: Record<string, unknown>) {
  const text = typeof input.body === 'string' ? input.body.trim() : '';
  if (!text) throw bad('Write something first');
  if (text.length > 1000) throw bad('Keep notes under 1,000 characters');
  if (!(await db().get('SELECT 1 AS ok FROM users WHERE id = ?', id))) throw bad('Member not found');
  await db().run('INSERT INTO admin_notes (id, user_id, author_id, author_email, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', randomUUID(), id, admin.id, admin.email ?? null, text, now());
  await recordAudit('admin', 'member_note_added', admin, `user:${id}`);
  return memberNotes(id);
}

export async function removeNote(admin: Admin, id: string, noteId: string) {
  const res = await db().run('DELETE FROM admin_notes WHERE id = ? AND user_id = ?', noteId, id);
  if (res.changes) await recordAudit('admin', 'member_note_removed', admin, `user:${id}`);
  return memberNotes(id);
}

// ─── Growth ──────────────────────────────────────────────────────────────────

const COHORT_WEEKS = 6;

/** This period against the one before it, the sign-up funnel, and how many visitors come back each week. */
export async function getGrowth(rangeDays = 30, nowMs = Date.now()) {
  const d = db();
  const days = [7, 30, 90].includes(rangeDays) ? rangeDays : 30;
  const iso = (ms: number) => new Date(ms).toISOString();
  const day = (ms: number) => iso(ms).slice(0, 10);
  const since = iso(nowMs - days * DAY_MS), before = iso(nowMs - 2 * days * DAY_MS);
  const dayFrom = day(nowMs - (days - 1) * DAY_MS), dayBefore = day(nowMs - (2 * days - 1) * DAY_MS);
  const real = realUsersOnly('u');
  const pair = (table: string, owner: string, extra = '') =>
    d.get<{ cur: number; prev: number }>(
      `SELECT SUM(CASE WHEN x.created_at >= ? THEN 1 ELSE 0 END) AS cur, SUM(CASE WHEN x.created_at < ? THEN 1 ELSE 0 END) AS prev
       FROM ${table} x JOIN users u ON u.id = x.${owner} WHERE x.created_at >= ? AND ${real}${extra}`, since, since, before);

  // Rolling 7-day blocks: block 0 is the last 7 days, block 1 the 7 before that, and so on.
  const block = (column: string) => `CASE ${Array.from({ length: COHORT_WEEKS }, (_, i) => `WHEN ${column} >= '${day(nowMs - (i * 7 + 6) * DAY_MS)}' THEN ${i}`).join(' ')} ELSE ${COHORT_WEEKS} END`;
  const [visitors, signups, reviews, calls, follows, funnel, cohorts, tracked] = await Promise.all([
    d.get<{ cur: number; prev: number }>(
      `SELECT (SELECT COUNT(DISTINCT visitor_id) FROM visitor_days WHERE day >= ?) AS cur,
              (SELECT COUNT(DISTINCT visitor_id) FROM visitor_days WHERE day >= ? AND day < ?) AS prev`, dayFrom, dayBefore, dayFrom),
    pair('users', 'id'),
    pair('reviews', 'user_id'),
    pair('forecasts', 'user_id'),
    pair('follows', 'follower_id', " AND x.status = 'accepted'"),
    d.get<{ joined: number; acted: number; returned: number }>(
      `SELECT COUNT(*) AS joined,
              SUM(CASE WHEN EXISTS (SELECT 1 FROM library l WHERE l.user_id = u.id) OR EXISTS (SELECT 1 FROM reviews r WHERE r.user_id = u.id)
                         OR EXISTS (SELECT 1 FROM forecasts f WHERE f.user_id = u.id) OR EXISTS (SELECT 1 FROM follows fl WHERE fl.follower_id = u.id) THEN 1 ELSE 0 END) AS acted,
              SUM(CASE WHEN (SELECT COUNT(DISTINCT v.day) FROM visitor_days v WHERE v.user_id = u.id) >= 2 THEN 1 ELSE 0 END) AS returned
       FROM users u WHERE u.created_at >= ? AND ${real}`, since),
    d.all<{ cohort: number; seen: number; n: number }>(
      `SELECT x.cohort, x.seen, COUNT(DISTINCT x.visitor_id) AS n FROM (
         SELECT v.visitor_id, ${block('f.first_day')} AS cohort, ${block('v.day')} AS seen
         FROM visitor_days v JOIN (SELECT visitor_id, MIN(day) AS first_day FROM visitor_days GROUP BY visitor_id) f ON f.visitor_id = v.visitor_id
         WHERE v.day >= ?
       ) x WHERE x.cohort < ${COHORT_WEEKS} GROUP BY x.cohort, x.seen`, day(nowMs - (COHORT_WEEKS * 7 - 1) * DAY_MS)),
    d.get<{ first: string | null }>('SELECT MIN(day) AS first FROM visitor_days'),
  ]);

  const compare = (key: string, label: string, r: { cur: number; prev: number } | undefined, known = true) => {
    const cur = num(r?.cur), prev = num(r?.prev);
    // No honest percentage without a complete earlier period to compare with.
    return { key, label, now: cur, before: known ? prev : null, change: known && prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null };
  };
  const visitorsKnown = !!tracked?.first && tracked.first <= dayBefore;
  const at = (c: number, seen: number) => num((cohorts as any[]).find((r) => num(r.cohort) === c && num(r.seen) === seen)?.n);
  return {
    days,
    compare: [
      compare('visitors', 'Visitors', visitors, visitorsKnown), compare('signups', 'Sign-ups', signups), compare('reviews', 'Reviews', reviews),
      compare('calls', 'Calls', calls), compare('follows', 'Follows', follows),
    ],
    funnel: [
      { key: 'visitors', label: 'Visited', n: num(visitors?.cur) },
      { key: 'joined', label: 'Signed up', n: num(funnel?.joined) },
      { key: 'acted', label: 'Saved, reviewed, called or followed', n: num(funnel?.acted) },
      { key: 'returned', label: 'Came back another day', n: num(funnel?.returned) },
    ],
    // Oldest group first; weeks[0] is the week they first came.
    retention: Array.from({ length: COHORT_WEEKS }, (_, i) => COHORT_WEEKS - 1 - i).map((c) => {
      const size = at(c, c);
      return { from: day(nowMs - (c * 7 + 6) * DAY_MS), to: day(nowMs - c * 7 * DAY_MS), size, weeks: Array.from({ length: c + 1 }, (_, w) => (size ? Math.round((at(c, c - w) / size) * 100) : 0)) };
    }).filter((r) => r.size > 0),
    trackedSince: tracked?.first ?? null,
  };
}
