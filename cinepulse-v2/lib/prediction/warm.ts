/**
 * Pre-computes calls for every title on Predict's open calls list and the release calendar, so a
 * visitor never waits on the trailer / Trakt / news lookups behind a fresh call. Runs from both
 * daily jobs (00:00 and 12:00 UTC), which matches the 12h prediction cache.
 *
 * With `crew`, the Ask the Crew panel for each title is rebuilt from the fresh call too.
 *
 * Time-boxed and a few at a time, so it fits the cron's time limit and leaves database
 * connections for real visitors. Titles not reached in time are simply computed on demand.
 */
import { catalog } from '../catalog';
import { getPrediction } from '../prediction';
import type { Title } from '../types';

export interface WarmResult { warmed: number; failed: number; skipped: number; ms: number; crew: number }

export async function warmPredictions(options: { budgetMs?: number; concurrency?: number; titles?: Title[]; crew?: boolean } = {}): Promise<WarmResult> {
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 150_000;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 6));
  const titles = options.titles ?? (await upcomingTitles());
  const queue = [...titles].sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));
  let warmed = 0, failed = 0, next = 0, crew = 0;
  const worker = async () => {
    while (next < queue.length && Date.now() - started < budgetMs) {
      const t = queue[next++]!;
      try { await getPrediction(t.id, t, { refresh: true }); warmed += 1; } catch { failed += 1; continue; }
      // Ask the Crew is built on the call just made, with LLM-written words when one is configured.
      if (options.crew && Date.now() - started < budgetMs) {
        try { await (await import('../ai/crew')).getCrewPanel(t.id, { refresh: true, useAi: true, title: t }); crew += 1; } catch { /* built on demand instead */ }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { warmed, failed, skipped: queue.length - warmed - failed, ms: Date.now() - started, crew };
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
