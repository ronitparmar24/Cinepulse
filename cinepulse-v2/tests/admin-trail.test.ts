import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../lib/db';
import { register, login } from '../lib/auth';
import { recordAudit } from '../lib/adminInsights';
import { logEvent } from '../lib/analytics';
import { activityCsv, activitySummary, auditCsv, auditSummary, listActivity, listAudit, titleActivity, titleCards } from '../lib/adminTrail';
import { isoTime, parseTime } from '../lib/time';

const member = async (name: string) => (await register({ name, email: `${name.toLowerCase().replace(/\W/g, '.')}.${randomUUID().slice(0, 8)}@member-mail.org`, password: 'trail-password-1' })).user;
const event = (type: string, meta: Record<string, unknown>, userId: string | null, at: string) =>
  db().run('INSERT INTO analytics_events (id, event_type, metadata_json, user_id, created_at) VALUES (?, ?, ?, ?, ?)', randomUUID(), type, JSON.stringify(meta), userId, at);

test('times: every stored format is the same moment, and rubbish is never a number', () => {
  const want = Date.UTC(2026, 11, 31, 16, 30, 12);
  for (const v of ['2026-12-31T16:30:12.000Z', '2026-12-31 16:30:12', '2026-12-31 16:30:12+00', '2026-12-31 16:30:12.000000+00', '2026-12-31 22:00:12+05:30', '2026-12-31 22:00:12+0530', want]) assert.equal(parseTime(v), want, String(v));
  assert.equal(isoTime('2026-12-31 16:30:12.123456+00'), '2026-12-31T16:30:12.123Z');
  assert.equal(isoTime('2026-12-31 16:30:12.5'), '2026-12-31T16:30:12.500Z');
  assert.equal(parseTime('2026-12-31'), Date.UTC(2026, 11, 31));
  for (const bad of ['', 'soon', null, undefined]) assert.ok(Number.isNaN(parseTime(bad)));
});

test('activity: rows carry the film and a readable time, whichever database wrote them', async () => {
  const m = await member('Trail Viewer');
  await logEvent('movie_opened', { titleId: 'demo-neon', tab: 'reviews' }, m.id);
  await event('movie_opened', { titleId: 'demo-dunes', tab: 'overview' }, m.id, '2026-12-30 09:15:01.123456+00');
  const r = await listActivity({ user: m.id });
  assert.equal(r.items.length, 2);
  for (const e of r.items) assert.ok(Number.isFinite(Date.parse(e.at)), e.at);
  assert.equal(r.titles['demo-neon']?.name.length! > 0, true);
  assert.match(r.titles['demo-dunes'].poster ?? '', /dunes/);
  assert.equal(r.items.find((e) => e.meta.titleId === 'demo-dunes')?.at, '2026-12-30T09:15:01.123Z');
  // By film, by the film's name, by kind and by who.
  assert.equal((await listActivity({ title: 'demo-neon', user: m.id })).items.length, 1);
  const neon = r.titles['demo-neon'].name;
  assert.ok((await listActivity({ q: neon })).items.some((e) => e.userId === m.id && e.meta.titleId === 'demo-neon'));
  assert.equal((await listActivity({ user: m.id, type: 'chat_query' })).items.length, 0);
  assert.ok((await listActivity({ user: 'guests' })).items.every((e) => e.userId === null));
  assert.match(activityCsv(r), new RegExp(neon));
});

test('activity: paging never skips or repeats rows written in the same second', async () => {
  const m = await member('Trail Pager');
  for (let i = 0; i < 7; i++) await event('movie_opened', { titleId: 'demo-orbit' }, m.id, '2026-12-29 10:00:00');
  const seen: string[] = [];
  let before: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listActivity>> = await listActivity({ user: m.id, limit: 3, before });
    seen.push(...page.items.map((e) => e.id)); before = page.nextBefore;
  } while (before);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
});

test('activity: totals and one film’s own numbers', async () => {
  const m = await member('Trail Counter');
  const base = await titleActivity('demo-redline');
  await logEvent('movie_opened', { titleId: 'demo-redline' }, m.id);
  await logEvent('movie_opened', { titleId: 'demo-redline' }, null);
  const film = await titleActivity('demo-redline');
  assert.equal(film!.opens.all, base!.opens.all + 2);
  assert.equal(film!.opens.day, base!.opens.day + 2);
  assert.equal(film!.opens.guests, base!.opens.guests + 1);
  assert.ok(film!.people.some((p) => p.id === m.id && p.opens === 1 && Number.isFinite(Date.parse(p.last))));
  assert.equal(await titleActivity('movie-1'), null); // not in this catalogue
  const s = await activitySummary({ user: m.id, range: '24h' });
  assert.deepEqual([s.total, s.members, s.guestEvents, s.films], [1, 1, 0, 1]);
  assert.equal(s.top[0].titleId, 'demo-redline');
  assert.ok(s.top[0].title?.name);
  assert.deepEqual(Object.keys(await titleCards(['demo-neon', 'nonsense', null, 'demo-neon'])), ['demo-neon']);
});

test('audit: entries say who and what, and the filters narrow them', async () => {
  const [admin, target] = [await member('Trail Admin'), await member('Trail Target')];
  const review = randomUUID();
  await db().run(`INSERT INTO reviews (id, user_id, title_id, title_name, body, rating, spoiler, kind, created_at) VALUES (?, ?, 'demo-velvet', 'Velvet', 'A slow, lovely film.', 8, 0, 'anticipation', ?)`, review, target.id, new Date().toISOString());
  await recordAudit('admin', 'member_profile_edited', admin, `user:${target.id}`, { bio: 'old → new' });
  await recordAudit('admin', 'content_hidden', admin, `review:${review}`);
  await recordAudit('admin', 'crew_reviews_run', admin, 'title:demo-hollow');
  await recordAudit('admin', 'member_deleted', admin, `user:${randomUUID()}`, { username: 'long_gone' });
  const { items } = await listAudit({ actor: admin.id, category: 'admin' });
  const by = (a: string) => items.find((i) => i.action === a)!;
  assert.equal(by('member_profile_edited').about?.memberId, target.id);
  assert.match(by('member_profile_edited').about?.label ?? '', /^@/);
  assert.equal(by('member_profile_edited').actorName, 'Trail Admin');
  assert.equal(by('content_hidden').about?.excerpt, 'A slow, lovely film.');
  assert.equal(by('content_hidden').about?.titleId, 'demo-velvet');
  assert.ok(by('content_hidden').about?.title?.name);
  assert.notEqual(by('crew_reviews_run').about?.label, 'demo-hollow');
  assert.equal(by('member_deleted').about?.label, '@long_gone');
  assert.ok((await listAudit({ involves: target.id })).items.some((i) => i.action === 'member_profile_edited'));
  assert.ok((await listAudit({ q: 'trail target' })).items.some((i) => i.action === 'member_profile_edited'), 'found by the name of the member it was done to');
  assert.ok((await listAudit({ q: 'content hidden' })).items.some((i) => i.id === by('content_hidden').id), 'found by the action as it is written on screen');
  assert.equal((await listAudit({ actor: admin.id, action: 'content_hidden' })).items.length, 1);
  assert.equal((await listAudit({ actor: admin.id, target: `user:${target.id}` })).items.length, 1);
  const s = await auditSummary({ actor: admin.id, range: '24h' });
  assert.equal(s.adminActions, 4);
  assert.ok(s.admins.some((a) => a.id === admin.id && a.n === 4));
  assert.match(auditCsv(items), /Velvet|A slow/i);
});

test('audit: new accounts and wrong passwords are noted, unknown names are not', async () => {
  const m = await member('Trail Login');
  const until = async (action: string) => {
    for (let i = 0; i < 40; i++) { const r = await listAudit({ actor: m.id, action }); if (r.items.length) return r.items; await new Promise((r2) => setTimeout(r2, 50)); }
    return [];
  };
  assert.equal((await until('account_created')).length, 1);
  await assert.rejects(login({ email: m.email, password: 'not-the-password' }, new Request('http://localhost')));
  const failed = await until('sign_in_failed');
  assert.equal(failed.length, 1);
  assert.doesNotMatch(JSON.stringify(failed), /not-the-password/);
  const typed = `nobody-${randomUUID()}`;
  await assert.rejects(login({ email: typed, password: 'not-the-password' }, new Request('http://localhost')));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await listAudit({ q: typed })).items.length, 0);
});
