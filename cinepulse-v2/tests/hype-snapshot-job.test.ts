import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../lib/db';
import { saveSnapshot, snapshotUpcomingTitles, wikipediaArticles } from '../lib/cron/snapshotHype';
import type { Title } from '../lib/types';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; delete process.env.YOUTUBE_API_KEY; });

const film = (n: number, trailerKey: string | null): Title => ({ id: `movie-${n}`, title: `Film ${n}`, mediaType: 'movie', status: 'upcoming', popularity: 40 + n, voteCount: 3, trailerKey, releaseDate: '2099-06-01', genres: [], cast: [] } as unknown as Title);

/** Stands in for Wikidata, Wikipedia and YouTube; returns the addresses asked for. */
function sources(articles: Record<string, string>, busy = false): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = decodeURIComponent(String(input instanceof Request ? input.url : input)).replace(/\+/g, ' ');
    asked.push(url);
    if (url.includes('query.wikidata.org')) {
      return Response.json({ results: { bindings: Object.entries(articles).filter(([id]) => url.includes(`"${id}"`)).map(([id, slug]) => ({ id: { value: id }, article: { value: `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}` } })) } });
    }
    if (url.includes('en.wikipedia.org')) {
      if (busy) return new Response('{}', { status: 429 });
      const titles = new URL(String(input)).searchParams.get('titles')!.split('|').map((t) => t.replace(/_/g, ' '));
      const pageviews = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`2026-01-${i + 10}`, i < 7 ? 100 : i < 14 ? 200 : null])); // today isn't counted yet
      return Response.json({ query: { pages: titles.map((title) => ({ title, pageviews })) } });
    }
    if (url.includes('googleapis.com/youtube')) return Response.json({ items: [{ id: 'trailerKey01', statistics: { viewCount: '5000', likeCount: '70' } }] });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return asked;
}
const rowOf = async (id: string) => (await db().all('SELECT * FROM hype_snapshots WHERE title_id = ?', id)) as Array<Record<string, unknown>>;

test('the daily snapshot fills in the row the midnight popularity reading already made', async () => {
  process.env.YOUTUBE_API_KEY = 'test-key';
  const day = new Date().toISOString().slice(0, 10);
  await saveSnapshot('movie-900001', `${day}T00:00:00.000Z`, { tmdbPopularity: 12.5 }, { pulse: true });
  const asked = sources({ 900001: 'Dune:_Part_Three' });

  const result = await snapshotUpcomingTitles({ titles: [film(900001, 'trailerKey01'), film(900002, null)] });
  assert.deepEqual(result, { processed: 2, saved: 2, withWikipedia: 1, withTrailer: 1, wikipediaMissed: 0, errors: 0 });

  const [row, ...more] = await rowOf('movie-900001');
  assert.equal(more.length, 0, 'still one row for the day');
  assert.equal(row.wiki_views_7d, 1400);
  assert.equal(row.wiki_slope, 1);
  assert.equal(row.yt_views, 5000);
  assert.equal(row.yt_likes, 70);
  assert.equal(row.yt_comments, null, 'a hidden comment count is not turned into 0');
  assert.equal(row.tmdb_popularity, 12.5, 'the first reading of the day is kept');
  assert.deepEqual(JSON.parse(String(row.source_flags)), { wikipedia: true, youtube: true, pulse: true });

  const views = asked.filter((u) => u.includes('en.wikipedia.org/w/api.php'));
  assert.equal(views.length, 1, 'one request, however many titles');
  assert.ok(views[0].includes('Dune:_Part_Three'), 'the exact article is asked for');
});

test('a title without an article or trailer keeps its popularity and no made-up numbers', async () => {
  sources({});
  await snapshotUpcomingTitles({ titles: [film(900003, null)] });
  const [row] = await rowOf('movie-900003');
  assert.equal(row.wiki_views_7d, null);
  assert.equal(row.yt_views, null);
  assert.equal(Number(row.tmdb_popularity), 900043);
});

test('when Wikipedia refuses, the rest is still saved and the summary says what is missing', async () => {
  sources({ 900005: 'Busy_Film' }, true);
  const result = await snapshotUpcomingTitles({ titles: [film(900005, null)] });
  assert.deepEqual([result.saved, result.withWikipedia, result.wikipediaMissed], [1, 0, 1]);
  assert.equal((await rowOf('movie-900005'))[0].wiki_views_7d, null);
  // A later run the same day fills the gap.
  sources({ 900005: 'Busy_Film' });
  assert.equal((await snapshotUpcomingTitles({ titles: [film(900005, null)] })).withWikipedia, 1);
  assert.equal((await rowOf('movie-900005'))[0].wiki_views_7d, 1400);
});

test('films and series are looked up by their own kind of TMDB id', async () => {
  const asked = sources({ 77: 'Some_Show_(TV_series)' });
  const found = await wikipediaArticles(['tv-77', 'movie-78', 'demo-neon']);
  assert.deepEqual([...found], [['tv-77', 'Some_Show_(TV_series)']]);
  assert.ok(asked.some((u) => u.includes('P4983') && u.includes('"77"') && !u.includes('"78"')));
  assert.ok(asked.some((u) => u.includes('P4947') && u.includes('"78"') && !u.includes('"77"')));
});

test('no time left: nothing is started, and the summary says so', async () => {
  sources({});
  const result = await snapshotUpcomingTitles({ titles: [film(900004, null)], budgetMs: 0 });
  assert.equal(result.saved, 0);
  assert.equal((await rowOf('movie-900004')).length, 0);
});
