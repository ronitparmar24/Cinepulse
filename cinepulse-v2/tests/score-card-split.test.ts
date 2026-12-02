import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { putForecast } from '../lib/pulse';
import { getScoreCardLive, getScoreCardShared } from '../lib/scoreCard';

let n = 0;
const member = async () => {
  const i = ++n;
  return (await register({ name: `Caller ${i}`, email: `sc-split${i}.${Date.now()}@member-mail.org`, password: 'score-card-password-1' })).user;
};

test('score card: the shared part holds nothing personal and is the same for everyone', async () => {
  const shared = await getScoreCardShared('demo-orbit');
  assert.equal(shared.titleId, 'demo-orbit');
  assert.ok(!('tasteMatch' in shared), 'no taste match in the CDN-cached part');
  assert.ok(!('communityPulse' in shared), 'no community count in the CDN-cached part');
  assert.ok(Array.isArray(shared.streaming.flatrate));
});

test('score card: the live count moves the moment someone makes a call, and shows your call', async () => {
  const before = await getScoreCardLive('demo-orbit', null);
  const caller = await member();
  await putForecast(caller, 'demo-orbit', { choice: 'flop', confidence: 70, reason: 'Crowded release window' }, { skipOpenCheck: true });

  const after = await getScoreCardLive('demo-orbit', caller);
  assert.equal(after.communityPulse.totalCalls, before.communityPulse.totalCalls + 1, 'no stale cached count');
  assert.equal(after.communityPulse.myCall, 'flop');
  assert.equal(after.communityPulse.needed, 10);
  assert.equal((await getScoreCardLive('demo-orbit', null)).communityPulse.myCall, null, 'a guest has no call of their own');
});
