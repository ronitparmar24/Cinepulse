/**
 * Gathers the forecaster's inputs for one title, lazily and cheaply.
 *
 * Sources (all optional; each degrades to "missing" on no key / timeout / quota):
 *   - TMDB (lib/catalog predictionSignals): details, credits, release types,
 *     certification, keywords, trailer key, collection + director comparables.
 *   - YouTube Data API: official-trailer view count and views/day (videos.list,
 *     ids from concurrent requests are batched into one call, up to 50 ids = 1 unit).
 *   - Trakt: anticipated rank (one shared list call) and per-title list/watcher counts.
 *   - GNews: recent article count, only for films within 45 days of release and
 *     with some buzz, under a 40/day budget for this feature (provider quota 100/day).
 *   - OMDb: US BoxOffice of comparable films whose TMDB revenue is missing.
 *   - hype_snapshots / a cached popularity snapshot: popularity trend.
 *
 * Every external call goes through lib/apiCache (Upstash + DB cache, in-flight
 * de-duplication, 3 s timeout, daily quota guards). TTLs: trailer stats 12h,
 * Trakt 6h, news 12h, OMDb 7d, TMDB details 6h, TMDB comparables 7d.
 */
import { cachedJson } from '../apiCache';
import { catalogRegion, predictionSignals, type TmdbComp, type TmdbPredictionSignals } from '../catalog';
import { cacheGet, cacheSet, db } from '../db';
import { getExchangeRates } from '../fetchers/currency';
import { getNewsCoverage } from '../fetchers/news';
import type { Title } from '../types';
import { getNearestFestival } from './festivals';
import type { ComparableFilm, FilmSignals } from './heuristic';

const H = 3_600_000;
export const SIGNAL_TTLS = { trailerMs: 12 * H, traktMs: 6 * H, newsMs: 12 * H, omdbMs: 7 * 24 * H, fxMs: 24 * H } as const;

function withDeadline<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

// ─── YouTube (batched) ───────────────────────────────────────────────────────

type TrailerStat = { views: number; publishedAt: string | null };
const ytPending = new Map<string, Array<(v: TrailerStat | null) => void>>();
let ytTimer: ReturnType<typeof setTimeout> | null = null;

async function flushYouTube(): Promise<void> {
  ytTimer = null;
  const batch = [...ytPending.entries()].slice(0, 50);
  for (const [id] of batch) ytPending.delete(id);
  if (ytPending.size) ytTimer = setTimeout(() => void flushYouTube(), 0);
  const key = process.env.YOUTUBE_API_KEY;
  const ids = batch.map(([id]) => id).sort();
  const res = key
    ? await cachedJson<{ items?: { id?: string; statistics?: { viewCount?: string }; snippet?: { publishedAt?: string } }[] }>({
        provider: 'youtube',
        key: `youtube:videos:stats:${ids.join(',')}`,
        url: `https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&fields=items(id,statistics/viewCount,snippet/publishedAt)&id=${ids.join(',')}&key=${encodeURIComponent(key)}`,
        ttlMs: SIGNAL_TTLS.trailerMs,
        cost: 1,
      })
    : { data: null };
  const byId = new Map((res.data?.items ?? []).map((it) => [it.id ?? '', it]));
  for (const [id, waiters] of batch) {
    const it = byId.get(id);
    const stat: TrailerStat | null = it?.statistics?.viewCount ? { views: Number(it.statistics.viewCount), publishedAt: it.snippet?.publishedAt ?? null } : null;
    if (res.data) await cacheSet(`predsig:yt:${id}`, stat ?? { views: 0, publishedAt: null }, SIGNAL_TTLS.trailerMs).catch(() => {});
    for (const w of waiters) w(stat);
  }
}

/** Trailer views; concurrent lookups within ~40 ms share one videos.list call. */
export async function trailerStats(videoId: string): Promise<TrailerStat | null> {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId) || !process.env.YOUTUBE_API_KEY) return null;
  const cached = await cacheGet<TrailerStat>(`predsig:yt:${videoId}`).catch(() => null);
  if (cached) return cached.views > 0 ? cached : null;
  return new Promise((resolve) => {
    const list = ytPending.get(videoId);
    if (list) list.push(resolve); else ytPending.set(videoId, [resolve]);
    if (!ytTimer) ytTimer = setTimeout(() => void flushYouTube(), 40);
  });
}

// ─── Trakt ───────────────────────────────────────────────────────────────────

function traktHeaders(): Record<string, string> | null {
  const id = process.env.TRAKT_CLIENT_ID;
  // Trakt's edge rejects requests without a User-Agent (HTTP 403).
  return id ? { 'trakt-api-key': id, 'trakt-api-version': '2', 'Content-Type': 'application/json', 'User-Agent': 'CinePulse/2.1' } : null;
}

export async function traktDemand(tmdbNumericId: number, imdbId: string | null, kind: 'movie' | 'tv'): Promise<FilmSignals['trakt']> {
  const headers = traktHeaders();
  if (!headers) return null;
  const type = kind === 'movie' ? 'movies' : 'shows';
  const [anticipated, stats] = await Promise.all([
    cachedJson<{ list_count?: number; movie?: { ids?: { tmdb?: number } }; show?: { ids?: { tmdb?: number } } }[]>({
      provider: 'trakt', key: `trakt:${type}:anticipated:100`, url: `https://api.trakt.tv/${type}/anticipated?limit=100`, headers, ttlMs: SIGNAL_TTLS.traktMs,
    }),
    imdbId
      ? cachedJson<{ watchers?: number; lists?: number; collectors?: number }>({
          provider: 'trakt', key: `trakt:${type}:stats:${imdbId}`, url: `https://api.trakt.tv/${type}/${encodeURIComponent(imdbId)}/stats`, headers, ttlMs: SIGNAL_TTLS.traktMs,
        })
      : Promise.resolve({ data: null }),
  ]);
  const list = Array.isArray(anticipated.data) ? anticipated.data : [];
  const idx = list.findIndex((x) => (x.movie?.ids?.tmdb ?? x.show?.ids?.tmdb) === tmdbNumericId);
  const s = stats.data;
  if (idx < 0 && !s) return null;
  return {
    anticipatedRank: idx >= 0 ? idx + 1 : null,
    lists: idx >= 0 ? Number(list[idx].list_count) || (s?.lists ?? null) : (typeof s?.lists === 'number' ? s.lists : null),
    watchers: typeof s?.watchers === 'number' ? s.watchers : null,
  };
}

// ─── GNews ───────────────────────────────────────────────────────────────────

export async function pressCount(titleId: string, title: string, kind: 'movie' | 'tv'): Promise<number | null> {
  // The nightly batch (title_news) is free; use it first.
  const stored = await getNewsCoverage(title, titleId, { allowLive: false }).catch(() => null);
  if (stored && !stored.stale) return stored.totalArticles;
  const key = process.env.GNEWS_API_KEY;
  if (!key) return stored?.totalArticles ?? null;
  const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 19) + 'Z';
  const q = `"${title.replace(/"/g, '')}" ${kind === 'tv' ? 'series' : 'movie'}`;
  const res = await cachedJson<{ totalArticles?: number }>({
    provider: 'gnews',
    key: `gnews:count:${titleId}`,
    url: `https://gnews.io/api/v4/search?q=${encodeURIComponent(q)}&lang=en&max=1&from=${from}&apikey=${encodeURIComponent(key)}`,
    ttlMs: SIGNAL_TTLS.newsMs,
    dailyBudget: { name: 'gnews-predictions', limit: 40 },
    failTtlMs: 60 * 60_000,
  });
  return typeof res.data?.totalArticles === 'number' ? res.data.totalArticles : (stored?.totalArticles ?? null);
}

// ─── OMDb (comparables' box office when TMDB has none) ───────────────────────

export async function omdbBoxOfficeUsd(imdbId: string): Promise<number | null> {
  const key = process.env.OMDB_API_KEY;
  if (!key || !/^tt\d+$/.test(imdbId)) return null;
  const res = await cachedJson<{ BoxOffice?: string; Response?: string }>({
    provider: 'omdb', key: `omdb:boxoffice:${imdbId}`, url: `https://www.omdbapi.com/?i=${imdbId}&apikey=${encodeURIComponent(key)}`, ttlMs: SIGNAL_TTLS.omdbMs,
  });
  const raw = res.data?.BoxOffice;
  if (!raw || raw === 'N/A') return null;
  const n = Number(raw.replace(/[^0-9]/g, ''));
  return n > 0 ? n : null;
}

async function toComparables(comps: TmdbComp[], english: boolean): Promise<ComparableFilm[]> {
  return Promise.all(comps.map(async (c) => {
    let revenue = c.revenueUsd;
    if (!revenue && c.imdbId) {
      // OMDb reports the US domestic gross; scale to a rough worldwide figure.
      const domestic = await omdbBoxOfficeUsd(c.imdbId);
      if (domestic) revenue = Math.round(domestic * (english ? 2.3 : 1.2));
    }
    return { title: c.title, releaseDate: c.releaseDate, revenueUsd: revenue, budgetUsd: c.budgetUsd };
  }));
}

// ─── Popularity trend ────────────────────────────────────────────────────────

export async function popularityTrend(titleId: string, current: number | null): Promise<number | null> {
  if (current === null || current <= 0) return null;
  const cutoff = Date.now() - 3 * 86_400_000;
  try {
    const rows = (await db().all(
      'SELECT tmdb_popularity, taken_at FROM hype_snapshots WHERE title_id = ? AND tmdb_popularity IS NOT NULL ORDER BY taken_at DESC LIMIT 14',
      titleId,
    )) as { tmdb_popularity: number; taken_at: string }[];
    const base = rows.find((r) => Date.parse(r.taken_at) <= cutoff && Number(r.tmdb_popularity) > 0);
    if (base) return current / Number(base.tmdb_popularity) - 1;
  } catch { /* table missing: fall through */ }
  const key = `predsig:popsnap:${titleId}`;
  const snap = await cacheGet<{ v: number; at: number }>(key).catch(() => null);
  if (!snap) { await cacheSet(key, { v: current, at: Date.now() }, 30 * 86_400_000).catch(() => {}); return null; }
  const trend = snap.at <= cutoff && snap.v > 0 ? current / snap.v - 1 : null;
  if (Date.now() - snap.at > 10 * 86_400_000) await cacheSet(key, { v: current, at: Date.now() }, 30 * 86_400_000).catch(() => {});
  return trend;
}

// ─── FX ──────────────────────────────────────────────────────────────────────

export function regionCurrency(region: string): 'INR' | 'USD' {
  return region.toUpperCase() === 'IN' ? 'INR' : 'USD';
}

export async function fxRateFor(currency: 'INR' | 'USD'): Promise<number> {
  if (currency === 'USD') return 1;
  const rates = await withDeadline(getExchangeRates(), 1500, null);
  return rates?.rates?.INR && rates.rates.INR > 0 ? rates.rates.INR : 86.5;
}

// ─── Assemble ────────────────────────────────────────────────────────────────

function releaseInfo(types: TmdbPredictionSignals['releaseTypes'], region: string, homeCountries: string[]): FilmSignals['release'] {
  const tracked = new Set([region.toUpperCase(), 'US', 'IN', ...homeCountries]);
  const all = types.filter((r) => tracked.has(r.region)).flatMap((r) => r.types);
  return {
    known: all.length > 0,
    theatrical: all.includes(3),
    limited: !all.includes(3) && (all.includes(2) || all.includes(1)),
    digital: all.includes(4) || all.includes(6),
  };
}

/** Signals from the catalog Title alone (used when TMDB details are unavailable). */
export function signalsFromTitle(title: Title): FilmSignals {
  const fest = getNearestFestival(title.releaseDate);
  return {
    id: title.id, title: title.title, mediaType: title.mediaType, releaseDate: title.releaseDate,
    genres: title.genres, runtime: title.runtime, budgetUsd: title.budget, originalLanguage: null,
    productionCountries: [], companies: [], networks: [], collection: null,
    popularity: title.popularity, popularityTrend: null, voteCount: title.voteCount || 0, voteAverage: title.voteAverage,
    cast: [], director: title.director, directorComps: [], certification: null,
    release: { known: false, theatrical: false, limited: false, digital: false },
    keywords: [], hasTrailer: !!title.trailerKey, seasons: title.seasons,
    trailer: null, trakt: null, pressArticles: null,
    festival: { name: fest.festivalName, weight: fest.festivalWeight, days: fest.daysToNearestFestival },
  };
}

/**
 * Builds FilmSignals for a title. TMDB first (bounded), then the optional providers
 * in parallel, each bounded to ~3 s. Never throws.
 */
export async function gatherSignals(title: Title, nowMs = Date.now()): Promise<{ signals: FilmSignals; sources: string[] }> {
  const base = signalsFromTitle(title);
  const tm = await withDeadline(predictionSignals(title.id), 8000, null);
  if (!tm) return { signals: base, sources: ['catalog'] };

  const region = catalogRegion();
  const english = (tm.originalLanguage || 'en') === 'en';
  const days = tm.releaseDate ? Math.round((Date.parse(`${tm.releaseDate}T00:00:00Z`) - nowMs) / 86_400_000) : null;
  const upcoming = days !== null && days >= 0;
  const wantPress = upcoming && days! <= 45 && (tm.popularity ?? 0) >= 3;

  const [collectionComps, directorComps, trailer, trakt, press, trend] = await Promise.all([
    tm.collection ? withDeadline(toComparables(tm.collection.comps, english), 3500, tm.collection.comps.map((c) => ({ ...c }))) : Promise.resolve([] as ComparableFilm[]),
    withDeadline(toComparables(tm.directorComps, english), 3500, tm.directorComps.map((c) => ({ ...c }))),
    tm.trailer ? withDeadline(trailerStats(tm.trailer.key), 3500, null) : Promise.resolve(null),
    upcoming ? withDeadline(traktDemand(Number(title.id.split('-')[1]), tm.imdbId, tm.mediaType), 3500, null) : Promise.resolve(null),
    wantPress ? withDeadline(pressCount(title.id, tm.title || title.title, tm.mediaType), 3500, null) : Promise.resolve(null),
    withDeadline(popularityTrend(title.id, tm.popularity), 1500, null),
  ]);

  const sources = ['tmdb'];
  if (trailer) sources.push('youtube');
  if (trakt) sources.push('trakt');
  if (press !== null) sources.push('gnews');
  const tmdbGrossed = [...(tm.collection?.comps ?? []), ...tm.directorComps].filter((c) => c.revenueUsd).length;
  if ([...collectionComps, ...directorComps].filter((c) => c.revenueUsd).length > tmdbGrossed) sources.push('omdb');

  const fest = getNearestFestival(tm.releaseDate);
  const publishedAt = trailer?.publishedAt ?? tm.trailer?.publishedAt ?? null;
  const signals: FilmSignals = {
    id: title.id,
    title: tm.title || title.title,
    mediaType: tm.mediaType,
    releaseDate: tm.releaseDate ?? title.releaseDate,
    genres: tm.genres.length ? tm.genres : title.genres,
    runtime: tm.runtime ?? title.runtime,
    budgetUsd: tm.budgetUsd ?? title.budget,
    originalLanguage: tm.originalLanguage,
    productionCountries: tm.productionCountries,
    companies: tm.companies,
    networks: tm.networks,
    collection: tm.collection ? { name: tm.collection.name, partsReleased: tm.collection.partsReleased, comps: collectionComps } : null,
    popularity: tm.popularity,
    popularityTrend: trend,
    voteCount: tm.voteCount,
    voteAverage: tm.voteAverage,
    cast: tm.cast,
    director: tm.director?.name ?? title.director,
    directorComps,
    certification: tm.certification,
    release: releaseInfo(tm.releaseTypes, region, tm.productionCountries),
    keywords: tm.keywords,
    hasTrailer: !!tm.trailer,
    seasons: tm.seasons,
    trailer: trailer ? { views: trailer.views, daysSinceUpload: publishedAt ? Math.max(1, Math.round((nowMs - Date.parse(publishedAt)) / 86_400_000)) : null } : null,
    trakt,
    pressArticles: press,
    festival: { name: fest.festivalName, weight: fest.festivalWeight, days: fest.daysToNearestFestival },
  };
  return { signals, sources };
}

/**
 * Signals for a backtest: only what was knowable before release. Today's TMDB popularity, votes
 * and ratings (and trailer views, Trakt and press, which have no historical snapshots) already
 * reflect how a released film did, so they are left out. Comparables come from TMDB and only
 * include films released before this one. No YouTube / Trakt / news / OMDb calls are made.
 */
export async function preReleaseSignals(title: Title): Promise<FilmSignals | null> {
  const tm = await withDeadline(predictionSignals(title.id), 15000, null);
  if (!tm || tm.mediaType !== 'movie') return null;
  const comps = (list: TmdbComp[]): ComparableFilm[] => list.map((c) => ({ title: c.title, releaseDate: c.releaseDate, revenueUsd: c.revenueUsd, budgetUsd: c.budgetUsd }));
  const fest = getNearestFestival(tm.releaseDate);
  return {
    id: title.id,
    title: tm.title || title.title,
    mediaType: tm.mediaType,
    releaseDate: tm.releaseDate ?? title.releaseDate,
    genres: tm.genres.length ? tm.genres : title.genres,
    runtime: tm.runtime ?? title.runtime,
    budgetUsd: tm.budgetUsd ?? title.budget,
    originalLanguage: tm.originalLanguage,
    productionCountries: tm.productionCountries,
    companies: tm.companies,
    networks: tm.networks,
    collection: tm.collection ? { name: tm.collection.name, partsReleased: tm.collection.partsReleased, comps: comps(tm.collection.comps) } : null,
    popularity: null,
    popularityTrend: null,
    voteCount: 0,
    voteAverage: null,
    cast: tm.cast,
    director: tm.director?.name ?? title.director,
    directorComps: comps(tm.directorComps),
    certification: tm.certification,
    release: releaseInfo(tm.releaseTypes, 'US', tm.productionCountries),
    keywords: tm.keywords,
    hasTrailer: !!tm.trailer,
    seasons: tm.seasons,
    trailer: null,
    trakt: null,
    pressArticles: null,
    festival: { name: fest.festivalName, weight: fest.festivalWeight, days: fest.daysToNearestFestival },
  };
}
