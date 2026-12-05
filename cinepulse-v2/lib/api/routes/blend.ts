/** /api/blend/:username — Taste Blend with another member (lib/blend.ts). Signed-in only. */
import { requireUser } from '../../auth';
import { getBlend } from '../../blend';
import type { ApiContext } from '../http';
import { json, param } from '../http';

export async function handleBlend({ request, parts, method }: ApiContext): Promise<Response | null> {
  if (parts[0] !== 'blend' || parts.length !== 2 || method !== 'GET') return null;
  const viewer = await requireUser(request);
  return json(await getBlend(viewer.id, param(parts, 1, 'username')), 200, { 'Cache-Control': 'private, no-store' });
}
