import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCrewPanel, carryOverWords, crewPrompt, pickCrew, normaliseGenres, type CrewInputs } from '../lib/ai/crew';
import type { Prediction, Title } from '../lib/types';

const NOW = Date.parse('2026-12-01T12:00:00Z');

function film(over: Partial<Title> = {}): Title {
  return {
    id: 'movie-1', source: 'tmdb', mediaType: 'movie', title: 'Test Film', overview: 'A crew goes to the edge of space.', tagline: '',
    poster: null, backdrop: null, releaseDate: '2026-12-18', genres: ['Science Fiction', 'Adventure'], runtime: 152, seasons: null,
    status: 'upcoming', voteAverage: null, voteCount: 0, popularity: 120, cast: [{ name: 'Lead Actor', character: 'Pilot', profile: null }],
    trailerKey: null, director: 'Some Director', budget: null, revenue: null, ...over,
  };
}

function prediction(hit: number, over: Partial<Prediction> = {}): Prediction {
  return {
    revenueEstimate: null, revenueRange: null, hitProbability: hit, flopProbability: 100 - hit, confidence: 'medium' as Prediction['confidence'],
    factors: [], kind: 'box-office', modelVersion: 'cinepulse-heuristic-v2', disclaimer: '', computedAt: new Date(NOW).toISOString(),
    drivers: [{ label: 'Trailer pulling big views (12M)', impact: 'positive' }, { label: 'Crowded release week', impact: 'negative' }],
    range: { currency: 'USD', low: 180e6, mid: 320e6, high: 520e6, fxRate: 1, scope: 'worldwide' },
    sources: ['tmdb', 'youtube', 'trakt'], ...over,
  };
}

const comps = [
  { id: 'movie-10', title: 'Older Space Film', year: '2014', poster: null },
  { id: 'movie-11', title: 'Another Voyage', year: '2016', poster: null },
  { id: 'movie-12', title: 'Third One', year: '2021', poster: null },
];

const inputs = (over: Partial<CrewInputs> = {}): CrewInputs => ({ title: film(), prediction: prediction(72), comparables: comps, nowMs: NOW, ...over });

test('the crew is a tracker, a specialist for the genre and a contrarian', () => {
  const crew = pickCrew(film());
  assert.equal(crew.length, 3);
  assert.equal(crew[0]!.persona.identity.handle, 'priya_boxoffice');
  assert.ok(crew[1]!.affinity > 0, 'specialist likes the genre');
  assert.ok(crew[2]!.persona.forecasting.contrarian || crew[2]!.persona.identity.handle === 'dev_skeptic');
  const horror = pickCrew(film({ id: 'movie-2', genres: ['Horror'] }));
  assert.match(horror[1]!.persona.identity.handle, /horror|midnight|sound/);
});

test('series genres are folded into film genres', () => {
  assert.deepEqual(normaliseGenres(['Sci-Fi & Fantasy', 'Drama']), ['Science Fiction', 'Fantasy', 'Drama']);
});

test('panels answer all three questions from real facts', () => {
  const panel = buildCrewPanel(inputs());
  assert.deepEqual(panel.questions.map((q) => q.key), ['hit_or_flop', 'theatre_worth', 'best_comparison']);
  for (const q of panel.questions) {
    assert.equal(q.takes.length, 3);
    for (const t of q.takes) {
      assert.ok(t.take.length >= 20, t.take);
      assert.ok(t.confidence >= 50 && t.confidence <= 95);
    }
  }
  const compare = panel.questions[2]!;
  assert.deepEqual(compare.takes.map((t) => t.compare?.title), comps.map((c) => c.title), 'compares to real recommendations');
  assert.ok(compare.takes.every((t) => t.take.includes(t.compare!.title)));
  const words = panel.questions.flatMap((q) => q.takes.map((t) => t.take));
  assert.equal(new Set(words).size, words.length, 'no take is repeated');
  assert.match(panel.basis, /CinePulse Forecast/);
});

test('verdicts follow the forecast instead of always saying hit', () => {
  const strong = buildCrewPanel(inputs({ prediction: prediction(90) })).questions[0]!;
  const weak = buildCrewPanel(inputs({ prediction: prediction(12, { drivers: [{ label: 'Little press so far', impact: 'negative' }] }) })).questions[0]!;
  assert.equal(strong.takes[0]!.choice, 'hit', 'tracker follows a strong call');
  assert.equal(weak.takes[0]!.choice, 'flop', 'tracker follows a weak call');
  assert.ok(strong.verdict!.lean > weak.verdict!.lean);
  assert.equal(weak.verdict!.tone, 'flop');
});

test('a released film is judged on its reception', () => {
  const panel = buildCrewPanel(inputs({ title: film({ releaseDate: '2026-06-01', voteAverage: 8.4, voteCount: 4200, budget: 100e6, revenue: 600e6 }) }));
  assert.equal(panel.released, true);
  assert.match(panel.basis, /reception/);
  assert.equal(panel.questions[0]!.verdict!.text, 'Landed');
});

test('series get a binge question and miss/hit wording', () => {
  const panel = buildCrewPanel(inputs({
    title: film({ id: 'tv-5', mediaType: 'tv', genres: ['Drama', 'Crime'], seasons: 3, releaseDate: '2024-01-01', voteAverage: 8.6, voteCount: 900 }),
    prediction: prediction(60, { kind: 'buzz', buzz: { level: 'rising', score: 70, drivers: [{ label: 'Returning for season 3', impact: 'positive' }] } }),
  }));
  assert.equal(panel.questions[1]!.label, 'Worth the binge?');
  assert.ok(panel.questions[1]!.takes.every((t) => ['Binge it', 'Sample it'].includes(t.verdictLabel!)));
});

test('a refresh keeps LLM words for takes whose verdict did not change', () => {
  const a = buildCrewPanel(inputs());
  const ai = { ...a, writtenBy: 'ai' as const, questions: a.questions.map((q) => ({ ...q, takes: q.takes.map((t) => ({ ...t, take: `AI words for ${t.handle} on ${q.key}.` })) })) };
  const merged = carryOverWords(ai, buildCrewPanel(inputs()));
  assert.equal(merged.writtenBy, 'ai');
  assert.ok(merged.questions[0]!.takes[0]!.take.startsWith('AI words'));
  const flipped = buildCrewPanel(inputs({ prediction: prediction(5) }));
  const partial = carryOverWords(ai, flipped);
  assert.ok(partial.questions[0]!.takes.some((t) => !t.take.startsWith('AI words')), 'changed verdicts get new words');
});

test('the LLM prompt carries the fixed verdicts and facts, and forbids pretending to have seen it', () => {
  const i = inputs();
  const prompt = crewPrompt(buildCrewPanel(i), i);
  assert.match(prompt, /NOT released yet/);
  assert.match(prompt, /Older Space Film/);
  assert.match(prompt, /Trailer|trailer/);
  assert.match(prompt, /"hit_or_flop"/);
});

test('LLM takes with percentages, character names or invented money are rejected', async () => {
  const { cleanTake, characterNames } = await import('../lib/ai/crew');
  const characters = characterNames({ cast: [{ name: 'Amy Poehler', character: 'Joy (voice)', profile: null }] });
  assert.deepEqual(characters, ['Joy']);
  const ctx = { facts: 'Box office: $1.7B on a $200M budget', characters };
  assert.equal(cleanTake('I am 90% confident this lands with families and keeps selling for weeks.', ctx), null);
  assert.equal(cleanTake('Joy carries the whole film and audiences clearly loved every minute of it.', ctx), null);
  assert.equal(cleanTake('Following an $858M original, this sequel had an easy path to a big result.', ctx), null);
  assert.ok(cleanTake('It made $1.7B on a $200M budget, which tells you families showed up in force.', ctx));
});
