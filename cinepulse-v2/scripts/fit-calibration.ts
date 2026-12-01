/**
 * Fit the hit-probability calibration on the released-film backtest.
 *
 *   npx tsx scripts/fit-calibration.ts            # report only
 *   npx tsx scripts/fit-calibration.ts --write    # also update data/hit-calibration.json if it wins
 *
 * The model turns the gap between its expected gross and the hit line (2.5x budget) into a z-score.
 * This fits the slope a in P(hit) = sigmoid(a·z) (then the light confidence shrink in heuristic.ts).
 * Guarding against overfitting:
 *   - one parameter, with an L2 pull towards the default (a = 1.702). The intercept stays 0:
 *     the backtest has no popularity data, so its scores run low, and an intercept learned there
 *     would make live calls (which do have popularity) overconfident;
 *   - scores beyond the backtest's range are softened (zKnee) rather than extrapolated;
 *   - judged by 5-fold cross-validation: every film is scored by a fit that never saw it;
 *   - written only if it beats both the default and the old capped mapping out of sample.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { calibratedHitProbability, legacyHitProbability, type HitCalibration } from '../lib/prediction/heuristic';
import type { BacktestFile } from '../lib/accuracy/backtest';

type Row = { z: number; conf: 'high' | 'medium' | 'low'; y: 0 | 1 };
const DEFAULT: HitCalibration = { version: 'phi-default', a: 1.702, b: 0 };
const LAMBDA = 0.02;

const file = JSON.parse(readFileSync(resolve(process.cwd(), 'data/backtest.json'), 'utf8')) as BacktestFile;
const rows: Row[] = file.rows
  .filter((r) => typeof r.z === 'number' && Number.isFinite(r.z) && r.confidence)
  .map((r) => ({ z: r.z as number, conf: r.confidence!, y: r.actualHit ? 1 : 0 }));
if (rows.length < 80) { console.log(`Only ${rows.length} rows with z: re-run scripts/backtest-model.ts first.`); process.exit(1); }

const clampP = (p: number) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const brier = (ps: number[], ys: number[]) => ps.reduce((s, p, i) => s + (p - ys[i]!) ** 2, 0) / ps.length;
const logLoss = (ps: number[], ys: number[]) => -ps.reduce((s, p, i) => s + (ys[i] ? Math.log(clampP(p)) : Math.log(1 - clampP(p))), 0) / ps.length;

const zKnee = Number(Math.max(...rows.map((r) => Math.abs(r.z))).toFixed(2));

/** Penalised log-loss minimised by gradient descent over the slope (intercept fixed at 0). */
function fit(train: Row[]): HitCalibration {
  let a = DEFAULT.a; const b = 0;
  const loss = (a: number, b: number) => logLoss(train.map((r) => calibratedHitProbability(r.z, r.conf, { version: '', a, b, zKnee })), train.map((r) => r.y)) + LAMBDA * (a - DEFAULT.a) ** 2;
  let lr = 0.5;
  let current = loss(a, b);
  for (let it = 0; it < 3000; it++) {
    const h = 1e-4;
    const ga = (loss(a + h, b) - loss(a - h, b)) / (2 * h);
    const na = a - lr * ga;
    const next = loss(na, b);
    if (next < current) { a = na; current = next; lr *= 1.05; } else lr *= 0.5;
    if (lr < 1e-7) break;
  }
  return { version: '', a, b, zKnee };
}

// Deterministic 5-fold split.
const order = rows.map((_, i) => i).sort((i, j) => ((i * 2654435761) % 1000) - ((j * 2654435761) % 1000));
const K = 5;
const oof = new Array<number>(rows.length);
for (let k = 0; k < K; k++) {
  const test = new Set(order.filter((_, idx) => idx % K === k));
  const cal = fit(rows.filter((_, i) => !test.has(i)));
  for (const i of test) oof[i] = calibratedHitProbability(rows[i]!.z, rows[i]!.conf, cal);
}
const ys = rows.map((r) => r.y);
const legacy = rows.map((r) => legacyHitProbability(r.z, r.conf));
const dflt = rows.map((r) => calibratedHitProbability(r.z, r.conf, DEFAULT));
const finalCal = fit(rows);
const final = rows.map((r) => calibratedHitProbability(r.z, r.conf, finalCal));

const pct = (ps: number[]) => ps.map((p) => Math.round(Math.min(0.98, Math.max(0.02, p)) * 100));
const atCap = (ps: number[]) => pct(ps).filter((v) => v >= 92).length;
const spread = (ps: number[]) => new Set(pct(ps)).size;
const report = {
  films: rows.length,
  hitRate: Number((ys.reduce((s: number, y) => s + y, 0) / ys.length).toFixed(3)),
  legacyCapped: { brier: brier(legacy, ys), logLoss: logLoss(legacy, ys), at92plus: atCap(legacy), distinctValues: spread(legacy) },
  defaultNoCap: { brier: brier(dflt, ys), logLoss: logLoss(dflt, ys), at92plus: atCap(dflt), distinctValues: spread(dflt) },
  fittedCrossValidated: { brier: brier(oof, ys), logLoss: logLoss(oof, ys) },
  fittedInSample: { brier: brier(final, ys), at92plus: atCap(final), distinctValues: spread(final) },
  params: { a: Number(finalCal.a.toFixed(4)), b: 0, zKnee },
};
console.log(JSON.stringify(report, (_, v) => (typeof v === 'number' ? Number(v.toFixed(4)) : v), 2));

const wins = report.fittedCrossValidated.brier < report.legacyCapped.brier && report.fittedCrossValidated.brier < report.defaultNoCap.brier
  && report.fittedCrossValidated.logLoss < report.defaultNoCap.logLoss;
console.log(wins ? 'Fitted calibration beats both out of sample.' : 'Fitted calibration does not beat the default out of sample; keeping the default.');
if (process.argv.includes('--write')) {
  const out = wins
    ? { version: `fit-${new Date().toISOString().slice(0, 10)}`, a: report.params.a, b: 0, zKnee, films: rows.length, cvBrier: Number(report.fittedCrossValidated.brier.toFixed(4)), legacyBrier: Number(report.legacyCapped.brier.toFixed(4)), note: 'Fitted by scripts/fit-calibration.ts: slope only (intercept 0), L2 towards the default, 5-fold cross-validated on the released-film backtest; |z| past zKnee grows logarithmically.' }
    : { ...DEFAULT, note: 'Default kept: no fitted calibration beat it out of sample.' };
  writeFileSync(resolve(process.cwd(), 'data/hit-calibration.json'), JSON.stringify(out, null, 1) + '\n');
  console.log(`wrote data/hit-calibration.json (${out.version})`);
}
