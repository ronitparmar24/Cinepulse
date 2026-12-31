import test from 'node:test';
import assert from 'node:assert/strict';

process.env.CATALOG_MODE = 'demo';
process.env.ADMIN_EMAILS = 'chief@example.com';

const { db } = await import('../lib/db');
const p = await import('../lib/adminPower');
const { listMembers } = await import('../lib/adminConsole');
const { requestVerification } = await import('../lib/verification');

const DAY = 86_400_000;
const admin = { id: 'chief', email: 'chief@example.com' };
const run = `${Date.now()}`;
let n = 0;
async function member(o: { name?: string; email?: string; joined?: number } = {}) {
  const id = `pw-${++n}-${run}`;
  await db().run(
    "INSERT INTO users (id, name, email, password_hash, created_at, username, display_name, profile_visibility) VALUES (?, ?, ?, 'x', ?, ?, ?, 'public')",
    id, o.name ?? `Power ${n}`, o.email ?? `${id}@example.com`, new Date(o.joined ?? Date.now()).toISOString(), `pw${n}${run.slice(-6)}`, o.name ?? `Power ${n}`,
  );
  return id;
}

test('attention inbox: lists what waits for an admin, and names half-set-up services without values', async () => {
  const before = await p.getAttention();
  const m = await member();
  await requestVerification(m, { category: 'creator', statement: 'I make weekly video essays about films.' });
  process.env.CLOUDFLARE_ACCOUNT_ID = 'value-that-must-not-leak';
  delete process.env.CLOUDFLARE_API_TOKEN;
  const after = await p.getAttention();
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  assert.equal(after.counts.verification, before.counts.verification + 1);
  assert.ok(after.items.some((i) => i.key === 'verification' && i.tab === 'verification'));
  assert.match(after.items.find((i) => i.key === 'setup-cloudflare')?.detail ?? '', /CLOUDFLARE_API_TOKEN/);
  assert.ok(!JSON.stringify(after).includes('value-that-must-not-leak'));
});

test('bulk actions: every member handled on its own, admins refused, limits enforced', async () => {
  const boss = await member({ email: 'chief@example.com' });
  const [a, b] = [await member(), await member()];
  await assert.rejects(() => p.bulkMembers(admin, { action: 'delete', ids: [a] }), /Unknown action/);
  await assert.rejects(() => p.bulkMembers(admin, { action: 'verify', ids: [] }), /at least one/);
  await assert.rejects(() => p.bulkMembers(admin, { action: 'verify', ids: Array.from({ length: 51 }, (_, i) => `x${i}`) }), /50/);
  assert.equal((await p.bulkMembers(admin, { action: 'verify', ids: [a, b, a] })).done, 2);
  assert.equal((await listMembers({ status: 'verified', q: run })).total, 2);
  const res = await p.bulkMembers(admin, { action: 'suspend', ids: [a, boss, 'nobody'], reason: 'Spam wave' });
  assert.equal(res.done, 1);
  assert.deepEqual(res.failed.map((f) => f.id).sort(), ['nobody', boss].sort());
  assert.equal((await db().get<{ suspended_reason: string }>('SELECT suspended_reason FROM users WHERE id = ?', a))?.suspended_reason, 'Spam wave');
  const logged = await db().get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'member_verified' AND target IN (?, ?)", `user:${a}`, `user:${b}`);
  assert.equal(Number(logged?.n), 2);
});

test('members CSV: filtered like the screen and safe to open in a spreadsheet', async () => {
  await member({ name: '=HYPERLINK("http://x")' });
  const text = await p.membersCsv(admin, { q: 'hyperlink' });
  const [head, ...rows] = text.split('\r\n');
  assert.ok(head.startsWith('username,name,email'));
  assert.equal(rows.length, 1);
  assert.ok(rows[0].includes(`"'=HYPERLINK(""http://x"")"`));
});

test('notes: added, listed newest first and removed', async () => {
  const m = await member();
  await assert.rejects(() => p.addNote(admin, m, { body: '  ' }), /Write something/);
  await assert.rejects(() => p.addNote(admin, 'nobody', { body: 'Hi' }), /not found/);
  const { notes } = await p.addNote(admin, m, { body: 'Asked about their account by email.' });
  assert.equal(notes[0].author, admin.email);
  assert.equal((await p.removeNote(admin, m, notes[0].id)).notes.length, 0);
});

test('growth: compares periods, follows new members, and measures weekly return', async () => {
  await db().run('DELETE FROM visitor_days');
  const now = Date.now();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const seen = (visitor: string, ago: number, user: string | null = null) => db().run('INSERT INTO visitor_days (day, visitor_id, user_id) VALUES (?, ?, ?)', day(ago), visitor, user);
  const fresh = await member();
  await seen('v-new', 1, fresh); await seen('v-new', 0, fresh);
  await seen('v-back', 15); await seen('v-back', 2);
  await seen('v-gone', 15);
  const g = await p.getGrowth(7, now);
  const visitors = g.compare.find((c) => c.key === 'visitors')!;
  assert.equal(visitors.now, 2);
  assert.equal(visitors.before, 0);
  assert.equal(visitors.change, null, 'no percentage out of nothing');
  assert.ok(g.funnel.find((f) => f.key === 'returned')!.n >= 1);
  const two = g.retention.find((r) => r.weeks.length === 3)!;
  assert.equal(two.size, 2);
  assert.deepEqual(two.weeks, [100, 0, 50]);
  assert.deepEqual(g.retention.at(-1)!.weeks, [100]);
  assert.equal((await p.getGrowth(30, now)).compare[0].before, null, 'tracking is younger than the earlier period');
});
