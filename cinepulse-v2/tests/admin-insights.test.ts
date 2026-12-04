import test from 'node:test';
import assert from 'node:assert/strict';
import { register, createSession } from '../lib/auth';
import { adminEmails, isAdminUser } from '../lib/auth/guards';
import { getAdminOverview, recordAudit, recordInstall, recordPresence } from '../lib/adminInsights';
import { isRetryableRead } from '../lib/db/drivers';

test('admins: the owner email is an admin alongside ADMIN_EMAILS, without replacing it', () => {
  const env = { ADMIN_EMAILS: 'ops@example.com', CINEPULSE_OWNER_EMAIL: 'Owner@Example.com' } as unknown as NodeJS.ProcessEnv;
  const set = adminEmails(env);
  assert.ok(set.has('ops@example.com'));
  assert.ok(set.has('owner@example.com'), 'case-insensitive');
  assert.equal(adminEmails({} as unknown as NodeJS.ProcessEnv).size, 0, 'closed by default');
  assert.equal(isAdminUser(null), false);
});

test('presence: heartbeats show as live and count once per browser per day', async () => {
  const vid = `vid${Date.now()}abcdef`;
  const before = await getAdminOverview();
  assert.equal(await recordPresence({ visitorId: vid, path: '/', view: 'discover', device: 'phone', platform: 'Android', standalone: true }, null), true);
  assert.equal(await recordPresence({ visitorId: vid, path: '/', view: 'explore', device: 'phone', platform: 'Android', standalone: true }, null), true);
  assert.equal(await recordPresence({ visitorId: 'bad id!' }, null), false, 'malformed ids are ignored');
  const after = await getAdminOverview();
  assert.equal(after.kpis.liveNow, before.kpis.liveNow + 1, 'two beats from one browser = one live visitor');
  assert.equal(after.kpis.visitorsToday, before.kpis.visitorsToday + 1);
  const me = after.live.find((l) => l.visitor === vid.slice(0, 6));
  assert.ok(me && me.active && me.inApp && me.view === 'explore' && me.device === 'phone');
  assert.equal(me!.name, null, 'guests stay anonymous');
});

test('installs: one row per device; opening the installed app counts opens', async () => {
  const vid = `ins${Date.now()}abcdef`;
  const before = (await getAdminOverview()).kpis.installs;
  await recordInstall({ visitorId: vid, source: 'prompt', device: 'desktop', platform: 'Windows' }, null);
  await recordInstall({ visitorId: vid, source: 'standalone', device: 'desktop', platform: 'Windows' }, null);
  const o = await getAdminOverview();
  assert.equal(o.kpis.installs, before + 1);
  assert.equal(o.installs.find((i) => i.visitor === vid.slice(0, 6))?.opens, 2);
});

test('audit log: sign-ins and admin actions are recorded', async () => {
  const { user } = await register({ name: 'Audit Member', email: `audit.${Date.now()}@member-mail.org`, password: 'audit-password-1' });
  await createSession(user.id);
  await recordAudit('admin', 'report_hide', { id: user.id, email: 'admin@example.com' }, 'review:r1');
  // No waiting: the sign-in entry is written before createSession returns (serverless can freeze
  // anything left running after the response).
  const o = await getAdminOverview();
  assert.ok(o.audit.some((a) => a.category === 'account' && a.action === 'sign_in' && a.actor === user.email));
  assert.ok(o.audit.some((a) => a.category === 'admin' && a.action === 'report_hide' && a.target === 'review:r1'));
});

test('db driver: stalled or closed connections make a read retryable; query errors do not', () => {
  assert.equal(isRetryableRead(new Error('Database query timed out after 8s')), true);
  assert.equal(isRetryableRead(Object.assign(new Error('write CONNECTION_DESTROYED pooler:6543'), { code: 'CONNECTION_DESTROYED' })), true);
  assert.equal(isRetryableRead(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true);
  assert.equal(isRetryableRead(new Error('column "nope" does not exist')), false);
  assert.equal(isRetryableRead('CONNECTION_DESTROYED'), false, 'only real errors');
});
