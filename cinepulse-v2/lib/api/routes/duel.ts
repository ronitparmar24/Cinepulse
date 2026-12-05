/**
 * /api/duel — the Daily Box-Office Duel (lib/duel.ts).
 *   GET  /api/duel          today's five pairs (no grosses), your results so far, streak, friends
 *   POST /api/duel/guess    { round, pick: 'a' | 'b' } → reveals that round
 */
import { currentUser } from '../../auth';
import { getDuel, guess, type Pick } from '../../duel';
import type { ApiContext } from '../http';
import { body, json } from '../http';

export async function handleDuel({ request, parts, method }: ApiContext): Promise<Response | null> {
  if (parts[0] !== 'duel') return null;
  if (parts.length === 1 && method === 'GET') {
    const viewer = await currentUser(request).catch(() => null);
    return json(await getDuel(viewer?.id ?? null), 200, { 'Cache-Control': 'private, no-store' });
  }
  if (parts.length === 2 && parts[1] === 'guess' && method === 'POST') {
    const viewer = await currentUser(request).catch(() => null);
    const b = (await body(request, 512)) as { round?: unknown; pick?: unknown };
    return json(await guess(viewer?.id ?? null, Number(b.round), String(b.pick) as Pick), 200, { 'Cache-Control': 'private, no-store' });
  }
  return null;
}
