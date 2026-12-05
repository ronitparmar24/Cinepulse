import { titleIdAvailable } from '../../catalog';
import { catalog, titleById, watchProviders } from '../../catalog';
import { getPrediction } from '../../prediction';
import { getPulse } from '../../pulse';
import { parseMoodSearch } from '../layer';
import { getContrarianReleases } from '../../contrarian';
import { getUserPersonalizedRecommendations } from '../../recommendations';
import { db } from '../../db';
import { getWatchmodeDirectSources } from '../../fetchers/watchmode';
import { getOmdbRatings, getOmdbRatingsByTitle } from '../../fetchers/omdb';
import { findNearbyTheaters, getCuratedTheaters } from '../../fetchers/theaters';
import { getExchangeRates } from '../../fetchers/currency';
import { formatInrCrores } from '../../currencyFormat';
import { getHypeRadarData } from '../../cron/snapshotHype';
import { getPublicReceipts } from '../../receipts';
import type { User, Title, Pulse } from '../../types';
import type { ToolResult, PendingAction } from './types';
import { randomUUID } from 'node:crypto';

export interface ToolExecutionContext {
  user?: User | null;
  ip?: string;
  titleContext?: string;
  region?: string;
}

function normalizeRegion(val: unknown, fallback = 'IN'): string {
  const cleaned = cleanString(val, 5).toUpperCase();
  if (/^[A-Z]{2}$/.test(cleaned)) return cleaned;
  return fallback;
}

function currencySymbolForRegion(region: string): string {
  switch (region.toUpperCase()) {
    case 'IN':
      return '₹';
    case 'GB':
    case 'UK':
      return '£';
    case 'DE':
    case 'FR':
    case 'ES':
    case 'IT':
    case 'NL':
    case 'EU':
      return '€';
    case 'JP':
      return '¥';
    default:
      return '$';
  }
}

// ─── Hand-rolled Validators ──────────────────────────────────────────────────

function cleanString(val: unknown, maxLen = 200): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}

function cleanInt(val: unknown, min = 0, max = 3000): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = typeof val === 'number' ? val : parseInt(String(val), 10);
  if (Number.isNaN(n) || n < min || n > max) return undefined;
  return n;
}

function withTimeout<T>(promise: Promise<T>, ms = 4000, fallbackVal?: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Tool execution timed out after ${ms}ms`)), ms)
    ),
  ]).catch((err) => {
    if (fallbackVal !== undefined) return fallbackVal;
    throw err;
  });
}

function isReleasedGuess(status: string, releaseMs: number, actualRevenue: number | null): boolean {
  return status === 'released' || (Number.isFinite(releaseMs) && releaseMs < Date.now() - 86_400_000 && actualRevenue !== null);
}

function roundRating(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  return Number(v.toFixed(1));
}

function truncateJson<T extends Record<string, unknown>>(data: T, maxBytes = 5600): T {
  const str = JSON.stringify(data);
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return data;
  // Trim oversized descriptive strings first before trimming list items
  const trimmed = { ...data };
  for (const key of Object.keys(trimmed)) {
    if (typeof trimmed[key] === 'string' && (trimmed[key] as string).length > 360) {
      (trimmed[key] as string) = (trimmed[key] as string).slice(0, 360) + '…';
    }
  }
  if (Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= maxBytes) return trimmed;
  for (const key of Object.keys(trimmed)) {
    if (Array.isArray(trimmed[key]) && (trimmed[key] as unknown[]).length > 5) {
      (trimmed[key] as unknown[]) = (trimmed[key] as unknown[]).slice(0, 5);
    }
  }
  return trimmed;
}

// ─── Tool Execution Implementations ──────────────────────────────────────────

export async function executeSearchTitles(args: Record<string, unknown>): Promise<ToolResult> {
  const query = cleanString(args.query);
  if (!query) {
    return { name: 'search_titles', cardType: 'list', data: { items: [], query: '' }, summary: 'No query provided' };
  }
  const mediaType = args.type === 'movie' || args.type === 'tv' ? args.type : 'all';
  const year = cleanInt(args.year, 1900, 2100);
  const language = cleanString(args.language, 10) || undefined;

  const res = await withTimeout(
    catalog({
      search: query,
      media: mediaType,
      year,
      language,
      page: 1,
      collection: 'trending',
    })
  );

  const items = (res.items || []).slice(0, 6).map((t) => ({
    id: t.id,
    title: t.title,
    releaseDate: t.releaseDate,
    poster: t.poster,
    genres: t.genres.slice(0, 3),
    runtime: t.runtime,
    director: t.director,
    status: t.status,
    voteAverage: roundRating(t.voteAverage),
    voteCount: t.voteCount,
    mediaType: t.mediaType,
    overview: t.overview ? t.overview.slice(0, 220) + (t.overview.length > 220 ? '…' : '') : '',
  }));

  const data = truncateJson({ query, totalFound: res.totalResults || items.length, items });
  return {
    name: 'search_titles',
    cardType: 'list',
    data,
    asOf: new Date().toISOString(),
    source: 'tmdb_catalog',
    summary: items.length > 0 ? `Found ${items.length} titles matching "${query}"` : `No titles found matching "${query}"`,
  };
}

export async function executeGetTitleDetails(args: Record<string, unknown>, context: ToolExecutionContext = {}): Promise<ToolResult> {
  const titleId = cleanString(args.titleId);
  if (!titleId) throw new Error('titleId is required');

  const t = await withTimeout(titleById(titleId));
  // Rupee figures are converted here, with the rate date, so the model never converts on its own
  // (it used to, and got it wrong). TMDB reports grosses in USD; the label says it's today's rate.
  const region = normalizeRegion(args.region || context.region, '');
  let budgetInrCrores: string | null = null;
  let revenueInrCrores: string | null = null;
  if (region === 'IN' && (t.budget || t.revenue)) {
    const fx = await withTimeout(getExchangeRates(), 1500, null);
    if (fx?.rates?.INR) {
      budgetInrCrores = formatInrCrores(t.budget, fx.rates.INR, fx.date);
      revenueInrCrores = formatInrCrores(t.revenue, fx.rates.INR, fx.date);
    }
  }
  // Other titles with a similar name, so the answer can offer "did you mean…?" with posters.
  const asked = cleanString(args.query ?? args.title);
  let otherMatches: Array<{ id: string; title: string; year: string | null; poster: string | null; mediaType: string }> = [];
  if (asked) {
    const found = await withTimeout(catalog({ search: asked, media: 'all', page: 1, collection: 'trending' }), 2500, null);
    otherMatches = (found?.items || []).filter((x) => x.id !== t.id && x.poster).slice(0, 4)
      .map((x) => ({ id: x.id, title: x.title, year: x.releaseDate ? x.releaseDate.slice(0, 4) : null, poster: x.poster, mediaType: x.mediaType }));
  }
  const data = truncateJson({
    id: t.id,
    title: t.title,
    tagline: t.tagline || null,
    overview: t.overview ? t.overview.slice(0, 550) : '',
    poster: t.poster,
    backdrop: t.backdrop,
    releaseDate: t.releaseDate,
    genres: t.genres,
    runtime: t.runtime,
    seasons: t.seasons,
    status: t.status,
    voteAverage: roundRating(t.voteAverage),
    voteCount: t.voteCount,
    popularity: t.popularity !== null ? Math.round(t.popularity) : null,
    director: t.director,
    cast: (t.cast || []).slice(0, 6).map((c) => ({ name: c.name, character: c.character })),
    budget: t.budget,
    budgetMillions: t.budget ? Math.round(t.budget / 1e6) : null,
    revenue: t.revenue,
    revenueMillions: t.revenue ? Math.round(t.revenue / 1e6) : null,
    budgetInrCrores,
    revenueInrCrores,
    imdbId: t.imdbId || null,
    mediaType: t.mediaType,
    otherMatches,
  });

  return {
    name: 'get_title_details',
    cardType: 'title',
    data,
    asOf: new Date().toISOString(),
    source: 'tmdb_catalog',
    summary: `${t.title} (${t.releaseDate ? t.releaseDate.slice(0, 4) : 'TBA'}) - ${t.genres.join(', ')}`,
  };
}

export async function executeGetForecast(
  args: Record<string, unknown>,
  context: ToolExecutionContext = {}
): Promise<ToolResult> {
  const titleId = cleanString(args.titleId);
  if (!titleId) throw new Error('titleId is required');

  const title = await withTimeout(titleById(titleId));
  const pred = await withTimeout(getPrediction(titleId, title));

  // Extract top 3 drivers from waterfall explanation or factors
  let topDrivers: string[] = [];
  if (pred.explanation?.topDrivers && pred.explanation.topDrivers.length > 0) {
    topDrivers = pred.explanation.topDrivers.slice(0, 3);
  } else if (pred.factors && pred.factors.length > 0) {
    topDrivers = pred.factors.slice(0, 3).map((f) => `${f.label}${f.detail ? ` (${f.detail})` : ''}`);
  }

  const p10 = pred.p10RevenueUsd ?? (pred.revenueRange ? pred.revenueRange[0] : null);
  const p50 = pred.p50RevenueUsd ?? pred.revenueEstimate ?? null;
  const p90 = pred.p90RevenueUsd ?? (pred.revenueRange ? pred.revenueRange[1] : null);

  const revenueMillionsRange =
    pred.revenueRange && pred.revenueRange[0] && pred.revenueRange[1]
      ? [Math.round(pred.revenueRange[0] / 1e6), Math.round(pred.revenueRange[1] / 1e6)]
      : null;
  const p50Millions = p50 ? Math.round(p50 / 1e6) : null;

  const actualRevenue = title.revenue && title.revenue > 0 ? title.revenue : null;
  const actualRevenueMillions = actualRevenue ? Math.round(actualRevenue / 1e6) : null;
  const isReleased =
    title.status === 'released' ||
    (Boolean(title.releaseDate) &&
      !Number.isNaN(new Date(title.releaseDate!).getTime()) &&
      new Date(title.releaseDate!).getTime() < Date.now() - 86_400_000 &&
      actualRevenue !== null);
  const roiMultiple =
    title.budget && title.budget > 0 && actualRevenue
      ? Number((actualRevenue / title.budget).toFixed(2))
      : null;

  // Released titles: judge by what actually happened, not by the pre-release probability.
  const BREAKEVEN_MULTIPLE = 2.5;
  const releaseMs = title.releaseDate ? new Date(title.releaseDate).getTime() : NaN;
  const daysInRelease = Number.isFinite(releaseMs) ? Math.max(0, Math.floor((Date.now() - releaseMs) / 86_400_000)) : null;
  const earlyRun = Boolean(isReleasedGuess(title.status, releaseMs, actualRevenue) && daysInRelease !== null && daysInRelease < 45);
  const theatricalVerdict =
    roiMultiple === null ? null : roiMultiple >= BREAKEVEN_MULTIPLE ? 'profitable' : roiMultiple >= 1 ? 'below-breakeven' : 'below-budget';
  const verdictText =
    roiMultiple === null
      ? null
      : theatricalVerdict === 'profitable'
      ? `That is ${roiMultiple}× its budget — past the ~${BREAKEVEN_MULTIPLE}× theatrical breakeven`
      : theatricalVerdict === 'below-breakeven'
      ? `That is ${roiMultiple}× its budget — short of the ~${BREAKEVEN_MULTIPLE}× needed to break even theatrically${earlyRun ? ' (for now)' : ''}`
      : `That is only ${roiMultiple}× its budget — below its production cost${earlyRun ? ' so far' : ''}`;

  // Did the actual land inside the model's pre-release P10–P90 range?
  const modelCheck =
    !isReleased || !actualRevenue || !p10 || !p90
      ? null
      : actualRevenue < p10
      ? 'below-range'
      : actualRevenue > p90
      ? 'above-range'
      : 'within-range';
  const fmtM = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : `$${Math.round(n / 1e6)}M`);
  const modelCheckText =
    modelCheck === null || !p10 || !p90
      ? null
      : modelCheck === 'within-range'
      ? `The model's pre-release range (${fmtM(p10)}–${fmtM(p90)}) contains the actual result`
      : modelCheck === 'below-range'
      ? `The model's pre-release range (${fmtM(p10)}–${fmtM(p90)}) overshot: the actual is below its low end${earlyRun ? ', though the run is still young' : ''}`
      : `The model's pre-release range (${fmtM(p10)}–${fmtM(p90)}) undershot: the actual beat its high end`;

  const waterfall = (pred.explanation?.waterfall || [])
    .filter((w) => w.name !== 'Historical Baseline')
    .slice(0, 4)
    .map((w) => ({
      name: w.name,
      deltaUsd: w.deltaUsd,
      deltaMillions: Math.round(w.deltaUsd / 1e6),
      impact: w.impact,
      explanation: w.explanation,
    }));

  const abstained =
    pred.status === 'insufficient-evidence' ||
    (pred.hitProbability === 0 && pred.flopProbability === 0) ||
    pred.disclaimer?.toLowerCase().includes('withheld') ||
    (pred.confidence === 'very-low' && !pred.revenueEstimate);

  const abstainReasons: string[] = [];
  if (abstained) {
    if (Array.isArray(pred.missingInputs) && pred.missingInputs.length > 0) {
      abstainReasons.push(...pred.missingInputs);
    } else {
      if (!title.budget || title.budget <= 0) abstainReasons.push('undisclosed production budget');
      if (!title.releaseDate) {
        abstainReasons.push('missing release date');
      } else {
        const daysUntil = (new Date(title.releaseDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24);
        if (daysUntil > 180) abstainReasons.push('release is more than 180 days out');
      }
      if (abstainReasons.length === 0) abstainReasons.push('insufficient pre-release feature coverage');
    }
  }

  // Optional FX conversion for Indian region (never blocks forecast if rate endpoint lags)
  const region = normalizeRegion(args.region || context.region, '');
  let p50InrCrores: string | null = null;
  let actualInrCrores: string | null = null;
  if (region === 'IN' || Boolean(args.includeInr)) {
    const fx = await withTimeout(getExchangeRates(), 1500, null);
    if (fx?.rates?.INR) {
      p50InrCrores = formatInrCrores(p50, fx.rates.INR, fx.date);
      actualInrCrores = formatInrCrores(actualRevenue, fx.rates.INR, fx.date);
    }
  }

  // Lightweight hype momentum telemetry from SQLite snapshots / Trakt / trailer velocity
  let hypeMomentum: {
    score: number;
    level: string;
    traktRank: number | null;
    snapshotCount: number;
  } | null = null;
  try {
    const radar = (await getHypeRadarData(title.id));
    if (
      radar &&
      typeof radar.momentumScore === 'number' &&
      (radar.hasEnoughData || radar.traktStats || radar.youtubeTrailer || !isReleased)
    ) {
      hypeMomentum = {
        score: radar.momentumScore,
        level: radar.momentumLevel || 'Steady Climb',
        traktRank: radar.traktStats?.rankAnticipated ?? null,
        snapshotCount: radar.points?.length || 0,
      };
    }
  } catch {
    // Hype radar is supplemental only
  }

  const data = truncateJson({
    titleId: title.id,
    title: title.title,
    poster: title.poster,
    releaseDate: title.releaseDate,
    titleStatus: title.status,
    isReleased,
    genres: title.genres.slice(0, 3),
    director: title.director,
    runtime: title.runtime,
    voteAverage: roundRating(title.voteAverage),
    voteCount: title.voteCount,
    budget: title.budget,
    budgetMillions: title.budget ? Math.round(title.budget / 1e6) : null,
    actualRevenue,
    actualRevenueMillions,
    roiMultiple,
    breakevenMultiple: BREAKEVEN_MULTIPLE,
    breakevenTargetUsd: title.budget ? title.budget * BREAKEVEN_MULTIPLE : null,
    breakevenTargetMillions: title.budget ? Math.round((title.budget * BREAKEVEN_MULTIPLE) / 1e6) : null,
    theatricalVerdict,
    verdictText,
    daysInRelease,
    earlyRun,
    modelCheck,
    modelCheckText,
    overview: title.overview ? title.overview.slice(0, 260) : '',
    hitProbability: pred.hitProbability,
    flopProbability: pred.flopProbability,
    revenueEstimate: pred.revenueEstimate,
    revenueRange: pred.revenueRange,
    p10RevenueUsd: p10,
    p50RevenueUsd: p50,
    p90RevenueUsd: p90,
    revenueMillionsRange,
    p50Millions,
    p50InrCrores,
    actualInrCrores,
    confidence: pred.confidence,
    topDrivers,
    waterfall,
    hypeMomentum,
    baseUsd: pred.explanation?.baseUsd ?? null,
    brierScoreExpected: pred.brierScoreExpected ?? null,
    abstained,
    abstainReasons,
    modelVersion: pred.modelVersion,
    disclaimer: pred.disclaimer,
  });

  const summary = abstained
    ? `${title.title}: Forecast withheld (${abstainReasons.join(', ')})`
    : isReleased && actualRevenueMillions
    ? `${title.title} (released${earlyRun ? `, ${daysInRelease} days ago` : ''}): worldwide gross $${actualRevenueMillions}M${earlyRun ? ' so far' : ''}.${verdictText ? ` ${verdictText}.` : ''}${modelCheckText ? ` ${modelCheckText}.` : ''}`
    : `${title.title}: ${pred.hitProbability}% Hit Probability, Est. Revenue: ${
        p50Millions ? `$${p50Millions}M` : 'N/A'
      } (${pred.confidence} confidence)`;

  return {
    name: 'get_forecast',
    cardType: 'forecast',
    data,
    asOf: new Date().toISOString(),
    source: 'predictions_log',
    summary,
  };
}

function toPctShare(val: number | null | undefined): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return val <= 1 ? Math.round(val * 100) : Math.round(val);
}

export async function executeGetCommunityPulse(
  args: Record<string, unknown>,
  user?: User | null
): Promise<ToolResult> {
  const titleId = cleanString(args.titleId);
  if (!titleId) throw new Error('titleId is required');

  const title = await withTimeout(titleById(titleId));
  const emptyPulse: Pulse = {
    count: 0,
    hit: 0,
    flop: 0,
    hitShare: null,
    interval: null,
    stage: 'no-data',
    history: [],
    myForecast: null,
    forecastOpen: false,
    target: '',
    humanCount: 0,
    humanHit: 0,
    humanFlop: 0,
    humanHitShare: null,
    aiCount: 0,
    aiHit: 0,
    aiFlop: 0,
    aiHitShare: null,
    crewNotice: null,
  };

  let pulse = await withTimeout(getPulse(titleId, user || null), 2200, emptyPulse);
  // If remote pulse timed out (count === 0), also check local SQLite forecasts as fast backup
  if (pulse.count === 0) {
    try {
      const row = (await db().get("SELECT COUNT(*) as total, SUM(CASE WHEN choice = 'hit' THEN 1 ELSE 0 END) as hits FROM forecasts WHERE title_id = ? AND user_id NOT IN (SELECT id FROM users WHERE is_demo = 1)", title.id)) as { total?: number; hits?: number } | undefined;
      const total = Number(row?.total || 0);
      const hits = Number(row?.hits || 0);
      if (total > 0) {
        pulse = {
          ...pulse,
          count: total,
          hit: hits,
          flop: total - hits,
          hitShare: hits / total,
          stage: total < 10 ? 'early' : total < 50 ? 'growing' : 'established',
          humanCount: total,
          humanHit: hits,
          humanFlop: total - hits,
          humanHitShare: hits / total,
        };
      }
    } catch {
      // Best-effort local backup only
    }
  }

  const hitSharePct = toPctShare(pulse.hitShare);
  const humanHitSharePct = toPctShare(pulse.humanHitShare);
  const aiHitSharePct = toPctShare(pulse.aiHitShare);

  const data = truncateJson({
    titleId: title.id,
    title: title.title,
    count: pulse.count,
    hit: pulse.hit,
    flop: pulse.flop,
    hitShare: hitSharePct,
    interval: pulse.interval,
    stage: pulse.stage,
    sampleSizeWarning: pulse.count < 10,
    forecastOpen: pulse.forecastOpen,
    target: pulse.target,
    humanCount: pulse.humanCount,
    humanHit: pulse.humanHit,
    humanFlop: pulse.humanFlop,
    humanHitShare: humanHitSharePct,
    aiCount: pulse.aiCount,
    aiHitShare: aiHitSharePct,
    crewNotice: pulse.crewNotice ?? null,
  });

  return {
    name: 'get_community_pulse',
    cardType: 'pulse',
    data,
    asOf: new Date().toISOString(),
    source: 'community_pulse',
    summary:
      pulse.count > 0
        ? `Community Pulse for "${title.title}": ${pulse.count} calls (${hitSharePct ?? 0}% Hit). Sample: ${pulse.stage}`
        : `No community calls recorded yet for "${title.title}".`,
  };
}

export async function executeGetTrending(args: Record<string, unknown>): Promise<ToolResult> {
  const region = cleanString(args.region, 5) || undefined;
  const language = cleanString(args.language, 10) || undefined;
  const rawType = cleanString(args.type, 10).toLowerCase();
  const type: 'all' | 'movie' | 'tv' = rawType === 'movie' ? 'movie' : rawType === 'tv' ? 'tv' : 'all';

  const res = await withTimeout(
    catalog({
      collection: 'trending',
      media: type,
      page: 1,
      language,
    })
  );

  const rawItems = res.items || [];
  // Filter out daily talk/news shows when browsing general or movie trending if narrative titles exist
  const narrativeFiltered =
    type === 'tv'
      ? rawItems
      : rawItems.filter(
          (t) =>
            !t.genres.some((g) => /^(?:Talk|News)$/i.test(g)) &&
            !/\b(?:Jimmy Kimmel|Tonight Show|Late Show|Late Night|Daily Show|Watch What Happens)\b/i.test(t.title)
        );
  const chosen = narrativeFiltered.length >= 3 ? narrativeFiltered : rawItems;

  const items = chosen.slice(0, 6).map((t) => ({
    id: t.id,
    title: t.title,
    poster: t.poster,
    releaseDate: t.releaseDate,
    genres: t.genres.slice(0, 3),
    runtime: t.runtime,
    director: t.director,
    status: t.status,
    voteAverage: roundRating(t.voteAverage),
    mediaType: t.mediaType,
    overview: t.overview ? t.overview.slice(0, 140) + (t.overview.length > 140 ? '…' : '') : '',
  }));

  const label = type === 'movie' ? 'Trending Movies' : type === 'tv' ? 'Trending Series' : 'Trending Now';
  const data = truncateJson({ region: region || 'Global', mediaFilter: label, items });
  return {
    name: 'get_trending',
    cardType: 'list',
    data,
    asOf: new Date().toISOString(),
    source: 'tmdb_catalog',
    summary: `Top ${items.length} trending ${type === 'movie' ? 'films' : type === 'tv' ? 'series' : 'releases'} right now`,
  };
}

export async function executeRecommendForMe(
  user?: User | null
): Promise<ToolResult> {
  if (!user?.id) {
    return {
      name: 'recommend_for_me',
      cardType: 'list',
      data: {
        items: [],
        authRequired: true,
        message: 'Please sign in to access personalized recommendations matched to your Taste DNA.',
      },
      summary: 'Authentication required for personalized recommendations.',
    };
  }

  const recs = await withTimeout(getUserPersonalizedRecommendations(user.id), 4000, []);
  const items = recs.slice(0, 5).map((r) => ({
    id: r.title.id,
    title: r.title.title,
    poster: r.title.poster,
    releaseDate: r.title.releaseDate,
    runtime: r.title.runtime,
    genres: r.title.genres.slice(0, 3),
    voteAverage: roundRating(r.title.voteAverage),
    reasonText: r.reason.reasonText,
    matchScore: r.reason.matchScore,
    overview: r.title.overview ? r.title.overview.slice(0, 140) + (r.title.overview.length > 140 ? '…' : '') : '',
  }));

  const data = truncateJson({ items, username: user.name || user.email });
  return {
    name: 'recommend_for_me',
    cardType: 'list',
    data,
    asOf: new Date().toISOString(),
    source: 'taste_dna_cache',
    summary: `Found ${items.length} personalized recommendations tailored to your Taste DNA.`,
  };
}

export async function executeMoodSearch(
  args: Record<string, unknown>,
  ip = 'anon'
): Promise<ToolResult> {
  const query = cleanString(args.query);
  if (!query) {
    return { name: 'mood_search', cardType: 'list', data: { items: [] }, summary: 'No mood query provided' };
  }

  const parsed = await withTimeout(parseMoodSearch(query, ip), 3000, {
    genres: [],
    excludeKeywords: [],
    queryKeywords: [],
  });

  const catRes = await withTimeout(
    catalog({
      media: 'all',
      collection: 'trending',
      genre: parsed.genres[0] || undefined,
      page: 1,
    })
  );

  let filtered = catRes.items || [];
  if (parsed.maxRuntime) {
    const underLimit = filtered.filter((t) => !t.runtime || t.runtime <= (parsed.maxRuntime || 999));
    if (underLimit.length > 0) filtered = underLimit;
  }

  let fallbackBroadened = false;
  if (filtered.length === 0) {
    fallbackBroadened = true;
    const broader = await withTimeout(
      catalog({ media: 'all', collection: 'trending', page: 1 }),
      4000,
      { items: [], page: 1, totalPages: 1, totalResults: 0, mode: 'demo' as const }
    );
    filtered = broader.items || [];
  }

  const items = filtered.slice(0, 5).map((t) => ({
    id: t.id,
    title: t.title,
    poster: t.poster,
    releaseDate: t.releaseDate,
    runtime: t.runtime,
    director: t.director,
    genres: t.genres.slice(0, 3),
    voteAverage: roundRating(t.voteAverage),
    overview: t.overview ? t.overview.slice(0, 140) + (t.overview.length > 140 ? '…' : '') : '',
  }));

  const data = truncateJson({
    query,
    appliedFilters: {
      genres: parsed.genres,
      maxRuntime: parsed.maxRuntime,
      era: parsed.era,
    },
    fallbackBroadened,
    items,
  });

  return {
    name: 'mood_search',
    cardType: 'list',
    data,
    asOf: new Date().toISOString(),
    source: 'tmdb_catalog',
    summary: `Mood search for "${query}" returned ${items.length} films matching your vibe.`,
  };
}

export async function executeCompareTitles(args: Record<string, unknown>): Promise<ToolResult> {
  const idA = cleanString(args.idA);
  const idB = cleanString(args.idB);
  if (!idA || !idB) throw new Error('Both idA and idB are required for comparison');

  const [titleA, titleB] = await Promise.all([withTimeout(titleById(idA)), withTimeout(titleById(idB))]);
  const [predA, predB] = await Promise.all([
    withTimeout(getPrediction(idA, titleA)),
    withTimeout(getPrediction(idB, titleB)),
  ]);

  const diff = predA.hitProbability - predB.hitProbability;
  const abstainedA =
    (predA.hitProbability === 0 && predA.flopProbability === 0) ||
    Boolean(predA.disclaimer?.toLowerCase().includes('withheld'));
  const abstainedB =
    (predB.hitProbability === 0 && predB.flopProbability === 0) ||
    Boolean(predB.disclaimer?.toLowerCase().includes('withheld'));
  const bothAbstained = abstainedA && abstainedB;

  let verdict = '';
  if (bothAbstained) {
    const rateA = roundRating(titleA.voteAverage);
    const rateB = roundRating(titleB.voteAverage);
    verdict = `Forecast intervals are currently withheld for both releases due to incomplete pre-release data. "${titleA.title}" (${titleA.genres.slice(0, 2).join('/') || 'Film'}${rateA ? `, ${rateA}/10` : ''}) vs "${titleB.title}" (${titleB.genres.slice(0, 2).join('/') || 'Film'}${rateB ? `, ${rateB}/10` : ''}).`;
  } else if (abstainedA && !abstainedB) {
    verdict = `"${titleB.title}" holds an active ${predB.hitProbability}% hit forecast, while "${titleA.title}" currently has its forecast withheld due to incomplete pre-release signals.`;
  } else if (abstainedB && !abstainedA) {
    verdict = `"${titleA.title}" holds an active ${predA.hitProbability}% hit forecast, while "${titleB.title}" currently has its forecast withheld due to incomplete pre-release signals.`;
  } else if (Math.abs(diff) <= 5) {
    verdict = `Near dead heat: Both "${titleA.title}" (${predA.hitProbability}%) and "${titleB.title}" (${predB.hitProbability}%) show comparable theatrical hit probabilities.`;
  } else if (diff > 0) {
    verdict = `"${titleA.title}" holds the theatrical edge with ${predA.hitProbability}% hit probability vs ${predB.hitProbability}% for "${titleB.title}".`;
  } else {
    verdict = `"${titleB.title}" holds the theatrical edge with ${predB.hitProbability}% hit probability vs ${predA.hitProbability}% for "${titleA.title}".`;
  }

  const revRangeA = predA.revenueRange ? [Math.round(predA.revenueRange[0] / 1e6), Math.round(predA.revenueRange[1] / 1e6)] : null;
  const revRangeB = predB.revenueRange ? [Math.round(predB.revenueRange[0] / 1e6), Math.round(predB.revenueRange[1] / 1e6)] : null;
  const actualA = titleA.revenue && titleA.revenue > 0 ? titleA.revenue : null;
  const actualB = titleB.revenue && titleB.revenue > 0 ? titleB.revenue : null;
  const isReleasedA = titleA.status === 'released' && actualA !== null;
  const isReleasedB = titleB.status === 'released' && actualB !== null;

  const data = truncateJson({
    titleA: {
      id: titleA.id,
      title: titleA.title,
      poster: titleA.poster,
      releaseDate: titleA.releaseDate,
      genres: titleA.genres.slice(0, 3),
      director: titleA.director,
      runtime: titleA.runtime,
      status: titleA.status,
      isReleased: isReleasedA,
      actualRevenue: actualA,
      actualRevenueMillions: actualA ? Math.round(actualA / 1e6) : null,
      abstained: abstainedA,
      hitProbability: predA.hitProbability,
      flopProbability: predA.flopProbability,
      revenueEstimate: predA.revenueEstimate,
      revenueRange: predA.revenueRange,
      revenueMillionsRange: revRangeA,
      p50Millions: predA.revenueEstimate ? Math.round(predA.revenueEstimate / 1e6) : null,
      voteAverage: roundRating(titleA.voteAverage),
      voteCount: titleA.voteCount,
      confidence: predA.confidence,
      topDrivers: (predA.explanation?.topDrivers || predA.factors.map((f) => f.label)).slice(0, 2),
    },
    titleB: {
      id: titleB.id,
      title: titleB.title,
      poster: titleB.poster,
      releaseDate: titleB.releaseDate,
      genres: titleB.genres.slice(0, 3),
      director: titleB.director,
      runtime: titleB.runtime,
      status: titleB.status,
      isReleased: isReleasedB,
      actualRevenue: actualB,
      actualRevenueMillions: actualB ? Math.round(actualB / 1e6) : null,
      abstained: abstainedB,
      hitProbability: predB.hitProbability,
      flopProbability: predB.flopProbability,
      revenueEstimate: predB.revenueEstimate,
      revenueRange: predB.revenueRange,
      revenueMillionsRange: revRangeB,
      p50Millions: predB.revenueEstimate ? Math.round(predB.revenueEstimate / 1e6) : null,
      voteAverage: roundRating(titleB.voteAverage),
      voteCount: titleB.voteCount,
      confidence: predB.confidence,
      topDrivers: (predB.explanation?.topDrivers || predB.factors.map((f) => f.label)).slice(0, 2),
    },
    verdict,
  });

  return {
    name: 'compare_titles',
    cardType: 'compare',
    data,
    asOf: new Date().toISOString(),
    source: 'predictions_log',
    summary: verdict,
  };
}

export async function executeGetMyAccuracy(user?: User | null): Promise<ToolResult> {
  if (!user?.id) {
    return {
      name: 'get_my_accuracy',
      cardType: 'accuracy',
      data: { authRequired: true, message: 'Sign in to view your CinePulse accuracy and prediction rank.' },
      summary: 'Authentication required to see your prediction receipts.',
    };
  }

  try {
    const d = db();
    const row = (await d.get('SELECT brier_score, accuracy_rate, total_calls, correct_calls, rank FROM brier_scores WHERE entity_id = ?', user.id)) as any;
    const stats = {
      brierScore: row?.brier_score ?? null,
      brierScoreFormatted: typeof row?.brier_score === 'number' ? Number(row.brier_score.toFixed(3)) : null,
      accuracyRate: row?.accuracy_rate ?? null,
      totalCalls: row?.total_calls ?? 0,
      correctCalls: row?.correct_calls ?? 0,
      rank: row?.rank ?? null,
      userName: user.name || user.email,
    };
    return {
      name: 'get_my_accuracy',
      cardType: 'accuracy',
      data: stats,
      asOf: new Date().toISOString(),
      source: 'brier_scores',
      summary: stats.totalCalls > 0
        ? `Your track record: ${stats.accuracyRate ?? 0}% accuracy across ${stats.totalCalls} calls (Brier score: ${stats.brierScoreFormatted ?? 'N/A'}).`
        : 'You have not submitted any resolved prediction calls yet.',
    };
  } catch {
    return {
      name: 'get_my_accuracy',
      cardType: 'accuracy',
      data: { totalCalls: 0, brierScore: null, accuracyRate: null },
      summary: 'No prediction history found yet.',
    };
  }
}

export async function executeGetContrarianPicks(): Promise<ToolResult> {
  const contrarians = await withTimeout(getContrarianReleases(), 4000, []);
  const items = contrarians.slice(0, 5).map((c) => ({
    titleId: c.title.id,
    title: c.title.title,
    poster: c.title.poster,
    releaseDate: c.title.releaseDate,
    modelHitProbability: c.modelHitProbability,
    communityHitProbability: c.communityHitProbability,
    divergence: c.divergence,
    contrarianSide: c.contrarianSide,
    reasoning: c.reasoning.divergenceReason,
  }));

  const data = truncateJson({ items, count: items.length });
  return {
    name: 'get_contrarian_picks',
    cardType: 'contrarian',
    data,
    asOf: new Date().toISOString(),
    source: 'contrarian_ledger',
    summary: items.length > 0
      ? `Found ${items.length} contrarian releases with major divergence between the algorithmic model and community consensus.`
      : 'No high-divergence contrarian releases currently detected.',
  };
}

// ─── ACTION Tools: Only Propose, Never Execute Direct ─────────────────────────

export async function proposeAddToLibrary(args: Record<string, unknown>): Promise<ToolResult> {
  const titleId = cleanString(args.titleId);
  const rawList = cleanString(args.list || 'watchlist').toLowerCase();
  const list = ['watchlist', 'watching', 'watched'].includes(rawList) ? rawList : 'watchlist';

  if (!titleId) throw new Error('titleId is required to propose adding to library');
  const title = await withTimeout(titleById(titleId));

  const action: PendingAction = {
    id: `act_${randomUUID().slice(0, 8)}`,
    toolName: 'add_to_library',
    args: { titleId, list },
    description: `Add "${title.title}" to your ${list}`,
    titleId: title.id,
  };

  const data = {
    action,
    titleId: title.id,
    titleName: title.title,
    poster: title.poster,
    list,
  };

  return {
    name: 'add_to_library',
    cardType: 'action',
    data,
    summary: `Proposed action: Add "${title.title}" to your ${list}. Awaiting your confirmation.`,
  };
}

export async function proposeMakeOpeningCall(args: Record<string, unknown>): Promise<ToolResult> {
  const titleId = cleanString(args.titleId);
  const rawChoice = cleanString(args.choice || 'hit').toLowerCase();
  const choice = rawChoice === 'flop' ? 'flop' : 'hit';

  if (!titleId) throw new Error('titleId is required to make an opening call');
  const title = await withTimeout(titleById(titleId));

  const action: PendingAction = {
    id: `act_${randomUUID().slice(0, 8)}`,
    toolName: 'make_opening_call',
    args: { titleId, choice },
    description: `Predict "${title.title}" will be a ${choice.toUpperCase()} at the box office`,
    titleId: title.id,
  };

  const data = {
    action,
    titleId: title.id,
    titleName: title.title,
    poster: title.poster,
    choice,
  };

  return {
    name: 'make_opening_call',
    cardType: 'action',
    data,
    summary: `Proposed prediction: Call "${title.title}" as a ${choice.toUpperCase()}. Awaiting your confirmation.`,
  };
}

export async function executeFindWhereToWatch(
  args: Record<string, unknown>,
  context: ToolExecutionContext = {}
): Promise<ToolResult> {
  let titleId = cleanString(args.titleId);
  const query = cleanString(args.query);
  const region = normalizeRegion(args.region || context.region, 'IN');
  const symbol = currencySymbolForRegion(region);

  let title: Title | null = null;
  if (titleId) {
    title = await withTimeout(titleById(titleId), 4000, null);
  } else if (query) {
    const searchRes = await withTimeout(catalog({ media: 'all', collection: 'trending', page: 1, search: query }), 4000, null);
    if (searchRes?.items?.[0]) {
      title = searchRes.items[0];
      titleId = title.id;
    }
  }

  if (!title) {
    return {
      name: 'find_where_to_watch',
      cardType: 'error',
      data: { error: 'Film not found. Please provide a valid titleId or movie title name.' },
      error: 'Film not found',
      summary: 'Unable to locate title for streaming sources.',
    };
  }

  const numeric = title.id.replace(/^(movie|tv)-/, '');
  const [provs, rawDirect] = await Promise.all([
    withTimeout(watchProviders(title.id, region), 4000, null),
    withTimeout(getWatchmodeDirectSources(numeric, title.mediaType), 4000, []),
  ]);
  // Watchmode's links are US listings priced in dollars. Outside the US keep only services that TMDB
  // lists for this region (and drop the US prices), so nobody is sent to a service they can't use.
  const key = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const regional = new Set([...(provs?.flatrate || []), ...(provs?.rent || []), ...(provs?.buy || [])].map((p) => key(p.providerName)));
  const direct = region === 'US'
    ? rawDirect
    : rawDirect.filter((d) => regional.has(key(String(d.name)))).map((d) => ({ ...d, price: null as any }));

  const streamingList = (provs?.flatrate || []).map((p) => ({ name: p.providerName, type: 'subscription' }));
  const rentList = (provs?.rent || []).map((p) => ({ name: p.providerName, type: 'rent' }));
  const buyList = (provs?.buy || []).map((p) => ({ name: p.providerName, type: 'buy' }));

  const data = truncateJson({
    titleId: title.id,
    titleName: title.title,
    poster: title.poster,
    releaseDate: title.releaseDate,
    titleStatus: title.status,
    tmdbLink: provs?.link || null,
    region,
    directLinks: direct.slice(0, 4).map((d) => ({
      name: d.name,
      type: d.type,
      format: d.format,
      price: d.price ? `$${d.price}` : null, // Watchmode prices are US dollars
      url: d.webUrl,
    })),
    subscription: streamingList.slice(0, 5).map((s) => s.name),
    rentOrBuy: [...rentList, ...buyList].slice(0, 5).map((s) => s.name),
  });

  const streamNames = direct.length > 0
    ? direct.map((d) => `${d.name} (${d.type}${d.price ? ` $${d.price}` : ''})`).join(', ')
    : streamingList.map((s) => s.name).join(', ') || 'No streaming providers found in this region';

  return {
    name: 'find_where_to_watch',
    cardType: 'details',
    data,
    asOf: new Date().toISOString(),
    source: 'tmdb_providers',
    summary: `"${title.title}" streaming in ${region}: ${streamNames}.`,
  };
}

export async function executeGetCriticalConsensus(args: Record<string, unknown>): Promise<ToolResult> {
  let titleId = cleanString(args.titleId);
  const query = cleanString(args.query);

  let title: Title | null = null;
  if (titleId) {
    title = await withTimeout(titleById(titleId), 4000, null);
  } else if (query) {
    const searchRes = await withTimeout(catalog({ media: 'all', collection: 'trending', page: 1, search: query }), 4000, null);
    if (searchRes?.items?.[0]) {
      title = searchRes.items[0];
      titleId = title.id;
    }
  }

  if (!title) {
    return {
      name: 'get_critical_consensus',
      cardType: 'error',
      data: { error: 'Title not found for critical consensus.' },
      error: 'Title not found',
      summary: 'Unable to locate title for critical consensus lookup.',
    };
  }

  let omdbRatings = null;
  if (title.imdbId) {
    omdbRatings = await withTimeout(getOmdbRatings(title.imdbId), 4000, null);
  }
  if (!omdbRatings) {
    const year = title.releaseDate ? parseInt(title.releaseDate.slice(0, 4), 10) : undefined;
    omdbRatings = await withTimeout(getOmdbRatingsByTitle(title.title, year), 4000, null);
  }

  const rt = omdbRatings?.rottenTomatoesPct ?? null;
  const imdb = omdbRatings?.imdbRating ?? null;
  const meta = omdbRatings?.metascore ?? null;
  const tmdb = title.voteAverage ? Number((title.voteAverage * 10).toFixed(0)) : null;

  const data = truncateJson({
    titleId: title.id,
    titleName: title.title,
    poster: title.poster,
    releaseDate: title.releaseDate,
    genres: title.genres.slice(0, 3),
    director: title.director,
    runtime: title.runtime,
    voteAverage: roundRating(title.voteAverage),
    voteCount: title.voteCount,
    overview: title.overview ? title.overview.slice(0, 220) : '',
    rottenTomatoes: rt !== null ? `${rt}%` : null,
    imdbRating: imdb !== null ? `${imdb}/10` : null,
    metascore: meta !== null ? `${meta}/100` : null,
    tmdbScore: tmdb !== null ? `${tmdb}%` : null,
    mpaaRating: omdbRatings?.rated || null,
    awards: omdbRatings?.awards || null,
    boxOffice: omdbRatings?.boxOffice || null,
  });

  const ratingsSummary = [
    rt !== null ? `Rotten Tomatoes: ${rt}%` : null,
    imdb !== null ? `IMDb: ${imdb}/10` : null,
    meta !== null ? `Metascore: ${meta}` : null,
    tmdb !== null ? `TMDB: ${tmdb}%` : null,
  ].filter(Boolean).join(' | ') || 'Critical ratings pending';

  return {
    name: 'get_critical_consensus',
    cardType: 'details',
    data,
    asOf: new Date().toISOString(),
    source: 'omdb_cache_7d',
    summary: `Quad-Consensus for "${title.title}": ${ratingsSummary}.`,
  };
}

export async function executeFindNearbyCinemas(
  args: Record<string, unknown>,
  context: ToolExecutionContext = {}
): Promise<ToolResult> {
  const region = normalizeRegion(args.region || context.region, 'IN');
  const city = cleanString(args.city, 50) || (region === 'US' ? 'New York' : 'Mumbai');
  const limit = cleanInt(args.limit, 1, 10) || 6;

  const result = await withTimeout(findNearbyTheaters(undefined, undefined, city, region), 4500, {
    source: 'curated' as const,
    cityLabel: city,
    theaters: getCuratedTheaters(region),
  });
  let rawTheaters = result?.theaters || [];
  if (rawTheaters.length === 0) {
    rawTheaters = getCuratedTheaters(region);
  }
  const theaters = rawTheaters.slice(0, limit);
  const fallbackBookingUrl = region === 'US' ? 'https://www.fandango.com' : 'https://in.bookmyshow.com';

  const data = truncateJson({
    city: result?.cityLabel || city,
    region,
    source: result?.source || 'curated',
    totalFound: theaters.length,
    cinemas: theaters.map((c) => ({
      name: c.name,
      address: c.address,
      distanceKm: c.distanceKm,
      brand: c.chain || 'Cinema',
      bookingUrl: c.website && c.website.startsWith('https://') ? c.website : fallbackBookingUrl,
    })),
  });

  const cinemaNames = theaters.map((c) => c.name).join(', ') || 'No cinemas found';

  return {
    name: 'find_nearby_cinemas',
    cardType: 'list',
    data,
    asOf: new Date().toISOString(),
    source: 'openstreetmap_cache',
    summary: `Found ${theaters.length} cinemas near ${result?.cityLabel || city}: ${cinemaNames}.`,
  };
}

export async function executeGetModelAccuracy(): Promise<ToolResult> {
  try {
    const { getAccuracyMetrics } = await import('../../accuracy/backtest');
    const metrics = (await getAccuracyMetrics());
    const summary = metrics?.summary;
    const brier = summary?.totalEvaluatedTitles ? summary.brierScore : null;
    const hitRate = summary?.hitFlopAccuracy ?? null;
    const total = summary?.totalEvaluatedTitles ?? 0;
    const mape = summary?.overallMape ?? null;

    let communityTrack: { brierScore: number; hitRate: number; totalResolved: number } | null = null;
    let biggestMisses: Array<{
      titleName: string;
      predictedProbability: number;
      actualHit: boolean;
      actualRevenueMillions: number;
      errorReason: string;
    }> = [];
    let recentReceipts: Array<{
      titleName: string;
      predictedProbability: number;
      verdict: string;
      actualRevenueMillions: number;
    }> = [];

    try {
      const publicReceipts = (await getPublicReceipts());
      if (publicReceipts?.communityTrack) {
        communityTrack = {
          brierScore: publicReceipts.communityTrack.brierScore,
          hitRate: publicReceipts.communityTrack.hitRate,
          totalResolved: publicReceipts.communityTrack.totalResolved,
        };
      }
      biggestMisses = (publicReceipts?.biggestMisses || []).slice(0, 3).map((m) => ({
        titleName: m.titleName,
        predictedProbability: m.predictedProbability,
        actualHit: m.actualHit,
        actualRevenueMillions: Math.round((m.actualRevenue || 0) / 1e6),
        errorReason: m.errorReason,
      }));
      recentReceipts = (publicReceipts?.receipts || []).slice(0, 3).map((r) => ({
        titleName: r.titleName,
        predictedProbability: r.predictedProbability,
        verdict: r.verdict,
        actualRevenueMillions: Math.round((r.actualRevenue || 0) / 1e6),
      }));
    } catch {
      // Receipts enrichment is optional if table is empty/unmigrated
    }

    const data = truncateJson({
      overallBrierScore: brier,
      baselineBrierScore: 0.245,
      hitAccuracyRate: hitRate,
      totalResolved: total,
      overallMape: mape,
      modelVersion: 'v3-calibrated',
      benchmarks: (metrics?.benchmarkComparison || []).slice(0, 3),
      communityTrack,
      biggestMisses,
      recentReceipts,
      asOf: new Date().toISOString(),
    });

    return {
      name: 'get_model_accuracy',
      cardType: 'model_accuracy',
      data,
      asOf: new Date().toISOString(),
      source: 'accuracy_backtest',
      summary: brier !== null
        ? `Backtest of the live model on ${total} released films (pre-release information only): Brier score ${Number(brier).toFixed(3)} vs ${Number(summary?.baselineBrier ?? 0).toFixed(3)} for always guessing the base rate; hit/flop calls right ${hitRate ?? 'N/A'}%; median gross error ${mape ?? 'N/A'}%.`
        : 'Accuracy metrics not yet available.',
    };
  } catch (err: any) {
    return {
      name: 'get_model_accuracy',
      cardType: 'model_accuracy',
      data: { error: err?.message || 'Accuracy metrics unavailable' },
      asOf: new Date().toISOString(),
      source: 'accuracy_backtest',
      summary: 'Accuracy metrics not yet available.',
    };
  }
}


// ─── Title resolution ────────────────────────────────────────────────────────
// The model must never guess ids. Every film argument goes through here: a name is searched
// (honouring year and film/series), and an id that doesn't match the name it came with is replaced
// by the search result. Ids the current catalogue can't open (old demo ids) are rejected.

const normTitle = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

/** 0..1 similarity between two titles (token overlap, exact match = 1). */
export function titleSimilarity(a: string, b: string): number {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const xs = new Set(x.split(' '));
  const ys = new Set(y.split(' '));
  let common = 0;
  for (const w of xs) if (ys.has(w)) common++;
  const overlap = common / Math.max(xs.size, ys.size);
  return x.includes(y) || y.includes(x) ? Math.max(overlap, 0.75) : overlap;
}

export interface ResolvedTitle { id: string; title: string; candidates: Array<{ id: string; title: string; year: string | null; mediaType: string }> }

/** Best catalogue match for a name, preferring exact titles and the requested year / media type. */
export async function resolveTitleQuery(query: string, opts: { year?: number; media?: 'movie' | 'tv' | 'all' } = {}): Promise<ResolvedTitle | null> {
  const q = query.trim();
  if (!q) return null;
  const res = await withTimeout(catalog({ search: q, media: opts.media ?? 'all', year: opts.year, page: 1, collection: 'trending' }), 4500, null as any);
  const items: Title[] = (res?.items || []).filter((t: Title) => titleIdAvailable(t.id));
  if (!items.length) return null;
  const scored = items.slice(0, 12).map((t, i) => {
    let score = titleSimilarity(q, t.title) * 10 - i * 0.15; // relevance order still matters a little
    if (opts.year && t.releaseDate?.startsWith(String(opts.year))) score += 3;
    score += Math.min(2, Math.log10(1 + (t.popularity ?? 0)) / 2); // well-known titles win close calls
    return { t, score };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0].t;
  return {
    id: best.id,
    title: best.title,
    candidates: scored.slice(0, 4).map(({ t }) => ({ id: t.id, title: t.title, year: t.releaseDate ? t.releaseDate.slice(0, 4) : null, mediaType: t.mediaType })),
  };
}

/** Turns {titleId?, query?, year?, type?} into a trusted titleId (or throws a message the model can act on). */
async function resolveTitleArg(idRaw: unknown, queryRaw: unknown, yearRaw: unknown, typeRaw: unknown, fallbackId?: string): Promise<string> {
  const id = cleanString(idRaw);
  const query = cleanString(queryRaw);
  const year = cleanInt(yearRaw, 1888, 2100);
  const media = typeRaw === 'movie' || typeRaw === 'tv' ? typeRaw : 'all';
  if (id && titleIdAvailable(id)) {
    if (!query) return id;
    // An id given together with a name must actually be that film.
    const t = await withTimeout(titleById(id), 4000, null as any);
    if (t && titleSimilarity(query, t.title) >= 0.5) return id;
  }
  if (query) {
    const r = await resolveTitleQuery(query, { year, media });
    if (r) return r.id;
    throw new Error(`No title found for "${query}". Ask the user to check the name (and year).`);
  }
  if (id) throw new Error(`"${id}" is not a valid CinePulse title id. Call search_titles with the film's name first.`);
  if (fallbackId && titleIdAvailable(fallbackId)) return fallbackId;
  throw new Error('No title given. Ask which film or series the user means.');
}

// ─── Dispatcher ──────────────────────────────────────────────────────────────

const TITLE_SCOPED_TOOLS = new Set([
  'get_title_details',
  'get_forecast',
  'get_community_pulse',
  'find_where_to_watch',
  'get_critical_consensus',
  'add_to_library',
  'make_opening_call',
]);

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolExecutionContext = {}
): Promise<ToolResult> {
  try {
    if ((args as { __parseError?: boolean }).__parseError) {
      throw new Error('Your tool arguments were not valid JSON. Call the tool again with valid arguments.');
    }
    // Every film argument is resolved on the server: names are searched, guessed or stale ids are
    // rejected, and only with no film named at all does the page's current title fill in.
    const effectiveArgs = { ...args };
    if (TITLE_SCOPED_TOOLS.has(name)) {
      effectiveArgs.titleId = await resolveTitleArg(args.titleId, args.query ?? args.title, args.year, args.type, context.titleContext);
    }
    if (name === 'compare_titles') {
      effectiveArgs.idA = await resolveTitleArg(args.idA, args.queryA, args.yearA, undefined);
      effectiveArgs.idB = await resolveTitleArg(args.idB, args.queryB, args.yearB, undefined);
    }

    switch (name) {
      case 'search_titles':
        return await executeSearchTitles(effectiveArgs);
      case 'get_title_details':
        return await executeGetTitleDetails(effectiveArgs, context);
      case 'get_forecast':
        return await executeGetForecast(effectiveArgs, context);
      case 'get_community_pulse':
        return await executeGetCommunityPulse(effectiveArgs, context.user);
      case 'get_trending':
        return await executeGetTrending(
          !effectiveArgs.region && context.region
            ? { ...effectiveArgs, region: context.region }
            : effectiveArgs
        );
      case 'recommend_for_me':
        return await executeRecommendForMe(context.user);
      case 'mood_search':
        return await executeMoodSearch(effectiveArgs, context.ip);
      case 'compare_titles':
        return await executeCompareTitles(effectiveArgs);
      case 'get_my_accuracy':
        return await executeGetMyAccuracy(context.user);
      case 'get_model_accuracy':
        return await executeGetModelAccuracy();
      case 'get_contrarian_picks':
        return await executeGetContrarianPicks();
      case 'find_where_to_watch':
        return await executeFindWhereToWatch(effectiveArgs, context);
      case 'get_critical_consensus':
        return await executeGetCriticalConsensus(effectiveArgs);
      case 'find_nearby_cinemas':
        return await executeFindNearbyCinemas(effectiveArgs, context);
      case 'add_to_library':
        return await proposeAddToLibrary(effectiveArgs);
      case 'make_opening_call':
        return await proposeMakeOpeningCall(effectiveArgs);
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error: any) {
    return {
      name,
      cardType: 'error',
      data: { error: error?.message || 'Tool execution failed' },
      error: error?.message || 'Tool execution failed',
      summary: `Failed to execute ${name}: ${error?.message || 'Unknown error'}`,
    };
  }
}

// ─── Tool Definitions for LLM Function Calling ────────────────────────────────

const RAW_TOOL_DEFINITIONS = [
  {
    name: 'search_titles',
    description: 'Search for movies and TV series by title query, media type, release year, or language.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Title keywords to search for (e.g. "Dune", "Oppenheimer")' },
        type: { type: 'STRING', enum: ['movie', 'tv', 'all'], description: 'Media type filter' },
        year: { type: 'INTEGER', description: 'Release year filter (e.g. 2024)' },
        language: { type: 'STRING', description: 'ISO 639-1 language code (e.g. "hi", "en")' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_title_details',
    description: 'Get full metadata for a specific title by its ID (e.g. synopsis, genres, director, cast, budget, release date).',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'A CinePulse title id copied exactly from an earlier tool result. If you only know the name, leave this out and pass query.' },
      },
      required: ['titleId'],
    },
  },
  {
    name: 'get_forecast',
    description: 'Get the algorithmic box-office forecast AND reported actual gross (if already released) for a title: hit probability (0-100%), P10/P50/P90 revenue range, confidence, waterfall drivers, hype momentum, and optional INR Crores equivalent.',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID to fetch the forecast for' },
        region: { type: 'STRING', description: 'Optional region ("IN" adds INR Crores equivalent)' },
      },
      required: ['titleId'],
    },
  },
  {
    name: 'get_community_pulse',
    description: 'Get community crowd sentiment and vote distribution (Hit vs Flop count, hit share percentage, confidence intervals, sample size).',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID to check community sentiment for' },
      },
      required: ['titleId'],
    },
  },
  {
    name: 'get_trending',
    description: 'Get currently trending movies and series across the CinePulse catalog. Pass type="movie" when the user asks about films, movies, or theatrical releases.',
    parameters: {
      type: 'OBJECT',
      properties: {
        type: { type: 'STRING', enum: ['all', 'movie', 'tv'], description: 'Filter by media type ("movie", "tv", or "all")' },
        region: { type: 'STRING', description: 'Optional region code (e.g. "US", "IN")' },
        language: { type: 'STRING', description: 'Optional language code' },
      },
    },
  },
  {
    name: 'recommend_for_me',
    description: 'Get personalized recommendations tailored to the logged-in user\'s authentic Taste DNA and rating history.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'mood_search',
    description: 'Search movies using natural language queries like "slow-burn sci-fi thriller under 2 hours" or "fun feel-good 90s comedy".',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Natural language mood description or vibe' },
      },
      required: ['query'],
    },
  },
  {
    name: 'compare_titles',
    description: 'Compare two films side-by-side on box office predictions, hit probability, and audience reception.',
    parameters: {
      type: 'OBJECT',
      properties: {
        idA: { type: 'STRING', description: 'First title ID' },
        idB: { type: 'STRING', description: 'Second title ID' },
      },
      required: ['idA', 'idB'],
    },
  },
  {
    name: 'get_my_accuracy',
    description: 'Retrieve the signed-in user\'s prediction track record, Brier accuracy score, and leaderboard ranking.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'get_contrarian_picks',
    description: 'Find releases where the algorithmic model prediction diverges sharply from the community crowd consensus (by 20%+).',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'find_where_to_watch',
    description: 'Find verified streaming services (Hotstar, Prime Video, Apple TV, Netflix, Hulu, Max) and direct watch links with rental/purchase prices in the user region currency.',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID (e.g. "movie-693134")' },
        query: { type: 'STRING', description: 'Movie title name if titleId is not known' },
        region: { type: 'STRING', description: 'ISO country code (defaults to user region, e.g. "IN" or "US")' },
      },
    },
  },
  {
    name: 'get_critical_consensus',
    description: 'Get Quad-Consensus critical ratings: Rotten Tomatoes %, IMDb rating, Metascore, TMDB score, awards, and MPAA certification.',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID' },
        query: { type: 'STRING', description: 'Movie title name' },
      },
    },
  },
  {
    name: 'find_nearby_cinemas',
    description: 'Locate nearby cinema halls (PVR INOX, Cinépolis, AMC) via OpenStreetMap with distance and direct booking links.',
    parameters: {
      type: 'OBJECT',
      properties: {
        city: { type: 'STRING', description: 'City name (e.g. "Mumbai", "Delhi", "Bengaluru", "London", "New York")' },
        limit: { type: 'INTEGER', description: 'Maximum cinemas to return (1-10)' },
      },
      required: ['city'],
    },
  },
  {
    name: 'add_to_library',
    description: 'Propose adding a film to the user\'s library or watchlist. IMPORTANT: This will NOT execute directly; it returns a confirmation card for the user to confirm.',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID to add' },
        list: { type: 'STRING', enum: ['watchlist', 'watching', 'watched'], description: 'Target list name' },
      },
      required: ['titleId'],
    },
  },
  {
    name: 'make_opening_call',
    description: 'Propose submitting an opening weekend box-office forecast call (Hit or Flop). IMPORTANT: This will NOT execute directly; it returns a confirmation card for the user to confirm.',
    parameters: {
      type: 'OBJECT',
      properties: {
        titleId: { type: 'STRING', description: 'The title ID' },
        choice: { type: 'STRING', enum: ['hit', 'flop'], description: 'Hit or Flop call' },
      },
      required: ['titleId', 'choice'],
    },
  },
  {
    name: 'get_model_accuracy',
    description: "Get the CinePulse algorithmic model's accuracy track record & receipts: overall Brier score, baseline comparison, 90-day hit accuracy rate, MAPE, community comparison, and recent resolved calls / biggest misses.",
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
];

export const TOOL_SCHEMAS = RAW_TOOL_DEFINITIONS.map(
  (t) => `- **${t.name}**: ${t.description}`
).join('\n');

/**
 * Every film-scoped tool also accepts the film's name (+ year/type); compare accepts two names.
 * The server resolves names to ids, so the model never has to guess one.
 */
export const TOOL_DEFINITIONS = RAW_TOOL_DEFINITIONS.map((t: any) => {
  const props = { ...(t.parameters?.properties || {}) };
  if (props.titleId) {
    props.titleId = { type: 'STRING', description: 'A CinePulse title id copied exactly from an earlier tool result. If you only know the name, leave this out and pass query.' };
    if (!props.query) props.query = { type: 'STRING', description: 'The film or series name as the user wrote it (used when you have no id).' };
    if (!props.year) props.year = { type: 'INTEGER', description: 'Release year, when the user gave one (e.g. 1984).' };
    if (!props.type) props.type = { type: 'STRING', enum: ['movie', 'tv', 'all'], description: 'Film or series, when known.' };
  }
  if (t.name === 'compare_titles') {
    props.queryA = { type: 'STRING', description: 'Name of the first title (when you have no idA).' };
    props.queryB = { type: 'STRING', description: 'Name of the second title (when you have no idB).' };
  }
  const required = (t.parameters?.required || []).filter((r: string) => !['titleId', 'idA', 'idB'].includes(r));
  return { ...t, parameters: { ...t.parameters, properties: props, required } };
});
