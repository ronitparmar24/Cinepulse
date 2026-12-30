/**
 * /api/people — follow cast & crew (lib/people.ts).
 *   GET    /api/people             who you follow, and what they have coming
 *   GET    /api/people/trending    people being looked up this week (TMDB; public)
 *   GET    /api/people/search?q=   people by name (TMDB; public)
 *   GET    /api/people/:id         { following, followers }
 *   POST   /api/people/:id/follow
 *   DELETE /api/people/:id/follow
 */
import { currentUser, requireUser } from '../../auth';
import { searchPeople, trendingPeople } from '../../catalog';
import { followedPeople, followPerson, followState, personIdOf, unfollowPerson } from '../../people';
import type { ApiContext } from '../http';
import { json } from '../http';

const noStore = { 'Cache-Control': 'private, no-store' };

export async function handlePeople({ request, parts, method, query }: ApiContext): Promise<Response | null> {
  if (parts[0] !== 'people') return null;
  if (parts.length === 1 && method === 'GET') {
    const user = await requireUser(request);
    return json(await followedPeople(user.id), 200, noStore);
  }
  if (parts.length === 2 && parts[1] === 'trending' && method === 'GET') {
    return json({ people: await trendingPeople() }, 200, { 'Cache-Control': 'public, max-age=600, s-maxage=3600, stale-while-revalidate=86400' });
  }
  if (parts.length === 2 && parts[1] === 'search' && method === 'GET') {
    return json({ people: await searchPeople(query.get('q') || '') }, 200, { 'Cache-Control': 'public, max-age=300, s-maxage=3600' });
  }
  if (parts.length === 2 && method === 'GET') {
    const viewer = await currentUser(request).catch(() => null);
    return json(await followState(viewer?.id ?? null, personIdOf(parts[1])), 200, noStore);
  }
  if (parts.length === 3 && parts[2] === 'follow' && (method === 'POST' || method === 'DELETE')) {
    const user = await requireUser(request);
    const id = personIdOf(parts[1]);
    return json(await (method === 'POST' ? followPerson(user.id, id) : unfollowPerson(user.id, id)), 200, noStore);
  }
  return null;
}
