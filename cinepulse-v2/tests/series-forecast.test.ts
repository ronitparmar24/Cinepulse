import test from 'node:test';
import assert from 'node:assert/strict';
import { predict } from '../lib/prediction';
import { shouldAbstain } from '../lib/prediction/model';
import type { TitleFeatureVector } from '../lib/prediction/features';
import type { Title } from '../lib/types';

const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);

function features(budget: number | null): TitleFeatureVector {
  return { budgetUsd: { value: budget, source: 'tmdb', confidence: 1, fetchedAt: '' } } as unknown as TitleFeatureVector;
}

const series: Title = {
  id: 'tv-424242', source: 'tmdb', mediaType: 'tv', title: 'Some Series', overview: '', tagline: '',
  poster: null, backdrop: null, releaseDate: soon, genres: ['Drama', 'Action'], runtime: null, seasons: 1,
  status: 'upcoming', voteAverage: 8, voteCount: 40, popularity: 400, cast: [], trailerKey: null,
  director: null, budget: null, revenue: null,
} as unknown as Title;

test('series never clear the box-office evidence bar, even with full inputs', () => {
  const tv = shouldAbstain(features(150_000_000), soon, 1, 'tv');
  assert.equal(tv.abstain, true);
  assert.ok(tv.missing.some(m => m.includes('series')));
  // A film with the same inputs does get a call.
  assert.equal(shouldAbstain(features(150_000_000), soon, 1, 'movie').abstain, false);
});

test('heuristic fallback abstains (0/0, "No call yet") for series instead of inventing a number', () => {
  const p = predict(series);
  assert.equal(p.hitProbability, 0);
  assert.equal(p.flopProbability, 0);
  assert.equal(p.revenueEstimate, null);
  assert.equal(p.status, 'insufficient-evidence');
});
