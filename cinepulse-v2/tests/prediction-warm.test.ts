import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../lib/db';
import { getPrediction, getCachedPrediction } from '../lib/prediction';
import { warmPredictions } from '../lib/prediction/warm';
import { catalog } from '../lib/catalog';

const upcoming = async () => (await catalog({ media: 'all', collection: 'upcoming', page: 1 })).items.slice(0, 3);

test('warming pre-computes calls so the next request is served from cache', async () => {
  const titles = await upcoming();
  assert.ok(titles.length > 0);
  for (const t of titles) await db().run('DELETE FROM prediction_cache WHERE title_id = ?', t.id);
  const result = await warmPredictions({ titles, budgetMs: 60_000, concurrency: 2 });
  assert.equal(result.warmed + result.failed + result.skipped, titles.length);
  assert.ok(result.warmed > 0, 'at least one call was warmed');
  for (const t of titles.slice(0, result.warmed)) assert.ok(await getCachedPrediction(t.id), `${t.id} is cached`);
});

test('an expired call is served at once (stale) instead of making the visitor wait', async () => {
  const [t] = await upcoming();
  const first = await getPrediction(t.id, t, { refresh: true });
  await db().run('UPDATE prediction_cache SET expires_at = ? WHERE title_id = ?', Date.now() - 1000, t.id);
  assert.equal(await getCachedPrediction(t.id), null, 'expired calls are not "fresh"');
  const t0 = Date.now();
  const served = await getPrediction(t.id, t);
  assert.ok(Date.now() - t0 < 1000, 'stale call returned immediately');
  assert.equal(served.computedAt, first.computedAt, 'the last call is shown while a new one is worked out');
});

test('warming stops at its time budget', async () => {
  const titles = await upcoming();
  const result = await warmPredictions({ titles, budgetMs: 0, concurrency: 1 });
  assert.equal(result.warmed, 0);
  assert.equal(result.skipped, titles.length);
});
