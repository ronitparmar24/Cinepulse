import test from 'node:test';
import assert from 'node:assert/strict';
import { buzzOutlook, forecastTitle, isStreamingPremiere, normalCdf, type FilmSignals, type ForecastContext } from '../lib/prediction/heuristic';
import { toPrediction } from '../lib/prediction';
import { signalsFromTitle } from '../lib/prediction/signals';
import type { Title } from '../lib/types';

const NOW = Date.parse('2026-12-01T06:00:00Z');
const USD: ForecastContext = { nowMs: NOW, currency: 'USD', fxRate: 1 };
const INR: ForecastContext = { nowMs: NOW, currency: 'INR', fxRate: 86.5 };

function film(over: Partial<FilmSignals> = {}): FilmSignals {
  return {
    id: 'movie-1', title: 'Test Film', mediaType: 'movie', releaseDate: '2026-12-18', genres: ['Drama'], runtime: 110,
    budgetUsd: null, originalLanguage: 'en', productionCountries: ['US'], companies: [], networks: [], collection: null,
    popularity: 5, popularityTrend: null, voteCount: 0, voteAverage: null, cast: [], director: null, directorComps: [],
    certification: null, release: { known: false, theatrical: false, limited: false, digital: false }, keywords: [],
    hasTrailer: false, seasons: null, trailer: null, trakt: null, pressArticles: null, festival: null,
    ...over,
  };
}

// A franchise sequel from a major studio, opening wide over the holidays.
const tentpole = film({
  id: 'movie-2', title: 'Mega Sequel: Part Three', releaseDate: '2026-12-18', genres: ['Science Fiction', 'Action', 'Adventure'],
  runtime: 150, budgetUsd: 200_000_000, companies: ['Marvel Studios'], popularity: 260, popularityTrend: 0.4,
  collection: { name: 'Mega Collection', partsReleased: 2, comps: [
    { title: 'Part Two', releaseDate: '2024-03-01', revenueUsd: 715_000_000, budgetUsd: 190_000_000 },
    { title: 'Part One', releaseDate: '2021-10-22', revenueUsd: 434_000_000, budgetUsd: 165_000_000 },
  ] },
  cast: [{ name: 'Big Star', popularity: 12 }, { name: 'Co Star', popularity: 7 }], director: 'Famous Director',
  directorComps: [{ title: 'Earlier hit', releaseDate: '2017-10-06', revenueUsd: 260_000_000, budgetUsd: 150_000_000 }],
  certification: 'PG-13', release: { known: true, theatrical: true, limited: false, digital: false },
  keywords: ['sequel', 'based on novel or book'], hasTrailer: true,
  trailer: { views: 40_000_000, daysSinceUpload: 30 }, trakt: { anticipatedRank: 3, lists: 9000, watchers: null }, pressArticles: 400,
});

// A small limited-release indie drama with little buzz, released in a slow month.
const indie = film({
  id: 'movie-3', title: 'Quiet Indie', releaseDate: '2027-02-12', genres: ['Drama'], runtime: 98, budgetUsd: 3_000_000,
  popularity: 1.5, cast: [{ name: 'Newcomer', popularity: 0.6 }], certification: 'R',
  release: { known: true, theatrical: false, limited: true, digital: false }, pressArticles: 1,
});

test('calibration sanity: a franchise holiday tentpole beats a small limited indie', () => {
  const big = forecastTitle(tentpole, USD);
  const small = forecastTitle(indie, USD);
  assert.equal(big.kind, 'box-office');
  assert.equal(small.kind, 'box-office');
  assert.ok(big.hitProbability > small.hitProbability + 25, `${big.hitProbability} vs ${small.hitProbability}`);
  assert.ok(big.revenueUsd!.mid > 100 * small.revenueUsd!.mid);
  // Anchored near the franchise's earlier grosses, not wildly off.
  assert.ok(big.revenueUsd!.mid > 400e6 && big.revenueUsd!.mid < 1.5e9, String(big.revenueUsd!.mid));
  assert.ok(small.revenueUsd!.mid < 15e6, String(small.revenueUsd!.mid));
  assert.equal(big.confidence, 'high');
  assert.ok(big.hitProbability >= 8 && big.hitProbability <= 92);
  assert.equal(big.hitProbability + big.flopProbability, 100);
  const labels = big.drivers.map((d) => d.label).join(' | ');
  assert.match(labels, /Franchise|Holiday|buzz|Trailer|Trakt/);
  assert.match(small.drivers.map((d) => d.label).join(' | '), /Limited release|Low buzz/);
});

test('every film gets 2-4 short drivers', () => {
  for (const s of [tentpole, indie, film(), film({ popularity: null })]) {
    const f = forecastTitle(s, USD);
    assert.ok(f.drivers.length >= 2 && f.drivers.length <= 4, `${s.title}: ${f.drivers.length}`);
    for (const d of f.drivers) assert.ok(d.label.length <= 60, d.label);
  }
});

test('low-signal film: still a call, with a wide range and Low confidence', () => {
  const thin = film({ popularity: 0.8, genres: ['Comedy'], runtime: null, release: { known: false, theatrical: false, limited: false, digital: false } });
  const f = forecastTitle(thin, USD);
  assert.equal(f.kind, 'box-office');
  assert.equal(f.confidence, 'low');
  assert.ok(f.revenueUsd!.high / f.revenueUsd!.low > 8, `range ratio ${f.revenueUsd!.high / f.revenueUsd!.low}`);
  assert.ok(f.hitProbability >= 25 && f.hitProbability <= 60, 'low confidence stays near a coin flip');
  const rich = forecastTitle(tentpole, USD);
  assert.ok(rich.revenueUsd!.high / rich.revenueUsd!.low < f.revenueUsd!.high / f.revenueUsd!.low);
});

test('abstains only when there is truly nothing (no popularity and no genre)', () => {
  assert.equal(forecastTitle(film({ popularity: null, genres: [] }), USD).kind, 'abstain');
  assert.equal(forecastTitle(film({ popularity: null, genres: ['Horror'] }), USD).kind, 'box-office');
  assert.equal(forecastTitle(film({ popularity: 3, genres: [] }), USD).kind, 'box-office');
});

test('deterministic: same inputs, same output', () => {
  const a = forecastTitle(tentpole, INR);
  const b = forecastTitle(structuredClone(tentpole), INR);
  assert.deepEqual(a, b);
  assert.deepEqual(toPrediction(a, 'x', ['tmdb']), toPrediction(b, 'x', ['tmdb']));
});

test('range is shown in the region currency', () => {
  const usd = forecastTitle(tentpole, USD);
  const inr = forecastTitle(tentpole, INR);
  assert.equal(inr.range!.currency, 'INR');
  assert.equal(inr.range!.mid, Math.round(usd.revenueUsd!.mid * 86.5));
  assert.ok(inr.range!.low < inr.range!.mid && inr.range!.mid < inr.range!.high);
});

test('series: no box-office call, but a buzz outlook with drivers', () => {
  const series = film({ id: 'tv-9', mediaType: 'tv', genres: ['Drama'], popularity: 40, networks: ['Netflix'], keywords: ['based on novel or book'], cast: [{ name: 'Known Actor', popularity: 6 }] });
  const f = forecastTitle(series, USD);
  assert.equal(f.kind, 'buzz');
  assert.equal(f.hitProbability, 0);
  assert.equal(f.flopProbability, 0);
  assert.equal(f.revenueUsd, null);
  assert.ok(f.buzz && ['rising', 'steady', 'quiet'].includes(f.buzz.level));
  assert.ok(f.drivers.length >= 2);
  const p = toPrediction(f, 'now');
  assert.equal(p.status, 'insufficient-evidence');
  assert.equal(p.revenueEstimate, null);
  assert.match(p.disclaimer, /Not a financial forecast/);
  // Quiet when nothing is happening.
  assert.equal(buzzOutlook(film({ mediaType: 'tv', popularity: 0.5 }), USD).level, 'quiet');
});

test('streaming-only premieres get a buzz outlook, theatrical films do not', () => {
  const streaming = film({ companies: ['Netflix Animation Studios'], release: { known: true, theatrical: false, limited: true, digital: true } });
  assert.equal(isStreamingPremiere(streaming), true);
  assert.equal(forecastTitle(streaming, USD).kind, 'buzz');
  assert.equal(isStreamingPremiere(tentpole), false);
});

test('demand signals move the call in the expected direction', () => {
  const base = film({ popularity: 15, genres: ['Action'], companies: ['Universal Pictures'] });
  const hyped = { ...base, trailer: { views: 60_000_000, daysSinceUpload: 10 }, trakt: { anticipatedRank: 5, lists: 5000, watchers: null }, pressArticles: 300 };
  const cold = { ...base, trailer: { views: 40_000, daysSinceUpload: 90 }, trakt: { anticipatedRank: null, lists: 3, watchers: null }, pressArticles: 0 };
  const h = forecastTitle(hyped, USD); const b = forecastTitle(base, USD); const c = forecastTitle(cold, USD);
  assert.ok(h.revenueUsd!.mid > b.revenueUsd!.mid && b.revenueUsd!.mid > c.revenueUsd!.mid);
  assert.ok(h.hitProbability > c.hitProbability);
  assert.ok(h.drivers.some((d) => /Trailer: 60M views in 10 days|Trakt|press/i.test(d.label)));
});

test('catalog-only fallback signals still produce a call for a film with genres', () => {
  const title = { id: 'movie-77', source: 'tmdb', mediaType: 'movie', title: 'Fallback', overview: '', tagline: '', poster: null, backdrop: null,
    releaseDate: '2026-12-20', genres: ['Comedy'], runtime: 100, seasons: null, status: 'upcoming', voteAverage: null, voteCount: 0,
    popularity: null, cast: [], trailerKey: null, director: null, budget: null, revenue: null } as unknown as Title;
  const f = forecastTitle(signalsFromTitle(title), USD);
  assert.equal(f.kind, 'box-office');
  assert.equal(f.confidence, 'low');
});

test('normalCdf is a proper CDF', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normalCdf(1.2816) - 0.9) < 1e-3);
  assert.ok(normalCdf(-3) < 0.002);
});
