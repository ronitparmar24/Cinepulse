import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveNavigation, resolveNavigationUrl, type PathRoute } from '../components/hooks/useNavigation';

const receipts: PathRoute = { path: '/receipts', view: 'receipts' };
const at = (href: string) => new URL(href, 'http://127.0.0.1:3000') as unknown as Location;
const base = { titleId: null, tab: 'overview' as const };

test('a path route keeps its own view when the URL has no ?view=', () => {
  assert.equal(resolveNavigation(at('/receipts'), receipts).view, 'receipts');
  assert.equal(resolveNavigation(at('/receipts?title=movie-1'), receipts).titleId, 'movie-1');
  // An explicit ?view= still wins, and other paths are unaffected.
  assert.equal(resolveNavigation(at('/receipts?view=leaderboard'), receipts).view, 'leaderboard');
  assert.equal(resolveNavigation(at('/'), receipts).view, 'discover');
  assert.equal(resolveNavigation(at('/receipts'), null).view, 'discover');
});

test('URLs on a path route stay on the path for its view and go to the root for others', () => {
  assert.equal(resolveNavigationUrl(at('/receipts'), { ...base, view: 'receipts' }, receipts), '/receipts');
  assert.equal(resolveNavigationUrl(at('/receipts'), { view: 'receipts', titleId: 'movie-1', tab: 'reviews' }, receipts), '/receipts?title=movie-1&tab=reviews');
  assert.equal(resolveNavigationUrl(at('/receipts'), { ...base, view: 'discover' }, receipts), '/');
  assert.equal(resolveNavigationUrl(at('/receipts'), { ...base, view: 'leaderboard' }, receipts), '/?view=leaderboard');
  // Once back on the root, the usual ?view= URLs apply.
  assert.equal(resolveNavigationUrl(at('/?view=explore'), { ...base, view: 'receipts' }, receipts), '/?view=receipts');
  assert.equal(resolveNavigationUrl(at('/'), { ...base, view: 'explore' }, null), '/?view=explore');
});
