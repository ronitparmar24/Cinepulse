import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { followUser, unfollowUser } from '../lib/social/follows';
import { getFollowCounts } from '../lib/social/profile';
import { putReview, titleReviews } from '../lib/reviews';
import { toggleLike } from '../lib/social/interactions';
import { getNotifications } from '../lib/social/notifications';

let n = 0;
const member = async (name: string) => {
  const i = ++n;
  const stamp = Date.now() % 1_000_000;
  const { user } = await register({ name: `${name} ${i}`, email: `live${i}.${Date.now()}@member-mail.org`, password: 'live-follow-password-1' });
  const username = `live_${i}_${stamp}`;
  await db().run('UPDATE users SET username = ? WHERE id = ?', username, user.id);
  return { ...user, username };
};

test('follow counts are live: each real follow and unfollow moves the number by one', async () => {
  const star = await member('Star');
  const a = await member('Fan');
  const b = await member('Fan');
  assert.deepEqual(await getFollowCounts(star.username, null), { followerCount: 0, followingCount: 0 });

  await followUser(a.id, star.username);
  assert.equal((await getFollowCounts(star.username, null))!.followerCount, 1);
  await followUser(b.id, star.username);
  assert.equal((await getFollowCounts(star.username, a.id))!.followerCount, 2);
  assert.equal((await getFollowCounts(a.username, null))!.followingCount, 1);

  await unfollowUser(a.id, star.username);
  assert.equal((await getFollowCounts(star.username, null))!.followerCount, 1);
});

test('follow counts: unknown member and a blocked viewer get nothing', async () => {
  const owner = await member('Owner');
  const blocked = await member('Blocked');
  assert.equal(await getFollowCounts('no_such_member_here', null), null);
  await db().run('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', owner.id, blocked.id, new Date().toISOString());
  assert.equal(await getFollowCounts(owner.username, blocked.id), null);
  assert.ok(await getFollowCounts(owner.username, null));
});

test('notifications: a review like carries the reviewed title so the row can open it', async () => {
  const author = await member('Author');
  const fan = await member('Liker');
  const { catalog } = await import('../lib/catalog');
  const title = (await catalog({ media: 'all', collection: 'trending', page: 1 })).items[0];
  await putReview(author, title.id, { body: 'A proper night out at the movies.', spoiler: false });
  const review = (await titleReviews(title.id)).find((r) => r.userId === author.id)!;
  await toggleLike(fan.id, 'review', review.id, true);

  const like = (await getNotifications(author.id)).items.find((i) => i.type === 'liked_review');
  assert.ok(like, 'the author is told about the like');
  assert.equal(like!.targetTitleId, title.id);
  assert.equal(like!.actor?.username, fan.username, 'and who did it, for the profile link');

  await followUser(fan.id, author.username);
  const follow = (await getNotifications(author.id)).items.find((i) => i.type === 'followed_you');
  assert.ok(follow);
  assert.equal(follow!.targetTitleId, undefined, 'a follow points at the person, not a title');
});
