import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { runLeavingSoonAlerts, serviceMatches } from '../lib/leavingSoonAlerts';
import { setReminderPrefs } from '../lib/reminders';
import { setUserServices } from '../lib/userServices';
import { getNotifications } from '../lib/social/notifications';

let n = 0;
const member = async () => (await register({ name: `Leaving Member ${++n}`, email: `leaving.${Date.now()}.${n}@example.com`, password: 'leaving-password-1' })).user;
const watch = (userId: string, id: string) => db().run(
  'INSERT INTO library (user_id, title_id, title_json, status, rating, updated_at) VALUES (?, ?, ?, ?, NULL, ?)',
  userId, id, JSON.stringify({ id, title: `Film ${id}`, poster: null, mediaType: 'movie', genres: [] }), 'watchlist', new Date().toISOString(),
);
const expiry = (id: string, service: string, region: string, inDays: number) => db().run(
  'INSERT INTO availability_expiry (title_id, service, region, expires_at, fetched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(title_id, service, region) DO UPDATE SET expires_at = excluded.expires_at',
  id, service, region, new Date(Date.now() + inDays * 86_400_000).toISOString(), new Date().toISOString(),
);

test('leaving soon: service names match the member’s picked services', () => {
  assert.equal(serviceMatches('netflix', ['netflix'], 'IN'), true);
  assert.equal(serviceMatches('Amazon Prime Video', ['prime'], 'IN'), true);
  assert.equal(serviceMatches('netflix', ['prime'], 'IN'), false);
  assert.equal(serviceMatches('anything', [], 'IN'), true, 'no services picked: any service counts');
});

test('leaving soon: one alert per title and date, only in the member’s region and services, never for opted-out members', async () => {
  const a = await member();
  const b = await member();
  const id = `movie-ls${Date.now()}`;
  await watch(a.id, id); await watch(b.id, id);
  await expiry(id, 'netflix', 'in', 3);          // leaving Netflix India in 3 days
  await expiry(id, 'hulu', 'us', 2);             // US-only: never for an India member
  await expiry(`${id}-far`, 'netflix', 'in', 40); // too far away
  await watch(a.id, `${id}-far`);
  await setUserServices(a, { services: ['netflix'] });
  await setReminderPrefs(b.id, { watchlist: false });

  const first = await runLeavingSoonAlerts();
  assert.equal(first.notified, 1, 'only member A, only Netflix India');
  assert.equal(first.skipped, 1, 'member B turned watchlist alerts off');
  const again = await runLeavingSoonAlerts();
  assert.equal(again.notified, 0, 'never announced twice');

  const { items } = await getNotifications(a.id);
  const alert = items.find((x) => x.type === 'leaving_soon');
  assert.ok(alert, 'the alert is listed');
  assert.match(String(alert!.provider), /^Netflix on \d{1,2} [A-Z][a-z]{2}$/);
  assert.equal(String(alert!.targetId).split('|')[0], id);
  assert.equal((await getNotifications(b.id)).items.filter((x) => x.type === 'leaving_soon').length, 0);
});
