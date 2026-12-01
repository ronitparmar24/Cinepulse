/**
 * CinePulse Prediction Engine — Heuristic Model v1
 *
 * Computes revenue estimates and hit/flop probabilities from catalog metadata
 * (budget, genre, popularity, vote average, release season, director).
 *
 * This is a rule-based heuristic model, not a trained ML model. All outputs
 * carry a mandatory disclaimer and confidence band. No outcome is adjudicated
 * and no accuracy is claimed.
 */

import type { Title, Prediction, PredictionConfidence, PredictionFactor, PredictionFactorImpact } from './types';

export type { Prediction, PredictionConfidence, PredictionFactor, PredictionFactorImpact };

// ─── Genre Revenue Multipliers ────────────────────────────────────────────────
// Based on aggregate industry data patterns (not licensed historical data).
// Values are relative to a "base" $100M production budget title.

const GENRE_MULTIPLIERS: Record<string, number> = {
  'Action':         3.8,
  'Adventure':      3.5,
  'Science Fiction':3.4,
  'Sci-Fi':         3.4,
  'Fantasy':        3.2,
  'Animation':      3.1,
  'Family':         2.9,
  'Superhero':      4.0,
  'Thriller':       2.4,
  'Horror':         2.2,
  'Mystery':        2.0,
  'Comedy':         2.1,
  'Crime':          2.0,
  'Romance':        1.7,
  'Drama':          1.5,
  'History':        1.4,
  'Biography':      1.4,
  'War':            1.6,
  'Western':        1.3,
  'Music':          1.5,
  'Documentary':    0.8,
};

// Genre hit-rate adjustments (0 = no change, positive = more likely hit)
const GENRE_HIT_ADJUSTMENTS: Record<string, number> = {
  'Action':         12,
  'Adventure':      10,
  'Science Fiction': 9,
  'Animation':      11,
  'Family':         10,
  'Horror':         14,   // Horror often overperforms budget
  'Thriller':        6,
  'Comedy':          4,
  'Drama':          -4,
  'Documentary':   -10,
  'Western':        -6,
};

// ─── Season Multipliers ───────────────────────────────────────────────────────

function getSeasonMultiplier(releaseDate: string | null): { multiplier: number; label: string } {
  if (!releaseDate) return { multiplier: 1.0, label: 'unknown release window' };
  const month = parseInt(releaseDate.slice(5, 7), 10);
  // Summer blockbuster season (May–Aug)
  if (month >= 5 && month <= 8) return { multiplier: 1.25, label: 'summer blockbuster window' };
  // Holiday season (Nov–Dec)
  if (month === 11 || month === 12) return { multiplier: 1.18, label: 'holiday season release' };
  // March-April spring break
  if (month === 3 || month === 4) return { multiplier: 1.08, label: 'spring release window' };
  // Slow months (Jan–Feb)
  if (month === 1 || month === 2) return { multiplier: 0.82, label: 'slow January/February window' };
  // September–October (shoulder season)
  return { multiplier: 0.95, label: 'shoulder-season release' };
}

// ─── Budget Tier Logic ────────────────────────────────────────────────────────

type BudgetTier = 'mega' | 'big' | 'mid' | 'low' | 'micro' | 'unknown';

function getBudgetTier(budget: number | null): BudgetTier {
  if (budget === null) return 'unknown';
  if (budget >= 180_000_000) return 'mega';
  if (budget >= 80_000_000) return 'big';
  if (budget >= 30_000_000) return 'mid';
  if (budget >= 10_000_000) return 'low';
  return 'micro';
}

// Average theatrical multiplier per budget tier (revenue / production budget)
const TIER_BASE_MULTIPLIER: Record<BudgetTier, number | null> = {
  mega:    2.8,
  big:     3.1,
  mid:     3.6,
  low:     4.2,
  micro:   5.0,
  unknown: null,
};

// ─── Popularity / Vote Signal ─────────────────────────────────────────────────

function popularitySignal(popularity: number | null, voteAverage: number | null): {
  hitBoost: number;
  label: string | null;
  impact: PredictionFactorImpact | null;
} {
  let hitBoost = 0;
  let label: string | null = null;
  let impact: PredictionFactorImpact | null = null;

  if (popularity !== null) {
    if (popularity >= 300) { hitBoost += 16; label = 'Exceptionally high TMDB popularity'; impact = 'positive'; }
    else if (popularity >= 100) { hitBoost += 9; label = 'High TMDB popularity score'; impact = 'positive'; }
    else if (popularity >= 40) { hitBoost += 4; }
    else if (popularity < 10) { hitBoost -= 6; label = 'Low pre-release traction'; impact = 'negative'; }
  }

  if (voteAverage !== null && voteAverage > 0) {
    if (voteAverage >= 7.5) { hitBoost += 12; label = label ?? `Strong audience score (${voteAverage.toFixed(1)}/10)`; impact = impact ?? 'positive'; }
    else if (voteAverage >= 6.5) { hitBoost += 6; }
    else if (voteAverage < 5.5) { hitBoost -= 8; label = label ?? `Weak audience score (${voteAverage.toFixed(1)}/10)`; impact = impact ?? 'negative'; }
  }

  return { hitBoost, label, impact };
}

// ─── Revenue Range Spread ─────────────────────────────────────────────────────
// Returns a ±percentage spread based on confidence level.

const CONFIDENCE_SPREAD: Record<PredictionConfidence, number> = {
  'high':     0.25,
  'medium':   0.40,
  'low':      0.55,
  'very-low': 0.70,
};

// ─── Main Predict Function ────────────────────────────────────────────────────

export function predict(title: Title): Prediction {
  const factors: PredictionFactor[] = [];
  const computedAt = new Date().toISOString();
  const disclaimer = 'Rule-based estimate using genre, budget, and metadata signals. Not a financial forecast or trained ML output. No outcome has been adjudicated.';

  // Hit/flop here means theatrical box office. Series have none, so abstain
  // (0/0 = "No call yet" in the UI) instead of inventing a number.
  if (title.mediaType === 'tv') {
    return {
      revenueEstimate: null,
      revenueRange: null,
      hitProbability: 0,
      flopProbability: 0,
      confidence: 'very-low',
      factors: [{ label: 'Series have no theatrical box office to forecast', impact: 'neutral' }],
      status: 'insufficient-evidence',
      missingInputs: ['theatrical box-office data (series are not forecast)'],
      modelVersion: 'heuristic-v1',
      disclaimer: 'Prediction withheld: series are not box-office forecast.',
      computedAt,
    };
  }

  // Determine confidence based on data availability
  let dataPoints = 0;
  if (title.budget !== null && title.budget > 0) dataPoints++;
  if (title.voteAverage !== null && title.voteAverage > 0) dataPoints++;
  if (title.popularity !== null) dataPoints++;
  if (title.genres.length > 0) dataPoints++;
  if (title.releaseDate) dataPoints++;

  const confidence: PredictionConfidence =
    dataPoints >= 4 ? 'high' :
    dataPoints >= 3 ? 'medium' :
    dataPoints >= 2 ? 'low' : 'very-low';

  // ── Genre signals ──────────────────────────────────────────────────────────
  let genreMultiplier = 1.0;
  let totalGenreHitAdj = 0;
  const matchedGenres: string[] = [];

  for (const genre of title.genres) {
    const key = Object.keys(GENRE_MULTIPLIERS).find(k =>
      genre.toLowerCase().includes(k.toLowerCase()) || k.toLowerCase().includes(genre.toLowerCase())
    );
    if (key) {
      genreMultiplier = Math.max(genreMultiplier, GENRE_MULTIPLIERS[key]);
      totalGenreHitAdj += GENRE_HIT_ADJUSTMENTS[key] ?? 0;
      matchedGenres.push(key);
    }
  }

  if (matchedGenres.length > 0) {
    const topGenre = matchedGenres[0];
    const mult = GENRE_MULTIPLIERS[topGenre] ?? 1.0;
    if (mult >= 3.0) {
      factors.push({ label: `${title.genres.slice(0, 2).join('/')} genre has strong box-office history`, impact: 'positive' });
    } else if (mult <= 1.5) {
      factors.push({ label: `${title.genres.slice(0, 2).join('/')} genre typically earns modestly`, impact: 'neutral' });
    }
  } else {
    factors.push({ label: 'Genre data unavailable for signal analysis', impact: 'neutral' });
  }

  // ── Budget signals ─────────────────────────────────────────────────────────
  const tier = getBudgetTier(title.budget);
  const tierMultiplier = TIER_BASE_MULTIPLIER[tier];

  if (title.budget !== null && title.budget > 0) {
    if (tier === 'mega') factors.push({ label: `Mega-budget production ($${(title.budget / 1e6).toFixed(0)}M)`, impact: 'positive', detail: 'Major studios protect big investments with marketing spend.' });
    else if (tier === 'micro' || tier === 'low') factors.push({ label: `Lean budget ($${(title.budget / 1e6).toFixed(0)}M) — higher ROI potential`, impact: 'positive', detail: 'Lower-budget films need smaller returns to succeed.' });
    else factors.push({ label: `Production budget $${(title.budget / 1e6).toFixed(0)}M (${tier}-tier)`, impact: 'neutral' });
  } else {
    factors.push({ label: 'Budget not publicly disclosed', impact: 'neutral' });
  }

  // ── Season signal ──────────────────────────────────────────────────────────
  const season = getSeasonMultiplier(title.releaseDate);
  if (season.multiplier >= 1.15) {
    factors.push({ label: `Releasing in ${season.label}`, impact: 'positive' });
  } else if (season.multiplier <= 0.85) {
    factors.push({ label: `Releasing in ${season.label}`, impact: 'negative' });
  } else if (title.releaseDate) {
    factors.push({ label: `Releasing in ${season.label}`, impact: 'neutral' });
  }

  // ── Popularity / Vote Average ──────────────────────────────────────────────
  const pop = popularitySignal(title.popularity, title.voteAverage);
  if (pop.label && pop.impact) {
    factors.push({ label: pop.label, impact: pop.impact });
  }

  // (Series returned early above: films only from here.)

  // ── Revenue estimate ───────────────────────────────────────────────────────
  let revenueEstimate: number | null = null;
  let revenueRange: [number, number] | null = null;

  if (tierMultiplier !== null && title.budget !== null && title.budget > 0) {
    const baseRevenue = title.budget * tierMultiplier;
    const adjusted = baseRevenue * genreMultiplier * season.multiplier;
    // Clamp to reasonable bounds
    revenueEstimate = Math.round(Math.min(adjusted, 3_000_000_000));
    const spread = CONFIDENCE_SPREAD[confidence];
    revenueRange = [
      Math.round(revenueEstimate * (1 - spread)),
      Math.round(revenueEstimate * (1 + spread)),
    ];
  } else if (title.budget === null) {
    // Estimate from genre + popularity alone (rough)
    if (confidence === 'low' || confidence === 'very-low') {
      revenueEstimate = null; // not enough data
    }
  }

  // ── Hit probability ────────────────────────────────────────────────────────
  // Base: 50% (coin flip for unknown). Adjust with signals.
  let hitScore = 50;

  // Genre adjustment
  hitScore += Math.min(totalGenreHitAdj, 18);

  // Budget tier adjustment
  if (tier === 'mega') hitScore += 8;
  else if (tier === 'big') hitScore += 5;
  else if (tier === 'micro') hitScore -= 4;

  // Season
  hitScore += (season.multiplier - 1.0) * 35;

  // Popularity/vote signal
  hitScore += pop.hitBoost;

  // Source: tmdb means real data
  if (title.source === 'tmdb') hitScore += 2;

  // Clamp to [8, 92] — never claim certainty
  hitScore = Math.min(92, Math.max(8, Math.round(hitScore)));
  const flopScore = 100 - hitScore;

  return {
    revenueEstimate,
    revenueRange,
    hitProbability: hitScore,
    flopProbability: flopScore,
    confidence,
    factors: factors.slice(0, 5), // max 5 factors for UI
    modelVersion: 'heuristic-v1',
    disclaimer,
    computedAt,
  };
}

// ─── Cache Helpers ────────────────────────────────────────────────────────────

import { catalogRegion } from './catalog';
import { cacheGet, cacheSet, db, now } from './db';
import { isReleased } from './eligibility';
import { forecastTitle, HEURISTIC_MODEL_VERSION, HIT_CALIBRATION, type HeuristicForecast } from './prediction/heuristic';
import { fxRateFor, gatherSignals, regionCurrency } from './prediction/signals';

// Signals change slowly (trailer/news stats are cached 12h), and the daily jobs re-warm every
// upcoming title twice a day, so a call stays fresh for 12h.
const PREDICTION_TTL_MS = 12 * 60 * 60 * 1000;
const LOCK_TTL_MS = 400 * 24 * 60 * 60 * 1000;
const LOG_EVERY_MS = 20 * 60 * 60 * 1000;

export async function getCachedPrediction(titleId: string): Promise<Prediction | null> {
  const entry = await cachedPredictionEntry(titleId);
  return entry && !entry.stale ? entry.prediction : null;
}

/** The cached call even when it has expired, so it can be shown while a fresh one is worked out. */
async function cachedPredictionEntry(titleId: string): Promise<{ prediction: Prediction; stale: boolean } | null> {
  try {
    const d = db();
    const row = (await d.get(`SELECT result_json, expires_at FROM prediction_cache WHERE title_id = ?`, titleId)) as { result_json: string; expires_at: number } | undefined;
    if (!row) return null;
    return { prediction: JSON.parse(row.result_json) as Prediction, stale: Number(row.expires_at) <= Date.now() };
  } catch { return null; }
}

export async function setCachedPrediction(titleId: string, prediction: Prediction): Promise<void> {
  try {
    const d = db();
    (await d.run(`INSERT INTO prediction_cache(title_id, model_version, result_json, computed_at, expires_at)
       VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(title_id) DO UPDATE SET
         model_version = excluded.model_version,
         result_json = excluded.result_json,
         computed_at = excluded.computed_at,
         expires_at = excluded.expires_at`, titleId, prediction.modelVersion, JSON.stringify(prediction), now(), Date.now() + PREDICTION_TTL_MS));
  } catch { /* non-fatal: caching is best-effort */ }
}

const BOX_OFFICE_DISCLAIMER = 'Rule-based estimate from TMDB metadata and public demand signals (trailer views, Trakt, press). Not a financial forecast or trained ML output. No outcome has been adjudicated.';
const BUZZ_DISCLAIMER = 'Buzz outlook from public interest signals. No box-office call. Not a financial forecast.';

/** Maps the heuristic forecaster's output onto the public Prediction shape. */
export function toPrediction(f: HeuristicForecast, computedAt: string, sources: string[] = []): Prediction {
  const rev = f.kind === 'box-office' ? f.revenueUsd : null;
  let explanation: Prediction['explanation'];
  if (rev && f.model) {
    const baseUsd = Math.round(Math.pow(10, f.model.baseLog10));
    let running = baseUsd;
    let runningLog = f.model.baseLog10;
    const waterfall: NonNullable<Prediction['explanation']>['waterfall'] = [{
      name: 'Historical Baseline', deltaUsd: baseUsd, cumulativeUsd: baseUsd, impact: 'neutral',
      explanation: `Blend of ${f.model.anchors.map((a) => `${a.name} (${Math.round(a.weight * 100)}%)`).join(', ')}.`,
    }];
    for (const c of f.model.contributions) {
      runningLog += c.log10;
      const next = Math.round(Math.pow(10, runningLog));
      waterfall.push({
        name: c.name, deltaUsd: next - running, cumulativeUsd: next,
        impact: c.log10 > 0 ? 'positive' : c.log10 < 0 ? 'negative' : 'neutral',
        explanation: `${c.name} shifts the estimate by ${c.log10 >= 0 ? '+' : ''}${c.log10.toFixed(2)} log10.`,
      });
      running = next;
    }
    explanation = { baseUsd, finalP50Usd: rev.mid, waterfall, topDrivers: f.drivers.map((d) => d.label) };
  }
  return {
    kind: f.kind,
    revenueEstimate: rev ? rev.mid : null,
    revenueRange: rev ? [rev.low, rev.high] : null,
    p10RevenueUsd: rev ? rev.low : null,
    p50RevenueUsd: rev ? rev.mid : null,
    p90RevenueUsd: rev ? rev.high : null,
    hitProbability: f.hitProbability,
    flopProbability: f.flopProbability,
    brierScoreExpected: rev ? Number(((f.hitProbability / 100) * (1 - f.hitProbability / 100)).toFixed(3)) : undefined,
    confidence: f.kind === 'abstain' ? 'very-low' : f.confidence,
    factors: f.factors.length ? f.factors : f.drivers,
    drivers: f.drivers,
    range: f.range,
    budget: f.budget,
    buzz: f.buzz,
    reason: f.abstainReason,
    explanation,
    status: rev ? 'ok' : 'insufficient-evidence',
    missingInputs: f.kind === 'box-office' ? f.signalsMissing : [f.abstainReason || 'insufficient evidence'],
    signalsUsed: f.signalsUsed,
    sources,
    modelVersion: HEURISTIC_MODEL_VERSION,
    calibration: HIT_CALIBRATION.version,
    disclaimer: f.kind === 'box-office' ? BOX_OFFICE_DISCLAIMER : f.kind === 'buzz' ? BUZZ_DISCLAIMER : 'Prediction withheld: no popularity or genre data yet. Not a financial forecast.',
    computedAt,
  };
}

const lockKey = (titleId: string) => `prediction:locked:${titleId}`;

export interface PredictionHistoryPoint { date: string; hitProbability: number }

/**
 * The model's logged calls for a title, oldest first (at most one a day, see logCall), for the
 * "chance over time" chart. Several calls on one day keep the last.
 */
export async function getPredictionHistory(titleId: string, limit = 120): Promise<PredictionHistoryPoint[]> {
  try {
    const rows = (await db().all(
      'SELECT created_at, hit_probability FROM predictions_log WHERE title_id = ? ORDER BY created_at DESC LIMIT ?',
      titleId, Math.max(1, Math.min(limit, 365)),
    )) as { created_at: string; hit_probability: number }[];
    const byDay = new Map<string, number>();
    for (const r of rows.reverse()) byDay.set(String(r.created_at).slice(0, 10), Math.round(Number(r.hit_probability)));
    return [...byDay.entries()].map(([date, hitProbability]) => ({ date, hitProbability }));
  } catch {
    return [];
  }
}

/**
 * Records a pre-release box-office call in predictions_log (what receipts are resolved
 * against), at most once every 20h per title.
 */
async function logCall(title: Title, p: Prediction): Promise<void> {
  try {
    const d = db();
    const last = (await d.get('SELECT created_at FROM predictions_log WHERE title_id = ? ORDER BY created_at DESC LIMIT 1', title.id)) as { created_at: string } | undefined;
    if (last && Date.now() - Date.parse(last.created_at) < LOG_EVERY_MS) return;
    (await d.run(`INSERT INTO predictions_log (
        id, title_id, title_name, model_version,
        predicted_revenue_p10, predicted_revenue_p50, predicted_revenue_p90,
        hit_probability, confidence, features_json, explanation_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      `pred_${title.id}_${Date.now()}`, title.id, title.title, p.modelVersion,
      p.p10RevenueUsd ?? null, p.p50RevenueUsd ?? null, p.p90RevenueUsd ?? null,
      p.hitProbability, p.confidence,
      JSON.stringify({ signalsUsed: p.signalsUsed, sources: p.sources, drivers: p.drivers }),
      JSON.stringify(p.explanation ?? null), now()));
  } catch { /* log write skipped if table not yet migrated */ }
}

/**
 * The model's call for a title.
 *
 * - Computed lazily per title from cached signals (lib/prediction/signals.ts), cached 1h.
 * - Locks on release day: before release every fresh call is saved as the title's
 *   locked call; from release day on, that frozen call is served (marked `locked`).
 * - Pre-release box-office calls are logged to predictions_log for receipts.
 * - Never throws: if signal gathering fails, falls back to the v1 rule-based estimate.
 */
export async function getPrediction(titleId: string, title: Title, options: { refresh?: boolean } = {}): Promise<Prediction> {
  const released = isReleased(title.releaseDate);
  if (released) {
    const locked = await cacheGet<Prediction>(lockKey(titleId)).catch(() => null);
    if (locked) return { ...locked, locked: true };
  }
  if (!options.refresh) {
    const entry = await cachedPredictionEntry(titleId);
    if (entry && entry.prediction.modelVersion === HEURISTIC_MODEL_VERSION && entry.prediction.calibration === HIT_CALIBRATION.version) {
      // Expired: show the last call now and work out a fresh one in the background, so nobody
      // waits on trailer/Trakt/news lookups.
      if (entry.stale) refreshInBackground(titleId, title);
      return entry.prediction;
    }
  }
  return computePrediction(titleId, title, released);
}

const refreshing = new Map<string, Promise<unknown>>();
function refreshInBackground(titleId: string, title: Title): void {
  if (refreshing.has(titleId)) return;
  const run = () => {
    const job = computePrediction(titleId, title, isReleased(title.releaseDate)).catch(() => {}).finally(() => refreshing.delete(titleId));
    refreshing.set(titleId, job);
    return job;
  };
  // After the response is sent when there's a request in progress (Next's after()); otherwise now.
  import('next/server')
    .then(({ after }) => { try { after(run); } catch { void run(); } })
    .catch(() => { void run(); });
}

async function computePrediction(titleId: string, title: Title, released: boolean): Promise<Prediction> {
  try {
    const nowMs = Date.now();
    const currency = regionCurrency(catalogRegion());
    const [{ signals, sources }, fxRate] = await Promise.all([gatherSignals(title, nowMs), fxRateFor(currency)]);
    const prediction = toPrediction(forecastTitle(signals, { nowMs, currency, fxRate }), new Date(nowMs).toISOString(), sources);
    await setCachedPrediction(titleId, prediction);
    if (!released && title.releaseDate) {
      await cacheSet(lockKey(titleId), prediction, LOCK_TTL_MS).catch(() => {});
      if (prediction.kind === 'box-office') await logCall(title, prediction);
    }
    return prediction;
  } catch (err) {
    console.warn('[PREDICTION] heuristic v2 failed, using v1 fallback:', err instanceof Error ? err.message : err);
    return predict(title);
  }
}
