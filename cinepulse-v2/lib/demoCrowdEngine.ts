/**
 * Demo crowd engine: seed, ongoing "tick", removal and status for the labelled sample members
 * defined in lib/demoCrowd.ts.
 *
 * - Seeding is deterministic per seed string and idempotent: every row is keyed by persona +
 *   title + kind (natural primary keys, deterministic ids, or an existence check), so running it
 *   twice changes nothing and running it after a crash finishes the job.
 * - Content is written straight to the tables (not through the user-facing helpers), so demo
 *   activity never sends notifications or emails to anyone.
 * - Removal deletes every demo member and everything they created, plus the traces of that
 *   content elsewhere (likes and comments on demo reviews, follow events, reports…). Real
 *   members' own reviews, ratings and calls are never touched.
 */
import type { Title } from './types';
import { cacheGet, cacheSet, db, realUsersOnly } from './db';
import {
  DEMO_PASSWORD_HASH, DEMO_PERSONAS, demoAvatar, demoEmail, type DemoPersona,
} from './demoCrowd';
import {
  aiConfigured, aiReview, pick, rngFrom, templateCallReason, templateComment, templateReply, templateReview,
  type AiBudget, type CommentRelation, type Rng, type TitleFacts,
} from './demoCrowdText';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DEFAULT_SEED = 'cinepulse-demo-v1';
const LAST_TICK_KEY = 'demo_crowd:last_tick';
const tickKey = (day: string) => `demo_crowd:ticks:${day}`;

const CITY: Record<string, { region: string; tz: number }> = {
  Madrid: { region: 'ES', tz: 5.5 }, // lives in Bengaluru (see bio)
  Lagos: { region: 'NG', tz: 5.5 }, // lives in Bengaluru (see bio)
  Singapore: { region: 'SG', tz: 8 },
  Milan: { region: 'IT', tz: 1 },
  Osaka: { region: 'JP', tz: 9 },
  Austin: { region: 'US', tz: -6 },
  Nairobi: { region: 'KE', tz: 3 },
};
const placeOf = (p: DemoPersona) => CITY[p.city] || { region: 'IN', tz: 5.5 };

/** Local hours people tend to post at (evenings heavy, some lunch and late-night). */
const LOCAL_HOURS = [7, 8, 9, 12, 13, 14, 17, 18, 19, 20, 20, 21, 21, 21, 22, 22, 22, 23, 23, 0, 1];

function iso(ms: number): string { return new Date(ms).toISOString(); }

/** A realistic moment `daysAgo` days before now, at a plausible local hour for the persona. */
function momentDaysAgo(persona: DemoPersona, nowMs: number, daysAgo: number, rng: Rng): number {
  const tz = placeOf(persona).tz * HOUR;
  const local = nowMs - daysAgo * DAY + tz;
  const midnight = Math.floor(local / DAY) * DAY;
  let t = midnight + pick(rng, LOCAL_HOURS) * HOUR + Math.floor(rng() * 60) * MIN + Math.floor(rng() * 60) * 1000 - tz;
  if (t > nowMs - 10 * MIN) t -= DAY;
  return t;
}

/** A moment between `minMin` and `maxMin` minutes after `base`, never in the future. */
function after(base: number, minMin: number, maxMin: number, nowMs: number, rng: Rng): number {
  const t = base + (minMin + rng() * (maxMin - minMin)) * MIN;
  const ceiling = nowMs - (2 + rng() * 20) * MIN;
  return Math.max(base + MIN, Math.min(t, ceiling));
}

function overlap(a: string[], b: string[]): number {
  return a.filter((g) => b.includes(g)).length;
}

function affinity(persona: DemoPersona, t: Title): number {
  const likes = overlap(persona.genres, t.genres);
  const dislikes = overlap(persona.dislikes, t.genres);
  const pop = Math.min(1, (t.popularity || 20) / 200);
  return Math.max(0.15, 1 + likes * 1.6 - dislikes * 1.2 + pop);
}

function weightedSample<T>(items: T[], weight: (x: T) => number, n: number, rng: Rng): T[] {
  const pool = items.map((x) => ({ x, w: weight(x) }));
  const out: T[] = [];
  while (out.length < n && pool.length) {
    const total = pool.reduce((s, p) => s + p.w, 0);
    let r = rng() * total;
    let idx = 0;
    for (; idx < pool.length - 1; idx++) {
      r -= pool[idx]!.w;
      if (r <= 0) break;
    }
    out.push(pool[idx]!.x);
    pool.splice(idx, 1);
  }
  return out;
}

/** The persona's star rating for a title: TMDB score ± taste ± noise, in half stars. */
export function demoRating(persona: DemoPersona, t: Title, rng: Rng): number {
  const base = t.voteAverage ? t.voteAverage / 2 : 3.4;
  const like = overlap(persona.genres, t.genres) ? 0.35 : 0;
  const dislike = overlap(persona.dislikes, t.genres) ? -0.7 : 0;
  const noise = (rng() + rng() + rng() - 1.5) * 0.9;
  const r = Math.round((base + persona.ratingBias + like + dislike + noise) * 2) / 2;
  return Math.max(0.5, Math.min(5, r));
}

function factsOf(t: Title): TitleFacts {
  return {
    id: t.id,
    title: t.title,
    year: t.releaseDate ? t.releaseDate.slice(0, 4) : null,
    mediaType: t.mediaType === 'tv' ? 'tv' : 'movie',
    genres: t.genres || [],
    director: t.director || null,
    cast: (t.cast || []).map((c) => c.name).filter(Boolean).slice(0, 4),
    runtime: t.runtime ?? null,
    voteAverage: t.voteAverage ?? null,
    overview: t.overview || '',
    releaseDate: t.releaseDate,
    popularity: t.popularity ?? null,
  };
}

async function mapPool<T, R>(items: T[], size: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  }));
  return out;
}

function today(nowMs: number): string { return iso(nowMs).slice(0, 10); }

interface Pool { released: Title[]; upcoming: Title[]; all: Title[] }

async function loadPool(nowMs: number, titles?: Title[]): Promise<Pool> {
  let all = titles;
  if (!all) {
    const { catalog } = await import('./catalog');
    type Coll = 'trending' | 'upcoming' | 'top' | 'now-playing';
    const get = (collection: Coll, media: 'all' | 'movie' | 'tv', page = 1) =>
      catalog({ media, collection, page }).then((r) => r.items).catch(() => [] as Title[]);
    const lists = await Promise.all([
      get('trending', 'all'), get('trending', 'all', 2), get('now-playing', 'movie'), get('upcoming', 'movie'), get('upcoming', 'tv'), get('top', 'movie'),
    ]);
    all = lists.flat();
  }
  const seen = new Set<string>();
  const unique = all.filter((t) => t && t.id && !seen.has(t.id) && (seen.add(t.id), true));
  const day = today(nowMs);
  return {
    all: unique,
    released: unique.filter((t) => t.releaseDate && t.releaseDate <= day),
    upcoming: unique.filter((t) => t.releaseDate && t.releaseDate > day),
  };
}

/** Cast and director come from the details endpoint; fetch a bounded number (cached by catalog.ts). */
async function enrich(ids: string[], pool: Pool, limit: number): Promise<Map<string, TitleFacts>> {
  const byId = new Map(pool.all.map((t) => [t.id, t]));
  const facts = new Map<string, TitleFacts>();
  for (const t of pool.all) facts.set(t.id, factsOf(t));
  const wanted = ids.filter((id, i) => ids.indexOf(id) === i).slice(0, limit);
  const { titleById } = await import('./catalog');
  await mapPool(wanted, 4, async (id) => {
    try {
      const full = await titleById(id);
      const base = byId.get(id);
      facts.set(id, factsOf({
        ...base, ...full,
        genres: full.genres?.length ? full.genres : base?.genres || [],
        cast: full.cast?.length ? full.cast : base?.cast || [],
        director: full.director || base?.director || null,
        runtime: full.runtime ?? base?.runtime ?? null,
        voteAverage: full.voteAverage ?? base?.voteAverage ?? null,
      } as Title));
    } catch { /* list-level facts are enough for the templates */ }
  });
  return facts;
}

// ─── Writers (all idempotent) ───────────────────────────────────────────────

async function ensureDemoUsers(nowMs: number): Promise<void> {
  const d = db();
  for (const persona of DEMO_PERSONAS) {
    let username = persona.username;
    const taken = async (name: string) => Boolean(await d.get('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?) AND id <> ?', name, persona.id));
    if (await taken(username)) username = `${persona.username.slice(0, 15)}_demo`;
    for (let n = 2; await taken(username) && n < 50; n++) username = `${persona.username.slice(0, 14)}_demo${n}`;
    const place = placeOf(persona);
    await d.run(
      `INSERT INTO users (id, name, email, password_hash, created_at, username, display_name, bio, avatar_url,
         profile_visibility, is_verified, is_seed, is_ai, is_demo, region)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', 0, 1, 0, 1, ?)
       ON CONFLICT(id) DO UPDATE SET is_demo = 1, is_seed = 1, password_hash = excluded.password_hash, email = excluded.email,
         username = excluded.username, display_name = excluded.display_name, bio = excluded.bio, avatar_url = excluded.avatar_url`,
      persona.id, persona.displayName, demoEmail(persona.username), DEMO_PASSWORD_HASH, iso(nowMs - persona.joinedDaysAgo * DAY),
      username, persona.displayName, persona.bio, demoAvatar(persona.displayName, persona.username), place.region,
    );
    await d.run(
      `INSERT INTO privacy_settings (user_id, watchlist_visibility, diary_visibility, ratings_visibility, reviews_visibility, predictions_visibility, activity_visibility)
       VALUES (?, 'public', 'public', 'public', 'public', 'public', 'public') ON CONFLICT DO NOTHING`,
      persona.id,
    );
  }
}

async function addActivity(userId: string, type: string, targetType: string, targetId: string, metadata: Record<string, unknown>, at: number): Promise<boolean> {
  const d = db();
  if (await d.get('SELECT 1 FROM activity_events WHERE user_id = ? AND type = ? AND target_type = ? AND target_id = ?', userId, type, targetType, targetId)) return false;
  await d.run(
    `INSERT INTO activity_events (user_id, type, target_type, target_id, metadata, visibility, created_at) VALUES (?, ?, ?, ?, ?, 'public', ?)`,
    userId, type, targetType, targetId, JSON.stringify(metadata), iso(at),
  );
  return true;
}

async function writeWatch(persona: DemoPersona, t: Title, rating: number, at: number): Promise<boolean> {
  const d = db();
  const snapshot = JSON.stringify(t);
  const res = await d.run(
    `INSERT INTO diary_entries (id, user_id, title_id, title_json, watched_on, rating, rewatch, liked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?) ON CONFLICT DO NOTHING`,
    `demo:${persona.id}:${t.id}`, persona.id, t.id, snapshot, iso(at).slice(0, 10), rating, rating >= 4.5 ? 1 : 0, iso(at), iso(at),
  );
  await d.run(
    `INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?, ?, ?, 'watched', ?, ?)
     ON CONFLICT(user_id, title_id) DO UPDATE SET status = 'watched', rating = excluded.rating, updated_at = excluded.updated_at
     WHERE library.status = 'watchlist'`,
    persona.id, t.id, snapshot, rating, iso(at),
  );
  await addActivity(persona.id, 'watched', 'title', t.id, { titleName: t.title, poster: t.poster, rating }, at);
  return res.changes > 0;
}

async function writeWatchlist(persona: DemoPersona, t: Title, at: number, log: boolean): Promise<boolean> {
  const res = await db().run(
    `INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?, ?, ?, 'watchlist', NULL, ?) ON CONFLICT DO NOTHING`,
    persona.id, t.id, JSON.stringify(t), iso(at),
  );
  if (res.changes > 0 && log) await addActivity(persona.id, 'added_to_watchlist', 'title', t.id, { titleName: t.title, poster: t.poster }, at);
  return res.changes > 0;
}

async function writeCall(persona: DemoPersona, t: Title, choice: 'hit' | 'flop', confidence: number, reason: string, at: number): Promise<boolean> {
  const d = db();
  const res = await d.run(
    `INSERT INTO forecasts (user_id, title_id, choice, confidence, reason, created_at, updated_at, title_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    persona.id, t.id, choice, confidence, reason, iso(at), iso(at), JSON.stringify(t),
  );
  if (!res.changes) return false;
  await d.run(
    `INSERT INTO forecast_events (id, user_id, title_id, choice, confidence, reason, created_at, first_submission, release_date) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING`,
    `demo:${persona.id}:${t.id}`, persona.id, t.id, choice, confidence, reason, iso(at), t.releaseDate,
  );
  await addActivity(persona.id, 'made_call', 'title', t.id, { titleName: t.title, poster: t.poster, choice, confidence, reason }, at);
  return true;
}

async function reviewExists(userId: string, titleId: string): Promise<boolean> {
  return Boolean(await db().get('SELECT 1 FROM reviews WHERE user_id = ? AND title_id = ?', userId, titleId));
}

async function writeReview(persona: DemoPersona, t: Title, body: string, rating: number | null, kind: 'review' | 'first-impression', at: number): Promise<boolean> {
  const d = db();
  const res = await d.run(
    `INSERT INTO reviews (id, user_id, title_id, title_name, body, rating, spoiler, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT DO NOTHING`,
    `demo:${persona.id}:${t.id}`, persona.id, t.id, t.title, body, rating, kind, iso(at),
  );
  if (!res.changes) return false;
  await addActivity(persona.id, 'reviewed', 'title', t.id, { titleName: t.title, poster: t.poster, rating, spoiler: false, reviewBody: body, kind }, at);
  return true;
}

async function writeFollow(follower: DemoPersona, followeeId: string, at: number, log: boolean): Promise<boolean> {
  const res = await db().run(
    `INSERT INTO follows (follower_id, followee_id, status, created_at) VALUES (?, ?, 'accepted', ?) ON CONFLICT DO NOTHING`,
    follower.id, followeeId, iso(at),
  );
  if (res.changes > 0 && log) {
    const target = await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', followeeId);
    if (target) await addActivity(follower.id, 'followed', 'user', followeeId, { username: target.username }, at);
  }
  return res.changes > 0;
}

async function writeLike(userId: string, targetType: 'review' | 'comment', targetId: string, at: number): Promise<boolean> {
  const res = await db().run(
    `INSERT INTO likes (user_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    userId, targetType, targetId, iso(at),
  );
  return res.changes > 0;
}

async function findComment(userId: string, reviewId: string, parentId: number | null): Promise<number | null> {
  const d = db();
  const existing = parentId === null
    ? await d.get<{ id: number }>(`SELECT id FROM comments WHERE user_id = ? AND target_type = 'review' AND target_id = ? AND parent_id IS NULL`, userId, reviewId)
    : await d.get<{ id: number }>(`SELECT id FROM comments WHERE user_id = ? AND target_type = 'review' AND target_id = ? AND parent_id = ?`, userId, reviewId, parentId);
  return existing ? Number(existing.id) : null;
}

/**
 * One comment per persona per review (per thread level); returns the comment id, existing or new.
 * The text is only generated when the comment doesn't exist yet (no wasted AI calls on re-seeds).
 */
async function writeComment(userId: string, reviewId: string, body: string | (() => Promise<string>), at: number, parentId: number | null): Promise<{ id: number; created: boolean }> {
  const d = db();
  const existing = await findComment(userId, reviewId, parentId);
  if (existing !== null) return { id: existing, created: false };
  if (typeof body === 'function') body = await body();
  const row = await d.get<{ id: number }>(
    `INSERT INTO comments (user_id, target_type, target_id, body, created_at, parent_id) VALUES (?, 'review', ?, ?, ?, ?) RETURNING id`,
    userId, reviewId, body, iso(at), parentId,
  );
  return { id: Number(row?.id), created: true };
}

async function setFavourites(persona: DemoPersona, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db().run(
    `UPDATE users SET favorite_title_ids = ? WHERE id = ? AND (favorite_title_ids IS NULL OR favorite_title_ids = '' OR favorite_title_ids = '[]')`,
    JSON.stringify(ids.slice(0, 4)), persona.id,
  );
}

// ─── Seeding ────────────────────────────────────────────────────────────────

export interface DemoSeedOptions {
  /** Anchor for "the last few weeks" (tests pin it). */
  now?: Date;
  /** Same seed → same plan. */
  seed?: string;
  /** Catalog titles to use (default: trending + now playing + upcoming + top from the catalog). */
  titles?: Title[];
  /** Use the configured LLM providers for review/comment text (default: when a key is set, never in tests). */
  useAi?: boolean;
  /** Max LLM calls for this run (default 24). */
  aiBudget?: number;
}

interface PlannedReview { persona: DemoPersona; title: Title; rating: number | null; kind: 'review' | 'first-impression'; at: number; ai: boolean }

function aiDefault(): boolean {
  if (process.env.DEMO_CROWD_AI === '0' || process.env.DEMO_CROWD_AI === 'off') return false;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return false;
  return aiConfigured();
}

export interface DemoTextStats { ai: number; template: number; provider: string | null }

async function generateReviewText(job: PlannedReview, facts: TitleFacts, budget: AiBudget, rng: Rng, stats: DemoTextStats, used?: Set<string>): Promise<string> {
  if (job.ai) {
    const text = await aiReview(job.persona, facts, job.rating, job.kind, budget, rng);
    if (text) { stats.ai++; stats.provider = budget.provider || stats.provider; return text; }
  }
  stats.template++;
  return templateReview(job.persona, facts, job.rating, rng, job.kind, used);
}

// Set when an admin removes the crowd, so the daily job never brings it back on its own.
const REMOVED_KEY = 'demo-crowd:removed';
const TEN_YEARS = 3650 * 24 * 60 * 60 * 1000;

export async function seedDemoCrowd(options: DemoSeedOptions = {}) {
  const nowMs = (options.now ?? new Date()).getTime();
  await cacheSet(REMOVED_KEY, null, 0);
  const seed = options.seed ?? DEFAULT_SEED;
  const useAi = options.useAi ?? aiDefault();
  // AI writes some of the reviews; it is time-boxed so a slow provider can't stall the request.
  const budget: AiBudget = { remaining: useAi ? Math.max(0, options.aiBudget ?? 24) : 0, used: 0, deadline: Date.now() + 40_000 };
  const reviewAiSlots = budget.remaining;
  const stats: DemoTextStats = { ai: 0, template: 0, provider: null };

  const pool = await loadPool(nowMs, options.titles);
  if (!pool.released.length && !pool.upcoming.length) throw new Error('No catalog titles are available to seed the demo crowd from.');
  await ensureDemoUsers(nowMs);

  const d = db();
  const reviewJobs: PlannedReview[] = [];
  const watchedBy = new Map<string, Map<string, number>>(); // titleId → personaId → rating

  for (const persona of DEMO_PERSONAS) {
    const rng = rngFrom(`${seed}|plan|${persona.id}`);
    // Watched + rated (diary), some written up as reviews.
    const watchedCount = Math.min(pool.released.length, 5 + Math.floor(rng() * 6));
    const watched = weightedSample(pool.released, (t) => affinity(persona, t), watchedCount, rng);
    const rated: Array<{ t: Title; rating: number }> = [];
    for (const t of watched) {
      const trng = rngFrom(`${seed}|watch|${persona.id}|${t.id}`);
      const rating = demoRating(persona, t, trng);
      const at = momentDaysAgo(persona, nowMs, 1 + trng() * 26, trng);
      await writeWatch(persona, t, rating, at);
      rated.push({ t, rating });
      if (!watchedBy.has(t.id)) watchedBy.set(t.id, new Map());
      watchedBy.get(t.id)!.set(persona.id, rating);
      if (trng() < persona.chattiness) reviewJobs.push({ persona, title: t, rating, kind: 'review', at: after(at, 40, 26 * 60, nowMs, trng), ai: false });
    }
    // Watchlist and calls on upcoming titles.
    const upcomingPicks = weightedSample(pool.upcoming, (t) => affinity(persona, t), Math.min(pool.upcoming.length, 2 + Math.floor(rng() * 4)), rng);
    for (const [i, t] of upcomingPicks.entries()) {
      const trng = rngFrom(`${seed}|upcoming|${persona.id}|${t.id}`);
      const at = momentDaysAgo(persona, nowMs, trng() * 24, trng);
      await writeWatchlist(persona, t, at, trng() < 0.5);
      if (i < 3 && trng() < 0.75) {
        const pHit = Math.max(0.1, Math.min(0.9, 0.25 + persona.optimism * 0.45 + overlap(persona.genres, t.genres) * 0.08 + Math.min(0.15, (t.popularity || 0) / 1000)));
        const choice = trng() < pHit ? 'hit' : 'flop';
        const confidence = 55 + Math.floor(trng() * 8) * 5;
        await writeCall(persona, t, choice, confidence, templateCallReason(persona, factsOf(t), choice, trng), after(at, 5, 3 * 24 * 60, nowMs, trng));
      }
      if (i < 2 && trng() < 0.2) reviewJobs.push({ persona, title: t, rating: null, kind: 'first-impression', at: after(at, 10, 2 * 24 * 60, nowMs, trng), ai: false });
    }
    // Favourite four: their best-rated watches, topped up from well-rated titles they'd like.
    const favs = rated.filter((r) => r.rating >= 4).sort((a, b) => b.rating - a.rating).map((r) => r.t.id);
    const extra = weightedSample(pool.released.filter((t) => !favs.includes(t.id) && (t.voteAverage || 0) >= 7), (t) => affinity(persona, t), 4, rng).map((t) => t.id);
    await setFavourites(persona, [...favs, ...extra].slice(0, 4));
  }

  // Follows between personas (taste overlap makes a follow more likely).
  for (const persona of DEMO_PERSONAS) {
    const rng = rngFrom(`${seed}|follows|${persona.id}`);
    const others = DEMO_PERSONAS.filter((o) => o.id !== persona.id);
    const picks = weightedSample(others, (o) => 0.4 + overlap(persona.genres, o.genres), 4 + Math.floor(rng() * 5), rng);
    for (const o of picks) await writeFollow(persona, o.id, momentDaysAgo(persona, nowMs, 3 + rng() * 25, rng), rng() < 0.2);
  }

  // Reviews: generate text only for ones that don't exist yet (AI first, within budget).
  const pending: PlannedReview[] = [];
  for (const job of reviewJobs) if (!(await reviewExists(job.persona.id, job.title.id))) pending.push(job);
  const order = pending.map((job, i) => ({ i, r: rngFrom(`${seed}|ai|${job.persona.id}|${job.title.id}`)() }))
    .sort((a, b) => (pending[a.i]!.persona.length === 'long' ? -0.3 : 0) + a.r - ((pending[b.i]!.persona.length === 'long' ? -0.3 : 0) + b.r));
  for (const { i } of order.slice(0, reviewAiSlots)) pending[i]!.ai = true;
  const facts = await enrich(pending.map((j) => j.title.id), pool, 40);
  const used = new Set<string>(); // keeps template sentences from repeating across reviews of a title
  const texts = await mapPool(pending, 6, (job) =>
    generateReviewText(job, facts.get(job.title.id) || factsOf(job.title), budget, rngFrom(`${seed}|text|${job.persona.id}|${job.title.id}`), stats, used));
  for (const [i, job] of pending.entries()) await writeReview(job.persona, job.title, texts[i]!, job.rating, job.kind, job.at);

  await socialPass({ seed, nowMs, facts, pool, stats, watchedBy });

  return { ...(await demoCrowdStatus()), text: { ...stats, aiCallsUsed: budget.used }, pool: { released: pool.released.length, upcoming: pool.upcoming.length } };
}

interface ReviewRow { id: string; user_id: string; title_id: string; title_name: string; body: string; rating: number | null; kind: string; created_at: string; is_demo: number }

function minimalFacts(r: ReviewRow): TitleFacts {
  return { id: r.title_id, title: r.title_name, year: null, mediaType: r.title_id.startsWith('tv-') ? 'tv' : 'movie', genres: [], director: null, cast: [], runtime: null, voteAverage: null, overview: '', releaseDate: null, popularity: null };
}

function relationFor(reviewRating: number | null, theirRating: number | undefined, kind = 'review'): CommentRelation {
  if (kind === 'first-impression') return 'hype';
  if (theirRating === undefined || reviewRating === null) return 'unseen';
  const diff = theirRating - Number(reviewRating);
  if (Math.abs(diff) <= 0.5) return 'agree';
  return diff > 0 ? 'higher' : 'lower';
}

/** Comments are short; templates keep them on-topic and never confused (two on one review never match). */
function commentText(commenter: DemoPersona, facts: TitleFacts, reviewId: string, relation: CommentRelation, rng: Rng, stats: DemoTextStats, used: Set<string>): string {
  stats.template++;
  return templateComment(commenter, facts, relation, rng, used, reviewId);
}

/** Likes, comments and replies: on demo reviews, and a few on real members' recent reviews. */
async function socialPass(ctx: { seed: string; nowMs: number; facts: Map<string, TitleFacts>; pool: Pool; stats: DemoTextStats; watchedBy: Map<string, Map<string, number>> }) {
  const d = db();
  const used = new Set<string>();
  const byId = new Map(DEMO_PERSONAS.map((p) => [p.id, p]));
  const titleOf = new Map(ctx.pool.all.map((t) => [t.id, t]));
  const select = `SELECT r.id, r.user_id, r.title_id, r.title_name, r.body, r.rating, r.kind, r.created_at, COALESCE(u.is_demo, 0) AS is_demo
    FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.hidden_at IS NULL`;
  const demoReviews = (await d.all<ReviewRow>(`${select} AND u.is_demo = 1 ORDER BY r.id`));
  const realReviews = (await d.all<ReviewRow>(`${select} AND ${realUsersOnly('u')} ORDER BY r.created_at DESC LIMIT 8`));

  const ratingOf = async (personaId: string, titleId: string): Promise<number | undefined> => {
    const known = ctx.watchedBy.get(titleId)?.get(personaId);
    if (known !== undefined) return known;
    const row = await d.get<{ rating: number | null }>(`SELECT rating FROM library WHERE user_id = ? AND title_id = ? AND status = 'watched'`, personaId, titleId);
    return row && row.rating !== null ? Number(row.rating) : undefined;
  };

  for (const review of [...demoReviews, ...realReviews]) {
    const rng = rngFrom(`${ctx.seed}|social|${review.user_id}|${review.title_id}`);
    const base = Date.parse(review.created_at) || ctx.nowMs - DAY;
    const t = titleOf.get(review.title_id);
    const facts = ctx.facts.get(review.title_id) || (t ? factsOf(t) : minimalFacts(review));
    const isDemoReview = Number(review.is_demo) === 1;
    const others = DEMO_PERSONAS.filter((p) => p.id !== review.user_id);
    const tasteFor = (p: DemoPersona) => 0.3 + overlap(p.genres, facts.genres) + (ctx.watchedBy.get(review.title_id)?.has(p.id) ? 1.5 : 0);

    // Likes.
    const likeCount = isDemoReview ? Math.floor(Math.pow(rng(), 1.6) * 8) : 1 + Math.floor(rng() * 3);
    for (const p of weightedSample(others, tasteFor, likeCount, rng)) await writeLike(p.id, 'review', review.id, after(base, 15, 3 * 24 * 60, ctx.nowMs, rng));

    // Comments (and a reply from the author on demo reviews).
    const strong = review.rating !== null && (Number(review.rating) <= 2.5 || Number(review.rating) >= 4.5);
    const pComment = isDemoReview ? (strong ? 0.55 : 0.38) : 0.6;
    if (rng() >= pComment) continue;
    const [commenter] = weightedSample(others, tasteFor, 1, rng);
    if (!commenter) continue;
    const relation = relationFor(review.rating, await ratingOf(commenter.id, review.title_id), review.kind);
    const commentAt = after(base, 45, 2 * 24 * 60, ctx.nowMs, rng);
    // Text uses its own random stream so thread decisions stay identical on every re-seed.
    const textRng = (who: string, level: string) => rngFrom(`${ctx.seed}|ctext|${who}|${review.id}|${level}`);
    const top = await writeComment(commenter.id, review.id, async () => commentText(commenter, facts, review.id, relation, textRng(commenter.id, 'top'), ctx.stats, used), commentAt, null);
    const author = byId.get(review.user_id);
    if (author && rng() < 0.55) {
      const replyAt = after(commentAt, 20, 20 * 60, ctx.nowMs, rng);
      const likeIt = rng() < 0.5;
      const likeAt = after(commentAt, 5, 600, ctx.nowMs, rng);
      await writeComment(author.id, review.id, async () => templateReply(author, facts, relation, textRng(author.id, 'reply')), replyAt, top.id);
      if (likeIt) await writeLike(author.id, 'comment', String(top.id), likeAt);
    }
    if (isDemoReview && rng() < 0.22) {
      const [second] = weightedSample(others.filter((p) => p.id !== commenter.id), tasteFor, 1, rng);
      if (second) {
        const rel2 = relationFor(review.rating, await ratingOf(second.id, review.title_id), review.kind);
        await writeComment(second.id, review.id, async () => commentText(second, facts, review.id, rel2, textRng(second.id, 'top'), ctx.stats, used), after(commentAt, 30, 30 * 60, ctx.nowMs, rng), null);
      }
    }
  }
}

// ─── Ongoing activity ───────────────────────────────────────────────────────

export interface DemoTickOptions { now?: Date; force?: boolean; maxActions?: number; titles?: Title[]; useAi?: boolean }

export function demoDailyMax(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.DEMO_CROWD_DAILY_MAX);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 50) : 6;
}

async function demoMemberCount(): Promise<number> {
  return Number((await db().get<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE is_demo = 1'))?.n || 0);
}

/**
 * A handful of new demo actions on recent and upcoming titles, so the community keeps moving.
 * Cron runs respect a daily cap (DEMO_CROWD_DAILY_MAX, default 6); the admin button (`force`)
 * adds up to `maxActions` regardless, but never more than 5 per click.
 */
export async function runDemoTick(options: DemoTickOptions = {}) {
  const nowMs = (options.now ?? new Date()).getTime();
  const day = today(nowMs);
  if (!options.force && process.env.DEMO_CROWD_AUTO_TICK === '0') return { skipped: 'disabled', actions: [] as string[] };
  if (!(await demoMemberCount())) {
    // First run after deploy: seed the crowd automatically, unless an admin removed it on purpose
    // or DEMO_CROWD_AUTOSEED=0. Re-seeding is idempotent, so a retry only fills gaps.
    if (options.force || process.env.DEMO_CROWD_AUTOSEED === '0' || (await cacheGet<boolean>(REMOVED_KEY))) return { skipped: 'not-seeded', actions: [] as string[] };
    const seeded = await seedDemoCrowd({ now: options.now, titles: options.titles, useAi: options.useAi });
    return { autoSeeded: true, seeded, actions: [] as string[] };
  }
  const done = Number((await cacheGet<number>(tickKey(day))) || 0);
  const dailyMax = demoDailyMax();
  const want = Math.max(1, Math.min(options.maxActions ?? 3, 5));
  const room = options.force ? want : Math.min(want, dailyMax - done);
  if (room <= 0) return { skipped: 'daily-limit', actions: [] as string[], ticksToday: done, dailyMax };

  const pool = await loadPool(nowMs, options.titles);
  const rng = rngFrom(`tick|${day}|${done}|${nowMs}`);
  const budget: AiBudget = { remaining: (options.useAi ?? aiDefault()) ? 2 : 0, used: 0 };
  const stats: DemoTextStats = { ai: 0, template: 0, provider: null };
  const d = db();
  const actions: string[] = [];
  const stamp = () => nowMs - Math.floor(rng() * 50 + 1) * MIN;

  const doReview = async (): Promise<string | null> => {
    const persona = pick(rng, DEMO_PERSONAS);
    const logged = new Set((await d.all<{ title_id: string }>('SELECT title_id FROM library WHERE user_id = ?', persona.id)).map((r) => r.title_id));
    const fresh = pool.released.filter((t) => !logged.has(t.id));
    const [t] = weightedSample(fresh.length ? fresh : [], (x) => affinity(persona, x) + (x.releaseDate && nowMs - Date.parse(x.releaseDate) < 30 * DAY ? 1.5 : 0), 1, rng);
    if (!t) return null;
    const rating = demoRating(persona, t, rng);
    const at = stamp();
    await writeWatch(persona, t, rating, at - 2 * HOUR);
    if (rng() < 0.75 && !(await reviewExists(persona.id, t.id))) {
      const facts = (await enrich([t.id], pool, 1)).get(t.id) || factsOf(t);
      const text = await generateReviewText({ persona, title: t, rating, kind: 'review', at, ai: budget.remaining > 0 }, facts, budget, rng, stats);
      await writeReview(persona, t, text, rating, 'review', at);
      return `${persona.displayName} reviewed ${t.title} (${rating}★)`;
    }
    return `${persona.displayName} logged ${t.title} (${rating}★)`;
  };
  const doCall = async (): Promise<string | null> => {
    const persona = pick(rng, DEMO_PERSONAS);
    const called = new Set((await d.all<{ title_id: string }>('SELECT title_id FROM forecasts WHERE user_id = ?', persona.id)).map((r) => r.title_id));
    const [t] = weightedSample(pool.upcoming.filter((x) => !called.has(x.id)), (x) => affinity(persona, x), 1, rng);
    if (!t) return null;
    const choice = rng() < 0.3 + persona.optimism * 0.45 ? 'hit' : 'flop';
    const ok = await writeCall(persona, t, choice, 55 + Math.floor(rng() * 8) * 5, templateCallReason(persona, factsOf(t), choice, rng), stamp());
    return ok ? `${persona.displayName} called ${t.title} a ${choice}` : null;
  };
  const recentReviews = async () => d.all<ReviewRow>(
    `SELECT r.id, r.user_id, r.title_id, r.title_name, r.body, r.rating, r.kind, r.created_at, COALESCE(u.is_demo, 0) AS is_demo
     FROM reviews r JOIN users u ON u.id = r.user_id
     WHERE r.hidden_at IS NULL AND COALESCE(u.is_ai, 0) = 0 AND r.created_at >= ?
     ORDER BY r.created_at DESC LIMIT 30`, iso(nowMs - 10 * DAY));
  const doComment = async (): Promise<string | null> => {
    const reviews = await recentReviews();
    if (!reviews.length) return null;
    const review = pick(rng, reviews);
    const commenter = pick(rng, DEMO_PERSONAS.filter((p) => p.id !== review.user_id));
    const t = pool.all.find((x) => x.id === review.title_id);
    const facts = t ? factsOf(t) : minimalFacts(review);
    const mine = await d.get<{ rating: number | null }>(`SELECT rating FROM library WHERE user_id = ? AND title_id = ? AND status = 'watched'`, commenter.id, review.title_id);
    const relation = relationFor(review.rating, mine && mine.rating !== null ? Number(mine.rating) : undefined, review.kind);
    const existingTexts = new Set((await d.all<{ body: string }>(`SELECT body FROM comments WHERE target_type = 'review' AND target_id = ?`, review.id)).map((r) => `${review.id}|${r.body}`));
    const res = await writeComment(commenter.id, review.id, async () => commentText(commenter, facts, review.id, relation, rng, stats, existingTexts), Math.max(Date.parse(review.created_at) + MIN, stamp()), null);
    return res.created ? `${commenter.displayName} commented on a review of ${review.title_name}` : null;
  };
  const doLike = async (): Promise<string | null> => {
    const reviews = await recentReviews();
    if (!reviews.length) return null;
    const review = pick(rng, reviews);
    const liker = pick(rng, DEMO_PERSONAS.filter((p) => p.id !== review.user_id));
    const ok = await writeLike(liker.id, 'review', review.id, Math.max(Date.parse(review.created_at) + MIN, stamp()));
    return ok ? `${liker.displayName} liked a review of ${review.title_name}` : null;
  };
  const doWatchlist = async (): Promise<string | null> => {
    const persona = pick(rng, DEMO_PERSONAS);
    const [t] = weightedSample(pool.upcoming, (x) => affinity(persona, x), 1, rng);
    if (!t) return null;
    return (await writeWatchlist(persona, t, stamp(), true)) ? `${persona.displayName} added ${t.title} to their watchlist` : null;
  };

  const menu: Array<[number, () => Promise<string | null>]> = [[0.32, doReview], [0.2, doCall], [0.22, doComment], [0.14, doLike], [0.12, doWatchlist]];
  for (let attempt = 0; actions.length < room && attempt < room * 5; attempt++) {
    let r = rng();
    let fn = menu[0]![1];
    for (const [w, f] of menu) { if ((r -= w) <= 0) { fn = f; break; } }
    const done1 = await fn().catch(() => null);
    if (done1) actions.push(done1);
  }

  await cacheSet(tickKey(day), done + actions.length, 3 * DAY);
  await cacheSet(LAST_TICK_KEY, { at: iso(nowMs), actions }, 60 * DAY);
  return { actions, ticksToday: done + actions.length, dailyMax, text: { ...stats, aiCallsUsed: budget.used } };
}

// ─── Removal ────────────────────────────────────────────────────────────────

const DEMO_IDS = 'SELECT id FROM users WHERE is_demo = 1';
const DEMO_REVIEW_IDS = `SELECT id FROM reviews WHERE user_id IN (${DEMO_IDS})`;
const DEMO_COMMENT_IDS = `SELECT CAST(id AS TEXT) FROM comments WHERE user_id IN (${DEMO_IDS})`;
const DEMO_ACTIVITY_IDS = `SELECT CAST(id AS TEXT) FROM activity_events WHERE user_id IN (${DEMO_IDS})`;
const DEMO_LIST_IDS = `SELECT id FROM user_lists WHERE user_id IN (${DEMO_IDS})`;

/** Deletes every demo member and everything they created. Real members' own content stays. */
export async function removeDemoCrowd(): Promise<{ removedMembers: number; removedReviews: number; removedComments: number }> {
  const d = db();
  const before = await demoCrowdStatus();
  await d.transaction(async () => {
    // Traces of demo content left on other rows (anyone's likes/comments/reports on it).
    await d.run(`DELETE FROM likes WHERE target_type = 'review' AND target_id IN (${DEMO_REVIEW_IDS})`);
    await d.run(`DELETE FROM likes WHERE target_type = 'comment' AND target_id IN (${DEMO_COMMENT_IDS})`);
    await d.run(`DELETE FROM likes WHERE target_type = 'activity_event' AND target_id IN (${DEMO_ACTIVITY_IDS})`);
    await d.run(`DELETE FROM likes WHERE target_type = 'list' AND target_id IN (${DEMO_LIST_IDS})`);
    // Replies by real members to a demo comment stay, promoted to top-level comments.
    await d.run(`UPDATE comments SET parent_id = NULL WHERE parent_id IN (SELECT id FROM comments WHERE user_id IN (${DEMO_IDS})) AND user_id NOT IN (${DEMO_IDS})`);
    await d.run(`DELETE FROM comments WHERE target_type = 'review' AND target_id IN (${DEMO_REVIEW_IDS})`);
    await d.run(`DELETE FROM comments WHERE target_type = 'activity_event' AND target_id IN (${DEMO_ACTIVITY_IDS})`);
    await d.run(`DELETE FROM comments WHERE target_type = 'list' AND target_id IN (${DEMO_LIST_IDS})`);
    await d.run(`DELETE FROM content_reports WHERE (target_type = 'review' AND target_id IN (${DEMO_REVIEW_IDS})) OR (target_type = 'comment' AND target_id IN (${DEMO_COMMENT_IDS}))`);
    await d.run(`DELETE FROM revealed_spoilers WHERE user_id IN (${DEMO_IDS}) OR target_id IN (${DEMO_ACTIVITY_IDS}) OR target_id IN (${DEMO_REVIEW_IDS})`);
    await d.run(`DELETE FROM notifications WHERE user_id IN (${DEMO_IDS}) OR actor_id IN (${DEMO_IDS}) OR (target_type = 'review' AND target_id IN (${DEMO_REVIEW_IDS}))`);
    await d.run(`DELETE FROM activity_events WHERE target_type = 'user' AND target_id IN (${DEMO_IDS})`);
    await d.run(`DELETE FROM brier_scores WHERE entity_id IN (${DEMO_IDS})`);
    // Everything the demo members own (explicit, so it never depends on FK enforcement).
    for (const sql of [
      `DELETE FROM likes WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM comments WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM activity_events WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM reviews WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM diary_entries WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM library WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM forecast_events WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM forecasts WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM follows WHERE follower_id IN (${DEMO_IDS}) OR followee_id IN (${DEMO_IDS})`,
      `DELETE FROM user_lists WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM privacy_settings WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM sessions WHERE user_id IN (${DEMO_IDS})`,
      `DELETE FROM users WHERE is_demo = 1`,
    ]) await d.run(sql);
  });
  await cacheSet(LAST_TICK_KEY, null, 0);
  await cacheSet(REMOVED_KEY, true, TEN_YEARS);
  return { removedMembers: before.counts.members, removedReviews: before.counts.reviews + before.counts.firstImpressions, removedComments: before.counts.comments + before.counts.replies };
}

// ─── Status ─────────────────────────────────────────────────────────────────

export interface DemoCrowdStatus {
  counts: { members: number; reviews: number; firstImpressions: number; comments: number; replies: number; likes: number; follows: number; watched: number; watchlist: number; calls: number; activity: number };
  realMembers: number;
  lastTick: { at: string; actions: string[] } | null;
  ticksToday: number;
  dailyMax: number;
  aiConfigured: boolean;
}

export async function demoCrowdStatus(now: Date = new Date()): Promise<DemoCrowdStatus> {
  const d = db();
  const n = async (sql: string) => Number((await d.get<{ n: number }>(sql))?.n || 0);
  const mine = (table: string, col = 'user_id') => `FROM ${table} WHERE ${col} IN (${DEMO_IDS})`;
  const [members, reviews, firstImpressions, comments, replies, likes, follows, watched, watchlist, calls, activity, realMembers] = await Promise.all([
    n('SELECT COUNT(*) AS n FROM users WHERE is_demo = 1'),
    n(`SELECT COUNT(*) AS n ${mine('reviews')} AND kind = 'review'`),
    n(`SELECT COUNT(*) AS n ${mine('reviews')} AND kind = 'first-impression'`),
    n(`SELECT COUNT(*) AS n ${mine('comments')} AND parent_id IS NULL`),
    n(`SELECT COUNT(*) AS n ${mine('comments')} AND parent_id IS NOT NULL`),
    n(`SELECT COUNT(*) AS n ${mine('likes')}`),
    n(`SELECT COUNT(*) AS n ${mine('follows', 'follower_id')}`),
    n(`SELECT COUNT(*) AS n ${mine('diary_entries')}`),
    n(`SELECT COUNT(*) AS n ${mine('library')} AND status = 'watchlist'`),
    n(`SELECT COUNT(*) AS n ${mine('forecasts')}`),
    n(`SELECT COUNT(*) AS n ${mine('activity_events')}`),
    n(`SELECT COUNT(*) AS n FROM users u WHERE ${realUsersOnly('u')}`),
  ]);
  return {
    counts: { members, reviews, firstImpressions, comments, replies, likes, follows, watched, watchlist, calls, activity },
    realMembers,
    lastTick: (await cacheGet<{ at: string; actions: string[] }>(LAST_TICK_KEY)) || null,
    ticksToday: Number((await cacheGet<number>(tickKey(today(now.getTime())))) || 0),
    dailyMax: demoDailyMax(),
    aiConfigured: aiConfigured(),
  };
}
