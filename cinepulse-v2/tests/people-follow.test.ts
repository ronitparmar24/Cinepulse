import test from 'node:test';
import { isSuggestablePerson, toPeople } from '../lib/catalog';
import assert from 'node:assert/strict';
import { register } from '../lib/auth';
import { cacheSet, db } from '../lib/db';
import { followedPeople, followState, personIdOf, runPersonAlerts, unfollowPerson } from '../lib/people';
import type { PersonProjects } from '../lib/catalog';
import type { PersonCredit } from '../lib/types';
import { getNotifications } from '../lib/social/notifications';

let n = 0;
const member = async () => (await register({ name: `Fan ${++n}`, email: `fan.${Date.now()}.${n}@example.com`, password: 'fan-password-1' })).user;
const credit = (id: string, releaseDate: string | null, over: Partial<PersonCredit> = {}): PersonCredit => ({ id, title: `Film ${id}`, character: '', job: 'Director', poster: null, releaseDate, mediaType: 'movie', ...over });
const person = (id: number, projects: PersonCredit[], undated: PersonCredit[] = [], old: string[] = []): PersonProjects => ({ id, name: `Person ${id}`, profilePath: null, department: 'Directing', projects, undated, allIds: [...old, ...projects.map((p) => p.id), ...undated.map((p) => p.id)] });
const daysOut = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

/** Puts a person on the watch list as they were at the last check, followed by these members. */
async function watch(id: number, known: string[], followers: string[]) {
  const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  await db().run(`INSERT INTO people_watch (person_id, name, profile_path, department, known_json, projects_json, checked_at) VALUES (?, ?, NULL, 'Directing', ?, '[]', ?)`, String(id), `Person ${id}`, JSON.stringify(known), old);
  for (const u of followers) await db().run('INSERT INTO person_follows (user_id, person_id, created_at) VALUES (?, ?, ?)', u, String(id), old);
}

test('person ids are checked', () => {
  assert.equal(personIdOf('525'), 525);
  for (const bad of ['0', '-1', 'abc', '1.5', '']) assert.throws(() => personIdOf(bad));
});

test('followers hear about a new project once; old, rumoured and already known work stays quiet', async () => {
  const a = await member(), b = await member();
  await watch(9001, ['movie-1', 'movie-2'], [a.id, b.id]);
  await watch(9002, ['movie-5'], [a.id]);
  const line: Record<number, PersonProjects> = {
    9001: person(9001, [credit('movie-2', daysOut(30)), credit('movie-3', daysOut(200))], [credit('movie-4', null), credit('movie-9', null)], ['movie-1']),
    9002: person(9002, [credit('movie-3', daysOut(200))], [], ['movie-5']), // the same new film
  };
  const load = async (id: number) => line[id]!;
  const inTheWorks = async (id: string) => id === 'movie-4'; // movie-9 is only a rumour

  const first = await runPersonAlerts({ load, inTheWorks });
  assert.equal(first.checked, 2);
  const targets = async (id: string) => (await getNotifications(id)).items.filter((x) => x.type === 'person_project').map((x) => x.targetId).sort();
  assert.deepEqual(await targets(a.id), ['movie-3', 'movie-4'], 'one alert per film, though two people are in movie-3');
  assert.deepEqual(await targets(b.id), ['movie-3', 'movie-4']);
  const item = (await getNotifications(b.id)).items.find((x) => x.targetId === 'movie-3')!;
  assert.equal(item.person?.name, 'Person 9001');
  assert.equal(item.title?.title, 'Film movie-3');

  // A day later nothing changed: nobody hears again. Then the rumour becomes real.
  const later = new Date(Date.now() + 86_400_000);
  assert.equal((await runPersonAlerts({ load, inTheWorks, at: later })).notified, 0);
  const real = await runPersonAlerts({ load, inTheWorks: async () => true, at: new Date(Date.now() + 2 * 86_400_000) });
  assert.equal(real.notified, 2, 'both followers of 9001 hear about movie-9');
});

test('a failed or late check changes nothing', async () => {
  const a = await member();
  await watch(9101, [], [a.id]);
  const down = await runPersonAlerts({ load: async () => { throw new Error('TMDB is down'); } });
  assert.equal(down.notified, 0);
  assert.ok(down.failed >= 1);
  const late = await runPersonAlerts({ deadline: Date.now() - 1, load: async (id) => person(id, []) });
  assert.equal(late.checked, 0, 'no time left: nothing is started');
});

test('the line-up merges people on the same film, soonest first, and drops what has come out', async () => {
  const me = await member();
  await watch(9201, [], [me.id]);
  await watch(9202, [], [me.id]);
  const put = (id: number, list: PersonCredit[]) => db().run('UPDATE people_watch SET projects_json = ? WHERE person_id = ?', JSON.stringify(list), String(id));
  await put(9201, [credit('movie-b', daysOut(90)), credit('movie-a', daysOut(5)), credit('movie-old', '2020-01-01')]);
  await put(9202, [credit('movie-b', daysOut(90), { job: '', character: 'Neo' })]);
  const { people, projects } = await followedPeople(me.id);
  assert.equal(people.length, 2);
  assert.deepEqual(projects.map((p) => p.id), ['movie-a', 'movie-b']);
  assert.deepEqual(projects[1].people.map((p) => p.role).sort(), ['Director', 'as Neo']);
  assert.deepEqual(await followState(me.id, 9201), { following: true, followers: 1 });
  await unfollowPerson(me.id, 9201);
  assert.deepEqual(await followState(me.id, 9201), { following: false, followers: 0 });
  await cacheSet('people-test', 1, 1000);
});

test('only widely known people are suggested, and little-rated titles are never named', () => {
  const known = { id: 1, name: 'A Star', profile_path: '/a.jpg', adult: false, known_for: [{ title: 'Big Film', vote_count: 9000 }, { title: 'Tiny Film', vote_count: 12 }] };
  const obscure = { id: 2, name: 'B', profile_path: '/b.jpg', adult: false, known_for: [{ title: 'Unflagged', vote_count: 61 }] };
  assert.equal(isSuggestablePerson(known), true);
  assert.equal(isSuggestablePerson(obscure), false);
  assert.equal(isSuggestablePerson({ ...known, adult: true }), false);
  assert.equal(isSuggestablePerson({ ...known, profile_path: null }), false);
  assert.equal(isSuggestablePerson({ ...known, known_for: [{ title: 'X', vote_count: 9000, adult: true }] }), false);
  assert.deepEqual(toPeople({ results: [known, obscure] }).map((p) => p.knownFor), [['Big Film'], []]);
  assert.deepEqual(toPeople(null), []);
});
