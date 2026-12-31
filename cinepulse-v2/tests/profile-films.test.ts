import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../lib/db';
import { getUserFilms, getUserWatchlist } from '../lib/social/subresources';
import { updatePrivacySettings } from '../lib/social/visibility';
import { computeUserStats } from '../lib/social/profile';
import { demoCatalogForTests } from '../lib/catalog';

const titles = demoCatalogForTests().slice(0, 5);

test.before(async () => {
  const now = new Date().toISOString();
  for (const u of ['pf-owner', 'pf-viewer']) {
    await db().run('INSERT INTO users (id, name, email, password_hash, username, display_name, profile_visibility, created_at) VALUES (?,?,?,?,?,?,?,?)', u, u, `${u}@example.test`, 'x', u.replace('-', '_'), u, 'public', now);
  }
  for (const [i, t] of titles.entries()) {
    await db().run('INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?,?,?,?,?,?)', 'pf-owner', t.id, JSON.stringify(t), i < 4 ? 'watched' : 'watchlist', 4, `2026-0${i + 1}-01T00:00:00.000Z`);
  }
});

test('the films list holds exactly the films the profile number counts, newest first, page by page', async () => {
  const first = await getUserFilms('pf_owner', 'pf-viewer', 3);
  assert.deepEqual(first.items!.map((f) => f.titleId), [titles[3].id, titles[2].id, titles[1].id]);
  assert.equal(first.items![0].rating, 4);
  const rest = await getUserFilms('pf_owner', 'pf-viewer', 3, first.nextCursor);
  assert.deepEqual(rest.items!.map((f) => f.titleId), [titles[0].id]);
  assert.equal(rest.nextCursor, null);
  assert.equal(first.items!.length + rest.items!.length, (await computeUserStats('pf-owner')).totalFilmsWatched);
});

test('private ratings hide the stars but not the films; a private diary hides the films', async () => {
  await updatePrivacySettings('pf-owner', { ratingsVisibility: 'private' });
  assert.ok((await getUserFilms('pf_owner', 'pf-viewer')).items!.every((f) => f.rating === null));
  assert.ok((await getUserWatchlist('pf_owner', 'pf-viewer')).items!.every((f) => f.rating === null));
  assert.equal((await getUserFilms('pf_owner', 'pf-owner')).items![0].rating, 4, 'owners still see their own');

  await updatePrivacySettings('pf-owner', { diaryVisibility: 'private' });
  assert.equal((await getUserFilms('pf_owner', 'pf-viewer')).allowed, false);
  assert.equal((await getUserFilms('pf_owner', null)).allowed, false);
  assert.equal((await getUserFilms('pf_owner', 'pf-owner')).items!.length, 4);
});
