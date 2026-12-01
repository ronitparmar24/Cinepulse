import test from 'node:test';
import assert from 'node:assert/strict';

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
process.env.CATALOG_MODE = 'demo';

const { cachedJson } = await import('../lib/apiCache');
const { getPrediction } = await import('../lib/prediction');
const { demoCatalogForTests } = await import('../lib/catalog');

const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('cachedJson de-duplicates concurrent calls and serves the cache afterwards', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; await new Promise((r) => setTimeout(r, 30)); return new Response(JSON.stringify({ n: 42 }), { status: 200 }); }) as typeof fetch;
  const key = `test:dedupe:${Date.now()}`;
  const opts = { provider: 'test-provider', key, url: 'https://example.invalid/a', ttlMs: 60_000 };
  const [a, b, c] = await Promise.all([cachedJson<{ n: number }>(opts), cachedJson<{ n: number }>(opts), cachedJson<{ n: number }>(opts)]);
  assert.equal(calls, 1);
  assert.deepEqual([a.data?.n, b.data?.n, c.data?.n], [42, 42, 42]);
  const again = await cachedJson<{ n: number }>(opts);
  assert.equal(again.source, 'cache');
  assert.equal(calls, 1);
});

test('cachedJson times out quickly and remembers the failure', async () => {
  let calls = 0;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    calls++;
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))));
  }) as typeof fetch;
  const opts = { provider: 'test-provider', key: `test:slow:${Date.now()}`, url: 'https://example.invalid/slow', ttlMs: 60_000, timeoutMs: 50 };
  const started = Date.now();
  const res = await cachedJson(opts);
  assert.equal(res.data, null);
  assert.equal(res.reason, 'timeout');
  assert.ok(Date.now() - started < 1000);
  const second = await cachedJson(opts);
  assert.equal(second.reason, 'recent-failure');
  assert.equal(calls, 1, 'a failing provider is not hammered');
});

test('cachedJson enforces a per-feature daily budget', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 200 }); }) as typeof fetch;
  const budget = { name: `test-budget-${Date.now()}`, limit: 2 };
  for (let i = 0; i < 4; i++) await cachedJson({ provider: 'test-provider', key: `test:budget:${i}:${Date.now()}`, url: 'https://example.invalid/b', ttlMs: 60_000, dailyBudget: budget });
  assert.equal(calls, 2);
});

test('getPrediction always resolves to a real state, even without TMDB details', async () => {
  const items = demoCatalogForTests();
  const film = items.find((t) => t.mediaType === 'movie' && t.genres.length > 0)!;
  const series = items.find((t) => t.mediaType === 'tv');
  const p = await getPrediction(film.id, film);
  assert.ok(p.kind === 'box-office' || p.kind === 'abstain');
  if (p.kind === 'box-office') { assert.ok(p.drivers && p.drivers.length >= 2); assert.ok(p.range); }
  if (series) {
    const s = await getPrediction(series.id, series);
    assert.equal(s.kind, 'buzz');
    assert.equal(s.hitProbability, 0);
  }
});

// ─── Loader form: cached() / dedupe() (shared provider cache) ────────────────

const { cached, cachedWithMeta, dedupe, resetApiCacheMemory } = await import('../lib/apiCache');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uniq = (name: string) => `test:${name}:${Date.now()}:${Math.random().toString(36).slice(2)}`;

test('cached de-duplicates concurrent loads and then serves memory', async () => {
  let calls = 0;
  const key = uniq('loader-dedupe');
  const loader = async () => { calls++; await sleep(20); return { n: 7 }; };
  const results = await Promise.all([1, 2, 3, 4].map(() => cached<{ n: number } | null>({ key, ttlMs: 60_000, fallback: null }, loader)));
  assert.equal(calls, 1);
  assert.deepEqual(results.map((r) => r?.n), [7, 7, 7, 7]);
  const again = await cachedWithMeta<{ n: number } | null>({ key, ttlMs: 60_000, fallback: null }, loader);
  assert.equal(again.source, 'memory');
  assert.equal(calls, 1);
});

test('cached reads the shared layer after the process forgets (another instance filled it)', async () => {
  let calls = 0;
  const key = uniq('loader-shared');
  await cached({ key, ttlMs: 60_000, fallback: 0 }, async () => { calls++; return 5; });
  resetApiCacheMemory();
  const res = await cachedWithMeta({ key, ttlMs: 60_000, fallback: 0 }, async () => { calls++; return 6; });
  assert.equal(res.source, 'shared');
  assert.equal(res.value, 5);
  assert.equal(calls, 1);
});

test('cached TTL: an expired value is served stale once and refreshed in the background', async () => {
  let n = 0;
  const key = uniq('loader-ttl');
  const opts = { key, ttlMs: 40, staleMs: 60_000, fallback: -1 };
  assert.equal(await cached(opts, async () => ++n), 1);
  await sleep(60);
  const stale = await cachedWithMeta(opts, async () => ++n);
  assert.equal(stale.source, 'stale');
  assert.equal(stale.value, 1);
  await sleep(30);
  const fresh = await cachedWithMeta(opts, async () => ++n);
  assert.equal(fresh.value, 2, 'background refresh landed');
  assert.equal(n, 2);
});

test('cached times out to the fallback quickly, lets the call finish in the background, and caches it', async () => {
  const key = uniq('loader-timeout');
  const started = Date.now();
  const res = await cachedWithMeta({ key, ttlMs: 60_000, timeoutMs: 30, hardTimeoutMs: 1000, fallback: 'fallback' }, async () => { await sleep(120); return 'late'; });
  assert.equal(res.value, 'fallback');
  assert.equal(res.source, 'fallback');
  assert.ok(Date.now() - started < 400);
  await sleep(150);
  const next = await cachedWithMeta({ key, ttlMs: 60_000, fallback: 'fallback' }, async () => 'never');
  assert.equal(next.value, 'late');
});

test('cached makes no call at all when a required key is missing', async () => {
  let calls = 0;
  delete process.env.CP_TEST_MISSING_KEY;
  const res = await cachedWithMeta({ key: uniq('loader-missing'), ttlMs: 60_000, fallback: [] as number[], requires: ['CP_TEST_MISSING_KEY'] }, async () => { calls++; return [1]; });
  assert.deepEqual(res.value, []);
  assert.equal(res.source, 'fallback');
  assert.equal(calls, 0);
});

test('cached backs off after a failure instead of hammering the provider', async () => {
  let calls = 0;
  const key = uniq('loader-fail');
  const failing = async (): Promise<string> => { calls++; throw new Error('HTTP 500'); };
  assert.equal(await cached({ key, ttlMs: 60_000, fallback: 'none' }, failing), 'none');
  assert.equal(await cached({ key, ttlMs: 60_000, fallback: 'none' }, failing), 'none');
  assert.equal(calls, 1);
});

test('cached keeps empty results only for the negative TTL', async () => {
  let calls = 0;
  const key = uniq('loader-empty');
  const opts = { key, ttlMs: 60_000, negativeTtlMs: 30, fallback: [] as string[] };
  await cached(opts, async () => { calls++; return [] as string[]; });
  await cached(opts, async () => { calls++; return [] as string[]; });
  assert.equal(calls, 1);
  await sleep(50);
  assert.deepEqual(await cached(opts, async () => { calls++; return ['x']; }), ['x']);
  assert.equal(calls, 2);
});

test('cached respects an exhausted daily quota', async () => {
  process.env.PROVIDER_QUOTA_FANART = '0';
  try {
    let calls = 0;
    const res = await cachedWithMeta<number | null>({ key: uniq('loader-quota'), ttlMs: 60_000, fallback: null, provider: 'fanart' }, async () => { calls++; return 1; });
    assert.equal(res.value, null);
    assert.equal(calls, 0);
  } finally {
    delete process.env.PROVIDER_QUOTA_FANART;
  }
});

test('dedupe shares one in-flight promise and forgets it afterwards', async () => {
  let calls = 0;
  const key = uniq('dedupe');
  const fn = async () => { calls++; await sleep(10); return calls; };
  const [a, b] = await Promise.all([dedupe(key, fn), dedupe(key, fn)]);
  assert.deepEqual([a, b, calls], [1, 1, 1]);
  assert.equal(await dedupe(key, fn), 2);
});

test('cachedJson staleWhileRevalidate answers from the expired copy at once', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; await sleep(40); return new Response(JSON.stringify({ v: calls }), { status: 200 }); }) as typeof fetch;
  const opts = { provider: 'test-provider', key: uniq('swr'), url: 'https://example.invalid/swr', ttlMs: 30, staleWhileRevalidate: true };
  assert.equal((await cachedJson<{ v: number }>(opts)).data?.v, 1);
  await sleep(50);
  const started = Date.now();
  const stale = await cachedJson<{ v: number }>(opts);
  assert.equal(stale.source, 'stale');
  assert.equal(stale.data?.v, 1);
  assert.ok(Date.now() - started < 30, 'did not wait for the refresh');
  await sleep(80);
  assert.equal(calls, 2);
});

// ─── Mappers ─────────────────────────────────────────────────────────────────

test('fetch cache keys never contain credentials', async () => {
  const { fetchCacheKey } = await import('../lib/fetchers/base');
  const key = fetchCacheKey('omdb', 'https://www.omdbapi.com/', { i: 'tt0120737', apikey: 'SECRET1', api_key: 'SECRET2', key: 'SECRET3' });
  assert.ok(!/SECRET/.test(key));
  assert.ok(key.includes('i=tt0120737'));
});

test('Watchmode sources: https links only, one per service/type/region', async () => {
  const { mapWatchmodeSources } = await import('../lib/fetchers/watchmode');
  const out = mapWatchmodeSources([
    { source_id: 1, name: 'Netflix', type: 'sub', region: 'IN', web_url: 'https://netflix.com/title/1' },
    { source_id: 1, name: 'Netflix', type: 'sub', region: 'IN', web_url: 'https://netflix.com/title/1?dup' },
    { source_id: 2, name: 'AppleTV', type: 'rent', region: 'IN', web_url: 'https://tv.apple.com/x', price: 129 },
    { source_id: 3, name: 'Shady', type: 'sub', region: 'IN', web_url: 'http://insecure.example' },
    { source_id: 4, name: 'Prime', type: 'sub', region: 'us', web_url: 'https://primevideo.com/x' },
    { source_id: 5, name: 'Odd', type: 'tvod', region: 'IN', web_url: 'https://odd.example' },
  ]);
  assert.deepEqual(out.map((s) => `${s.name}:${s.type}:${s.region}`), ['Netflix:sub:IN', 'AppleTV:rent:IN', 'Prime:sub:US']);
  assert.equal(out[1].price, 129);
  assert.deepEqual(mapWatchmodeSources({ error: 'nope' }), []);
});

test('Fanart movie ids accept catalogue ids and refuse series ids', async () => {
  const { fanartMovieId } = await import('../lib/fetchers/fanart');
  assert.equal(fanartMovieId('movie-120'), '120');
  assert.equal(fanartMovieId(120), '120');
  assert.equal(fanartMovieId('tv-60059'), null);
  assert.equal(fanartMovieId('movie-abc'), null);
});

test('TMDB extras compaction: region providers, certificates, recommendations, ids', async () => {
  const { compactTmdbExtras, pickTrailer } = await import('../lib/titleExtras');
  const raw = {
    id: 120,
    external_ids: { imdb_id: 'tt0120737', tvdb_id: null },
    'watch/providers': { results: {
      IN: { link: 'https://www.themoviedb.org/movie/120/watch?locale=IN', flatrate: [{ provider_id: 119, provider_name: 'Prime Video', logo_path: '/p.jpg' }], rent: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: null }] },
      US: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.jpg' }] },
      bad: { flatrate: [] },
    } },
    release_dates: { results: [
      { iso_3166_1: 'IN', release_dates: [{ type: 1, certification: '' }, { type: 3, certification: 'UA' }] },
      { iso_3166_1: 'US', release_dates: [{ type: 3, certification: 'PG-13' }] },
    ] },
    videos: { results: [
      { site: 'YouTube', key: 'teaser12345', type: 'Teaser', official: true, name: 'Teaser', iso_639_1: 'en' },
      { site: 'YouTube', key: 'trailer1234', type: 'Trailer', official: true, name: 'Official Trailer', iso_639_1: 'en', published_at: '2001-01-01' },
      { site: 'Vimeo', key: 'vimeo123456', type: 'Trailer', official: true, name: 'Vimeo' },
    ] },
    images: { logos: [{ file_path: '/logo.png', iso_639_1: 'en', vote_count: 3 }] },
    recommendations: { results: [
      { id: 121, title: 'The Two Towers', poster_path: '/tt.jpg', release_date: '2002-12-18', vote_average: 8.4, vote_count: 900, media_type: 'movie' },
      { id: 99, name: 'No Art', media_type: 'tv' },
    ] },
  };
  const c = compactTmdbExtras(raw, 'movie');
  assert.equal(c.imdbId, 'tt0120737');
  assert.equal(c.tvdbId, null);
  assert.deepEqual(Object.keys(c.providers).sort(), ['IN', 'US']);
  assert.equal(c.providers.IN.flatrate[0].providerName, 'Prime Video');
  assert.equal(c.providers.IN.flatrate[0].logoPath, 'https://image.tmdb.org/t/p/w92/p.jpg');
  assert.equal(c.providers.IN.rent[0].logoPath, '');
  assert.deepEqual(c.certifications, { IN: 'UA', US: 'PG-13' });
  assert.equal(c.videos.length, 2, 'non-YouTube videos dropped');
  assert.deepEqual(c.recommendations.map((r) => r.id), ['movie-121']);
  assert.equal(c.recommendations[0].voteAverage, 8.4);
  assert.equal(pickTrailer(c.videos)?.key, 'trailer1234');
  assert.equal(pickTrailer([]), null);
  const tv = compactTmdbExtras({ external_ids: { imdb_id: 'tt3032476', tvdb_id: 273181 }, content_ratings: { results: [{ iso_3166_1: 'IN', rating: 'A' }] } }, 'tv');
  assert.equal(tv.tvdbId, 273181);
  assert.deepEqual(tv.certifications, { IN: 'A' });
});

test('Trakt trending: films and series merged by live watchers, de-duplicated', async () => {
  const { mergeTrending } = await import('../lib/titleExtras');
  const rows = mergeTrending(
    [{ watchers: 50, movie: { title: 'A', ids: { tmdb: 1 } } }, { watchers: 10, movie: { title: 'B', ids: { tmdb: 2 } } }, { watchers: 99, movie: { title: 'No id', ids: {} } }],
    [{ watchers: 70, show: { title: 'S', ids: { tmdb: 3 } } }, { watchers: 70, show: { title: 'S again', ids: { tmdb: 3 } } }],
    3,
  );
  assert.deepEqual(rows.map((r) => `${r.id}:${r.watchers}`), ['tv-3:70', 'movie-1:50', 'movie-2:10']);
  assert.deepEqual(mergeTrending(null, null, 5), []);
});

test('titleExtras degrades to an empty, partial result without TMDB', async () => {
  const saved = process.env.TMDB_READ_TOKEN;
  delete process.env.TMDB_READ_TOKEN;
  try {
    const { titleExtras } = await import('../lib/titleExtras');
    const x = await titleExtras('movie-999999999', 'IN');
    assert.equal(x.partial, true);
    assert.equal(x.watch, null);
    assert.deepEqual(x.moreLikeThis, []);
    const demo = await titleExtras('demo-dunes', 'IN');
    assert.equal(demo.partial, true);
  } finally {
    if (saved !== undefined) process.env.TMDB_READ_TOKEN = saved;
  }
});
