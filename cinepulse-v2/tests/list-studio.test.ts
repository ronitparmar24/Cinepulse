import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { checkListInput, createList, deleteList, getMyLists, getUserLists, setListFilm, updateList } from '../lib/social/lists';
import { getListById } from '../lib/social/bookmarks';
import { addComment, getComments, toggleLike } from '../lib/social/interactions';
import { getTrendingLists } from '../lib/social/explore';
import { getNotifications } from '../lib/social/notifications';

let n = 0;
const member = async () => (await register({ name: `List Member ${++n}`, email: `lists.${Date.now()}.${n}@example.com`, password: 'list-password-1' })).user;
const FILMS = ['demo-station', 'demo-lantern'];
/** Demo catalogue ids that really exist, whatever they are called. */
async function demoIds(count: number): Promise<string[]> {
  const { catalog } = await import('../lib/catalog');
  const items = (await catalog({ media: 'all', collection: 'trending', page: 1 })).items;
  assert.ok(items.length >= count, `the demo catalogue has at least ${count} titles (${FILMS.length})`);
  return items.slice(0, count).map((t) => t.id);
}

test('list input: names, visibility, notes and film ids are checked; repeats are dropped', async () => {
  const [a, b] = await demoIds(2);
  assert.equal(checkListInput({ name: '   ' }, true).ok, false);
  assert.equal(checkListInput({ name: 'x'.repeat(101) }, true).ok, false);
  assert.equal(checkListInput({ name: 'Ok', visibility: 'everyone' as any }, true).ok, false);
  assert.equal(checkListInput({ name: 'Ok', titleIds: ['../../etc'] }, true).ok, false);
  assert.equal(checkListInput({ name: 'Ok', items: [{ titleId: a, note: 'n'.repeat(281) }] }, true).ok, false);
  const good = checkListInput({ name: '  Two   words ', items: [{ titleId: a, note: ' why ' }, { titleId: b }, { titleId: a }] }, true);
  assert.ok(good.ok);
  assert.equal(good.ok && good.name, 'Two words');
  assert.deepEqual(good.ok && good.items, [{ titleId: a, note: 'why' }, { titleId: b }]);
});

test('list studio: create, reorder, note, add and remove; films keep their real titles', async () => {
  const me = await member();
  const [a, b, c] = await demoIds(3);
  const made = await createList(me.id, { name: 'Ranked', isRanked: true, items: [{ titleId: a, note: 'the best' }, { titleId: b }] });
  assert.ok(made.success);
  const id = made.list!.id;

  await updateList(me.id, id, { items: [{ titleId: b }, { titleId: a, note: 'still great' }] });
  let list = (await getListById(id, me.id)).list;
  assert.deepEqual(list.films.map((f: any) => [f.rank, f.titleId, f.note ?? null]), [[1, b, null], [2, a, 'still great']]);
  assert.ok(list.films.every((f: any) => f.title && f.title !== f.titleId), 'real titles, not ids');

  // Adding is safe to repeat, and two adds at once both land. Notes survive both.
  await Promise.all([setListFilm(me.id, id, c, true), setListFilm(me.id, id, c, true)]);
  list = (await getListById(id, me.id)).list;
  assert.deepEqual(list.films.map((f: any) => f.titleId), [b, a, c]);
  assert.equal(list.films[1].note, 'still great');
  assert.equal((await setListFilm(me.id, id, b, false)).itemCount, 2);

  const mine = await getMyLists(me.id, a);
  assert.equal(mine[0].contains, true);
  assert.equal((await getMyLists(me.id, b))[0].contains, false);

  // Clearing the description works; other people cannot touch the list.
  await updateList(me.id, id, { description: 'words' });
  await updateList(me.id, id, { description: '' });
  assert.equal((await getListById(id, me.id)).list.description, '');
  const other = await member();
  assert.equal((await updateList(other.id, id, { name: 'Mine now' })).success, false);
  assert.equal((await setListFilm(other.id, id, b, true)).success, false);
  assert.equal((await deleteList(other.id, id)).success, false);
  assert.ok((await deleteList(me.id, id)).success);
});

test('list privacy: private and followers-only lists stay hidden everywhere, comments and likes included', async () => {
  const owner = await member(), stranger = await member(), follower = await member();
  await db().run(`INSERT INTO follows (follower_id, followee_id, status, created_at) VALUES (?, ?, 'accepted', ?)`, follower.id, owner.id, new Date().toISOString());
  const [a] = await demoIds(1);
  const secret = (await createList(owner.id, { name: 'Secret', visibility: 'private', titleIds: [a] })).list!.id;
  const circle = (await createList(owner.id, { name: 'Circle', visibility: 'followers_only', titleIds: [a] })).list!.id;
  const open = (await createList(owner.id, { name: 'Open', titleIds: [a] })).list!.id;

  for (const viewer of [null, stranger.id]) {
    assert.equal((await getListById(secret, viewer)).allowed, false);
    assert.equal((await getListById(circle, viewer)).allowed, false, 'followers-only is closed to everyone else');
    assert.equal((await getListById(open, viewer)).allowed, true);
  }
  assert.equal((await getListById(circle, follower.id)).allowed, true);
  assert.equal((await getListById(secret, follower.id)).allowed, false);

  assert.ok((await toggleLike(stranger.id, 'list', circle, true)).error);
  assert.equal((await addComment(stranger.id, 'list', circle, 'hi')).success, false);
  assert.equal((await addComment(follower.id, 'list', circle, 'lovely')).success, true);
  assert.equal((await getComments('list', circle, stranger.id)).length, 0);
  assert.equal((await getComments('list', circle, follower.id)).length, 1);

  const owned = (await db().get('SELECT username FROM users WHERE id = ?', owner.id)) as { username: string };
  const seen = async (v: string | null) => (await getUserLists(owned.username, v)).map((l) => l.name).sort();
  assert.deepEqual(await seen(stranger.id), ['Open']);
  assert.deepEqual(await seen(follower.id), ['Circle', 'Open']);
  assert.deepEqual(await seen(owner.id), ['Circle', 'Open', 'Secret']);
  assert.ok(!(await getTrendingLists(50)).some((l) => l.listId === secret || l.listId === circle));

  // Their names never reach the activity feed, and going private takes a public one out again.
  const events = async () => ((await db().all(`SELECT target_id FROM activity_events WHERE user_id = ? AND type = 'created_list'`, owner.id)) as any[]).map((e) => e.target_id);
  assert.deepEqual(await events(), [open]);
  await updateList(owner.id, open, { visibility: 'private' });
  assert.deepEqual(await events(), []);
});

test('a liked list names itself in the notification', async () => {
  const owner = await member(), fan = await member();
  const id = (await createList(owner.id, { name: 'Rainy days' })).list!.id;
  await toggleLike(fan.id, 'list', id, true);
  const item = (await getNotifications(owner.id)).items.find((x) => x.type === 'liked_list');
  assert.equal(item?.targetTitle, 'Rainy days');
});
