import test from 'node:test';
import assert from 'node:assert/strict';
import { getPrediction, __setPredictionFetcherForTests } from '../components/predictionCache';
import type { Prediction } from '../lib/types';

const fake = (id: string) => ({ titleId: id, hitProbability: 61 } as unknown as Prediction);

test('prediction cache: one request per title, shared by every caller, and remembered', async () => {
  let calls = 0;
  __setPredictionFetcherForTests(async (id) => { calls++; await new Promise((r) => setTimeout(r, 10)); return fake(id); });
  const [a, b, c] = await Promise.all([getPrediction('movie-1'), getPrediction('movie-1'), getPrediction('movie-1')]);
  assert.equal(calls, 1, 'three callers at once share one request');
  assert.equal(a.hitProbability, 61);
  assert.equal(b, c);
  await getPrediction('movie-1');
  assert.equal(calls, 1, 'a later caller within 5 minutes reuses the result');
  await getPrediction('movie-1', undefined, { fresh: true });
  assert.equal(calls, 2, 'fresh forces a new request');
  __setPredictionFetcherForTests(null);
});

test('prediction cache: failures are not remembered, and aborting one caller leaves the request running', async () => {
  let calls = 0;
  __setPredictionFetcherForTests(async (id) => { calls++; if (calls === 1) throw new Error('boom'); await new Promise((r) => setTimeout(r, 15)); return fake(id); });
  await assert.rejects(getPrediction('movie-2'), /boom/);
  const controller = new AbortController();
  const aborted = getPrediction('movie-2', controller.signal);
  const kept = getPrediction('movie-2');
  controller.abort();
  await assert.rejects(aborted, (e: Error) => e.name === 'AbortError');
  assert.equal((await kept).hitProbability, 61, 'the other caller still gets the result');
  assert.equal(calls, 2);
  __setPredictionFetcherForTests(null);
});

test('prediction cache: at most 4 requests run at once', async () => {
  let running = 0, peak = 0;
  __setPredictionFetcherForTests(async (id) => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 10)); running--; return fake(id); });
  await Promise.all(Array.from({ length: 12 }, (_, i) => getPrediction(`movie-q${i}`)));
  assert.equal(peak, 4);
  __setPredictionFetcherForTests(null);
});
