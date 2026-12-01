/**
 * /api/extras/* — extra provider data for a title (ratings, where to watch, logo, Trakt) in one
 * cached response, the "Buzzing now" row, and the dev-only outbound-call counters.
 */
import { apiMetricsEnabled, readApiMetrics } from '../../apiMetrics';
import { bad } from '../../errors';
import type { ApiContext } from '../http';
import { json, param } from '../http';

export async function handleExtras({ parts, method, query }: ApiContext): Promise<Response | null> {
  if (parts[0] !== 'extras' || method !== 'GET') return null;

  // GET /api/extras/metrics[?reset=1] — outbound call counters (development / API_METRICS=1 only).
  if (parts[1] === 'metrics' && parts.length === 2) {
    if (!apiMetricsEnabled()) return null;
    const { readCacheStats } = await import('../../apiCache');
    return json({ outbound: readApiMetrics(query.get('reset') === '1'), cache: readCacheStats(query.get('reset') === '1') }, 200, { 'Cache-Control': 'no-store' });
  }

  // GET /api/extras/buzzing — Trakt trending (films + series) mapped to TMDB titles.
  if (parts[1] === 'buzzing' && parts.length === 2) {
    const { buzzingNow } = await import('../../titleExtras');
    return json({ items: await buzzingNow(Number(query.get('limit')) || 12) });
  }

  // GET /api/extras/:titleId[?region=XX]
  if (parts.length === 2) {
    const id = param(parts, 1, 'title id');
    if (!/^(movie|tv)-[1-9][0-9]*$/.test(id) && !/^demo-[a-z0-9-]+$/.test(id)) throw bad('Invalid title id');
    const region = (query.get('region') || '').toUpperCase();
    const { titleExtras } = await import('../../titleExtras');
    const extras = await titleExtras(id, /^[A-Z]{2}$/.test(region) ? region : undefined);
    // A partial answer (TMDB hiccup) is cached for a minute only, so it heals quickly.
    return json({ extras }, 200, extras.partial ? { 'Cache-Control': 'public, max-age=30, s-maxage=60' } : undefined);
  }
  return null;
}
