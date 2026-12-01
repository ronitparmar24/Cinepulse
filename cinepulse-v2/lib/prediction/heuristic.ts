/**
 * CinePulse heuristic forecaster v2 — pure and deterministic.
 *
 * Turns the pre-release signals we can get from TMDB (see lib/prediction/signals.ts)
 * into a calibrated box-office call for films, or a non-monetary buzz outlook for
 * series and streaming-only premieres.
 *
 * Method, in log10 USD worldwide gross:
 *   1. Independent "anchors" estimate scale: comparable films in the same
 *      collection, the director's recent grosses, the budget (if disclosed) and a
 *      hype anchor built from popularity, studio, star power, genre, IP and market.
 *      They are blended by how much each is worth (comps count most).
 *   2. Global modifiers: release window (summer, holidays, Indian festivals),
 *      buzz trend, limited vs wide release, certification, runtime, early reactions.
 *   3. Uncertainty (sigma) grows as signals drop out, so a low-signal film gets a
 *      wide range and Low confidence instead of no call.
 *   4. Hit = worldwide gross >= 2.5x budget (the rule used to resolve receipts).
 *      With the budget estimated when not disclosed, the gap to the hit line is a
 *      z-score on the log scale. P(hit) = sigmoid(a·z), with the slope a fitted on
 *      the released-film backtest (data/hit-calibration.json, cross-validated, kept
 *      only if it beats the default out of sample). Scores past the backtest's range
 *      grow logarithmically, then a light shrink toward 50% for medium / low
 *      confidence. No hard cap: odds stay continuous.
 *
 * Same inputs (signals + context) always give the same output. No I/O here.
 * Rule-based estimate, not a trained model and not a financial forecast.
 */

export const HEURISTIC_MODEL_VERSION = 'cinepulse-heuristic-v2' as const;

import hitCalibration from '../../data/hit-calibration.json';

export interface HitCalibration { version: string; a: number; b: number; /** |z| beyond which scores grow logarithmically. */ zKnee?: number }
const calJson = hitCalibration as { version: string; a: number; b: number; zKnee?: number };
export const HIT_CALIBRATION: HitCalibration = { version: String(calJson.version), a: Number(calJson.a), b: Number(calJson.b), zKnee: calJson.zKnee ? Number(calJson.zKnee) : undefined };

/**
 * Past the range of scores the calibration was fitted on, a bigger gap still means better odds,
 * but only logarithmically: no runaway confidence from extrapolating, and no flat cap either.
 */
export function softenZ(z: number, knee?: number): number {
  if (!knee || Math.abs(z) <= knee) return z;
  return Math.sign(z) * (knee + Math.log(1 + Math.abs(z) - knee));
}

const CONF_WEIGHT: Record<Confidence, number> = { high: 1, medium: 0.9, low: 0.75 };

/** Hit probability (0-1) from the z-score: fitted logistic, then a light confidence shrink. */
export function calibratedHitProbability(z: number, confidence: Confidence, cal: HitCalibration = HIT_CALIBRATION): number {
  const raw = 1 / (1 + Math.exp(-(cal.a * softenZ(z, cal.zKnee) + cal.b)));
  return 0.5 + (raw - 0.5) * CONF_WEIGHT[confidence];
}

/** The pre-calibration mapping (normal tail, confidence shrink, capped to 8-92%), kept to compare against. */
export function legacyHitProbability(z: number, confidence: Confidence): number {
  const shrink = confidence === 'high' ? 0.92 : confidence === 'medium' ? 0.8 : 0.6;
  return Math.min(0.92, Math.max(0.08, 0.5 + (normalCdf(z) - 0.5) * shrink));
}

export interface ComparableFilm {
  title: string;
  releaseDate: string | null;
  revenueUsd: number | null;
  budgetUsd: number | null;
}

export interface ReleaseInfo {
  /** Whether any IN/US (or home-region) release record exists at all. */
  known: boolean;
  /** Wide theatrical (TMDB type 3) in a tracked region. */
  theatrical: boolean;
  /** Limited / premiere-only (types 1-2) without a wide date. */
  limited: boolean;
  /** Digital or TV premiere (types 4, 6). */
  digital: boolean;
}

export interface FilmSignals {
  id: string;
  title: string;
  mediaType: 'movie' | 'tv';
  releaseDate: string | null;
  genres: string[];
  runtime: number | null;
  budgetUsd: number | null;
  originalLanguage: string | null;
  productionCountries: string[];
  companies: string[];
  networks: string[];
  collection: { name: string; partsReleased: number; comps: ComparableFilm[] } | null;
  popularity: number | null;
  /** current / baseline - 1 over the last few days, or null when unknown. */
  popularityTrend: number | null;
  voteCount: number;
  voteAverage: number | null;
  /** Billing order; TMDB person popularity. */
  cast: { name: string; popularity: number }[];
  director: string | null;
  directorComps: ComparableFilm[];
  certification: string | null;
  release: ReleaseInfo;
  keywords: string[];
  hasTrailer: boolean;
  seasons: number | null;
  /** Official trailer on YouTube (views, days since upload). */
  trailer: { views: number; daysSinceUpload: number | null } | null;
  /** Trakt demand: rank in "most anticipated" and list / watcher counts. */
  trakt: { anticipatedRank: number | null; lists: number | null; watchers: number | null } | null;
  /** News articles in the last 30 days (GNews). */
  pressArticles: number | null;
  /** Nearest Indian festival window (for Indian-language films). */
  festival: { name: string | null; weight: number; days: number | null } | null;
}

export interface ForecastContext {
  /** Epoch ms used for days-to-release. Pass a fixed value for reproducible output. */
  nowMs: number;
  /** Display currency for the range (region's currency) and units per USD. */
  currency: 'INR' | 'USD';
  fxRate: number;
}

export type Impact = 'positive' | 'negative' | 'neutral';
export interface Driver { label: string; impact: Impact }
export type Confidence = 'high' | 'medium' | 'low';
export type BuzzLevel = 'rising' | 'steady' | 'quiet';

export interface HeuristicForecast {
  kind: 'box-office' | 'buzz' | 'abstain';
  hitProbability: number;
  flopProbability: number;
  confidence: Confidence;
  /** Worldwide gross, USD (P10 / P50 / P90). */
  revenueUsd: { low: number; mid: number; high: number } | null;
  /** Same range in the region's currency. */
  range: { currency: 'INR' | 'USD'; low: number; mid: number; high: number; fxRate: number; scope: 'worldwide' } | null;
  /** 2-4 short "why" lines, strongest first. */
  drivers: Driver[];
  /** Every signal the model weighed (for the detail view). */
  factors: Driver[];
  buzz: { level: BuzzLevel; score: number; drivers: Driver[] } | null;
  signalsUsed: string[];
  signalsMissing: string[];
  abstainReason: string | null;
  budget: { usd: number; estimated: boolean } | null;
  /** Internals, for the waterfall and tests. */
  model: {
    muLog10: number;
    sigma: number;
    thresholdLog10: number | null;
    /** Scale estimates blended into the base (log10 USD, weight). */
    anchors: { name: string; log10: number; weight: number }[];
    /** Log10 of the blended base before modifiers. */
    baseLog10: number;
    /** Release-window, buzz-trend, release-type ... shifts applied after blending. */
    contributions: { name: string; log10: number }[];
    /** Gap to the hit line in standard deviations (what the calibration maps to a probability). */
    z?: number;
  } | null;
}

// ─── Lookup tables ────────────────────────────────────────────────────────────

const INDIAN_LANGS = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'bn', 'mr', 'pa', 'gu', 'or', 'as']);
const BIG_FOREIGN_LANGS = new Set(['ja', 'ko', 'zh', 'cn', 'fr', 'es', 'de', 'it']);

const MAJOR_STUDIO = /marvel studios|walt disney|pixar|lucasfilm|universal pictures|warner bros|columbia pictures|sony pictures|paramount|20th century|twentieth century|legendary|illumination|dreamworks|new line cinema|metro-goldwyn|dc studios|blue sky/i;
const ANIMATION_MAJOR = /pixar|walt disney animation|illumination|dreamworks animation|sony pictures animation|20th century animation|blue sky|warner bros\. pictures animation/i;
const MID_STUDIO = /lionsgate|a24|neon|focus features|searchlight|blumhouse|miramax|stx|amazon mgm|working title|entertainment one|summit|screen gems|orion|annapurna|skydance|bad robot|atomic monster|87north|toho|cj entertainment|gaumont|path[eé]|studiocanal|angel studios|village roadshow|constantin|toei|shochiku/i;
const INDIAN_MAJOR = /yash raj|red chillies|dharma|t-series|excel entertainment|hombale|mythri|sun pictures|lyca|geetha arts|aa films|jio studios|maddock|zee studios|reliance entertainment|nadiadwala|vinod chopra|aamir khan|salman khan films|ajay devgn|uv creations|dvv|haarika|kvn|pen studios|sithara|vyjayanthi|prime focus|sri venkateswara/i;
const STREAMER = /netflix|amazon studios|apple studios|apple tv|disney\+|hulu|max original|jiocinema|jiohotstar|zee5|sonyliv|prime video/i;
const NETWORK_MAJOR = /netflix|hbo|max|disney\+|apple tv|prime video|amazon|bbc|hulu|fx|peacock|paramount\+|jiohotstar|hotstar|sonyliv|zee5|showtime|starz|amc|itv|channel 4/i;
const IP_KEYWORD = /based on (comic|novel|book|video game|manga|young adult|true story|children's book|play|tv series)|remake|reboot|sequel|prequel|spin.?off|superhero|marvel|dc extended|live action remake|shared universe/i;

const GENRE_SCALE: Record<string, number> = {
  'Action': 0.1, 'Adventure': 0.1, 'Science Fiction': 0.1, 'Fantasy': 0.1, 'Animation': 0.1, 'Family': 0.06,
  'Horror': 0, 'Thriller': 0, 'Comedy': 0, 'Crime': -0.05, 'Mystery': -0.05,
  'Drama': -0.15, 'Romance': -0.12, 'Music': -0.12, 'History': -0.12, 'War': -0.08, 'Western': -0.15,
  'Documentary': -0.45, 'TV Movie': -0.5,
};

/** log10 shift to the budget prior by genre (how expensive this kind of film tends to be). */
const GENRE_BUDGET: Record<string, number> = {
  'Action': 0.15, 'Adventure': 0.15, 'Science Fiction': 0.15, 'Fantasy': 0.15, 'Animation': 0.1,
  'Horror': -0.35, 'Comedy': -0.2, 'Drama': -0.2, 'Romance': -0.2, 'Music': -0.2, 'Documentary': -0.6, 'TV Movie': -0.5,
};

const LOG_HIT_MULTIPLE = Math.log10(2.5);
const LOG_TYPICAL_MULTIPLE = Math.log10(2.4);

// ─── Small helpers ────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, step = 1) => Math.round(v / step) * step;

/** Standard normal CDF (Abramowitz-Stegun 7.1.26), accurate to ~1e-7. */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** "$714M", "$1.2B", "$850K". */
export function usdShort(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(v >= 1e10 ? 0 : 1)}B`;
  if (v >= 1e6) return `$${Math.round(v / 1e6)}M`;
  return `$${Math.max(1, Math.round(v / 1e3))}K`;
}

function daysUntilRelease(releaseDate: string | null, nowMs: number): number | null {
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) return null;
  const t = Date.parse(`${releaseDate}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.round((t - nowMs) / 86_400_000);
}

function firstMatch(list: string[], re: RegExp): string | null {
  return list.find((x) => re.test(x)) ?? null;
}

function genreSet(genres: string[]): Set<string> {
  // TMDB tv genres ("Sci-Fi & Fantasy", "Action & Adventure") map onto film names.
  const out = new Set<string>();
  for (const g of genres) {
    if (g === 'Sci-Fi & Fantasy') { out.add('Science Fiction'); out.add('Fantasy'); }
    else if (g === 'Action & Adventure') { out.add('Action'); out.add('Adventure'); }
    else if (g === 'War & Politics') out.add('War');
    else if (g === 'Sci-Fi') out.add('Science Fiction');
    else out.add(g);
  }
  return out;
}

function genreEffect(genres: Set<string>, table: Record<string, number>): number {
  let best: number | null = null;
  for (const g of genres) if (table[g] !== undefined) best = best === null ? table[g] : Math.max(best, table[g]);
  return best ?? 0;
}

type Market = 'english' | 'indian' | 'big-foreign' | 'local';
function marketOf(s: FilmSignals): Market {
  const lang = (s.originalLanguage || '').toLowerCase();
  if (!lang || lang === 'en') return 'english';
  if (INDIAN_LANGS.has(lang)) return 'indian';
  if (BIG_FOREIGN_LANGS.has(lang)) return 'big-foreign';
  return 'local';
}

type StarTier = 'a-list' | 'known' | 'unknown' | 'none';
function starPower(s: FilmSignals, market: Market): { tier: StarTier; lead: string | null } {
  const top = s.cast.slice(0, 4).filter((c) => Number.isFinite(c.popularity));
  if (!top.length) return { tier: 'none', lead: null };
  const best = top.reduce((a, b) => (b.popularity > a.popularity ? b : a));
  // Person popularity on TMDB runs lower for stars of non-English cinema.
  const scale = market === 'english' ? 1 : 0.4;
  const tier: StarTier = best.popularity >= 8 * scale ? 'a-list' : best.popularity >= 4 * scale ? 'known' : 'unknown';
  return { tier, lead: tier === 'unknown' ? null : best.name };
}

/** A comparable counts only with a real theatrical gross (streaming films carry token figures). */
const grossed = (c: ComparableFilm) => !!c.revenueUsd && c.revenueUsd >= 1_000_000;

function weightedLog(comps: ComparableFilm[]): number | null {
  const vals = comps.filter(grossed).map((c) => Math.log10(c.revenueUsd!));
  if (!vals.length) return null;
  if (vals.length === 1) return vals[0];
  // Most recent first: 0.6 / 0.4 (third ignored if present beyond small weight).
  const w = [0.6, 0.4, 0.2].slice(0, vals.length);
  const sw = w.reduce((a, b) => a + b, 0);
  return vals.slice(0, w.length).reduce((acc, v, i) => acc + v * w[i], 0) / sw;
}

function medianLog(comps: ComparableFilm[]): number | null {
  const vals = comps.filter(grossed).map((c) => Math.log10(c.revenueUsd!)).sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/** Release-window effect (log10) with a label. Indian films also get festival windows. */
function seasonEffect(releaseDate: string | null, market: Market, festival: { name: string | null; weight: number; days: number | null }): { log10: number; label: string | null } {
  if (!releaseDate) return { log10: 0, label: null };
  const month = Number(releaseDate.slice(5, 7));
  const day = Number(releaseDate.slice(8, 10));
  let effect = 0; let label: string | null = null;
  if (month >= 5 && month <= 7) { effect = 0.06; label = 'Summer release'; }
  else if ((month === 11 && day >= 15) || month === 12) { effect = 0.06; label = 'Holiday release'; }
  else if (month === 1 || month === 2) { effect = -0.06; label = 'Quiet January-February window'; }
  else if (month === 9) { effect = -0.04; label = 'Post-summer lull'; }
  if (market === 'indian' && festival.name && festival.days !== null && festival.days <= 4) {
    const f = 0.08 * festival.weight;
    if (f > effect) { effect = f; label = `${festival.name} release window`; }
  }
  return { log10: effect, label };
}

/** "12M", "850K", "4.2K". */
export function countShort(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${v >= 1e7 ? Math.round(v / 1e6) : (v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${v >= 1e4 ? Math.round(v / 1e3) : (v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function trailerLabel(t: NonNullable<FilmSignals['trailer']>): string {
  const d = t.daysSinceUpload;
  return `Trailer: ${countShort(t.views)} views${d !== null && d <= 120 ? ` in ${d} ${d === 1 ? 'day' : 'days'}` : ''}`;
}

/** log10 effects of trailer views, Trakt anticipation and press volume (each small, bounded). */
function demandTerms(s: FilmSignals): { log10: number; drivers: { d: Driver; w: number }[]; used: string[]; points: number } {
  const drivers: { d: Driver; w: number }[] = [];
  const used: string[] = [];
  let log10 = 0; let points = 0;
  if (s.trailer && s.trailer.views > 0) {
    used.push('trailer views'); points += 1;
    // ~3M views is par for a wide release; views per day matters for fresh trailers.
    const perDay = s.trailer.daysSinceUpload ? s.trailer.views / s.trailer.daysSinceUpload : s.trailer.views / 60;
    const t = clamp(0.08 * (Math.log10(s.trailer.views) - 6.5) + 0.04 * (Math.log10(1 + perDay) - 4.5), -0.12, 0.15);
    log10 += t;
    if (Math.abs(t) >= 0.02) drivers.push({ d: { label: t > 0 ? trailerLabel(s.trailer) : `Trailer drawing few views (${countShort(s.trailer.views)})`, impact: t > 0 ? 'positive' : 'negative' }, w: Math.abs(t) * 1.4 });
  }
  if (s.trakt) {
    used.push('Trakt anticipation'); points += 0.5;
    let t = 0;
    if (s.trakt.anticipatedRank !== null && s.trakt.anticipatedRank <= 25) t = 0.12 - s.trakt.anticipatedRank * 0.002;
    else if (s.trakt.lists !== null) t = clamp(0.06 * (Math.log10(1 + s.trakt.lists) - 2.3), -0.06, 0.1);
    log10 += t;
    if (t >= 0.05) drivers.push({ d: { label: s.trakt.anticipatedRank !== null && s.trakt.anticipatedRank <= 25 ? `High Trakt anticipation (#${s.trakt.anticipatedRank})` : 'Strong Trakt watchlisting', impact: 'positive' }, w: t * 1.3 });
    else if (t <= -0.04) drivers.push({ d: { label: 'Little Trakt interest', impact: 'negative' }, w: Math.abs(t) * 1.3 });
  }
  if (s.pressArticles !== null) {
    used.push('press coverage'); points += 0.5;
    const n = s.pressArticles;
    const t = n >= 100 ? 0.06 : n >= 20 ? 0.03 : n <= 2 ? -0.03 : 0;
    log10 += t;
    if (t > 0) drivers.push({ d: { label: n >= 100 ? 'Lots of press' : 'Steady press coverage', impact: 'positive' }, w: t * 1.3 });
    else if (t < 0) drivers.push({ d: { label: 'Little press so far', impact: 'negative' }, w: Math.abs(t) * 1.3 });
  }
  return { log10, drivers, used, points };
}

// ─── Buzz outlook (series, streaming premieres) ──────────────────────────────

export function buzzOutlook(s: FilmSignals, ctx: ForecastContext): { level: BuzzLevel; score: number; drivers: Driver[]; confidence: Confidence; used: string[] } {
  const days = daysUntilRelease(s.releaseDate, ctx.nowMs);
  const market = marketOf(s);
  const pop = s.popularity ?? 0;
  const popAdj = Math.log10(1 + pop) + clamp(0.22 * Math.log10(Math.max(1, (days ?? 0) / 14)), 0, 0.3);
  const cands: { d: Driver; w: number }[] = [];
  const used: string[] = [];
  let score = 50;

  if (s.popularity !== null) {
    used.push('popularity');
    const hype = clamp(22 * (popAdj - 1), -30, 32);
    score += hype;
    if (popAdj >= 1.5) cands.push({ d: { label: 'Strong early interest', impact: 'positive' }, w: Math.abs(hype) });
    else if (popAdj <= 0.75) cands.push({ d: { label: 'Little buzz so far', impact: 'negative' }, w: Math.abs(hype) });
    else cands.push({ d: { label: 'Moderate early interest', impact: 'neutral' }, w: 2 });
  }
  if (s.popularityTrend !== null) {
    used.push('popularity trend');
    if (s.popularityTrend >= 0.25) { score += 10; cands.push({ d: { label: 'Interest climbing this week', impact: 'positive' }, w: 10 }); }
    else if (s.popularityTrend <= -0.25) { score -= 8; cands.push({ d: { label: 'Interest cooling', impact: 'negative' }, w: 8 }); }
  }
  const ip = s.collection || s.keywords.some((k) => IP_KEYWORD.test(k));
  if (ip) {
    used.push('IP / source material');
    score += 8;
    const novel = s.keywords.find((k) => /based on (novel|book|young adult|children's book|manga|comic)/i.test(k));
    cands.push({ d: { label: novel ? 'Adapted from a known book' : 'Built on a known property', impact: 'positive' }, w: 8 });
  }
  const star = starPower(s, market);
  if (star.tier !== 'none') {
    used.push('cast');
    if (star.tier === 'a-list') { score += 6; cands.push({ d: { label: `Star cast${star.lead ? ` (${star.lead})` : ''}`, impact: 'positive' }, w: 6 }); }
    else if (star.tier === 'known') { score += 3; cands.push({ d: { label: `Recognisable cast${star.lead ? ` (${star.lead})` : ''}`, impact: 'positive' }, w: 3 }); }
  }
  const outlet = firstMatch([...s.networks, ...s.companies], NETWORK_MAJOR) || firstMatch(s.companies, MAJOR_STUDIO);
  if (outlet) { used.push('network / studio'); score += 5; cands.push({ d: { label: `${outlet} release`, impact: 'positive' }, w: 5 }); }
  if (s.voteCount >= 15 && s.voteAverage) {
    used.push('early reactions');
    const e = clamp((s.voteAverage - 6.8) * 6, -10, 10);
    score += e;
    if (Math.abs(e) >= 3) cands.push({ d: { label: `Early reactions ${e > 0 ? 'strong' : 'mixed'} (${s.voteAverage.toFixed(1)}/10)`, impact: e > 0 ? 'positive' : 'negative' }, w: Math.abs(e) });
  }
  const demand = demandTerms(s);
  if (demand.used.length) {
    used.push(...demand.used);
    // log10 effects are ~±0.2 at most; map onto the 0-100 buzz score.
    score += clamp(demand.log10 * 60, -12, 18);
    for (const c of demand.drivers) cands.push({ d: c.d, w: c.w * 60 });
  }
  if (s.mediaType === 'tv' && s.seasons && s.seasons >= 2) { score += 4; cands.push({ d: { label: `Returning for season ${s.seasons}`, impact: 'positive' }, w: 4 }); }
  if (s.genres.length) used.push('genre');

  score = clamp(Math.round(score), 5, 95);
  const level: BuzzLevel = score >= 62 ? 'rising' : score >= 42 ? 'steady' : 'quiet';
  const drivers = cands.sort((a, b) => b.w - a.w).slice(0, 4).map((c) => c.d);
  if (drivers.length < 2 && s.genres.length) drivers.push({ label: `${s.genres.slice(0, 2).join(' / ')}`, impact: 'neutral' });
  if (drivers.length < 2) drivers.push({ label: 'Few pre-release signals yet', impact: 'neutral' });
  const confidence: Confidence = used.length >= 5 ? 'high' : used.length >= 3 ? 'medium' : 'low';
  return { level, score, drivers, confidence, used };
}

// ─── Main entry ───────────────────────────────────────────────────────────────

function emptyForecast(kind: HeuristicForecast['kind'], reason: string | null): HeuristicForecast {
  return {
    kind, hitProbability: 0, flopProbability: 0, confidence: 'low', revenueUsd: null, range: null,
    drivers: [], factors: [], buzz: null, signalsUsed: [], signalsMissing: [], abstainReason: reason, budget: null, model: null,
  };
}

/** Whether TMDB says this film goes straight to streaming / TV (no box office to forecast). */
export function isStreamingPremiere(s: FilmSignals): boolean {
  if (s.mediaType !== 'movie' || !s.release.known || s.release.theatrical || !s.release.digital) return false;
  return !s.release.limited || s.companies.some((c) => STREAMER.test(c));
}

export function forecastTitle(s: FilmSignals, ctx: ForecastContext): HeuristicForecast {
  const genres = genreSet(s.genres);
  const hasPopularity = s.popularity !== null && s.popularity > 0;

  // Only abstain when there is truly nothing to go on.
  if (!hasPopularity && genres.size === 0) {
    return emptyForecast('abstain', 'No popularity or genre data yet');
  }

  // Series and streaming premieres: no box office, so a buzz outlook instead.
  if (s.mediaType === 'tv' || isStreamingPremiere(s)) {
    const b = buzzOutlook(s, ctx);
    const out = emptyForecast('buzz', s.mediaType === 'tv' ? 'Series have no box office to forecast' : 'Streaming premiere: no box office to forecast');
    out.buzz = { level: b.level, score: b.score, drivers: b.drivers };
    out.drivers = b.drivers;
    out.factors = b.drivers;
    out.confidence = b.confidence;
    out.signalsUsed = b.used;
    return out;
  }

  const market = marketOf(s);
  const days = daysUntilRelease(s.releaseDate, ctx.nowMs);
  const daysOut = Math.max(0, days ?? 0);
  const used: string[] = [];
  const missing: string[] = [];
  const contributions: { name: string; log10: number }[] = [];
  const cands: { d: Driver; w: number }[] = [];
  const add = (label: string, impact: Impact, w: number) => cands.push({ d: { label, impact }, w: Math.abs(w) });

  // ── Hype anchor ────────────────────────────────────────────────────────────
  const pop = s.popularity ?? 0;
  let popAdj = Math.log10(1 + pop) + clamp(0.22 * Math.log10(Math.max(1, daysOut / 14)), 0, 0.3);
  if (market === 'local' || market === 'big-foreign') popAdj -= 0.3; // home-market buzz inflates TMDB popularity
  const hypeTerm = hasPopularity ? 0.85 * (popAdj - 1) : -0.35;
  if (hasPopularity) used.push('popularity'); else missing.push('popularity');
  if (hasPopularity && popAdj >= 1.6) add('Strong buzz', 'positive', hypeTerm);
  else if (!hasPopularity || popAdj <= 0.7) add('Low buzz so far', 'negative', hypeTerm);

  const animMajor = firstMatch(s.companies, ANIMATION_MAJOR);
  const major = firstMatch(s.companies, MAJOR_STUDIO);
  const indianMajor = market === 'indian' ? firstMatch(s.companies, INDIAN_MAJOR) : null;
  const mid = firstMatch(s.companies, MID_STUDIO);
  let studioTerm = 0; let studioName: string | null = null;
  if (animMajor) { studioTerm = 0.8; studioName = animMajor; }
  else if (major) { studioTerm = 0.3; studioName = major; }
  else if (indianMajor) { studioTerm = 0.3; studioName = indianMajor; }
  else if (mid) { studioTerm = 0.12; studioName = mid; }
  if (s.companies.length) used.push('studio');
  if (studioName && studioTerm >= 0.12) add(`${studioName} release`, 'positive', studioTerm * 0.6);

  const star = starPower(s, market);
  const starTerm = star.tier === 'a-list' ? 0.15 : star.tier === 'known' ? 0.05 : star.tier === 'unknown' ? -0.05 : 0;
  if (star.tier !== 'none') used.push('cast star power'); else missing.push('cast');
  if (star.tier === 'a-list') add(`Star power${star.lead ? `: ${star.lead}` : ''}`, 'positive', starTerm);

  const genreTerm = genreEffect(genres, GENRE_SCALE);
  if (genres.size) used.push('genre'); else missing.push('genre');
  if (genres.has('Documentary')) add('Documentary: small audience', 'negative', genreTerm);

  const ip = s.keywords.some((k) => IP_KEYWORD.test(k));
  const ipTerm = ip ? 0.05 : 0;
  const franchiseNoComps = s.collection && !s.collection.comps.some(grossed);
  const franchiseTerm = franchiseNoComps ? 0.2 : 0;
  if (franchiseNoComps) add('Franchise sequel', 'positive', franchiseTerm);

  const marketTerm = market === 'indian' ? -0.1 : market === 'big-foreign' ? -0.25 : market === 'local' ? -0.5 : 0;
  if (s.originalLanguage) used.push('original language');
  if (market === 'local' || market === 'big-foreign') add('Local-language release (smaller market)', 'negative', marketTerm * 0.6);

  // Demand signals beyond TMDB: trailer views, Trakt anticipation, press volume.
  const demand = demandTerms(s);
  for (const c of demand.drivers) cands.push(c);
  used.push(...demand.used);

  // Buzz alone never implies more than ~$1.6B; bigger calls need comparable grosses.
  const hypeAnchor = Math.min(9.2, 7.45 + hypeTerm + studioTerm + starTerm + genreTerm + ipTerm + franchiseTerm + marketTerm + demand.log10);

  // ── Blend anchors ──────────────────────────────────────────────────────────
  const anchors: { name: string; log10: number; w: number }[] = [{ name: 'Buzz, studio and cast', log10: hypeAnchor, w: hasPopularity ? 1 : 0.5 }];

  const compsLog = s.collection ? weightedLog(s.collection.comps) : null;
  const latestComp = s.collection?.comps.find(grossed) ?? null;
  if (compsLog !== null && s.collection) {
    used.push('franchise comparables');
    const nComps = s.collection.comps.filter(grossed).length;
    const latestYear = latestComp?.releaseDate ? Number(latestComp.releaseDate.slice(0, 4)) : null;
    const thisYear = s.releaseDate ? Number(s.releaseDate.slice(0, 4)) : new Date(ctx.nowMs).getUTCFullYear();
    const gap = latestYear ? thisYear - latestYear : 0;
    const fatigue = -clamp(0.04 * (s.collection.partsReleased - 2), 0, 0.15);
    const cooled = gap > 8 ? -0.1 : 0;
    anchors.push({ name: 'Earlier films in the franchise', log10: compsLog + fatigue + cooled, w: (nComps >= 2 ? 2.5 : 1.8) * (gap > 8 ? 0.6 : 1) });
  }

  const dirLog = medianLog(s.directorComps);
  if (dirLog !== null) {
    used.push("director's track record");
    const n = s.directorComps.filter(grossed).length;
    // With franchise comps in hand the director matters less.
    anchors.push({ name: "Director's recent films", log10: dirLog, w: (n >= 2 ? 1 : 0.5) * (compsLog !== null ? 0.5 : 1) });
  }

  const budgetKnown = s.budgetUsd !== null && s.budgetUsd > 0;
  if (budgetKnown) {
    used.push('budget');
    const roi = genres.has('Horror') ? 0.15 : genres.has('Animation') ? 0.08 : genres.has('Documentary') ? -0.2 : (genres.has('Drama') || genres.has('History')) ? -0.1 : 0;
    anchors.push({ name: 'Production budget', log10: Math.log10(s.budgetUsd!) + LOG_TYPICAL_MULTIPLE + roi, w: 1.5 });
  } else missing.push('budget (estimated)');

  const wSum = anchors.reduce((a, b) => a + b.w, 0);
  let mu = anchors.reduce((a, b) => a + b.log10 * b.w, 0) / wSum;
  const baseLog10 = mu;

  // ── Global modifiers ───────────────────────────────────────────────────────
  const season = seasonEffect(s.releaseDate, market, s.festival ?? { name: null, weight: 0, days: null });
  if (s.releaseDate) used.push('release window');
  if (season.label && season.log10 !== 0) { mu += season.log10; contributions.push({ name: season.label, log10: season.log10 }); add(season.label, season.log10 > 0 ? 'positive' : 'negative', season.log10 * 1.5); }

  if (s.popularityTrend !== null) {
    used.push('popularity trend');
    const t = s.popularityTrend >= 0.25 ? 0.05 : s.popularityTrend <= -0.25 ? -0.05 : 0;
    if (t) { mu += t; contributions.push({ name: t > 0 ? 'Buzz rising' : 'Buzz cooling', log10: t }); add(t > 0 ? 'Buzz rising' : 'Buzz cooling', t > 0 ? 'positive' : 'negative', t * 2); }
  }

  if (s.release.known) used.push('release type');
  const limitedRelease = s.release.known && !s.release.theatrical && s.release.limited;
  if (limitedRelease) { mu -= 0.55; contributions.push({ name: 'Limited release', log10: -0.55 }); add('Limited release', 'negative', 0.55); }
  else if (s.release.theatrical) add('Wide theatrical release', 'positive', 0.04);

  const cert = (s.certification || '').toUpperCase();
  if (cert) used.push('certification');
  if (/^(R|NC-17|A|18|18\+|MA15\+)$/.test(cert)) { mu -= 0.05; contributions.push({ name: 'Adult rating', log10: -0.05 }); add(`${cert}-rated (narrower audience)`, 'negative', 0.05); }
  else if (/^(G|PG|U|TP|ALL)$/.test(cert) && (genres.has('Family') || genres.has('Animation'))) { mu += 0.03; contributions.push({ name: 'Family rating', log10: 0.03 }); add('Family-friendly rating', 'positive', 0.03); }

  if (s.runtime) used.push('runtime');
  if (s.runtime && s.runtime >= 160) { mu -= 0.03; contributions.push({ name: 'Long runtime', log10: -0.03 }); add(`Long runtime (${s.runtime} min, fewer shows)`, 'negative', 0.03); }

  if (s.voteCount >= 15 && s.voteAverage) {
    used.push('early reactions');
    const e = clamp((s.voteAverage - 6.6) * 0.08, -0.15, 0.15);
    mu += e; contributions.push({ name: 'Early reactions', log10: e });
    if (Math.abs(e) >= 0.03) add(`Early reactions ${e > 0 ? 'strong' : 'weak'} (${s.voteAverage.toFixed(1)}/10)`, e > 0 ? 'positive' : 'negative', e * 1.5);
  }
  if (s.hasTrailer) used.push('trailer out');

  // ── Budget (hit bar) ───────────────────────────────────────────────────────
  let budgetLog: number; let sigmaBudget: number;
  if (budgetKnown) { budgetLog = Math.log10(s.budgetUsd!); sigmaBudget = 0.05; }
  else {
    let prior = animMajor ? 8.0 : major ? 7.85 : indianMajor ? 7.45 : mid ? 7.35 : 6.95;
    if (s.collection) prior += major || animMajor ? 0.25 : 0.15;
    prior += genreEffect(genres, GENRE_BUDGET);
    if (star.tier === 'a-list') prior += 0.1;
    if (limitedRelease) prior -= 0.3;
    if (market === 'local' || market === 'big-foreign') prior -= 0.3;
    if (dirLog !== null) prior = prior * 0.7 + (dirLog - Math.log10(3)) * 0.3;
    const compBudgets = (s.collection?.comps ?? []).filter((c) => c.budgetUsd && c.budgetUsd > 0).map((c) => Math.log10(c.budgetUsd!));
    sigmaBudget = 0.25;
    if (compBudgets.length) { prior = 0.7 * (compBudgets.reduce((a, b) => a + b, 0) / compBudgets.length + 0.05) + 0.3 * prior; sigmaBudget = 0.12; }
    budgetLog = clamp(prior, 5.5, 8.6);
  }
  const thresholdLog = budgetLog + LOG_HIT_MULTIPLE;

  // ── Uncertainty ────────────────────────────────────────────────────────────
  let sigma = compsLog !== null ? 0.2 : budgetKnown && dirLog !== null ? 0.26 : budgetKnown ? 0.3 : dirLog !== null ? 0.32 : 0.4;
  if (market === 'local') sigma += 0.06;
  if (!s.release.known) sigma += 0.05;
  if (!hasPopularity) sigma += 0.1;
  if (genres.size === 0) sigma += 0.05;
  sigma += Math.min(0.08, daysOut / 1500);
  sigma -= 0.02 * demand.used.length; // each independent demand signal narrows the range a little
  sigma = round(Math.max(0.18, sigma), 0.001);

  // ── Confidence (how many signals we really had) ────────────────────────────
  let points = 0;
  if (hasPopularity) points += 1;
  if (genres.size) points += 1;
  if (budgetKnown) points += 2;
  if (compsLog !== null) points += 2;
  if (dirLog !== null) points += 1;
  if (star.tier !== 'none') points += 1;
  if (studioName) points += 1;
  if (s.release.known) points += 1;
  if (cert) points += 0.5;
  if (s.runtime) points += 0.5;
  if (s.popularityTrend !== null) points += 0.5;
  if (s.voteCount >= 15) points += 0.5;
  points += demand.points;
  const confidence: Confidence = points >= 7 && (budgetKnown || compsLog !== null) && sigma <= 0.3 ? 'high' : points >= 4.5 ? 'medium' : 'low';

  // ── Hit probability ────────────────────────────────────────────────────────
  const z = (mu - thresholdLog) / Math.sqrt(sigma * sigma + sigmaBudget * sigmaBudget);
  // Calibrated and continuous; the 2-98 bounds only stop a display of 0% or 100%.
  const hit = clamp(Math.round(calibratedHitProbability(z, confidence) * 100), 2, 98);

  // ── Range ──────────────────────────────────────────────────────────────────
  const k = 1.2816; // P10 / P90
  const midUsd = Math.round(Math.min(Math.pow(10, mu), 3.5e9));
  const low = Math.round(Math.pow(10, mu - k * sigma));
  const high = Math.round(Math.min(Math.pow(10, mu + k * sigma), 5e9));
  const conv = (v: number) => Math.round(v * ctx.fxRate);

  // ── Drivers ────────────────────────────────────────────────────────────────
  if (latestComp && compsLog !== null) {
    add(`Franchise: last film made ${usdShort(latestComp.revenueUsd!)}`, compsLog >= thresholdLog ? 'positive' : 'negative', 0.6 + Math.abs(compsLog - thresholdLog) * 0.3);
  }
  if (dirLog !== null && s.director) {
    add(`${s.director}'s recent films: ~${usdShort(Math.pow(10, dirLog))}`, dirLog >= thresholdLog ? 'positive' : 'negative', 0.15 + Math.abs(dirLog - thresholdLog) * 0.25);
  }
  if (budgetKnown) {
    const gap = mu - thresholdLog;
    if (gap < -0.1) add(`${usdShort(s.budgetUsd!)} budget sets a high bar`, 'negative', Math.abs(gap) * 0.8);
    else if (gap > 0.2) add(`Modest budget (${usdShort(s.budgetUsd!)}) to recoup`, 'positive', gap * 0.6);
  } else if (genres.has('Horror')) add('Horror: cheap to make, often over-performs', 'positive', 0.12);

  const factors = [...cands].sort((a, b) => b.w - a.w).map((c) => c.d);
  const drivers = factors.slice(0, 4);
  if (drivers.length < 2) {
    if (genres.size) drivers.push({ label: `${[...genres].slice(0, 2).join(' / ')} genre`, impact: genreTerm > 0 ? 'positive' : genreTerm < 0 ? 'negative' : 'neutral' });
    if (drivers.length < 2) drivers.push({ label: 'Little pre-release data yet', impact: 'neutral' });
  }

  return {
    kind: 'box-office',
    hitProbability: hit,
    flopProbability: 100 - hit,
    confidence,
    revenueUsd: { low, mid: midUsd, high },
    range: { currency: ctx.currency, low: conv(low), mid: conv(midUsd), high: conv(high), fxRate: ctx.fxRate, scope: 'worldwide' },
    drivers,
    factors: factors.slice(0, 8),
    buzz: null,
    signalsUsed: [...new Set(used)],
    signalsMissing: missing,
    abstainReason: null,
    budget: { usd: Math.round(Math.pow(10, budgetLog)), estimated: !budgetKnown },
    model: {
      muLog10: round(mu, 0.0001), sigma, thresholdLog10: round(thresholdLog, 0.0001),
      anchors: anchors.map((a) => ({ name: a.name, log10: round(a.log10, 0.0001), weight: round(a.w / wSum, 0.001) })),
      baseLog10: round(baseLog10, 0.0001), contributions, z: round(z, 0.0001),
    },
  };
}
