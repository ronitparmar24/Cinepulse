import test from 'node:test';
import assert from 'node:assert/strict';
import { characterNamesOf, cleanReview, crewRating, ensureCrewReviews } from '../lib/ai/crewReviews';
import { pickCrew } from '../lib/ai/crew';
import type { Title } from '../lib/types';

const title = {
  id: 'movie-424242', source: 'tmdb', mediaType: 'movie', title: 'Night Harbour', releaseDate: '2025-03-14', status: 'released',
  genres: ['Crime', 'Thriller'], director: 'Asha Rao', voteAverage: 7.6, voteCount: 1800, runtime: 128,
  overview: 'A dock inspector uncovers a smuggling ring in a port city during a monsoon week.',
  cast: [{ name: 'Rhea Kapoor', character: 'Inspector Meera Shah', profile: null }, { name: 'Dev Patel', character: 'Himself', profile: null }],
} as unknown as Title;

test('crew ratings: per-critic, half-star, stable, and not all the same', () => {
  const crew = pickCrew(title);
  assert.equal(crew.length, 3, 'three critics are matched to the title');
  const ratings = crew.map((m) => crewRating(title, m.persona, m.affinity, m.lens));
  for (const r of ratings) {
    assert.ok(r >= 0.5 && r <= 5 && Math.round(r * 2) === r * 2, `half-star rating, got ${r}`);
  }
  assert.deepEqual(crew.map((m) => crewRating(title, m.persona, m.affinity, m.lens)), ratings, 'stable for the same title');
  // Across many titles the crew disagrees: the three scores are not identical every time.
  let disagreements = 0;
  for (let i = 0; i < 20; i++) {
    const t = { ...title, id: `movie-${500000 + i}` } as Title;
    const rs = pickCrew(t).map((m) => crewRating(t, m.persona, m.affinity, m.lens));
    if (new Set(rs).size > 1) disagreements++;
  }
  assert.ok(disagreements >= 12, `crew should usually disagree, did on ${disagreements}/20`);
});

test('crew reviews: invented numbers, character names and bot tells are rejected', () => {
  const facts = 'Title: Night Harbour (2025)\nRuntime: 128 minutes';
  const names = characterNamesOf(title);
  assert.ok(names.includes('Meera') && names.includes('Inspector Meera Shah'));
  assert.ok(!names.includes('Himself'), '"Himself" is not a name to block');
  const good = 'The monsoon setting does a lot of heavy lifting here, and the port feels lived in. I wanted the middle hour tighter, but the final stretch earns its tension.';
  assert.equal(cleanReview(good, facts, names), good);
  assert.equal(cleanReview(good.replace('the port', 'Meera'), facts, names), null, 'character name');
  assert.equal(cleanReview(good + ' It made $40M in week one.', facts, names), null, 'invented money');
  assert.equal(cleanReview(good.replace('here,', 'here (4/5),'), facts, names), null, 'score in the text');
  assert.equal(cleanReview('As an AI language model, I found the port setting gripping and the pacing assured throughout the film overall.', facts, names), null);
  assert.equal(cleanReview('Too short.', facts, names), null);
  assert.ok(cleanReview(good.replace('the port feels lived in', 'himself feels lived in'), facts, names), 'common words are not blocked');
});

test('crew reviews: nothing is written without an AI provider (no template filler)', async () => {
  const saved = { g: process.env.GEMINI_API_KEY, q: process.env.GROQ_API_KEY, c: process.env.CLOUDFLARE_API_TOKEN };
  delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY; delete process.env.CLOUDFLARE_API_TOKEN;
  try {
    const r = await ensureCrewReviews(title);
    assert.equal(r.created, 0);
    assert.ok(r.status === 'unavailable', `got ${r.status}`);
    assert.equal((await ensureCrewReviews({ ...title, source: 'demo' } as Title)).status, 'skipped');
  } finally {
    if (saved.g) process.env.GEMINI_API_KEY = saved.g;
    if (saved.q) process.env.GROQ_API_KEY = saved.q;
    if (saved.c) process.env.CLOUDFLARE_API_TOKEN = saved.c;
  }
});
