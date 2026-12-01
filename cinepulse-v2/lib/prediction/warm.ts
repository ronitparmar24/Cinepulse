/**
 * Pre-computes calls for every title on Predict's open calls list and the release calendar, so a
 * visitor never waits on the trailer / Trakt / news lookups behind a fresh call. Runs from both
 * daily jobs (00:00 and 12:00 UTC), which matches the 12h prediction cache.
 *
 * Time-boxed and a few at a time, so it fits the cron's time limit and leaves database
 * connections for real visitors. Titles not reached in time are simply computed on demand.
 */
import { catalog } from '../catalog';
import { getPrediction } from '../prediction';
import type { Title } from '../types';

export interface WarmResult { warmed: number; failed: number; skipped: number; ms: number }

export async function warmPredictions(options: { budgetMs?: number; concurrency?: number; titles?: Title[] } = {}): Promise<WarmResult> {
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 150_000;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 6));
  const titles = options.titles ?? (await upcomingTitles());
  const queue = [...titles].sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));
  let warmed = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < queue.length && Date.now() - started < budgetMs) {
      const t = queue[next++]!;
      try { await getPrediction(t.id, t, { refresh: true }); warmed += 1; } catch { failed += 1; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { warmed, failed, skipped: queue.length - warmed - failed, ms: Date.now() - started };
}

/** Predict's open calls plus the calendar feed, without duplicates. */
async function upcomingTitles(): Promise<Title[]> {
  const lists = await Promise.all([
    catalog({ media: 'all', collection: 'upcoming', window: 'open', page: 1 }).then((r) => r.items).catch(() => [] as Title[]),
    catalog({ media: 'all', collection: 'upcoming', page: 1 }).then((r) => r.items).catch(() => [] as Title[]),
  ]);
  const seen = new Set<string>();
  return lists.flat().filter((t) => !seen.has(t.id) && seen.add(t.id));
}
