/**
 * Backend hardening: ratings privacy on Taste DNA / taste tags / year in review, circles hidden from
 * non-members, AI endpoints need an account, input checks, CDN caching of shared endpoints, the
 * batched interest counts, and the hot-path indexes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { createCircle } from '../lib/circles';
import { updatePrivacySettings } from '../lib/social/visibility';

let n = 0;
const member = async () => register({ name: `Hardening Member ${++n}`, email: `hardening.${Date.now()}.${n}@example.com`, password: 'hardening-password-1' });
const usernameOf = async (id: string) => String((await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', id))!.username);

const route = async () => import('../app/api/[...path]/route');
async function call(method: 'GET' | 'POST', path: string, cookie?: string, payload?: unknown) {
  const r = await route();
  const { NextRequest } = await import('next/server');
  const headers: Record<string, string> = { host: '127.0.0.1:3000' };
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET') { headers.origin = 'http://127.0.0.1:3000'; headers['content-type'] = 'application/json'; }
  const [p, q] = path.split('?');
  const req = new NextRequest(`http://127.0.0.1:3000/api/${p}${q ? `?${q}` : ''}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const ctx = { params: Promise.resolve({ path: p.split('/') }) };
  return method === 'GET' ? r.GET(req, ctx) : r.POST(req, ctx);
}

test('ratings privacy: taste DNA, taste tags and year in review are refused to strangers, open to the owner', async () => {
  const { user: owner, token: ownerToken } = await member();
  const { token: strangerToken } = await member();
  const handle = await usernameOf(owner.id);

  // Public by default: anyone may look.
  assert.equal((await call('GET', `users/${handle}/year-in-review`)).status, 200);

  await updatePrivacySettings(owner.id, { ratingsVisibility: 'private' });
  for (const path of [`users/${handle}/year-in-review`, `users/${handle}/taste-tags`, `users/${handle}/taste-dna`, `user/${handle}/taste-dna`]) {
    assert.equal((await call('GET', path)).status, 403, `${path}: anonymous`);
    assert.equal((await call('GET', path, `cinepulse_session=${strangerToken}`)).status, 403, `${path}: signed-in stranger`);
  }
  assert.equal((await call('GET', `users/${handle}/year-in-review`, `cinepulse_session=${ownerToken}`)).status, 200, 'the owner still sees their own');
  assert.equal((await call('GET', 'users/no-such-member-xyz/year-in-review')).status, 404);
});

test('circles: non-members get the name and size, never the invite code or members', async () => {
  const { user: owner, token: ownerToken } = await member();
  const { token: strangerToken } = await member();
  const circle = await createCircle(owner, 'Friday Film Club');
  const asOwner = await (await call('GET', `circles/${circle.id}`, `cinepulse_session=${ownerToken}`)).json();
  assert.ok(asOwner.circle.inviteCode, 'the owner sees the code');
  assert.ok(asOwner.circle.members.length >= 1);
  for (const cookie of [undefined, `cinepulse_session=${strangerToken}`]) {
    const res = await call('GET', `circles/${circle.id}`, cookie);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.circle.inviteCode, '');
    assert.deepEqual(body.circle.members, []);
    assert.equal(body.circle.name, 'Friday Film Club');
  }
  await assert.rejects(() => createCircle(owner, 'x'.repeat(61)), /60 characters/);
});

test('AI endpoints need an account', async () => {
  assert.equal((await call('GET', 'ai/consensus/demo-neon')).status, 401);
  assert.equal((await call('GET', 'ai/why/demo-neon')).status, 401);
  assert.equal((await call('POST', 'ai/mood-search', undefined, { query: 'cosy' })).status, 401);
});

test('input checks: analytics event names and like targets', async () => {
  const { token } = await member();
  const cookie = `cinepulse_session=${token}`;
  assert.equal((await call('POST', 'analytics', cookie, { eventType: 'movie_opened', metadata: { titleId: 'demo-neon' } })).status, 200);
  assert.equal((await call('POST', 'analytics', cookie, { eventType: 'DROP TABLE users; --' })).status, 400);
  assert.equal((await call('POST', 'likes', cookie, { targetType: 'nonsense', targetId: 'x' })).status, 400);
});

test('caching: shared endpoints are CDN-cacheable; interest counts come batched and real-only', async () => {
  assert.match((await call('GET', 'config')).headers.get('cache-control') ?? '', /public/);
  assert.match((await call('GET', 'receipts')).headers.get('cache-control') ?? '', /public/);
  const res = await call('GET', 'feedback/social-proof?ids=demo-neon,demo-dunes,bad id!');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control') ?? '', /public/);
  const body = await res.json();
  assert.deepEqual(Object.keys(body.counts).sort(), ['demo-dunes', 'demo-neon'], 'malformed ids are dropped');
  assert.ok(Object.values(body.counts).every((v) => v === null || (typeof v === 'number' && v >= 5)), 'never a count under 5');
});

test('indexes: the hot-path indexes exist', async () => {
  const sql = process.env.TEST_DATABASE_URL
    ? 'SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema()'
    : "SELECT name FROM sqlite_master WHERE type = 'index'";
  const names = (await db().all<{ name: string }>(sql)).map((r) => r.name);
  for (const idx of ['idx_forecasts_title', 'idx_reviews_title_created', 'idx_users_username_lower']) assert.ok(names.includes(idx), idx);
});
