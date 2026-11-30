import test from 'node:test';
import assert from 'node:assert/strict';
import { isAppearanceCredit, rankPersonCredits } from '../lib/catalog';

// Shaped like TMDB combined_credits rows (the audited Robert Downey Jr. page).
const raw = [
  { id: 1434, media_type: 'tv', _role: 'cast', name: 'Family Guy', character: 'Patrick Pewterschmidt (voice)', episode_count: 2, vote_count: 5200, popularity: 420, genre_ids: [16, 35] },
  { id: 59941, media_type: 'tv', _role: 'cast', name: 'The Tonight Show Starring Jimmy Fallon', character: 'Self', episode_count: 9, vote_count: 400, popularity: 300, genre_ids: [10767, 35] },
  { id: 61818, media_type: 'tv', _role: 'cast', name: 'Late Night with Seth Meyers', character: 'Self - Guest', episode_count: 3, vote_count: 200, popularity: 250, genre_ids: [10767] },
  { id: 2221, media_type: 'tv', _role: 'cast', name: 'The View', character: '', episode_count: 1, vote_count: 150, popularity: 500, genre_ids: [10767] },
  { id: 1726, media_type: 'movie', _role: 'cast', title: 'Iron Man', character: 'Tony Stark', vote_count: 27000, popularity: 18 },
  { id: 1726, media_type: 'movie', _role: 'cast', title: 'Iron Man', character: 'Tony Stark', vote_count: 27000, popularity: 18 },
  { id: 1724, media_type: 'movie', _role: 'cast', title: 'The Incredible Hulk', character: 'Tony Stark (uncredited)', vote_count: 12000, popularity: 9 },
  { id: 1949, media_type: 'movie', _role: 'cast', title: 'Zodiac', character: 'Paul Avery', vote_count: 11000, popularity: 8 },
  { id: 1949, media_type: 'movie', _role: 'crew', title: 'Zodiac', job: 'Director', vote_count: 11000, popularity: 8 },
];

test('person "Known for": signature roles beat talk shows, guest spots and cameos', () => {
  const ranked = rankPersonCredits(raw);
  const names = ranked.map(c => `${c.title || c.name}`);
  assert.equal(names[0], 'Iron Man');
  const idx = (n: string) => names.indexOf(n);
  for (const talk of ['The Tonight Show Starring Jimmy Fallon', 'Late Night with Seth Meyers', 'The View']) {
    assert.ok(idx(talk) > idx('Family Guy'), `${talk} ranks after real roles`);
  }
  assert.ok(idx('Zodiac') < idx('Family Guy'), 'a two-episode voice cameo ranks below a lead film role');
  assert.ok(idx('The Incredible Hulk') > idx('Zodiac'), 'uncredited cameo is pushed down');
});

test('person credits are de-duplicated per title + role', () => {
  const ranked = rankPersonCredits(raw);
  assert.equal(ranked.filter(c => c.id === 1726).length, 1);
  // Same film as actor and director keeps both roles (the UI merges them on one card).
  assert.equal(ranked.filter(c => c.id === 1949).length, 2);
});

test('appearance detection uses the role and the talk/news/reality genres', () => {
  assert.equal(isAppearanceCredit({ media_type: 'tv', character: 'Himself' }), true);
  assert.equal(isAppearanceCredit({ media_type: 'tv', character: '', genre_ids: [10767] }), true);
  assert.equal(isAppearanceCredit({ media_type: 'movie', character: 'Ghost Rider' }), false, '"host" must not match "Ghost"');
  assert.equal(isAppearanceCredit({ media_type: 'tv', character: 'Selfridge' }), false);
  assert.equal(isAppearanceCredit({ media_type: 'tv', _role: 'crew', job: 'Director', genre_ids: [10767] }), false);
});
