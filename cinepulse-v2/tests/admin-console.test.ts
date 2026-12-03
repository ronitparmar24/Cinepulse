import test from 'node:test';
import assert from 'node:assert/strict';
import { register, createSession, currentUser } from '../lib/auth';
import { db } from '../lib/db';
import { auditCsv, listAudit, listContent, listMembers, memberDetail, setHidden, setSuspended, signOutEverywhere } from '../lib/adminConsole';
import { putReview, titleReviews } from '../lib/reviews';

let n = 0;
const member = async (name: string) => {
  const i = ++n;
  const { user } = await register({ name: `${name} ${i}`, email: `console${i}.${Date.now()}@member-mail.org`, password: 'console-password-1' });
  await db().run('UPDATE users SET username = ? WHERE id = ?', `console_${i}_${Date.now() % 100000}`, user.id);
  return user;
};
const asRequest = (token: string) => new Request('http://localhost/api/auth/me', { headers: { cookie: `cinepulse_session=${token}` } });

test('admin console: search members and open one', async () => {
  const m = await member('Searchable Sam');
  const found = await listMembers({ q: 'searchable sam' });
  assert.ok(found.members.some((x) => x.id === m.id));
  const detail = await memberDetail(m.id);
  assert.equal(detail?.email, m.email);
  assert.equal(detail?.suspended, null);
  assert.equal(await memberDetail('no-such-member'), null);
});

test('admin console: suspension signs the member out and blocks sign-in until lifted', async () => {
  const admin = await member('Admin Ada');
  const target = await member('Target Tom');
  const token = await createSession(target.id);
  assert.ok(await currentUser(asRequest(token)), 'signed in before');

  await setSuspended(admin, target.id, true, 'spam links');
  assert.equal(await currentUser(asRequest(token)), null, 'existing session stops working');
  await assert.rejects(() => createSession(target.id), /suspended/i, 'cannot sign in again');
  assert.ok((await listMembers({ status: 'suspended' })).members.some((x) => x.id === target.id));
  assert.equal((await memberDetail(target.id))?.suspended?.reason, 'spam links');

  await setSuspended(admin, target.id, false);
  assert.ok(await createSession(target.id), 'can sign in after the suspension is lifted');

  const audit = await listAudit({ category: 'admin', q: target.id });
  assert.ok(audit.items.some((a) => a.action === 'member_suspended' && a.target === `user:${target.id}`));
  assert.ok(audit.items.some((a) => a.action === 'member_unsuspended'));
});

test('admin console: no suspending yourself; sign out everywhere clears sessions', async () => {
  const admin = await member('Admin Ben');
  const other = await member('Other Olu');
  await assert.rejects(() => setSuspended(admin, admin.id, true), /own account/);
  await createSession(other.id);
  await createSession(other.id);
  const res = await signOutEverywhere(admin, other.id);
  assert.ok(res.sessions >= 2);
  assert.equal((await memberDetail(other.id))?.counts.sessions, 0);
});

test('admin console: hide and restore a review; CSV export is spreadsheet-safe', async () => {
  const admin = await member('Admin Cy');
  const author = await member('Author Al');
  const { catalog } = await import('../lib/catalog');
  const title = (await catalog({ media: 'all', collection: 'trending', page: 1 })).items[0];
  await putReview(author, title.id, { body: 'A fine evening at the movies, all told.', spoiler: false });
  const review = (await titleReviews(title.id)).find((r) => r.userId === author.id)!;

  await setHidden(admin, 'review', review.id, true);
  assert.ok((await listContent({ type: 'reviews', state: 'hidden' })).items.some((i) => i.id === review.id));
  await setHidden(admin, 'review', review.id, false);
  assert.ok((await listContent({ type: 'reviews', state: 'visible' })).items.some((i) => i.id === review.id));

  const csv = auditCsv([{ id: '1', category: 'admin', action: 'x', actorId: null, actor: '=HYPERLINK("http://evil")', target: null, detail: {}, at: '2026-01-01T00:00:00Z' }]);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`), 'formula cells are neutralised');
});
