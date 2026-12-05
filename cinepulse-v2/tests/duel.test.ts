import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRounds, dayKey, getDuel, guess, streakFrom } from '../lib/duel';
import { cacheSet } from '../lib/db';
import { register } from '../lib/auth';
import type { Title } from '../lib/types';

const film = (id: string, gross: number) => ({ title: { id, title: `Film ${id}`, poster: null, releaseDate: '2010-05-01', mediaType: 'movie' } as unknown as Title, gross });

test('duel: the same day always gives the same pairs; near-ties and tiny grosses are skipped', () => {
  const pool = [film('a', 100e6), film('b', 105e6), film('c', 300e6), film('d', 800e6), film('e', 50e6), film('f', 2e9), film('g', 20e6), film('h', 400e6), film('i', 900e6), film('j', 60e6), film('k', 500), film('l', 1.2e9)];
  const one = buildRounds(pool, '2026-12-05');
  const two = buildRounds(pool, '2026-12-05');
  assert.deepEqual(one, two, 'deterministic per day');
  assert.notDeepEqual(buildRounds(pool, '2026-12-06'), one, 'a different day shuffles differently');
  assert.equal(one.length, 5);
  for (const r of one) {
    assert.ok(Math.abs(r.grossA - r.grossB) / Math.max(r.grossA, r.grossB) >= 0.1, 'no coin flips');
    assert.ok(r.grossA >= 1e6 && r.grossB >= 1e6, 'films without a real gross are left out');
  }
  assert.equal(new Set(one.flatMap((r) => [r.a.id, r.b.id])).size, 10, 'no film appears twice');
});

test('duel streaks: consecutive days count, one missed day a week is forgiven, an old streak has ended', () => {
  assert.deepEqual(streakFrom(['2026-12-03', '2026-12-04', '2026-12-05'], '2026-12-05'), { current: 3, best: 3, freezeUsed: false });
  // Missed 12-04: the freeze bridges it.
  assert.equal(streakFrom(['2026-12-02', '2026-12-03', '2026-12-05'], '2026-12-05').current, 3);
  assert.equal(streakFrom(['2026-12-02', '2026-12-03', '2026-12-05'], '2026-12-05').freezeUsed, true);
  // Two misses within a week break it.
  assert.equal(streakFrom(['2026-12-01', '2026-12-03', '2026-12-05'], '2026-12-05').current, 2);
  // Played yesterday but not yet today: still alive.
  assert.equal(streakFrom(['2026-12-03', '2026-12-04'], '2026-12-05').current, 2);
  // Last played three days ago: over (best remembered).
  assert.deepEqual(streakFrom(['2026-11-20', '2026-11-21', '2026-11-22', '2026-12-02'], '2026-12-05'), { current: 0, best: 3, freezeUsed: false });
});

test('duel: grosses stay hidden until a pick, answers are stored once, and finishing counts for the streak', async () => {
  const day = dayKey();
  const rounds = Array.from({ length: 5 }, (_, i) => ({
    a: { id: `movie-a${i}`, title: `A${i}`, poster: null, year: '2001' },
    b: { id: `movie-b${i}`, title: `B${i}`, poster: null, year: '2002' },
    grossA: (i + 2) * 100e6, grossB: (i % 2 ? 50e6 : 900e6),
  }));
  await cacheSet(`duel:rounds:v1:${day}`, rounds, 3_600_000);
  const { user } = await register({ name: 'Duel Player', email: `duel.${Date.now()}@example.com`, password: 'duel-password-1' });

  const fresh = await getDuel(user.id);
  assert.equal(fresh.rounds.length, 5);
  assert.ok(!JSON.stringify(fresh.rounds).includes('gross'), 'no grosses before picking');
  assert.ok(fresh.results.every((r) => r === null));

  const first = await guess(user.id, 0, 'b'); // round 0: A 200M vs B 900M → b wins
  assert.equal(first.correct, true);
  assert.equal(first.winner, 'b');
  const again = await guess(user.id, 0, 'a');
  assert.equal(again.pick, 'b', 'a stored answer cannot be changed');

  for (let i = 1; i < 5; i++) await guess(user.id, i, 'a');
  const done = await getDuel(user.id);
  assert.equal(done.done, true);
  assert.equal(done.score, done.results.filter((r) => r?.correct).length);
  assert.equal(done.streak?.current, 1);

  await assert.rejects(() => guess(user.id, 7, 'a'), /round/);
  await assert.rejects(() => guess(user.id, 1, 'x' as 'a'), /pick/);
  const guestReveal = await guess(null, 2, 'a');
  assert.equal(typeof guestReveal.grossA, 'number', 'guests can play (nothing stored)');
});
