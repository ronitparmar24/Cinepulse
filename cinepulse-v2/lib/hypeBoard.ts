/**
 * Hype Radar: which upcoming titles are gaining or losing attention.
 *
 * Every day each upcoming title's TMDB popularity (TMDB's own measure of page views, watchlist
 * adds, votes and searches) is recorded once in hype_snapshots. Momentum is the change against
 * the reading about a week earlier. Nothing is estimated or filled in: a title tracked for less
 * than a day has no momentum yet, and the board says when tracking started.
 *
 * Readings are taken by the daily cron and, as a fallback, the first time the board is opened on
 * a given day (the catalog list it needs is already fetched, so that costs no extra API calls).
 */
import { catalog } from './catalog';
import { db } from './db';
import { saveSnapshot } from './cron/snapshotHype';
import { runAfterResponse } from './background';
import type { Title } from './types';

export interface HypeItem {
  id: string;
  title: string;
  mediaType: Title['mediaType'];
  poster: string | null;
  backdrop: string | null;
  releaseDate: string | null;
  genres: string[];
  /** TMDB popularity right now. */
  popularity: number;
  /** 0–100: where this title sits among everything on the board today (100 = most popular). */
  heat: number;
  /** % change against the reading ~7 days earlier (or the oldest one we have); null until 2 readings. */
  momentum: number | null;
  /** Days between the two readings momentum compares. */
  momentumDays: number;
  /** Daily readings, oldest first, scaled 0–100 within this title (for the sparkline). */
  spark: number[];
}

export interface HypeBoard {
  generatedAt: string;
  /** First day any title on the board was recorded, or null if this is day one. */
  trackingSince: string | null;
  hottest: HypeItem[];
  rising: HypeItem[];
  cooling: HypeItem[];
}

const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);
const dayOffset = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

/** Upcoming titles from the catalog (popularity-ranked pages, de-duplicated). */
export async function upcomingTitles(pages = 3): Promise<Title[]> {
  const lists = await Promise.all(
    Array.from({ length: pages }, (_, i) => catalog({ media: 'all', collection: 'upcoming', page: i + 1 }).then((r) => r.items).catch(() => [] as Title[])),
  );
  const seen = new Set<string>();
  const out: Title[] = [];
  for (const t of lists.flat()) {
    if (seen.has(t.id) || t.status !== 'upcoming' || !(Number(t.popularity) > 0)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** Records today's popularity for these titles (one row per title per day; repeats are ignored). */
export async function recordPopularityPulse(items?: Title[]): Promise<{ recorded: number }> {
  const list = items ?? (await upcomingTitles());
  const day = today();
  let recorded = 0;
  for (const t of list) {
    if (await saveSnapshot(t.id, `${day}T00:00:00.000Z`, { tmdbPopularity: Number(t.popularity) || null, tmdbVoteCount: t.voteCount ?? null }, { pulse: true })) recorded++;
  }
  return { recorded };
}

/** Pure: momentum, heat and sparkline from the readings (exported for tests). */
export function scoreHype(
  items: Array<Pick<Title, 'id' | 'title' | 'mediaType' | 'poster' | 'backdrop' | 'releaseDate' | 'genres' | 'popularity'>>,
  history: Map<string, Array<{ day: string; popularity: number }>>,
  todayKey = today(),
): HypeItem[] {
  const pops = items.map((t) => Number(t.popularity) || 0).sort((a, b) => a - b);
  const heatOf = (p: number) => {
    if (pops.length < 2) return 100;
    let below = 0;
    for (const x of pops) if (x < p) below++;
    return Math.round((below / (pops.length - 1)) * 100);
  };
  return items.map((t) => {
    const now = Number(t.popularity) || 0;
    // Readings by day, with today's live value standing in for a reading not recorded yet.
    const readings = [...(history.get(t.id) ?? [])].filter((r) => r.popularity > 0).sort((a, b) => a.day.localeCompare(b.day));
    if (!readings.length || readings[readings.length - 1].day !== todayKey) readings.push({ day: todayKey, popularity: now });
    else readings[readings.length - 1] = { day: todayKey, popularity: now };

    let momentum: number | null = null;
    let momentumDays = 0;
    if (readings.length >= 2) {
      const target = Date.parse(`${todayKey}T00:00:00Z`) - 7 * DAY;
      // The reading closest to a week ago (never today's).
      const earlier = readings.slice(0, -1).reduce((best, r) => (Math.abs(Date.parse(`${r.day}T00:00:00Z`) - target) < Math.abs(Date.parse(`${best.day}T00:00:00Z`) - target) ? r : best));
      momentumDays = Math.max(1, Math.round((Date.parse(`${todayKey}T00:00:00Z`) - Date.parse(`${earlier.day}T00:00:00Z`)) / DAY));
      momentum = Math.round(((now - earlier.popularity) / Math.max(earlier.popularity, 1)) * 1000) / 10;
    }
    const vals = readings.slice(-14).map((r) => r.popularity);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const spark = vals.map((v) => (hi === lo ? 50 : Math.round(((v - lo) / (hi - lo)) * 100)));
    return {
      id: t.id, title: t.title, mediaType: t.mediaType, poster: t.poster, backdrop: t.backdrop,
      releaseDate: t.releaseDate, genres: t.genres ?? [], popularity: Math.round(now * 10) / 10,
      heat: heatOf(now), momentum, momentumDays, spark,
    };
  });
}

export async function getHypeBoard(): Promise<HypeBoard> {
  const items = await upcomingTitles();
  const ids = items.map((t) => t.id);
  const history = new Map<string, Array<{ day: string; popularity: number }>>();
  let trackingSince: string | null = null;
  let recordedToday = 0;
  if (ids.length) {
    const rows = (await db().all(
      `SELECT title_id, substr(taken_at, 1, 10) AS day, tmdb_popularity AS popularity FROM hype_snapshots
       WHERE taken_at >= ? AND title_id IN (${ids.map(() => '?').join(',')}) ORDER BY taken_at`,
      dayOffset(21), ...ids,
    ).catch(() => [])) as Array<{ title_id: string; day: string; popularity: number | null }>;
    for (const r of rows) {
      if (r.popularity == null) continue;
      if (!trackingSince || r.day < trackingSince) trackingSince = r.day;
      if (r.day === today()) recordedToday++;
      const list = history.get(r.title_id) ?? [];
      list.push({ day: r.day, popularity: Number(r.popularity) });
      history.set(r.title_id, list);
    }
  }
  // Fallback reading for today (the cron normally does this), after the response.
  if (items.length && recordedToday < items.length / 2) runAfterResponse('hype pulse', () => recordPopularityPulse(items));

  const scored = scoreHype(items, history);
  const byMomentum = scored.filter((x) => x.momentum !== null);
  return {
    generatedAt: new Date().toISOString(),
    trackingSince: trackingSince && trackingSince < today() ? trackingSince : null,
    hottest: [...scored].sort((a, b) => b.popularity - a.popularity).slice(0, 12),
    rising: byMomentum.filter((x) => (x.momentum ?? 0) > 0).sort((a, b) => (b.momentum ?? 0) - (a.momentum ?? 0)).slice(0, 10),
    cooling: byMomentum.filter((x) => (x.momentum ?? 0) < 0).sort((a, b) => (a.momentum ?? 0) - (b.momentum ?? 0)).slice(0, 10),
  };
}
