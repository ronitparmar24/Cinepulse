import test from 'node:test';
import assert from 'node:assert/strict';
import { cinemaStatus, summarizeYear, type WatchRecord } from '../lib/wrapped';

const watch = (i: number, o: Partial<WatchRecord> = {}): WatchRecord => ({
  titleId: `movie-${i}`, title: `Film ${i}`, poster: null, mediaType: 'movie', genres: ['Drama'], releaseDate: '2020-01-01',
  runtime: 100, rating: null, watchedAt: `2026-03-${String((i % 27) + 1).padStart(2, '0')}`, ...o,
});
const GENRES = ['Drama', 'Comedy', 'Horror', 'Action', 'Romance', 'Thriller', 'Animation', 'Documentary', 'Crime'];

test('cinema status: explorer when the year spans many genres, quoting the real genre count', () => {
  const w = summarizeYear(2026, GENRES.map((g, i) => watch(i, { genres: [g] })), []);
  const s = cinemaStatus(w);
  assert.equal(s.key, 'explorer');
  assert.equal(s.line[1], String(w.genreCount));
  assert.equal(w.genreCount, 9);
});

test('cinema status: binger, loyalist, time traveller and tough critic from the right numbers', () => {
  const binge = summarizeYear(2026, [...Array.from({ length: 5 }, (_, i) => watch(i, { mediaType: 'tv' })), watch(9)], []);
  assert.equal(cinemaStatus(binge).key, 'binger');
  assert.equal(cinemaStatus(binge).line[1], '5');

  const loyal = summarizeYear(2026, Array.from({ length: 6 }, (_, i) => watch(i, { genres: i < 4 ? ['Horror'] : ['Comedy'] })), []);
  const ls = cinemaStatus(loyal);
  assert.equal(ls.key, 'loyalist');
  assert.equal(ls.title, 'Horror Loyalist');
  assert.equal(ls.line[1], '4');

  const old = summarizeYear(2026, Array.from({ length: 5 }, (_, i) => watch(i, { releaseDate: '1984-05-01', genres: [GENRES[i]] })), []);
  assert.equal(cinemaStatus(old).key, 'traveller');
  assert.equal(cinemaStatus(old).line[1], '1980s');

  const tough = summarizeYear(2026, Array.from({ length: 4 }, (_, i) => watch(i, { rating: 2, genres: [GENRES[i]] })), []);
  assert.equal(cinemaStatus(tough).key, 'critic');
});

test('cinema status: fortune teller needs real resolved calls; otherwise a fallback that never invents', () => {
  const calls = Array.from({ length: 4 }, (_, i) => ({ choice: 'hit', createdAt: '2026-02-01', actualHit: i < 3 }));
  const f = summarizeYear(2026, [watch(1)], calls);
  assert.equal(cinemaStatus(f).key, 'fortune');
  assert.equal(cinemaStatus(f).line[1], '75%');

  const tiny = summarizeYear(2026, [watch(1)], []);
  const s = cinemaStatus(tiny);
  assert.equal(s.key, 'rising');
  assert.equal(s.line[1], '1');
});
