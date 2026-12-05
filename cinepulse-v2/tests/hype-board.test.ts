import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreHype } from '../lib/hypeBoard';

const t = (id: string, popularity: number) => ({ id, title: id, mediaType: 'movie' as const, poster: null, backdrop: null, releaseDate: '2027-01-01', genres: ['Drama'], popularity });

test('hype: momentum compares today with the reading closest to a week ago', () => {
  const history = new Map([
    ['a', [{ day: '2026-11-25', popularity: 50 }, { day: '2026-11-28', popularity: 80 }, { day: '2026-12-02', popularity: 90 }]],
  ]);
  const [a] = scoreHype([t('a', 100)], history, '2026-12-05');
  // 7 days before 12-05 is 11-28 → (100 - 80) / 80 = +25%
  assert.equal(a.momentum, 25);
  assert.equal(a.momentumDays, 7);
  assert.equal(a.spark.length, 4, 'three readings plus today');
  assert.equal(a.spark[a.spark.length - 1], 100, 'today is the highest point');
});

test('hype: one reading means no momentum yet (never invented), and heat ranks the board', () => {
  const scored = scoreHype([t('cold', 5), t('warm', 50), t('hot', 500)], new Map(), '2026-12-05');
  assert.ok(scored.every((x) => x.momentum === null));
  const heat = Object.fromEntries(scored.map((x) => [x.id, x.heat]));
  assert.deepEqual(heat, { cold: 0, warm: 50, hot: 100 });
});

test('hype: a falling title gets negative momentum; today’s recorded reading is replaced by the live value', () => {
  const history = new Map([['b', [{ day: '2026-11-29', popularity: 200 }, { day: '2026-12-05', popularity: 999 }]]]);
  const [b] = scoreHype([t('b', 150)], history, '2026-12-05');
  assert.equal(b.momentum, -25);
  assert.equal(b.momentumDays, 6);
});
