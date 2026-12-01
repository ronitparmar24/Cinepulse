import test from 'node:test';
import assert from 'node:assert/strict';
import { groupByReleaseDay, groupByReleaseWeek, monthGrid, sortByReleaseDate } from '../lib/releaseCountdown';

// Regression: the December month view showed every release stacked on Tue 1 Dec ("40")
// with all other days blank. Each title must sit on its own release day.
const titles = [
  { id: 'a', releaseDate: '2026-12-18' },
  { id: 'b', releaseDate: '2026-12-01' },
  { id: 'c', releaseDate: '2026-12-25' },
  { id: 'd', releaseDate: null },
  { id: 'e', releaseDate: '2026-12-18' },
  { id: 'f', releaseDate: '2027-01-15' },
  { id: 'g', releaseDate: '2026-12-31' }, // last day of the month: no time-zone spill into January
  { id: 'h', releaseDate: '2026-12' },     // malformed: treated as undated
];

test('month view buckets each title on its real release day', () => {
  const byDay = groupByReleaseDay(sortByReleaseDate(titles));
  assert.deepEqual([...byDay.keys()], ['2026-12-01', '2026-12-18', '2026-12-25', '2026-12-31', '2027-01-15']);
  assert.deepEqual(byDay.get('2026-12-18')!.map((t) => t.id), ['a', 'e']);
  assert.deepEqual(byDay.get('2026-12-01')!.map((t) => t.id), ['b']);
  assert.equal(byDay.has('2026-12'), false);

  // The December grid shows four populated days, not one day holding everything.
  const december = monthGrid('2026-12').filter((d): d is string => !!d && byDay.has(d));
  assert.deepEqual(december, ['2026-12-01', '2026-12-18', '2026-12-25', '2026-12-31']);
  const decCount = december.reduce((n, d) => n + byDay.get(d)!.length, 0);
  assert.equal(decCount, 5);
});

test('grouping uses the release date string as-is, whatever the local time zone', () => {
  const prev = process.env.TZ;
  try {
    for (const tz of ['Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      process.env.TZ = tz;
      const byDay = groupByReleaseDay([{ releaseDate: '2026-12-31' }, { releaseDate: '2026-12-01' }]);
      assert.deepEqual([...byDay.keys()].sort(), ['2026-12-01', '2026-12-31'], tz);
    }
  } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
});

test('week view groups Monday to Sunday in date order with undated titles last', () => {
  const weeks = groupByReleaseWeek(titles);
  const labels = weeks.map(([w]) => w);
  assert.equal(labels[labels.length - 1], 'TBA');
  assert.deepEqual(weeks[weeks.length - 1][1].map((t) => t.id), ['d', 'h']);
  // 18 Dec (Fri) and 25 Dec (Fri) fall in different weeks; 1 Dec (Tue) in its own.
  const weekOf = (id: string) => weeks.find(([, list]) => list.some((t) => t.id === id))![0];
  assert.notEqual(weekOf('a'), weekOf('c'));
  assert.equal(weekOf('a'), weekOf('e'));
  assert.notEqual(weekOf('b'), weekOf('a'));
  assert.equal(weeks.reduce((n, [, list]) => n + list.length, 0), titles.length);
});
