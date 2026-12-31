/**
 * The blue tick (lib/verification.ts).
 *   GET    /api/verified        who is verified (public)
 *   GET    /api/verification    your own tick and latest request
 *   POST   /api/verification    ask for it { category, statement, link? }
 *   DELETE /api/verification    take an undecided request back
 */
import { requireUser } from '../../auth';
import { requestVerification, verificationState, verifiedMembers, withdrawVerification } from '../../verification';
import type { ApiContext } from '../http';
import { body, json } from '../http';

const noStore = { 'Cache-Control': 'private, no-store' };

export async function handleVerification({ request, parts, method }: ApiContext): Promise<Response | null> {
  if (parts.length !== 1) return null;
  if (parts[0] === 'verified' && method === 'GET') {
    return json({ members: await verifiedMembers() }, 200, { 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300' });
  }
  if (parts[0] !== 'verification') return null;
  if (method === 'GET') return json(await verificationState((await requireUser(request)).id), 200, noStore);
  if (method === 'POST') {
    const user = await requireUser(request);
    return json(await requestVerification(user.id, await body(request, 4096)), 200, noStore);
  }
  if (method === 'DELETE') return json(await withdrawVerification((await requireUser(request)).id), 200, noStore);
  return null;
}
