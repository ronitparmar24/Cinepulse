import test from 'node:test';
import assert from 'node:assert/strict';
import { dropIndex, moveItem } from '../lib/reorder';
import { listFromUrl, listUrl } from '../components/listLinks';

const rows = [0, 60, 120, 180].map((top) => ({ top, height: 60 }));

test('a row takes a place only once its middle passes the other row’s middle', () => {
  assert.equal(dropIndex(rows, 0, 0), 0);
  assert.equal(dropIndex(rows, 0, 59), 0);
  assert.equal(dropIndex(rows, 0, 61), 1);
  assert.equal(dropIndex(rows, 0, 900), 3);
  assert.equal(dropIndex(rows, 3, -61), 2);
  assert.equal(dropIndex(rows, 3, -900), 0);
  assert.equal(dropIndex(rows, 9, 10), 9);
});

test('rows of different heights still swap at their middles', () => {
  const mixed = [{ top: 0, height: 60 }, { top: 60, height: 200 }, { top: 260, height: 60 }];
  assert.equal(dropIndex(mixed, 0, 100), 0);
  assert.equal(dropIndex(mixed, 0, 140), 1);
});

test('moving keeps every item, and an impossible move changes nothing', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  const same = ['a'];
  assert.equal(moveItem(same, 0, 4), same);
});

test('list addresses round-trip and junk ids are ignored', () => {
  assert.equal(listFromUrl(listUrl('list-17-ab_c').slice(1)), 'list-17-ab_c');
  assert.equal(listFromUrl('?view=lists&list=../etc'), null);
  assert.equal(listFromUrl('?view=lists'), null);
});
