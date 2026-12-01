import test from 'node:test';
import assert from 'node:assert/strict';
import { calibratedHitProbability, legacyHitProbability, softenZ, HIT_CALIBRATION } from '../lib/prediction/heuristic';

test('strong films no longer pile up at one capped value', () => {
  const zs = [1.4, 1.8, 2.2, 2.6, 3.2, 4];
  const legacy = zs.map((z) => Math.round(legacyHitProbability(z, 'high') * 100));
  const now = zs.map((z) => Math.round(calibratedHitProbability(z, 'high') * 100));
  assert.ok(legacy.filter((v) => v === 92).length >= 4, 'the old mapping capped most of these at 92');
  assert.ok(new Set(now).size >= 5, `calibrated odds stay distinct: ${now.join(', ')}`);
});

test('odds rise with the score and stay strictly inside 0-100', () => {
  let prev = 0;
  for (let z = -5; z <= 5; z += 0.25) {
    const p = calibratedHitProbability(z, 'high');
    assert.ok(p > prev, `monotonic at z=${z}`);
    assert.ok(p > 0 && p < 1);
    prev = p;
  }
});

test('lower confidence pulls odds toward 50%', () => {
  const high = calibratedHitProbability(1.5, 'high');
  const low = calibratedHitProbability(1.5, 'low');
  assert.ok(Math.abs(low - 0.5) < Math.abs(high - 0.5));
});

test('scores past the fitted range grow only logarithmically', () => {
  assert.equal(softenZ(1, 2), 1);
  assert.ok(softenZ(5, 2) < 5 && softenZ(5, 2) > softenZ(4, 2));
  assert.equal(softenZ(-5, 2), -softenZ(5, 2));
});

test('the shipped calibration is a fitted one with no intercept', () => {
  assert.match(HIT_CALIBRATION.version, /^fit-|^phi-default$/);
  assert.equal(HIT_CALIBRATION.b, 0);
});
