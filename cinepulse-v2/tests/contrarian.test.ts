import test from 'node:test';
import assert from 'node:assert/strict';
import { getContrarianReleases } from '../lib/contrarian';
import { SCORE_THRESHOLDS } from '../lib/scoreThresholds';

test('Contrarian Desk Engine', async (t) => {
  await t.test('Score threshold divergence is strictly 20%', () => {
    assert.equal(SCORE_THRESHOLDS.CONTRARIAN_DIVERGENCE_PERCENT, 20);
  });

  await t.test('getContrarianReleases returns array of items with model vs community delta >= 20%', async () => {
    const items = await getContrarianReleases();
    assert.ok(Array.isArray(items));
    for (const item of items) {
      assert.ok(item.divergence >= 20, 'Divergence must be at least 20%');
      assert.ok(
        item.contrarianSide === 'model_bull_community_bear' || 
        item.contrarianSide === 'model_bear_community_bull'
      );
      assert.ok(item.reasoning.modelDrivers.length >= 1);
      assert.ok(typeof item.reasoning.divergenceReason === 'string');
    }
  });
});

test('Contrarian: no fabricated fallback, and seed/unavailable ids are skipped', async () => {
  const { db, now } = await import('../lib/db');
  const { titleIdAvailable } = await import('../lib/catalog');
  const d = db();
  const userId = `test-contra-${Date.now()}`;
  await d.run(`INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, 'Contra', ?, 'hash', ?)`, userId, `${userId}@example.com`, now());
  // Calls on ids this catalog can't open (test residue, and a demo id outside demo mode / TMDB id in demo mode).
  const ids = ['test-v6-resolve-1', process.env.CATALOG_MODE === 'tmdb' ? 'demo-dunes' : 'movie-100'];
  for (const id of ids) {
    await d.run(`INSERT INTO forecasts (user_id, title_id, choice, confidence, reason, created_at, updated_at) VALUES (?, ?, 'hit', 80, '', ?, ?)`, userId, id, now(), now());
  }
  try {
    const items = await getContrarianReleases();
    for (const item of items) {
      assert.ok(titleIdAvailable(item.title.id), `${item.title.id} must be openable in this catalog`);
      assert.ok(!ids.includes(item.title.id));
      assert.equal(item.title.status, 'upcoming');
      assert.ok(item.modelHitProbability > 0, 'abstained model calls never count as a clash');
    }
    assert.ok(!items.some(i => i.title.title === 'Project Hail Mary'), 'no hard-coded demo clash');
  } finally {
    await d.run('DELETE FROM forecasts WHERE user_id = ?', userId);
    await d.run('DELETE FROM users WHERE id = ?', userId);
  }
});

test('plural helper', async () => {
  const { plural, pluralCount } = await import('../lib/plural');
  assert.equal(pluralCount(1, 'clash'), '1 clash');
  assert.equal(pluralCount(2, 'clash'), '2 clashes');
  assert.equal(pluralCount(0, 'market'), '0 markets');
  assert.equal(plural(1, 'open market'), 'open market');
});
