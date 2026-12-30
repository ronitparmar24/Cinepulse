import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { getCrowdVsEngine, getYouVsEngine } from '../lib/pulse/adjudication';
import { notifyCallResolved } from '../lib/cron/resolveCalls';
import { getNotifications } from '../lib/social/notifications';
import { warmBudget } from '../lib/api/routes/ops';

let n = 0;
const member = async () => (await register({ name: `Caller ${++n}`, email: `caller.${Date.now()}.${n}@example.com`, password: 'caller-password-1' })).user;
const stamp = (h = 0) => new Date(Date.now() - h * 3_600_000).toISOString();
const call = (userId: string, titleId: string, choice: 'hit' | 'flop') => db().run("INSERT INTO forecasts (user_id, title_id, choice, confidence, reason, created_at, updated_at) VALUES (?, ?, ?, 80, '', ?, ?)", userId, titleId, choice, stamp(), stamp());
const model = (titleId: string, prob: number, h: number, hit: number | null = null) => db().run(
  `INSERT INTO predictions_log (id, title_id, title_name, model_version, hit_probability, confidence, features_json, actual_hit, actual_revenue, created_at) VALUES (?, ?, ?, 'test', ?, 'medium', '{}', ?, ?, ?)`,
  `p-${titleId}-${h}`, titleId, `Film ${titleId}`, prob, hit, hit === null ? null : 250_000_000, stamp(h));

test('no calls means no percentages; calls are compared title by title with the model’s latest view', async () => {
  await db().run('DELETE FROM forecasts');
  assert.deepEqual(await getCrowdVsEngine({ realOnly: true }), { crowdHitCalls: 0, crowdFlopCalls: 0, crowdHitPct: null, engineHitPct: null, totalTitlesTracked: 0, agreementRate: null });
  const [a, b, c] = [await member(), await member(), await member()];
  await model('hn-1', 20, 5); await model('hn-1', 70, 1); // the later one counts: hit
  await model('hn-2', 30, 1);                             // flop
  await call(a.id, 'hn-1', 'hit'); await call(b.id, 'hn-1', 'hit'); await call(c.id, 'hn-1', 'flop');
  await call(a.id, 'hn-2', 'hit');
  await call(a.id, 'hn-3', 'flop'); // the model never looked at this one
  assert.deepEqual(await getCrowdVsEngine({ realOnly: true }), { crowdHitCalls: 3, crowdFlopCalls: 2, crowdHitPct: 60, engineHitPct: 50, totalTitlesTracked: 3, agreementRate: 50 });
});

test('calls still waiting for a result are counted as waiting, never given a score', async () => {
  const me = await member();
  await call(me.id, 'hn-9', 'hit');
  const you = await getYouVsEngine(me.id);
  assert.equal(you.userBrier, null);
  assert.equal(you.userAccuracy, null);
  assert.equal(you.userPendingCalls, 1);
  assert.equal(you.verdict, 'insufficient_data');
});

test('a settled call is announced once, with how it went', async () => {
  const right = await member(), wrong = await member();
  await model('hn-7', 60, 3, 1);
  await call(right.id, 'hn-7', 'hit'); await call(wrong.id, 'hn-7', 'flop');
  assert.equal(await notifyCallResolved(right.id, 'hn-7'), true);
  assert.equal(await notifyCallResolved(right.id, 'hn-7'), false);
  await notifyCallResolved(wrong.id, 'hn-7');
  const of = async (id: string) => (await getNotifications(id)).items.filter((x) => x.type === 'call_resolved');
  const mine = await of(right.id);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].outcome, { choice: 'hit', correct: true, revenue: 250_000_000 });
  assert.equal(mine[0].title?.title, 'Film hn-7');
  assert.equal((await of(wrong.id))[0].outcome?.correct, false);
});

test('the forecast warm-up only gets the time the daily job has left', () => {
  assert.equal(warmBudget(0, 180_000, 10_000), 180_000);
  assert.equal(warmBudget(0, 180_000, 150_000), 90_000);
  assert.equal(warmBudget(0, 180_000, 290_000), 0);
});
