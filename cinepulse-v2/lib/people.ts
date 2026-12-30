/**
 * Follow cast & crew. A member follows an actor, director, writer or composer; their page lists
 * everything those people have coming, and a daily check tells followers when a new project appears.
 *
 * Everything comes from TMDB credits. `people_watch.known_json` holds the title ids a person was
 * credited on at the last check, so "new" means a credit TMDB did not have then, never a guess.
 */
import { db, now } from './db';
import { isInTheWorks, personProjects, type PersonProjects } from './catalog';
import { bad } from './errors';
import type { PersonCredit } from './types';

export const FOLLOWS_MAX = 200;
const CHECK_EVERY_MS = 20 * 3_600_000;

export interface FollowedPerson { id: number; name: string; profilePath: string | null; department: string; followedAt: string; upcoming: number }
export interface UpcomingProject extends PersonCredit { people: Array<{ id: number; name: string; profilePath: string | null; role: string }> }

const parse = <T,>(json: string | null | undefined, fallback: T): T => { try { return JSON.parse(json || '') as T; } catch { return fallback; } };
const slim = (c: PersonCredit): PersonCredit => ({ id: c.id, title: c.title, character: c.character, job: c.job, poster: c.poster, releaseDate: c.releaseDate, mediaType: c.mediaType });
const roleOf = (c: PersonCredit) => c.job || (c.character ? `as ${c.character}` : 'Cast');

export function personIdOf(raw: unknown): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1 || id > 2_000_000_000) throw bad('Invalid person id');
  return id;
}

async function saveWatch(p: PersonProjects, stamp: string): Promise<void> {
  await db().run(
    `INSERT INTO people_watch (person_id, name, profile_path, department, known_json, projects_json, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(person_id) DO UPDATE SET name = excluded.name, profile_path = excluded.profile_path, department = excluded.department,
       known_json = excluded.known_json, projects_json = excluded.projects_json, checked_at = excluded.checked_at`,
    String(p.id), p.name, p.profilePath, p.department, JSON.stringify(p.allIds), JSON.stringify(p.projects.slice(0, 30).map(slim)), stamp,
  );
}

export async function followPerson(userId: string, personId: number): Promise<{ following: boolean; followers: number }> {
  const d = db();
  const count = Number(((await d.get('SELECT COUNT(*) AS n FROM person_follows WHERE user_id = ?', userId)) as any)?.n || 0);
  if (count >= FOLLOWS_MAX) throw bad(`You can follow up to ${FOLLOWS_MAX} people`);
  const id = String(personId);
  const watched = await d.get(
    'SELECT EXISTS (SELECT 1 FROM person_follows f WHERE f.person_id = w.person_id) AS followed FROM people_watch w WHERE w.person_id = ?', id,
  ) as { followed: unknown } | undefined;
  // While someone already follows this person the baseline stays as it is: retaking it here could
  // swallow a project they have not been told about yet. Otherwise it may be months old, so a new
  // follower would get "new" alerts for old news.
  if (!watched || !(watched.followed === true || Number(watched.followed) === 1)) await saveWatch(await personProjects(personId), now());
  await d.run('INSERT INTO person_follows (user_id, person_id, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id, person_id) DO NOTHING', userId, id, now());
  return { following: true, followers: await followerCount(personId) };
}

export async function unfollowPerson(userId: string, personId: number): Promise<{ following: boolean; followers: number }> {
  await db().run('DELETE FROM person_follows WHERE user_id = ? AND person_id = ?', userId, String(personId));
  return { following: false, followers: await followerCount(personId) };
}

async function followerCount(personId: number): Promise<number> {
  return Number(((await db().get('SELECT COUNT(*) AS n FROM person_follows WHERE person_id = ?', String(personId))) as any)?.n || 0);
}

export async function followState(viewerId: string | null, personId: number): Promise<{ following: boolean; followers: number }> {
  const [mine, followers] = await Promise.all([
    viewerId ? db().get('SELECT 1 AS yes FROM person_follows WHERE user_id = ? AND person_id = ?', viewerId, String(personId)) : null,
    followerCount(personId),
  ]);
  return { following: Boolean(mine), followers };
}

/** People a member follows, plus one date-ordered line-up of what those people have coming. */
export async function followedPeople(userId: string): Promise<{ people: FollowedPerson[]; projects: UpcomingProject[] }> {
  const rows = (await db().all(
    `SELECT f.created_at, w.person_id, w.name, w.profile_path, w.department, w.projects_json
     FROM person_follows f JOIN people_watch w ON w.person_id = f.person_id
     WHERE f.user_id = ? ORDER BY f.created_at DESC`,
    userId,
  )) as Array<{ created_at: string; person_id: string; name: string; profile_path: string | null; department: string | null; projects_json: string }>;
  const today = new Date().toISOString().slice(0, 10);
  const projects = new Map<string, UpcomingProject>();
  const people = rows.map((r) => {
    const mine = parse<PersonCredit[]>(r.projects_json, []).filter((c) => c.releaseDate && c.releaseDate >= today);
    const person = { id: Number(r.person_id), name: r.name, profilePath: r.profile_path };
    for (const c of mine) {
      const entry = projects.get(c.id) ?? { ...slim(c), people: [] };
      entry.people.push({ ...person, role: roleOf(c) });
      projects.set(c.id, entry);
    }
    return { ...person, department: r.department || 'Acting', followedAt: r.created_at, upcoming: mine.length };
  });
  return { people, projects: [...projects.values()].sort((a, b) => a.releaseDate!.localeCompare(b.releaseDate!)).slice(0, 80) };
}

export interface PersonAlertResult { checked: number; failed: number; found: number; notified: number }
export interface PersonAlertOptions {
  limit?: number;
  /** Stop starting new checks after this time (ms since epoch). */
  deadline?: number;
  at?: Date;
  /** Injected in tests. */
  load?: (personId: number) => Promise<PersonProjects>;
  inTheWorks?: (titleId: string) => Promise<boolean>;
}

/**
 * Daily: re-reads the people checked longest ago and tells their followers about new projects.
 * A member hears about a title once, even when they follow several people in it.
 */
export async function runPersonAlerts(options: PersonAlertOptions = {}): Promise<PersonAlertResult> {
  const d = db();
  const at = options.at ?? new Date();
  const stamp = at.toISOString();
  const load = options.load ?? ((id: number) => personProjects(id, { refresh: true }));
  const inTheWorks = options.inTheWorks ?? isInTheWorks;
  const result: PersonAlertResult = { checked: 0, failed: 0, found: 0, notified: 0 };
  const rows = (await d.all(
    `SELECT w.person_id, w.known_json FROM people_watch w
     WHERE w.checked_at < ? AND EXISTS (SELECT 1 FROM person_follows f WHERE f.person_id = w.person_id)
     ORDER BY w.checked_at ASC LIMIT ?`,
    new Date(at.getTime() - CHECK_EVERY_MS).toISOString(), options.limit ?? 60,
  )) as { person_id: string; known_json: string }[];

  for (const row of rows) {
    if (options.deadline && Date.now() > options.deadline) break;
    let current: PersonProjects;
    try { current = await load(Number(row.person_id)); } catch { result.failed++; continue; }
    result.checked++;
    const known = new Set(parse<string[]>(row.known_json, []));
    const fresh = current.projects.filter((c) => !known.has(c.id));
    // An undated credit is either just announced or an old obscure title: TMDB's status tells which.
    // Those not confirmed stay out of the known set and are looked at again next time.
    const undated = current.undated.filter((c) => !known.has(c.id));
    const waiting = new Set(undated.map((c) => c.id));
    for (const c of undated.slice(0, 12)) if (await inTheWorks(c.id)) { fresh.push(c); waiting.delete(c.id); }

    if (fresh.length) {
      result.found += fresh.length;
      const followers = (await d.all('SELECT user_id FROM person_follows WHERE person_id = ?', row.person_id)) as { user_id: string }[];
      for (const project of fresh) {
        for (const f of followers) {
          const claim = await d.run(
            `INSERT INTO person_alerts (user_id, title_id, person_id, person_name, title_json, created_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, title_id) DO NOTHING`,
            f.user_id, project.id, row.person_id, current.name, JSON.stringify(slim(project)), stamp,
          );
          if (!claim.changes) continue;
          await d.run(
            `INSERT INTO notifications (user_id, actor_id, type, target_type, target_id, created_at) VALUES (?, ?, 'person_project', 'title', ?, ?)`,
            f.user_id, f.user_id, project.id, stamp,
          );
          result.notified++;
        }
      }
    }
    // Saved last: if this run dies half way, the next one finds the same projects again and
    // person_alerts keeps anyone from hearing twice.
    await saveWatch({ ...current, allIds: current.allIds.filter((id) => !waiting.has(id)) }, stamp);
  }
  return result;
}
