import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { genreSimilarity, getBlend } from '../lib/blend';
import { updatePrivacySettings } from '../lib/social/visibility';

let n = 0;
const member = async () => (await register({ name: `Blend Member ${++n}`, email: `blend.${Date.now()}.${n}@example.com`, password: 'blend-password-1' })).user;
const usernameOf = async (id: string) => String((await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', id))!.username);
async function put(userId: string, id: string, status: string, rating: number | null, genres: string[]) {
  const title = { id, title: `Title ${id}`, poster: null, releaseDate: '2015-01-01', mediaType: 'movie', genres };
  await db().run('INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?, ?, ?, ?, ?, ?)', userId, id, JSON.stringify(title), status, rating, new Date().toISOString());
}

test('blend: genre similarity is 100 for the same mix and lower for different tastes', () => {
  const a = new Map([['Drama', 60], ['Comedy', 40]]);
  assert.equal(genreSimilarity(a, new Map(a)), 100);
  const b = new Map([['Horror', 70], ['Drama', 30]]);
  assert.ok(genreSimilarity(a, b)! < 60);
  assert.equal(genreSimilarity(a, new Map()), null);
});

test('blend: agreements, clashes and watch-together picks come from both libraries; privacy is respected', async () => {
  const me = await member();
  const them = await member();
  // Both rated 6 films → the score uses co-ratings.
  const shared: Array<[string, number, number]> = [['movie-b1', 5, 5], ['movie-b2', 4.5, 4], ['movie-b3', 2, 5], ['movie-b4', 4, 4], ['movie-b5', 3, 3], ['movie-b6', 5, 4.5]];
  for (const [id, mine, theirs] of shared) { await put(me.id, id, 'watched', mine, ['Drama']); await put(them.id, id, 'watched', theirs, ['Drama']); }
  await put(me.id, 'movie-w1', 'watchlist', null, ['Thriller']);
  await put(them.id, 'movie-w1', 'watchlist', null, ['Thriller']);
  await put(them.id, 'movie-w2', 'watched', 5, ['Thriller']);
  await put(me.id, 'movie-w2', 'watchlist', null, ['Thriller']);

  const handle = await usernameOf(them.id);
  const b = await getBlend(me.id, handle);
  assert.equal(b.basis, 'ratings');
  assert.equal(typeof b.score, 'number');
  assert.ok(b.agree.some((t) => t.id === 'movie-b1'), 'both gave 5 stars');
  assert.ok(b.clash.some((t) => t.id === 'movie-b3' && t.mine === 2 && t.theirs === 5), '3-star gap is a clash');
  assert.equal(b.together[0]?.id, 'movie-w1');
  assert.match(b.together[0].reason, /both your watchlists/);
  assert.ok(b.together.some((t) => t.id === 'movie-w2' && /loved it/.test(t.reason)));
  assert.equal(b.genres[0].name, 'Drama');

  // Their ratings go private: no score from ratings, no agree/clash, no "loved it".
  await updatePrivacySettings(them.id, { ratingsVisibility: 'private' });
  const hidden = await getBlend(me.id, handle);
  assert.equal(hidden.private.ratings, true);
  assert.notEqual(hidden.basis, 'ratings');
  assert.deepEqual(hidden.agree, []);
  assert.deepEqual(hidden.clash, []);
  assert.ok(!hidden.together.some((t) => /loved it/.test(t.reason)));

  const myHandle = await usernameOf(me.id);
  await assert.rejects(() => getBlend(me.id, myHandle), /someone else/);
});
