/**
 * "Leaving soon" alerts, like JustWatch: when a title on a member's watchlist is about to leave a
 * streaming service in their region (within a week), they get one in-app notification, e.g.
 * "Interstellar leaves Netflix on 12 Dec". Dates come only from availability_expiry, which holds
 * real expiry dates from the streaming-availability provider; nothing is estimated.
 *
 * Members who picked their services only hear about those services; members who picked none hear
 * about any service. Each (member, title, service, date) is announced once: it is claimed in
 * streaming_alerts (provider_id "leaving:<service>:<YYYY-MM-DD>") before the notification is sent.
 * Members who turned off watchlist alerts are skipped.
 */
import { db, now } from './db';
import { getReminderPrefs } from './reminders';
import { servicesForRegion } from './services';

export interface LeavingSoonResult { candidates: number; notified: number; skipped: number }

const DAY = 86_400_000;

/** Does an expiry row's service name belong to one of these service ids in the region? */
export function serviceMatches(serviceName: string, selected: string[], region: string): boolean {
  if (!selected.length) return true;
  const name = serviceName.toLowerCase().trim();
  return servicesForRegion(region).some((s) => selected.includes(s.id) && (s.name.toLowerCase() === name || s.aliases.some((a) => name === a || name.startsWith(`${a} `) || name.replace(/\s+/g, '') === a.replace(/\s+/g, ''))));
}

const niceDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const prettyService = (s: string) => s.replace(/(^|[\s-])\w/g, (m) => m.toUpperCase());

export async function runLeavingSoonAlerts(options: { withinDays?: number; at?: Date } = {}): Promise<LeavingSoonResult> {
  const d = db();
  const at = options.at ?? new Date();
  const until = new Date(at.getTime() + (options.withinDays ?? 7) * DAY).toISOString();
  const stamp = options.at ? at.toISOString() : now();
  const result: LeavingSoonResult = { candidates: 0, notified: 0, skipped: 0 };

  const rows = (await d.all(
    `SELECT l.user_id, l.title_id, l.title_json, COALESCE(u.region, 'IN') AS region, us.services, e.service, e.region AS expiry_region, e.expires_at
     FROM availability_expiry e
     JOIN library l ON l.title_id = e.title_id AND l.status = 'watchlist'
     JOIN users u ON u.id = l.user_id
     LEFT JOIN user_services us ON us.user_id = l.user_id
     WHERE e.expires_at >= ? AND e.expires_at <= ? AND COALESCE(u.is_demo, 0) = 0 AND COALESCE(u.is_ai, 0) = 0
     LIMIT 5000`,
    at.toISOString(), until,
  )) as Array<{ user_id: string; title_id: string; title_json: string; region: string; services: string | null; service: string; expiry_region: string; expires_at: string }>;

  const prefs = new Map<string, boolean>();
  for (const r of rows) {
    // Only expiries in the member's own region.
    if (String(r.expiry_region).toLowerCase() !== String(r.region).toLowerCase()) continue;
    let selected: string[] = [];
    try { selected = JSON.parse(r.services || '[]'); } catch { /* none picked */ }
    if (!serviceMatches(r.service, Array.isArray(selected) ? selected : [], r.region)) continue;
    result.candidates++;
    if (!prefs.has(r.user_id)) prefs.set(r.user_id, await getReminderPrefs(r.user_id).then((p) => p.watchlist).catch(() => true));
    if (!prefs.get(r.user_id)) { result.skipped++; continue; }
    const providerId = `leaving:${r.service.toLowerCase()}:${r.expires_at.slice(0, 10)}`;
    const claim = await d.run(
      `INSERT INTO streaming_alerts (user_id, title_id, provider_id, provider_name, title_json, checked_services, baseline, notified_at)
       VALUES (?, ?, ?, ?, ?, NULL, 0, ?) ON CONFLICT(user_id, title_id, provider_id) DO NOTHING`,
      r.user_id, r.title_id, providerId, `${prettyService(r.service)} on ${niceDate(r.expires_at)}`, r.title_json, stamp,
    );
    if (!claim.changes) continue; // already announced
    await d.run(
      `INSERT INTO notifications (user_id, actor_id, type, target_type, target_id, created_at) VALUES (?, ?, 'leaving_soon', 'title', ?, ?)`,
      r.user_id, r.user_id, `${r.title_id}|${providerId}`, stamp,
    );
    result.notified++;
  }
  return result;
}
