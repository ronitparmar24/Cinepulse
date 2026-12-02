import { watchProviders } from './catalog';
import { sharedTitle } from './titleExtras';
import { getPulse } from './pulse';
import { getPrediction } from './prediction';
import { calculateTitleTasteMatch } from './tasteMatch';
import { formatBoxOfficeRange, SCORE_THRESHOLDS } from './scoreThresholds';
import { getOmdbRatings, getOmdbRatingsByTitle } from './fetchers/omdb';
import { cacheGet, cacheSet } from './db';
import type { User, Title, WatchProvider } from './types';

export interface ScoreCardData {
  titleId: string;
  title: Title;
  tasteMatch: {
    available: boolean;
    matchScore: number | null;
    reason?: string;
    sampleSize?: number;
    requiredSampleSize: number;
  };
  communityPulse: {
    available: boolean;
    totalCalls: number;
    hitPercentage: number | null;
    flopPercentage: number | null;
    statusText: string;
  };
  criticsTmdb: {
    voteAverage: number;
    voteCount: number;
    formattedScore: string;
  };
  omdb?: {
    available: boolean;
    imdbRating: number | null;
    imdbId?: string | null;
    rottenTomatoesPct: number | null;
    metascore: number | null;
    rated?: string | null;
    awards?: string | null;
    boxOffice?: string | null;
  } | null;
  boxOfficeForecast: {
    available: boolean;
    predictedGrossRange: string;
    pointEstimate: number;
    confidenceLevel: string;
    category: string;
  };
  streaming: {
    flatrate: WatchProvider[];
    rent: WatchProvider[];
    buy: WatchProvider[];
    link?: string | null;
  };
}

interface CachedScoreCardEntry {
  data: ScoreCardData;
  expiresAt: number;
}

const scoreCardMemoryCache = new Map<string, CachedScoreCardEntry>();
const SCORE_CARD_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes in-memory / persistent cache

export function clearScoreCardCache(titleId?: string): void {
  if (titleId) {
    for (const key of scoreCardMemoryCache.keys()) {
      if (key.startsWith(`score_card:${titleId}`)) {
        scoreCardMemoryCache.delete(key);
      }
    }
  } else {
    scoreCardMemoryCache.clear();
  }
}

export async function getUnifiedScoreCard(
  titleId: string,
  viewer?: User | null
): Promise<ScoreCardData> {
  const cacheKey = `score_card:${titleId}:${viewer?.id || 'guest'}`;
  const now = Date.now();

  // Tier 1: Check fast in-memory cache
  const inMem = scoreCardMemoryCache.get(cacheKey);
  if (inMem && inMem.expiresAt > now) {
    return inMem.data;
  }

  // Tier 2: Check SQLite api_cache table
  try {
    const dbCached = (await cacheGet<ScoreCardData>(cacheKey));
    if (dbCached) {
      scoreCardMemoryCache.set(cacheKey, { data: dbCached, expiresAt: now + SCORE_CARD_CACHE_TTL_MS });
      return dbCached;
    }
  } catch {
    // continue to fetch if cache read encounters issue
  }

  // The title is shared with concurrent callers (title view, forecast panel) so one TMDB
  // request serves all of them; everything after it is independent, so run it in parallel.
  const title = await sharedTitle(titleId);
  const [providers, pulse, prediction, taste] = await Promise.all([
    watchProviders(titleId),
    getPulse(titleId, viewer || null),
    getPrediction(titleId, title),
    // 1. Taste Match gate (< 5 ratings -> hidden / not available)
    calculateTitleTasteMatch(viewer?.id || null, title),
  ]);

  // 2. Community Pulse gate (< 10 calls -> "Not enough calls yet")
  const totalCalls = pulse.count || 0;
  const pulseAvailable = totalCalls >= SCORE_THRESHOLDS.MIN_COMMUNITY_CALLS_FOR_PULSE;
  const hitRatio = pulse.hitShare ?? (totalCalls > 0 ? Math.round((pulse.hit / totalCalls) * 100) : null);
  const flopRatio = hitRatio !== null ? 100 - hitRatio : null;

  // 3. Box Office Forecast (range representation, e.g. $185M–$215M)
  const p10 = prediction.p10RevenueUsd ?? (prediction.revenueRange ? prediction.revenueRange[0] : null);
  const p90 = prediction.p90RevenueUsd ?? (prediction.revenueRange ? prediction.revenueRange[1] : null);
  const boRange = formatBoxOfficeRange(p10, p90);

  const category = prediction.hitProbability >= 65
    ? 'Hit'
    : prediction.hitProbability <= 35
    ? 'Flop'
    : 'Moderate';

  // 4. Critical Consensus from OMDb (Rotten Tomatoes, IMDb, Metascore)
  let omdb: ScoreCardData['omdb'] = null;
  try {
    const rawOmdb = title.imdbId
      ? await getOmdbRatings(title.imdbId, { isReleased: title.status === 'released' })
      : await getOmdbRatingsByTitle(title.title, title.releaseDate ? parseInt(title.releaseDate.slice(0, 4), 10) : undefined, { isReleased: title.status === 'released' });
    if (rawOmdb && (rawOmdb.imdbRating !== null || rawOmdb.rottenTomatoesPct !== null || rawOmdb.metascore !== null || rawOmdb.rated || rawOmdb.awards)) {
      omdb = {
        available: true,
        imdbRating: rawOmdb.imdbRating,
        imdbId: rawOmdb.imdbId,
        rottenTomatoesPct: rawOmdb.rottenTomatoesPct,
        metascore: rawOmdb.metascore,
        rated: rawOmdb.rated,
        awards: rawOmdb.awards,
        boxOffice: rawOmdb.boxOffice,
      };
    }
  } catch {
    omdb = null;
  }

  const result: ScoreCardData = {
    titleId,
    title,
    tasteMatch: {
      available: taste.available,
      matchScore: taste.score,
      reason: taste.reason,
      sampleSize: taste.ratedCount,
      requiredSampleSize: SCORE_THRESHOLDS.MIN_RATINGS_FOR_TASTE_MATCH,
    },
    communityPulse: {
      available: pulseAvailable,
      totalCalls,
      hitPercentage: pulseAvailable ? hitRatio : null,
      flopPercentage: pulseAvailable ? flopRatio : null,
      statusText: pulseAvailable && hitRatio !== null ? `${hitRatio}% Call Hit` : 'Not enough calls yet',
    },
    criticsTmdb: {
      voteAverage: title.voteAverage ?? 0,
      voteCount: title.voteCount,
      formattedScore: title.voteAverage !== null && title.voteAverage !== undefined
        ? `${title.voteAverage.toFixed(1)} / 10`
        : 'Unrated',
    },
    omdb,
    boxOfficeForecast: {
      // Series have no theatrical run, and an abstained call (0/0) has no range.
      available: title.mediaType !== 'tv' && !(prediction.hitProbability === 0 && prediction.flopProbability === 0),
      predictedGrossRange: boRange,
      pointEstimate: prediction.p50RevenueUsd ?? prediction.revenueEstimate ?? 0,
      confidenceLevel: prediction.confidence,
      category,
    },
    streaming: {
      flatrate: providers.flatrate || [],
      rent: providers.rent || [],
      buy: providers.buy || [],
      link: providers.link,
    },
  };

  // Cache in server memory and database
  scoreCardMemoryCache.set(cacheKey, { data: result, expiresAt: Date.now() + SCORE_CARD_CACHE_TTL_MS });
  try {
    (await cacheSet(cacheKey, result, SCORE_CARD_CACHE_TTL_MS));
  } catch {
    // continue
  }

  return result;
}

// ─── Split card: a shared part (cacheable for everyone) and a live, per-viewer part ──────────
//
// The shared part is the same for every visitor (ratings, box-office range, streaming), so it is
// cached on the server and the CDN. The live part (community calls, your taste match, your own
// call) is per viewer and changes the moment anyone makes a call, so it is never cached. Before
// the split, one per-viewer response was cached publicly, so the community count could lag by up
// to an hour and one visitor's taste match could be served to another.

export type ScoreCardShared = Omit<ScoreCardData, 'tasteMatch' | 'communityPulse'> & {
  boxOfficeForecast: ScoreCardData['boxOfficeForecast'] & { pending?: boolean };
};

export interface ScoreCardLive {
  titleId: string;
  tasteMatch: ScoreCardData['tasteMatch'];
  communityPulse: ScoreCardData['communityPulse'] & {
    /** Calls needed before the split is shown (the reveal threshold). */
    needed: number;
    /** Your own call on this title, if you've made one. */
    myCall: 'hit' | 'flop' | null;
    /** When no person has called it yet but the AI crew has: its lean, labelled as AI. */
    crewLean: { hit: number; flop: number } | null;
    /** Whether calls are still open (closed once the title is out). */
    open: boolean;
  };
}

function settleWithin<T>(p: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false }), ms);
    p.then((value) => { clearTimeout(t); resolve({ ok: true, value }); }, () => { clearTimeout(t); resolve({ ok: false }); });
  });
}

const sharedMemory = new Map<string, { data: ScoreCardShared; expiresAt: number }>();
const SHARED_KEY = (id: string) => `score_card_shared:v1:${id}`;

/**
 * The shared part. Each slow piece has a time limit so the card never waits seconds for one of
 * them: a forecast still being computed shows as "calculating" (and that version is cached only
 * briefly, so the next view picks up the finished one).
 */
export async function getScoreCardShared(titleId: string): Promise<ScoreCardShared> {
  const now = Date.now();
  const hit = sharedMemory.get(titleId);
  if (hit && hit.expiresAt > now) return hit.data;
  try {
    const cached = await cacheGet<ScoreCardShared>(SHARED_KEY(titleId));
    if (cached) {
      sharedMemory.set(titleId, { data: cached, expiresAt: now + 5 * 60_000 });
      return cached;
    }
  } catch {}

  const title = await sharedTitle(titleId);
  const omdbLookup = title.imdbId
    ? getOmdbRatings(title.imdbId, { isReleased: title.status === 'released' })
    : getOmdbRatingsByTitle(title.title, title.releaseDate ? parseInt(title.releaseDate.slice(0, 4), 10) : undefined, { isReleased: title.status === 'released' });
  const [providersR, predictionR, omdbR] = await Promise.all([
    settleWithin(watchProviders(titleId), 4000),
    title.mediaType === 'tv' ? Promise.resolve({ ok: false as const }) : settleWithin(getPrediction(titleId, title), 4500),
    settleWithin(omdbLookup, 3000),
  ]);

  const prediction = predictionR.ok ? predictionR.value : null;
  const p10 = prediction ? prediction.p10RevenueUsd ?? (prediction.revenueRange ? prediction.revenueRange[0] : null) : null;
  const p90 = prediction ? prediction.p90RevenueUsd ?? (prediction.revenueRange ? prediction.revenueRange[1] : null) : null;
  const abstained = prediction ? prediction.hitProbability === 0 && prediction.flopProbability === 0 : false;
  const rawOmdb = omdbR.ok ? omdbR.value : null;
  const omdb: ScoreCardShared['omdb'] = rawOmdb && (rawOmdb.imdbRating !== null || rawOmdb.rottenTomatoesPct !== null || rawOmdb.metascore !== null || rawOmdb.rated || rawOmdb.awards)
    ? { available: true, imdbRating: rawOmdb.imdbRating, imdbId: rawOmdb.imdbId, rottenTomatoesPct: rawOmdb.rottenTomatoesPct, metascore: rawOmdb.metascore, rated: rawOmdb.rated, awards: rawOmdb.awards, boxOffice: rawOmdb.boxOffice }
    : null;
  const providers = providersR.ok ? providersR.value : { flatrate: [], rent: [], buy: [], link: null };
  const pending = title.mediaType !== 'tv' && !predictionR.ok;

  const data: ScoreCardShared = {
    titleId,
    title,
    criticsTmdb: {
      voteAverage: title.voteAverage ?? 0,
      voteCount: title.voteCount,
      formattedScore: title.voteAverage !== null && title.voteAverage !== undefined ? `${title.voteAverage.toFixed(1)} / 10` : 'Unrated',
    },
    omdb,
    boxOfficeForecast: {
      available: title.mediaType !== 'tv' && !!prediction && !abstained,
      pending,
      predictedGrossRange: formatBoxOfficeRange(p10, p90),
      pointEstimate: prediction ? prediction.p50RevenueUsd ?? prediction.revenueEstimate ?? 0 : 0,
      confidenceLevel: prediction?.confidence ?? 'low',
      category: !prediction ? 'Moderate' : prediction.hitProbability >= 65 ? 'Hit' : prediction.hitProbability <= 35 ? 'Flop' : 'Moderate',
    },
    streaming: { flatrate: providers.flatrate || [], rent: providers.rent || [], buy: providers.buy || [], link: providers.link },
  };

  // Anything that timed out is retried soon; a complete card is kept for 30 minutes.
  const ttl = pending || !providersR.ok || !omdbR.ok ? 2 * 60_000 : SCORE_CARD_CACHE_TTL_MS;
  sharedMemory.set(titleId, { data, expiresAt: Date.now() + Math.min(ttl, 5 * 60_000) });
  try { await cacheSet(SHARED_KEY(titleId), data, ttl); } catch {}
  return data;
}

/** The live, per-viewer part: never cached, it's a couple of indexed reads. */
export async function getScoreCardLive(titleId: string, viewer?: User | null): Promise<ScoreCardLive> {
  const title = await sharedTitle(titleId);
  const [pulse, taste] = await Promise.all([
    getPulse(titleId, viewer || null),
    calculateTitleTasteMatch(viewer?.id || null, title),
  ]);
  const needed = SCORE_THRESHOLDS.MIN_COMMUNITY_CALLS_FOR_PULSE;
  const totalCalls = pulse.count || 0;
  const available = totalCalls >= needed;
  const hitRatio = pulse.hitShare ?? (totalCalls > 0 ? Math.round((pulse.hit / totalCalls) * 100) : null);
  const myChoice = pulse.myForecast?.choice;
  return {
    titleId,
    tasteMatch: {
      available: taste.available,
      matchScore: taste.score,
      reason: taste.reason,
      sampleSize: taste.ratedCount,
      requiredSampleSize: SCORE_THRESHOLDS.MIN_RATINGS_FOR_TASTE_MATCH,
    },
    communityPulse: {
      available,
      totalCalls,
      hitPercentage: available ? hitRatio : null,
      flopPercentage: available && hitRatio !== null ? 100 - hitRatio : null,
      statusText: available && hitRatio !== null ? `${hitRatio}% Call Hit` : 'Not enough calls yet',
      needed,
      myCall: myChoice === 'hit' || myChoice === 'flop' ? myChoice : null,
      crewLean: totalCalls === 0 && (pulse.aiCount || 0) > 0 ? { hit: pulse.aiHit || 0, flop: pulse.aiFlop || 0 } : null,
      open: pulse.forecastOpen,
    },
  };
}
