/**
 * Model accuracy, from a real backtest and real logged calls. Nothing here is invented.
 *
 *  - data/backtest.json: the live model run on released films with pre-release information only
 *    (scripts/backtest-model.ts). Every metric below is computed from its rows.
 *  - predictions_log: calls the live site actually made, frozen when served; they show as
 *    resolved once a gross is recorded.
 */
import { db } from '../db';
import backtestData from '../../data/backtest.json';

export interface BacktestRow {
  id: string;
  title: string;
  releaseDate: string;
  genres: string[];
  budgetUsd: number;
  revenueUsd: number;
  hitProbability: number;
  p10Usd: number;
  p50Usd: number;
  p90Usd: number;
  actualHit: boolean;
  /** Gap to the hit line in standard deviations, and the call's confidence (for calibration fits). */
  z?: number | null;
  confidence?: 'high' | 'medium' | 'low';
}

export interface BacktestFile {
  modelVersion: string;
  calibration?: string;
  generatedAt: string;
  years: [number, number];
  method: string;
  sample: string;
  rows: BacktestRow[];
}

export interface CalibrationBin {
  binRange: string;
  predictedProbability: number;
  observedHitFrequency: number;
  sampleCount: number;
}

export interface BudgetTierError {
  tier: string;
  rangeLabel: string;
  sampleCount: number;
  maeMillionsUsd: number;
  mapePercent: number;
}

export interface GenreError {
  genre: string;
  sampleCount: number;
  mapePercent: number;
}

/** The model against a simple baseline on the same films. */
export interface ModelBenchmarkComparison {
  metric: string;
  baseline: string;
  baselineLabel: string;
  model: string;
  better: boolean;
}

export interface BacktestCall {
  title: string;
  releaseDate: string;
  hitProbability: number;
  actualHit: boolean;
  p50Usd: number;
  revenueUsd: number;
  budgetUsd: number;
}

export interface PredictionLogRow {
  id: string;
  titleId: string;
  titleName: string;
  modelVersion: string;
  predictedP10: number | null;
  predictedP50: number | null;
  predictedP90: number | null;
  hitProbability: number;
  actualRevenue: number | null;
  actualHit: boolean | null;
  createdAt: string;
}

export interface AccuracyDashboardData {
  status: 'ok' | 'no-backtest';
  modelVersion: string | null;
  generatedAt: string | null;
  method: string | null;
  sample: string | null;
  reliabilityCurve: CalibrationBin[];
  budgetTierErrors: BudgetTierError[];
  genreErrors: GenreError[];
  benchmarkComparison: ModelBenchmarkComparison[];
  bestCalls: BacktestCall[];
  worstCalls: BacktestCall[];
  recentLoggedPredictions: PredictionLogRow[];
  summary: {
    totalEvaluatedTitles: number;
    /** Share of films where the side the model leaned (>= 50% = hit) was right. */
    hitFlopAccuracy: number;
    brierScore: number;
    /** Brier score of always predicting the sample's hit rate: the bar to beat. */
    baselineBrier: number;
    /** Median absolute % error of the most-likely gross. */
    overallMape: number;
    /** Share of films whose actual gross landed inside the P10-P90 range. */
    intervalCoverage: number;
    /** Share of films in the sample that were hits. */
    hitRate: number;
  };
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const round = (n: number, d = 1) => Number(n.toFixed(d));
const ape = (r: BacktestRow) => (Math.abs(r.p50Usd - r.revenueUsd) / r.revenueUsd) * 100;
const brier = (rows: BacktestRow[], p: (r: BacktestRow) => number) =>
  rows.length ? rows.reduce((s, r) => s + (p(r) - (r.actualHit ? 1 : 0)) ** 2, 0) / rows.length : 0;
const toCall = (r: BacktestRow): BacktestCall => ({ title: r.title, releaseDate: r.releaseDate, hitProbability: r.hitProbability, actualHit: r.actualHit, p50Usd: r.p50Usd, revenueUsd: r.revenueUsd, budgetUsd: r.budgetUsd });

/** Bundled with the server build (a static import), so it is always present on Vercel. */
export function loadBacktest(): BacktestFile | null {
  const file = backtestData as unknown as BacktestFile;
  return Array.isArray(file?.rows) && file.rows.length ? file : null;
}

/** Every metric from the rows, so the page can never show a number the data doesn't support. */
export function summariseBacktest(file: BacktestFile): Omit<AccuracyDashboardData, 'recentLoggedPredictions'> {
  const rows = file.rows.filter((r) => r.revenueUsd > 0 && r.budgetUsd > 0);
  const n = rows.length;
  const hitRate = n ? rows.filter((r) => r.actualHit).length / n : 0;

  const reliabilityCurve: CalibrationBin[] = [];
  for (let lo = 0; lo < 100; lo += 20) {
    const bin = rows.filter((r) => r.hitProbability >= lo && (lo === 80 ? r.hitProbability <= 100 : r.hitProbability < lo + 20));
    if (!bin.length) continue;
    reliabilityCurve.push({
      binRange: `${lo}–${lo + 20}%`,
      predictedProbability: round(bin.reduce((s, r) => s + r.hitProbability, 0) / bin.length),
      observedHitFrequency: round((bin.filter((r) => r.actualHit).length / bin.length) * 100),
      sampleCount: bin.length,
    });
  }

  const tiers: Array<[string, string, number, number]> = [
    ['Mega', '$180M+', 180e6, Infinity], ['Big', '$80M–$180M', 80e6, 180e6], ['Mid', '$30M–$80M', 30e6, 80e6], ['Low', '$5M–$30M', 5e6, 30e6],
  ];
  const budgetTierErrors = tiers.map(([tier, rangeLabel, lo, hi]) => {
    const t = rows.filter((r) => r.budgetUsd >= lo && r.budgetUsd < hi);
    return { tier, rangeLabel, sampleCount: t.length, maeMillionsUsd: round(median(t.map((r) => Math.abs(r.p50Usd - r.revenueUsd))) / 1e6, 0), mapePercent: round(median(t.map(ape))) };
  }).filter((t) => t.sampleCount >= 3);

  const byGenre = new Map<string, BacktestRow[]>();
  for (const r of rows) { const g = r.genres[0]; if (g) byGenre.set(g, [...(byGenre.get(g) ?? []), r]); }
  const genreErrors = [...byGenre.entries()]
    .filter(([, list]) => list.length >= 5)
    .map(([genre, list]) => ({ genre, sampleCount: list.length, mapePercent: round(median(list.map(ape))) }))
    .sort((a, b) => a.mapePercent - b.mapePercent)
    .slice(0, 8);

  const modelBrier = brier(rows, (r) => r.hitProbability / 100);
  const baselineBrier = brier(rows, () => hitRate);
  // Naive gross baseline: budget x the sample's median gross-to-budget multiple.
  const multiple = median(rows.map((r) => r.revenueUsd / r.budgetUsd));
  const naiveMape = median(rows.map((r) => (Math.abs(r.budgetUsd * multiple - r.revenueUsd) / r.revenueUsd) * 100));
  const modelMape = median(rows.map(ape));
  const accuracy = n ? rows.filter((r) => (r.hitProbability >= 50) === r.actualHit).length / n : 0;
  const majority = Math.max(hitRate, 1 - hitRate);
  const coverage = n ? rows.filter((r) => r.revenueUsd >= r.p10Usd && r.revenueUsd <= r.p90Usd).length / n : 0;

  const benchmarkComparison: ModelBenchmarkComparison[] = [
    { metric: 'Hit/flop Brier score (lower is better)', baselineLabel: `Always say ${Math.round(hitRate * 100)}%`, baseline: baselineBrier.toFixed(3), model: modelBrier.toFixed(3), better: modelBrier < baselineBrier },
    { metric: 'Hit/flop calls right', baselineLabel: `Always pick the more common outcome`, baseline: `${Math.round(majority * 100)}%`, model: `${Math.round(accuracy * 100)}%`, better: accuracy > majority },
    { metric: 'Median error of the most-likely gross', baselineLabel: `Budget × ${multiple.toFixed(1)}`, baseline: `${Math.round(naiveMape)}%`, model: `${Math.round(modelMape)}%`, better: modelMape < naiveMape },
  ];

  const scored = rows.map((r) => ({ r, err: (r.hitProbability / 100 - (r.actualHit ? 1 : 0)) ** 2 }));
  const confident = scored.filter((x) => Math.abs(x.r.hitProbability - 50) >= 15);
  const bestCalls = [...confident].sort((a, b) => a.err - b.err).slice(0, 5).map((x) => toCall(x.r));
  const worstCalls = [...scored].sort((a, b) => b.err - a.err).slice(0, 5).map((x) => toCall(x.r));

  return {
    status: 'ok',
    modelVersion: file.modelVersion,
    generatedAt: file.generatedAt,
    method: file.method,
    sample: file.sample,
    reliabilityCurve,
    budgetTierErrors,
    genreErrors,
    benchmarkComparison,
    bestCalls,
    worstCalls,
    summary: {
      totalEvaluatedTitles: n,
      hitFlopAccuracy: round(accuracy * 100),
      brierScore: round(modelBrier, 3),
      baselineBrier: round(baselineBrier, 3),
      overallMape: round(modelMape),
      intervalCoverage: round(coverage * 100),
      hitRate: round(hitRate * 100),
    },
  };
}

const EMPTY: Omit<AccuracyDashboardData, 'recentLoggedPredictions'> = {
  status: 'no-backtest', modelVersion: null, generatedAt: null, method: null, sample: null,
  reliabilityCurve: [], budgetTierErrors: [], genreErrors: [], benchmarkComparison: [], bestCalls: [], worstCalls: [],
  summary: { totalEvaluatedTitles: 0, hitFlopAccuracy: 0, brierScore: 0, baselineBrier: 0, overallMape: 0, intervalCoverage: 0, hitRate: 0 },
};

export async function getAccuracyMetrics(): Promise<AccuracyDashboardData> {
  const file = loadBacktest();
  const base = file ? summariseBacktest(file) : EMPTY;

  // Calls the live site actually served, newest first. No sample rows are ever filled in.
  let recentLoggedPredictions: PredictionLogRow[] = [];
  try {
    const rows = (await db().all(`
      SELECT id, title_id, title_name, model_version,
             predicted_revenue_p10, predicted_revenue_p50, predicted_revenue_p90,
             hit_probability, actual_revenue, actual_hit, created_at
      FROM predictions_log
      ORDER BY created_at DESC
      LIMIT 25
    `)) as any[];
    recentLoggedPredictions = rows.map((r) => ({
      id: r.id,
      titleId: r.title_id,
      titleName: r.title_name || r.title_id,
      modelVersion: r.model_version,
      predictedP10: r.predicted_revenue_p10,
      predictedP50: r.predicted_revenue_p50,
      predictedP90: r.predicted_revenue_p90,
      hitProbability: Number(r.hit_probability),
      actualRevenue: r.actual_revenue,
      actualHit: r.actual_hit !== null && r.actual_hit !== undefined ? Boolean(r.actual_hit) : null,
      createdAt: r.created_at,
    }));
  } catch { /* table missing on a fresh install */ }

  return { ...base, recentLoggedPredictions };
}
