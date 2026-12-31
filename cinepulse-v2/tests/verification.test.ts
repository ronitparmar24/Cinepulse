import test from 'node:test';
import assert from 'node:assert/strict';

process.env.CATALOG_MODE = 'demo';
process.env.ADMIN_EMAILS = 'boss@example.com';

const { db } = await import('../lib/db');
const v = await import('../lib/verification');
const { updateUserProfile, getPublicProfile } = await import('../lib/social/profile');
const { getNotifications, getGroupedNotifications } = await import('../lib/social/notifications');
const { exportAccount } = await import('../lib/auth');

const admin = { id: 'boss', email: 'boss@example.com' };
const ask = { category: 'critic', statement: 'I review films for a weekly newspaper.', link: 'example.com/me' };
let n = 0;
async function member(extra: Record<string, unknown> = {}) {
  const id = `vf-${++n}-${Date.now()}`;
  const username = `vf${n}${Date.now() % 100000}`;
  await db().run(
    "INSERT INTO users (id, name, email, password_hash, created_at, username, display_name, profile_visibility, is_ai, is_demo, is_seed) VALUES (?, ?, ?, 'x', ?, ?, ?, 'public', ?, ?, ?)",
    id, `Person ${n}`, `${id}@example.com`, new Date().toISOString(), username, `Person ${n}`, Number(extra.ai || 0), Number(extra.demo || 0), Number(extra.seed || 0),
  );
  return { id, username };
}
const pending = async (id: string) => (await v.listVerification('pending')).items.find((i) => i.member.id === id);
const listed = async (id: string) => (await v.verifiedMembers()).some((m) => m.id === id);

test('blue tick: ask, one open request at a time, approve, told, shown everywhere', async () => {
  const m = await member();
  await assert.rejects(() => v.requestVerification(m.id, { ...ask, category: 'king' }), /describes you/);
  await assert.rejects(() => v.requestVerification(m.id, { ...ask, statement: 'short' }), /20 characters/);
  for (const link of ['http://example.com', 'javascript:alert(1)', 'https://user:pw@example.com', 'https://localhost']) {
    await assert.rejects(() => v.requestVerification(m.id, { ...ask, link }), /link/i, link);
  }
  const state = await v.requestVerification(m.id, ask);
  assert.equal(state.request?.status, 'pending');
  assert.equal(state.request?.link, 'https://example.com/me');
  await assert.rejects(() => v.requestVerification(m.id, ask), /already with the team/);

  const item = await pending(m.id);
  assert.ok(item?.request);
  assert.equal(await listed(m.id), false);
  await assert.rejects(() => v.decideVerification(admin, item.request!.id, {}), /approve or decline/);
  await v.decideVerification(admin, item.request!.id, { approve: true });
  assert.equal(await listed(m.id), true);
  assert.equal((await getPublicProfile(m.username, null)).profile?.isVerified, true);
  assert.equal((await getNotifications(m.id)).items[0].type, 'verified');
  assert.match((await getGroupedNotifications(m.id))[0].label, /verified/i);
  await assert.rejects(() => v.decideVerification(admin, item.request!.id, { approve: false }), /already been settled/);
  await assert.rejects(() => v.requestVerification(m.id, ask), /already verified/);
  const audit = await db().get<{ actor_email: string }>("SELECT actor_email FROM audit_log WHERE action = 'member_verified' AND target = ?", `user:${m.id}`);
  assert.equal(audit?.actor_email, admin.email);
  const exported = await exportAccount({ id: m.id } as never);
  assert.equal(exported.verificationRequests.length, 1, 'your own request is part of your data');
});

test('blue tick: declined members wait, and see the reason', async () => {
  const m = await member();
  await v.requestVerification(m.id, { ...ask, link: '' });
  const item = await pending(m.id);
  await v.decideVerification(admin, item!.request!.id, { approve: false, note: 'Add a link to your column.' });
  const state = await v.verificationState(m.id);
  assert.equal(state.verified, false);
  assert.equal(state.request?.note, 'Add a link to your column.');
  assert.ok(state.canApplyAt && Date.parse(state.canApplyAt) > Date.now() + 29 * 86_400_000);
  await assert.rejects(() => v.requestVerification(m.id, ask), /ask again from/);
  const told = (await getNotifications(m.id)).items[0];
  assert.equal(told.type, 'verification_declined');
  assert.equal(told.targetTitle, 'Add a link to your column.');
  await db().run('UPDATE verification_requests SET decided_at = ? WHERE user_id = ?', new Date(Date.now() - 31 * 86_400_000).toISOString(), m.id);
  assert.equal((await v.requestVerification(m.id, ask)).request?.status, 'pending');
  assert.equal((await v.withdrawVerification(m.id)).request?.status, 'withdrawn');
  assert.equal(await pending(m.id), undefined);
});

test('blue tick: never for AI personas, demo or sample members, and hidden while suspended', async () => {
  for (const kind of [{ ai: 1 }, { demo: 1 }, { seed: 1 }]) {
    const m = await member(kind);
    await assert.rejects(() => v.setVerified(admin, m.id, true), /real person/);
    await assert.rejects(() => v.requestVerification(m.id, ask), /can’t be verified/);
    await db().run('UPDATE users SET is_verified = 1 WHERE id = ?', m.id); // even if the flag was set by hand
    assert.equal(await listed(m.id), false);
    assert.equal((await getPublicProfile(m.username, null)).profile?.isVerified, false);
  }
  const m = await member();
  await v.setVerified(admin, m.id, true);
  await db().run('UPDATE users SET suspended_at = ? WHERE id = ?', new Date().toISOString(), m.id);
  assert.equal(await listed(m.id), false);
});

test('blue tick: changing the name takes it away and files a re-check; other edits keep it', async () => {
  const m = await member();
  await v.setVerified(admin, m.id, true);
  const keep = await updateUserProfile(m.id, { bio: 'New bio', displayName: `PERSON ${n}` });
  assert.equal(keep.verificationReset, false, 'bio and letter case are not a new name');
  assert.equal(await listed(m.id), true);
  const res = await updateUserProfile(m.id, { displayName: 'Somebody Famous' });
  assert.equal(res.verificationReset, true);
  assert.equal(await listed(m.id), false);
  const item = await pending(m.id);
  assert.equal(item?.request?.recheck, true);
  assert.match(item!.request!.statement, /Somebody Famous/);
  await v.decideVerification(admin, item!.request!.id, { approve: true });
  assert.equal(await listed(m.id), true);
  assert.equal((await updateUserProfile(m.id, { username: `new${m.username}`.slice(0, 20) })).verificationReset, true, 'a new handle counts too');
  assert.equal((await updateUserProfile(m.id, { displayName: 'Third Name' })).verificationReset, false, 'nothing left to lose');
});
