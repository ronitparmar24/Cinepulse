import test from 'node:test';
import assert from 'node:assert/strict';
import { register, createSession } from '../lib/auth';
import { db } from '../lib/db';
import {
  deleteMember, exportMember, getInsights, getSiteNotice, getSystemHealth, listRecords, memberDeep, recordKinds,
  revokeSession, setSiteNotice, updateMemberProfile,
} from '../lib/adminExtras';
import { setVerified } from '../lib/verification';
import { recordPresence } from '../lib/adminInsights';

let n = 0;
const member = async (name: string) => {
  const i = ++n;
  const { user } = await register({ name: `${name} ${i}`, email: `extras${i}.${Date.now()}@member-mail.org`, password: 'extras-password-1' });
  const username = `extras_${i}_${Date.now() % 100000}`;
  await db().run('UPDATE users SET username = ? WHERE id = ?', username, user.id);
  return { ...user, username };
};

test('admin extras: member depth, profile edit with a taken username refused, verify, revoke one session', async () => {
  const admin = await member('Admin');
  const m = await member('Member');
  const other = await member('Other');
  const t1 = await createSession(m.id);
  await createSession(m.id);
  let deep = await memberDeep(m.id);
  const before = deep.sessions.length;
  assert.ok(before >= 2, 'register + two sign-ins');
  assert.ok(deep.sessions.every((s) => /^[a-f0-9]{16}$/.test(s.id)), 'only a short hash prefix is exposed');
  assert.ok(!JSON.stringify(deep).includes(t1), 'never the token itself');

  await assert.rejects(() => updateMemberProfile(admin, m.id, { username: other.username }), /taken/);
  await assert.rejects(() => updateMemberProfile(admin, m.id, { username: 'NO SPACES!' }), /Username/);
  const res = await updateMemberProfile(admin, m.id, { displayName: 'Renamed Member', bio: 'Edited by the team.' });
  assert.equal(res.changed, 2);
  assert.equal((await db().get<{ display_name: string }>('SELECT display_name FROM users WHERE id = ?', m.id))?.display_name, 'Renamed Member');

  await setVerified(admin, m.id, true);
  deep = await memberDeep(m.id);
  assert.equal(deep.verified, true);
  await revokeSession(admin, m.id, deep.sessions[0].id);
  assert.equal((await memberDeep(m.id)).sessions.length, before - 1, 'exactly one session revoked');
});

test('admin extras: export, then delete only with the typed username', async () => {
  const admin = await member('Admin');
  const m = await member('Leaving');
  const exp = await exportMember(admin, m.id);
  assert.equal(exp.member.email, m.email);
  assert.ok(exp.data);
  await assert.rejects(() => deleteMember(admin, m.id, 'wrong'), /confirm/);
  await assert.rejects(() => deleteMember(admin, admin.id, admin.username), /admin/i, 'no deleting yourself');
  await deleteMember(admin, m.id, m.username);
  assert.equal(await db().get('SELECT 1 FROM users WHERE id = ?', m.id), undefined);
});

test('admin extras: insights, every record type and system health run on this database', async () => {
  await recordPresence({ visitorId: `ins${Date.now()}abcdef`, path: '/', view: 'discover', device: 'phone', platform: 'Android' }, null);
  const ins = await getInsights(30);
  assert.ok(ins.active.dau >= 1);
  assert.ok(ins.devices.some((d) => d.key === 'phone'));
  for (const k of recordKinds()) {
    const r = await listRecords(k.key, null, 0);
    assert.equal(r.columns.length, r.rows[0]?.cells.length ?? r.columns.length, `${k.key} rows match columns`);
    await listRecords(k.key, 'zz-no-match', 0);
  }
  await assert.rejects(() => listRecords('users; DROP TABLE users', null, 0), /Unknown/);

  process.env.OMDB_API_KEY = 'secret-value-should-never-appear';
  const sys = await getSystemHealth();
  assert.ok(sys.database.latencyMs >= 0);
  assert.equal(sys.integrations.find((i) => i.key === 'omdb')?.status, 'on');
  assert.ok(!JSON.stringify(sys).includes('secret-value-should-never-appear'), 'integration values never leave the server');
});

test('admin extras: site notice set, read, link checked, cleared', async () => {
  const admin = await member('Admin');
  await setSiteNotice(admin, { text: 'Maintenance tonight at 11 pm IST.', tone: 'warn', link: 'javascript:alert(1)', hours: 2 });
  const notice = await getSiteNotice();
  assert.equal(notice?.text, 'Maintenance tonight at 11 pm IST.');
  assert.equal(notice?.tone, 'warn');
  assert.equal(notice?.link, null, 'unsafe links are dropped');
  await setSiteNotice(admin, { text: '' });
  assert.equal(await getSiteNotice(), null);
});
