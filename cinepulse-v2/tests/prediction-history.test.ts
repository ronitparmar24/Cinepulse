import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../lib/db';
import { getPredictionHistory } from '../lib/prediction';

const ID = 'movie-990001';
const insert = (iso: string, p: number) => db().run(
  `INSERT INTO predictions_log (id, title_id, title_name, model_version, hit_probability, confidence, features_json, explanation_json, created_at)
   VALUES (?, ?, 'History Test', 'cinepulse-heuristic-v2', ?, 'medium', '{}', 'null', ?)`,
  `pred_hist_${iso}`, ID, p, iso,
);

test('history is oldest first, one point per day (the last call that day)', async () => {
  await db().run('DELETE FROM predictions_log WHERE title_id = ?', ID);
  await insert('2026-11-28T10:00:00.000Z', 52);
  await insert('2026-11-30T09:00:00.000Z', 58);
  await insert('2026-11-30T21:00:00.000Z', 61);
  await insert('2026-12-01T08:00:00.000Z', 64);
  const points = await getPredictionHistory(ID);
  assert.deepEqual(points, [
    { date: '2026-11-28', hitProbability: 52 },
    { date: '2026-11-30', hitProbability: 61 },
    { date: '2026-12-01', hitProbability: 64 },
  ]);
  assert.equal((await getPredictionHistory(ID, 2)).length, 2, 'limit keeps the newest calls');
  await db().run('DELETE FROM predictions_log WHERE title_id = ?', ID);
});

test('a title with no logged calls has an empty history', async () => {
  assert.deepEqual(await getPredictionHistory('movie-990002'), []);
});
