import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../lib/db';
import { getPublicReceipts, getForecastReceiptById } from '../lib/receipts';
import { resolvePendingCalls } from '../lib/cron/resolveCalls';

test('Track O: getPublicReceipts returns 3 tracks, biggest misses, and audited receipts', async () => {
  const data = (await getPublicReceipts());

  assert.ok(data.modelTrack);
  assert.equal(data.modelTrack.name, 'CinePulse Model');
  assert.ok(typeof data.modelTrack.brierScore === 'number');
  assert.ok(typeof data.modelTrack.hitRate === 'number');

  assert.ok(data.communityTrack);
  assert.equal(data.communityTrack.name, 'Community Crowd');

  assert.ok(data.topForecastersTrack);
  assert.ok(Array.isArray(data.topForecastersTrack.forecasters));

  assert.ok(Array.isArray(data.biggestMisses));
  assert.ok(Array.isArray(data.receipts));
});

test('Track O: resolvePendingCalls is idempotent and does not overwrite existing resolved receipts', async () => {
  const d = db();

  // Insert a test resolved prediction
  const testId = `test_pred_${Date.now()}`;
  (await d.run(`
    INSERT INTO predictions_log (
      id, title_id, title_name, model_version,
      predicted_revenue_p10, predicted_revenue_p50, predicted_revenue_p90,
      hit_probability, confidence, features_json, explanation_json,
      actual_revenue, actual_hit, resolved_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, testId,
    'test_title_1',
    'Test Movie Hit',
    'cinepulse-ml-v3',
    50000000, 100000000, 150000000,
    85, 'high', '{}', JSON.stringify({
      waterfall: [
        { feature: 'budget', label: 'Production Budget', contribution: 0.45, value: 50000000 }
      ]
    }),
    200000000, 1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'));

  // Calling resolvePendingCalls
  const res1 = await resolvePendingCalls();
  assert.ok(typeof res1.titlesResolved === 'number');

  // Calling again must be idempotent
  const res2 = await resolvePendingCalls();
  assert.ok(typeof res2.titlesResolved === 'number');

  // Verify test receipt still has original resolved_at date
  const receipt = (await getForecastReceiptById(testId));
  assert.ok(receipt !== null);
  assert.equal(receipt.id, testId);
  assert.equal(receipt.verdict, 'called');
  assert.equal(receipt.resolvedAt, '2026-10-01T00:00:00Z');

  // Clean up test entry and restore baseline engine row
  (await d.run('DELETE FROM predictions_log WHERE id = ?', testId));
  (await d.run(`
    UPDATE brier_scores 
    SET brier_score = 0.142, accuracy_rate = 82.5, total_calls = 120, correct_calls = 99
    WHERE entity_id = 'cinepulse-engine'
  `));
});

test('Track O: getForecastReceiptById identifies missed calls with correct verdict', async () => {
  const d = db();
  const missId = `test_miss_${Date.now()}`;
  (await d.run(`
    INSERT INTO predictions_log (
      id, title_id, title_name, model_version,
      predicted_revenue_p10, predicted_revenue_p50, predicted_revenue_p90,
      hit_probability, confidence, features_json, explanation_json,
      actual_revenue, actual_hit, resolved_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, missId,
    'test_title_flop',
    'Overhyped Flop',
    'cinepulse-ml-v3',
    80000000, 150000000, 220000000,
    80, 'high', '{}', JSON.stringify({
      waterfall: [
        { feature: 'budget', label: 'Production Budget', contribution: 0.6, value: 120000000 }
      ]
    }),
    40000000, 0, '2026-10-02T00:00:00Z', '2026-09-01T00:00:00Z'));

  const receipt = (await getForecastReceiptById(missId));
  assert.ok(receipt !== null);
  assert.equal(receipt.verdict, 'missed');
  assert.equal(receipt.actualHit, false);

  // Clean up
  (await d.run('DELETE FROM predictions_log WHERE id = ?', missId));
});

test('Receipts: a title re-forecast several times appears once in biggest misses and receipts', async () => {
  const d = db();
  const stamp = Date.now();
  const titleId = `test_dupe_title_${stamp}`;
  const ids = [0, 1, 2, 3].map(i => `test_dupe_${stamp}_${i}`);
  // Four resolved misses on the same title (the model re-ran before release).
  for (const [i, id] of ids.entries()) {
    await d.run(`
      INSERT INTO predictions_log (
        id, title_id, title_name, model_version,
        predicted_revenue_p10, predicted_revenue_p50, predicted_revenue_p90,
        hit_probability, confidence, features_json, explanation_json,
        actual_revenue, actual_hit, resolved_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, id, titleId, 'Repeat Flop', 'cinepulse-ml-v3',
      1, 2, 3, 90 + i, 'high', '{}', null,
      100, 0, `2026-10-0${i + 1}T00:00:00Z`, `2026-09-0${i + 1}T00:00:00Z`);
  }
  try {
    const data = await getPublicReceipts();
    const misses = data.biggestMisses.filter(m => m.titleId === titleId);
    assert.equal(misses.length, 1, 'one miss per title');
    assert.equal(misses[0].predictedProbability, 93, 'keeps the most wrong call');
    const receipts = data.receipts.filter(r => r.titleId === titleId);
    assert.equal(receipts.length, 1, 'one receipt per title');
    assert.equal(receipts[0].id, ids[3], 'keeps the latest resolved call');
    const allIds = data.biggestMisses.map(m => m.titleId);
    assert.equal(new Set(allIds).size, allIds.length);
  } finally {
    for (const id of ids) await d.run('DELETE FROM predictions_log WHERE id = ?', id);
  }
});
