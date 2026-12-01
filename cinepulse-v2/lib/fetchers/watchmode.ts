import { cached, fetchJson } from '../apiCache';
import { logMissingKeyOnce } from './base';

export interface WatchmodeDirectSource {
  sourceId: number;
  name: string;
  type: 'sub' | 'rent' | 'buy' | 'free';
  region: string;
  webUrl: string;
  format?: string | null;
  price?: number | null;
}

interface RawSource {
  source_id?: number;
  name?: string;
  type?: string;
  region?: string;
  web_url?: string;
  format?: string | null;
  price?: number | null;
}

/** Keeps verified web links, one per service + offer type (+ region). Exported for tests. */
export function mapWatchmodeSources(raw: unknown): WatchmodeDirectSource[] {
  if (!Array.isArray(raw)) return [];
  const out: WatchmodeDirectSource[] = [];
  const seen = new Set<string>();
  for (const s of raw as RawSource[]) {
    if (!s?.web_url || typeof s.web_url !== 'string' || !/^https:\/\//.test(s.web_url)) continue;
    if (!s.name || !['sub', 'rent', 'buy', 'free'].includes(String(s.type))) continue;
    const region = typeof s.region === 'string' && s.region ? s.region.toUpperCase() : 'US';
    const key = `${s.name}-${s.type}-${region}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      sourceId: Number(s.source_id) || 0,
      name: s.name,
      type: s.type as WatchmodeDirectSource['type'],
      region,
      webUrl: s.web_url,
      format: s.format || null,
      price: typeof s.price === 'number' ? s.price : null,
    });
  }
  return out;
}

/**
 * Direct watch links for a TMDB title from Watchmode.
 *
 * One request per title: Watchmode accepts TMDB ids as `movie-123` / `tv-123`, so the old
 * search → sources pair (2 calls) is gone. The all-region list is cached 7 days in the shared
 * cache (Upstash / DB), empty answers too, behind the `watchmode` daily quota (free tier is
 * 2,500/month) and a 3.5 s timeout. Pass `region` to keep only that country's links.
 */
export async function getWatchmodeDirectSources(
  numericTmdbId: number | string,
  mediaType: 'movie' | 'tv' = 'movie',
  region?: string,
): Promise<WatchmodeDirectSource[]> {
  const apiKey = process.env.WATCHMODE_API_KEY || process.env.WATCHMODE_KEY;
  if (!apiKey) {
    logMissingKeyOnce('watchmode', 'WATCHMODE_API_KEY');
    return [];
  }
  const id = Number(numericTmdbId);
  if (!Number.isInteger(id) || id <= 0) return [];

  const all = await cached<WatchmodeDirectSource[]>(
    {
      key: `watchmode:sources:v2:${mediaType}-${id}`,
      ttlMs: 7 * 24 * 60 * 60 * 1000,
      negativeTtlMs: 24 * 60 * 60 * 1000,
      timeoutMs: 3500,
      fallback: [],
      provider: 'watchmode',
    },
    async (signal) => mapWatchmodeSources(
      await fetchJson(`https://api.watchmode.com/v1/title/${mediaType}-${id}/sources/?apiKey=${encodeURIComponent(apiKey)}`, { signal }, { nullOn404: true }),
    ),
  );
  if (!region) return all;
  const wanted = region.toUpperCase();
  return all.filter((s) => s.region === wanted);
}
