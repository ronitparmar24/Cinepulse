/**
 * Backtest the live forecast model (cinepulse-heuristic-v2) on released films.
 *
 *   npx tsx --env-file=.env.local scripts/backtest-model.ts [--years 2021-2025] [--pages 4]
 *
 * For each film: rebuild its signals from information that existed before release
 * (preReleaseSignals: budget, genre, cast, director and franchise track record, release date),
 * run forecastTitle as of 30 days before release, and compare with TMDB's reported worldwide gross.
 * Writes data/backtest.json, which the Accuracy page and the chat assistant read.
 *
 * Sample: each year's most popular releases on TMDB with a reported budget >= $5M and gross.
 * That leans towards wide releases (and away from tiny films), which the page says.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { catalog, titleById } from '../lib/catalog';
import { forecastTitle, HEURISTIC_MODEL_VERSION, HIT_CALIBRATION } from '../lib/prediction/heuristic';
import { preReleaseSignals } from '../lib/prediction/signals';
import type { BacktestFile, BacktestRow } from '../lib/accuracy/backtest';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const [fromYear, toYear] = arg('years', '2021-2025').split('-').map(Number) as [number, number];
const pages = Number(arg('pages', '4'));
const STREAMERS = /netflix|amazon|apple (original|studios)|apple tv|hulu|disney\+|max original|paramount\+|peacock/i;
// Leave a film ~90 days to finish its run before scoring it.
const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

(async () => {
  const ids = new Set<string>();
  for (let year = fromYear; year <= toYear; year++) {
    for (let page = 1; page <= pages; page++) {
      try {
        const r = await catalog({ media: 'movie', collection: 'top', year, sortBy: 'popularity.desc', page });
        r.items.forEach((t) => ids.add(t.id));
      } catch (e) {
        console.warn(`list ${year} p${page} failed:`, (e as Error).message);
      }
    }
  }
  console.log(`candidates: ${ids.size}`);

  let done = 0;
  const rows = (await pool([...ids], 4, async (id): Promise<BacktestRow | null> => {
    try {
      const t = await titleById(id);
      done++;
      if (done % 25 === 0) console.log(`  ${done}/${ids.size}`);
      if (!t.releaseDate || t.releaseDate > cutoff) return null;
      if (!t.budget || t.budget < 5_000_000 || !t.revenue || t.revenue < 100_000) return null;
      // Under 10% of budget usually means the gross wasn't tracked (limited or streaming release).
      if (t.revenue < 0.1 * t.budget) return null;
      const s = await preReleaseSignals(t);
      if (!s) return null;
      // Streamer-backed films have no meaningful theatrical gross to score against.
      if (s.companies.some((c) => STREAMERS.test(c))) return null;
      const asOf = Date.parse(`${t.releaseDate}T00:00:00Z`) - 30 * 86_400_000;
      const f = forecastTitle(s, { nowMs: asOf, currency: 'USD', fxRate: 1 });
      if (f.kind !== 'box-office' || !f.revenueUsd) return null;
      return {
        id: t.id,
        title: t.title,
        releaseDate: t.releaseDate,
        genres: t.genres.slice(0, 3),
        budgetUsd: t.budget,
        revenueUsd: t.revenue,
        hitProbability: f.hitProbability,
        p10Usd: f.revenueUsd.low,
        p50Usd: f.revenueUsd.mid,
        p90Usd: f.revenueUsd.high,
        actualHit: t.revenue >= 2.5 * t.budget,
        z: f.model?.z ?? null,
        confidence: f.confidence,
      };
    } catch (e) {
      console.warn(`  ${id} skipped:`, (e as Error).message);
      return null;
    }
  })).filter((r): r is BacktestRow => r !== null);

  const file: BacktestFile = {
    modelVersion: HEURISTIC_MODEL_VERSION,
    calibration: HIT_CALIBRATION.version,
    generatedAt: new Date().toISOString(),
    years: [fromYear, toYear],
    method: 'Signals rebuilt from pre-release information only (budget, genre, cast, director and franchise track record, release date), forecast as of 30 days before release. Popularity, ratings, trailer views, Trakt and press are left out because only present-day values exist. Hit = worldwide gross at least 2.5x budget. Grosses and budgets as reported by TMDB.',
    sample: `Most popular TMDB releases per year, ${fromYear}-${toYear}, with a reported budget of at least $5M and a reported gross of at least 10% of it; streamer-backed films are left out.`,
    rows: rows.sort((a, b) => a.releaseDate.localeCompare(b.releaseDate)),
  };
  const out = resolve(process.cwd(), 'data/backtest.json');
  writeFileSync(out, JSON.stringify(file, null, 1) + '\n');
  console.log(`wrote ${rows.length} films to ${out}`);
  process.exit(0);
})();
