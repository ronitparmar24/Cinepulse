/**
 * Demo crowd (lib/demoCrowd.ts, lib/demoCrowdEngine.ts): labelled sample members.
 * Schema v27 + Postgres migration, idempotent seeding, removal that only touches demo content,
 * no sign-in, excluded from announcements / pulse / main leaderboard / sitemap, `isDemo` in API
 * objects, and the admin guard on /api/admin/demo-crowd.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { db, CURRENT_SCHEMA_VERSION, realUsersOnly, cacheSet } from '../lib/db';
import { columnsOf, indexesOf } from './helpers/schema';
import { register, login, createSession, currentUser } from '../lib/auth';
import { demoCatalogForTests } from '../lib/catalog';
import { DEMO_PERSONAS, DEMO_EMAIL_DOMAIN, demoEmail } from '../lib/demoCrowd';
import { seedDemoCrowd, removeDemoCrowd, runDemoTick, demoCrowdStatus } from '../lib/demoCrowdEngine';
import { templateReview, templateComment, cleanAiText, rngFrom } from '../lib/demoCrowdText';
import { isDummyOrTestEmail } from '../lib/mailer';
import { community } from '../lib/reviews';
import { getComments } from '../lib/social/interactions';
import { getPublicProfile } from '../lib/social/profile';
import { getGlobalFeed } from '../lib/social/activity';
import { getWhoToFollowSuggestions } from '../lib/social/differentiators';
import { getLeaderboard } from '../lib/pulse/adjudication';
import { getPulse } from '../lib/pulse';
import { campaignStats } from '../lib/announce';
import type { Title } from '../lib/types';

process.env.DEMO_CROWD_AI = '0';

// Fictional demo catalog, with "now" pinned so three titles are out and three are upcoming.
const NOW = new Date('2027-10-30T12:00:00Z');
const CASTS = [['Priya Raman', 'Arjun Dev'], ['Lena Ortiz', 'Sam Whitaker'], ['Kiran Rao', 'Maya Lin'], ['Theo Park', 'Aisha Bello'], ['Nina Kapoor', 'Omar Haddad'], ['Rhea Sen', 'Jonah Reed']];
const TITLES: Title[] = demoCatalogForTests().map((t, i) => ({
  ...t, voteAverage: [7.8, 6.1, 7.2, 5.4, 8.1, 6.6][i] ?? 7, popularity: 50 + i * 20,
  cast: (CASTS[i] || []).map((name) => ({ name, character: '', profile: null })),
}));
const seed = () => seedDemoCrowd({ now: NOW, titles: TITLES, useAi: false });
const released = TITLES.filter((t) => t.releaseDate! <= '2027-10-30');
const upcoming = TITLES.filter((t) => t.releaseDate! > '2027-10-30');

const route = await import('../app/api/[...path]/route');
const { NextRequest } = await import('next/server');
function call(method: 'GET' | 'POST', path: string, cookie?: string, payload?: unknown) {
  const headers: Record<string, string> = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const req = new NextRequest(`http://127.0.0.1:3000/api/${path}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const ctx = { params: Promise.resolve({ path: path.split('?')[0]!.split('/') }) };
  return method === 'GET' ? route.GET(req, ctx) : route.POST(req, ctx);
}

let n = 0;
const member = () => register({ name: `Real Member ${++n}`, email: `real.member.${Date.now()}.${n}@example.com`, password: 'real-member-password-1' });

test('schema v27 adds users.is_demo (default 0, indexed) and a matching Postgres migration', async () => {
  assert.ok(CURRENT_SCHEMA_VERSION >= 27);
  const col = (await columnsOf(db(), 'users')).find((c) => c.name === 'is_demo');
  assert.ok(col, 'users.is_demo exists');
  assert.equal(String(col.dflt_value), '0');
  assert.ok((await indexesOf(db(), 'users')).some((i) => i.name === 'idx_users_is_demo'));
  const dir = join(process.cwd(), 'migrations', 'pg');
  const file = readdirSync(dir).find((f) => /^\d{4}_demo_crowd\.sql$/.test(f));
  assert.ok(file, 'migrations/pg/00xx_demo_crowd.sql exists');
  const sql = readFileSync(join(dir, file!), 'utf8');
  assert.match(sql, /ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_users_is_demo/);
  assert.match(realUsersOnly('u'), /COALESCE\(u\.is_demo, 0\) = 0/);
});

test('personas: ~24 varied, valid handles, non-deliverable emails, generated avatars', () => {
  assert.ok(DEMO_PERSONAS.length >= 20 && DEMO_PERSONAS.length <= 30);
  assert.equal(new Set(DEMO_PERSONAS.map((p) => p.username)).size, DEMO_PERSONAS.length);
  assert.ok(new Set(DEMO_PERSONAS.map((p) => p.voice)).size >= 10, 'many distinct voices');
  for (const p of DEMO_PERSONAS) {
    assert.match(p.username, /^[a-z0-9][a-z0-9._]{1,18}[a-z0-9]$/);
    assert.ok(p.id.startsWith('demo_'));
    const email = demoEmail(p.username);
    assert.ok(email.endsWith(`@${DEMO_EMAIL_DOMAIN}`) && email.endsWith('.invalid'));
    assert.equal(isDummyOrTestEmail(email), true, 'mailer refuses demo addresses');
  }
});

test('templates are title-specific and vary by persona; AI output is cleaned or rejected', () => {
  const t = { id: 'movie-1', title: 'Neon District', year: '2027', mediaType: 'movie' as const, genres: ['Thriller'], director: 'Asha Menon', cast: ['Lena Ortiz', 'Sam Whitaker'], runtime: 162, voteAverage: 6.1, overview: '', releaseDate: '2027-10-08', popularity: 40 };
  const texts = DEMO_PERSONAS.slice(0, 12).map((p, i) => templateReview(p, t, [4.5, 2, 3][i % 3]!, rngFrom(`t${i}`)));
  assert.equal(new Set(texts).size, texts.length, 'no two personas write the same review');
  assert.ok(texts.every((x) => x.length > 20));
  assert.ok(texts.some((x) => /lena ortiz|sam whitaker|asha menon|162/i.test(x)), 'mentions concrete facts');
  assert.ok(templateComment(DEMO_PERSONAS[0]!, t, 'unseen', rngFrom('c')).length > 5);
  assert.equal(cleanAiText('As an AI language model I think it is good.', { min: 10, max: 300 }), null);
  assert.equal(cleanAiText('"Tight, tense and well acted. Lena Ortiz is terrific."', { min: 10, max: 300 }), 'Tight, tense and well acted. Lena Ortiz is terrific.');
  assert.equal(cleanAiText('Tight, tense and well acted. A solid 4/5 from me.', { min: 10, max: 300 }), 'Tight, tense and well acted.', 'score sentences are dropped');
  assert.equal(cleanAiText('Four and a half stars. Tight, tense and well acted.', { min: 10, max: 300 }), 'Tight, tense and well acted.');
  assert.equal(cleanAiText('The direction by the unknown director is fine. Good cast.', { min: 10, max: 300 }), null, 'invented-around-missing-fact text is rejected');
});

test('seeding twice gives the same counts (idempotent) and creates all kinds of activity', async () => {
  const first = await seed();
  const second = await seed();
  assert.deepEqual(second.counts, first.counts);
  const c = first.counts;
  assert.equal(c.members, DEMO_PERSONAS.length);
  for (const key of ['reviews', 'comments', 'replies', 'likes', 'follows', 'watched', 'watchlist', 'calls', 'activity'] as const) assert.ok(c[key] > 0, `${key} > 0`);
  // Timestamps are spread over the past weeks, never in the future.
  const times = (await db().all<{ created_at: string }>(`SELECT created_at FROM reviews WHERE user_id LIKE 'demo_%'`)).map((r) => Date.parse(r.created_at));
  assert.ok(times.every((t) => t <= NOW.getTime() && t > NOW.getTime() - 40 * 86_400_000));
  assert.ok(Math.max(...times) - Math.min(...times) > 7 * 86_400_000, 'spread over more than a week');
  // Ratings only on released titles; first impressions only on upcoming ones.
  const rows = await db().all<{ title_id: string; kind: string; rating: number | null }>(`SELECT title_id, kind, rating FROM reviews WHERE user_id LIKE 'demo_%'`);
  for (const r of rows) {
    if (r.kind === 'review') assert.ok(released.some((t) => t.id === r.title_id) && r.rating !== null);
    else assert.ok(upcoming.some((t) => t.id === r.title_id) && r.rating === null);
  }
  // Demo calls never move the crowd numbers.
  const called = await db().get<{ title_id: string }>(`SELECT title_id FROM forecasts WHERE user_id LIKE 'demo_%' LIMIT 1`);
  assert.equal((await getPulse(called!.title_id)).count, 0, 'pulse ignores demo calls');
});

test('demo members cannot sign in by any route', async () => {
  await seed();
  const p = DEMO_PERSONAS[0]!;
  await assert.rejects(login({ email: demoEmail(p.username), password: 'whatever-password-1' }, new Request('http://x')), (e: any) => e.status === 401);
  await assert.rejects(login({ username: p.username, password: 'demo:no-login' }, new Request('http://x')), (e: any) => e.status === 401);
  await assert.rejects(createSession(p.id), (e: any) => e.status === 403);
  // Even a session row planted directly in the database is not honoured.
  const token = 'planted-demo-token';
  const { createHash } = await import('node:crypto');
  await db().run('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)', createHash('sha256').update(token).digest('hex'), p.id, new Date(Date.now() + 86_400_000).toISOString(), new Date().toISOString());
  assert.equal(await currentUser(new Request('http://x', { headers: { cookie: `cinepulse_session=${token}` } })), null);
  const row = await db().get<{ password_hash: string; email: string }>('SELECT password_hash, email FROM users WHERE id = ?', p.id);
  assert.ok(!row!.password_hash.startsWith('scrypt:'), 'no usable password hash');
});

test('demo members are excluded from announcement recipients, the main leaderboard and the sitemap', async () => {
  await removeDemoCrowd();
  const before = (await campaignStats()).eligible;
  await seed();
  assert.equal((await campaignStats()).eligible, before, 'seeding adds no announcement recipients');
  const demoInWall = await db().get<{ n: number }>(`SELECT COUNT(*) AS n FROM users u WHERE u.is_demo = 1 AND ${realUsersOnly('u')}`);
  assert.equal(Number(demoInWall?.n), 0);

  const demoId = DEMO_PERSONAS[1]!.id;
  await db().run(`INSERT INTO brier_scores (entity_id, entity_type, entity_name, avatar_url, brier_score, accuracy_rate, total_calls, correct_calls, rank)
    VALUES (?, 'user', 'Demo forecaster', NULL, 0.01, 99, 9, 9, 1) ON CONFLICT DO NOTHING`, demoId);
  assert.ok(!(await getLeaderboard(50, 1)).some((e) => e.entityId === demoId), 'not on the main board');
  const demoBoard = await getLeaderboard(50, 1, { demoOnly: true });
  assert.ok(demoBoard.some((e) => e.entityId === demoId && e.isDemo), 'listed (and marked) on the demo board');
  const lb = await (await call('GET', 'leaderboard?demo=1')).json();
  assert.ok(lb.leaderboard.some((e: any) => e.entityId === demoId && e.isDemo));

  const sitemap = (await import('../app/sitemap')).default;
  const urls = (await sitemap()).map((e) => e.url);
  for (const p of DEMO_PERSONAS) assert.ok(!urls.some((u) => u.endsWith(`/u/${p.username}`)), `${p.username} not in sitemap`);
});

test('API objects carry isDemo: reviews, comments, profile, feed, who-to-follow', async () => {
  await seed();
  const reviews = await community(null);
  const demoReview = reviews.find((r) => r.userId.startsWith('demo_'));
  assert.ok(demoReview?.isDemo === true, 'review.isDemo');
  const commented = await db().get<{ target_id: string }>(`SELECT target_id FROM comments WHERE user_id LIKE 'demo_%' AND target_type = 'review' LIMIT 1`);
  const comments = await getComments('review', commented!.target_id, null);
  assert.ok(comments.some((c) => c.user?.isDemo === true), 'comment.user.isDemo');
  const profile = await getPublicProfile(DEMO_PERSONAS[2]!.username, null);
  assert.equal(profile.profile?.isDemo, true, 'profile.isDemo');
  const feed = await getGlobalFeed(null, 50);
  assert.ok(feed.items.some((e) => e.user.isDemo === true), 'activity user.isDemo');
  const sugg = await getWhoToFollowSuggestions(null, 20);
  assert.ok(sugg.some((s) => s.isDemo === true), 'who-to-follow isDemo');
  // And the HTTP API passes it through.
  const res = await (await call('GET', 'community')).json();
  assert.ok(res.reviews.some((r: any) => r.isDemo === true));
});

test('remove deletes every demo member and their content, and leaves real members untouched', async () => {
  await seed();
  const { user: real, token } = await member();
  const d = db();
  const t = released[0]!;
  // Real member's own content.
  await d.run(`INSERT INTO reviews (id, user_id, title_id, title_name, body, rating, spoiler, kind, created_at) VALUES (?, ?, ?, ?, 'My own honest take on this one.', 4, 0, 'review', ?)`, `real-${real.id}`, real.id, t.id, t.title, new Date(NOW.getTime() - 86_400_000).toISOString());
  await d.run(`INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?, ?, '{}', 'watched', 4, ?)`, real.id, t.id, NOW.toISOString());
  await d.run(`INSERT INTO forecasts (user_id, title_id, choice, confidence, reason, created_at, updated_at) VALUES (?, ?, 'hit', 70, 'mine', ?, ?)`, real.id, upcoming[0]!.id, NOW.toISOString(), NOW.toISOString());
  // Seeding again lets the demo crowd react to the real review (likes / comments).
  await seed();
  const demoComment = await d.get<{ id: number }>(`SELECT id FROM comments WHERE user_id LIKE 'demo_%' AND target_id = ?`, `real-${real.id}`);
  // Real member interacts with demo content.
  const demoReview = await d.get<{ id: string; user_id: string }>(`SELECT id, user_id FROM reviews WHERE user_id LIKE 'demo_%' LIMIT 1`);
  await d.run(`INSERT INTO likes (user_id, target_type, target_id, created_at) VALUES (?, 'review', ?, ?)`, real.id, demoReview!.id, NOW.toISOString());
  await d.run(`INSERT INTO comments (user_id, target_type, target_id, body, created_at) VALUES (?, 'review', ?, 'Nice one', ?)`, real.id, demoReview!.id, NOW.toISOString());
  await d.run(`INSERT INTO follows (follower_id, followee_id, status, created_at) VALUES (?, ?, 'accepted', ?)`, real.id, demoReview!.user_id, NOW.toISOString());
  let replyId: number | null = null;
  if (demoComment) {
    const r = await d.get<{ id: number }>(`INSERT INTO comments (user_id, target_type, target_id, body, created_at, parent_id) VALUES (?, 'review', ?, 'Thanks!', ?, ?) RETURNING id`, real.id, `real-${real.id}`, NOW.toISOString(), demoComment.id);
    replyId = Number(r?.id);
  }

  const removed = await removeDemoCrowd();
  assert.equal(removed.removedMembers, DEMO_PERSONAS.length);
  const status = await demoCrowdStatus();
  for (const [k, v] of Object.entries(status.counts)) assert.equal(v, 0, `${k} is 0 after removal`);
  const n = async (sql: string, ...args: unknown[]) => Number((await d.get<{ n: number }>(sql, ...args))?.n || 0);
  assert.equal(await n(`SELECT COUNT(*) AS n FROM users WHERE is_demo = 1 OR id LIKE 'demo\\_%' ESCAPE '\\'`), 0);
  for (const table of ['reviews', 'comments', 'likes', 'library', 'diary_entries', 'forecasts', 'forecast_events', 'activity_events', 'privacy_settings']) {
    assert.equal(await n(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id LIKE 'demo\\_%' ESCAPE '\\'`), 0, `${table} has no demo rows`);
  }
  assert.equal(await n(`SELECT COUNT(*) AS n FROM comments WHERE target_id = ?`, demoReview!.id), 0, 'comments on demo reviews are gone');
  assert.equal(await n(`SELECT COUNT(*) AS n FROM likes WHERE target_id = ?`, demoReview!.id), 0, 'likes on demo reviews are gone');
  assert.equal(await n(`SELECT COUNT(*) AS n FROM follows WHERE followee_id LIKE 'demo\\_%' ESCAPE '\\'`), 0);
  // Real member's content is intact.
  assert.equal(await n(`SELECT COUNT(*) AS n FROM reviews WHERE user_id = ?`, real.id), 1);
  assert.equal(await n(`SELECT COUNT(*) AS n FROM library WHERE user_id = ?`, real.id), 1);
  assert.equal(await n(`SELECT COUNT(*) AS n FROM forecasts WHERE user_id = ?`, real.id), 1);
  if (replyId) {
    const reply = await d.get<{ parent_id: number | null }>('SELECT parent_id FROM comments WHERE id = ?', replyId);
    assert.ok(reply, 'a real reply to a removed demo comment is kept');
    assert.equal(reply!.parent_id, null, '…as a top-level comment');
  }
  assert.ok(await currentUser(new Request('http://x', { headers: { cookie: `cinepulse_session=${token}` } })), 'real member still signed in');
});

test('tick: no-op before seeding, capped per day for cron, admin can force a handful', async () => {
  await removeDemoCrowd();
  assert.equal((await runDemoTick({ now: NOW, titles: TITLES, useAi: false })).skipped, 'not-seeded');
  await seed();
  process.env.DEMO_CROWD_DAILY_MAX = '2';
  const day = new Date('2027-10-31T09:00:00Z');
  const a = await runDemoTick({ now: day, titles: TITLES, useAi: false, maxActions: 5 });
  assert.ok(a.actions.length <= 2);
  const b = await runDemoTick({ now: new Date(day.getTime() + 3_600_000), titles: TITLES, useAi: false, maxActions: 5 });
  assert.ok(a.actions.length + b.actions.length <= 2, 'daily cap holds');
  const forced = await runDemoTick({ now: new Date(day.getTime() + 7_200_000), titles: TITLES, useAi: false, force: true, maxActions: 9 });
  assert.ok(forced.actions.length <= 5, 'forced runs add at most 5');
  delete process.env.DEMO_CROWD_DAILY_MAX;
});

test('admin endpoints: 401 signed out, 403 for members, work for admins; remove needs confirmation', async () => {
  const stamp = Date.now();
  const normal = await register({ name: 'Normal', email: `dc.normal.${stamp}@example.com`, password: 'normal-password-1' });
  const admin = await register({ name: 'Admin', email: `dc.admin.${stamp}@example.com`, password: 'admin-password-12' });
  process.env.ADMIN_EMAILS = `dc.admin.${stamp}@example.com`;
  const asNormal = `cinepulse_session=${normal.token}`;
  const asAdmin = `cinepulse_session=${admin.token}`;
  try {
    assert.equal((await call('GET', 'admin/demo-crowd')).status, 401);
    assert.equal((await call('GET', 'admin/demo-crowd', asNormal)).status, 403);
    for (const action of ['seed', 'tick', 'remove']) {
      assert.equal((await call('POST', `admin/demo-crowd/${action}`)).status, 401, `${action} signed out`);
      assert.equal((await call('POST', `admin/demo-crowd/${action}`, asNormal, { confirm: 'REMOVE' })).status, 403, `${action} as member`);
    }
    const status = await call('GET', 'admin/demo-crowd', asAdmin);
    assert.equal(status.status, 200);
    assert.ok('counts' in (await status.json()));
    assert.equal((await call('POST', 'admin/demo-crowd/remove', asAdmin, {})).status, 400, 'remove without REMOVE');
    const removed = await call('POST', 'admin/demo-crowd/remove', asAdmin, { confirm: 'REMOVE' });
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).status.counts.members, 0);
  } finally {
    delete process.env.ADMIN_EMAILS;
  }
});

test('a real member with a demo-like handle is never overwritten by seeding', async () => {
  await removeDemoCrowd();
  const { user } = await member();
  const clash = DEMO_PERSONAS[3]!.username;
  await db().run('UPDATE users SET username = ? WHERE id = ?', clash, user.id);
  await seed();
  const mine = await db().get<{ username: string; is_demo: number }>('SELECT username, is_demo FROM users WHERE id = ?', user.id);
  assert.equal(mine!.username, clash);
  assert.equal(Number(mine!.is_demo), 0);
  const persona = await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', DEMO_PERSONAS[3]!.id);
  assert.notEqual(persona!.username.toLowerCase(), clash.toLowerCase());
  await removeDemoCrowd();
  assert.ok(await db().get('SELECT 1 FROM users WHERE id = ?', user.id));
});

test('the daily job seeds the crowd on its own once, but never after an admin removed it', async () => {
  await removeDemoCrowd();
  const afterRemove = await runDemoTick({ now: NOW, titles: TITLES, useAi: false });
  assert.equal(afterRemove.skipped, 'not-seeded', 'a removed crowd stays removed');
  await cacheSet('demo-crowd:removed', null, 0); // as on a fresh deploy that was never seeded
  const first = await runDemoTick({ now: NOW, titles: TITLES, useAi: false });
  assert.equal((first as { autoSeeded?: boolean }).autoSeeded, true);
  assert.ok((await demoCrowdStatus()).counts.members > 0);
  process.env.DEMO_CROWD_AUTOSEED = '0';
  await removeDemoCrowd();
  await cacheSet('demo-crowd:removed', null, 0);
  assert.equal((await runDemoTick({ now: NOW, titles: TITLES, useAi: false })).skipped, 'not-seeded', 'DEMO_CROWD_AUTOSEED=0 opts out');
  delete process.env.DEMO_CROWD_AUTOSEED;
  await seed();
});
