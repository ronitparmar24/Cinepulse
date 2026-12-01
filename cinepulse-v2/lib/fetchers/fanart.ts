/**
 * CinePulse — Fanart.tv Artwork Provider Fetcher
 *
 * Real response shape recorded from webservice.fanart.tv/v3/movies/{tmdb_id}:
 * {
 *   "name": "Interstellar",
 *   "tmdb_id": "157336",
 *   "imdb_id": "tt0816692",
 *   "hdmovielogo": [
 *     {
 *       "id": "10029",
 *       "url": "https://assets.fanart.tv/fanart/movies/157336/hdmovielogo/interstellar-547c617b3ebfb.png",
 *       "lang": "en",
 *       "likes": "12"
 *     }
 *   ],
 *   "moviebackground": [
 *     {
 *       "id": "10030",
 *       "url": "https://assets.fanart.tv/fanart/movies/157336/moviebackground/interstellar-547c615568da4.jpg",
 *       "lang": "en",
 *       "likes": "8"
 *     }
 *   ]
 * }
 */

import { unifiedFetch, logMissingKeyOnce } from './base';

export interface FanartArtwork {
  titleLogoUrl: string | null;
  backgroundUrl: string | null;
}

export interface HeroArtworkResolution {
  logoUrl: string | null;
  backgroundUrl: string | null;
  source: 'fanart' | 'tmdb' | 'text';
  fallbackText: string;
}

/**
 * Fetch Fanart.tv artwork for a TMDB movie id.
 * Cached indefinitely (artwork rarely changes).
 */
export async function getFanartMovieArtwork(tmdbId: string | number): Promise<FanartArtwork | null> {
  const apiKey = process.env.FANART_API_KEY;
  if (!apiKey) {
    logMissingKeyOnce('fanart', 'FANART_API_KEY');
    return null;
  }

  const endpoint = `https://webservice.fanart.tv/v3/movies/${tmdbId}`;

  const res = await unifiedFetch<{
    hdmovielogo?: Array<{ url: string; lang?: string }>;
    movielogo?: Array<{ url: string; lang?: string }>;
    moviebackground?: Array<{ url: string }>;
  }>({
    provider: 'fanart',
    endpoint,
    params: { api_key: apiKey },
    ttlMs: 365 * 24 * 60 * 60 * 1000, // Cache indefinitely
  });

  if (!res.data) return null;

  const logos = res.data.hdmovielogo || res.data.movielogo || [];
  const enLogo = logos.find((l) => l.lang === 'en') || logos[0];
  const backgrounds = res.data.moviebackground || [];

  return {
    titleLogoUrl: enLogo ? enLogo.url : null,
    backgroundUrl: backgrounds.length > 0 ? backgrounds[0].url : null,
  };
}

/**
 * Fanart.tv artwork for a series. Fanart keys TV by TheTVDB id (TMDB external_ids.tvdb_id),
 * not by TMDB id.
 */
export async function getFanartTvArtwork(tvdbId: string | number): Promise<FanartArtwork | null> {
  const apiKey = process.env.FANART_API_KEY;
  if (!apiKey) {
    logMissingKeyOnce('fanart', 'FANART_API_KEY');
    return null;
  }
  if (!/^[1-9][0-9]*$/.test(String(tvdbId))) return null;
  const res = await unifiedFetch<{
    hdtvlogo?: Array<{ url: string; lang?: string }>;
    clearlogo?: Array<{ url: string; lang?: string }>;
    showbackground?: Array<{ url: string }>;
  }>({
    provider: 'fanart',
    endpoint: `https://webservice.fanart.tv/v3/tv/${tvdbId}`,
    params: { api_key: apiKey },
    ttlMs: 30 * 24 * 60 * 60 * 1000,
  });
  if (!res.data) return null;
  const logos = res.data.hdtvlogo || res.data.clearlogo || [];
  const enLogo = logos.find((l) => l.lang === 'en') || logos[0];
  const backgrounds = res.data.showbackground || [];
  return { titleLogoUrl: enLogo ? enLogo.url : null, backgroundUrl: backgrounds[0]?.url ?? null };
}

/**
 * Accepts a numeric TMDB movie id or a catalogue id (`movie-123`). Series ids return null:
 * Fanart's TV endpoint needs a TVDB id (see getFanartTvArtwork). Exported for tests.
 */
export function fanartMovieId(id: string | number): string | null {
  const m = /^(?:movie-)?([1-9][0-9]*)$/.exec(String(id).trim());
  return m ? m[1] : null;
}

/**
 * Fallback chain:
 * 1. Fanart HD logo
 * 2. TMDB /images logo (if provided)
 * 3. Plain text title
 */
export async function resolveHeroArtwork(
  tmdbId: string | number,
  titleName: string,
  tmdbLogoUrl?: string | null,
  tmdbBackdropUrl?: string | null
): Promise<HeroArtworkResolution> {
  try {
    // Catalogue ids arrive as `movie-123`; asking Fanart for `/movies/movie-123` was a
    // guaranteed 404 that still spent quota, and series ids cannot be looked up by TMDB id.
    const movieId = fanartMovieId(tmdbId);
    const fanart = movieId ? await getFanartMovieArtwork(movieId) : null;
    if (fanart && fanart.titleLogoUrl) {
      return {
        logoUrl: fanart.titleLogoUrl,
        backgroundUrl: fanart.backgroundUrl || tmdbBackdropUrl || null,
        source: 'fanart',
        fallbackText: titleName,
      };
    }
  } catch {}

  if (tmdbLogoUrl) {
    return {
      logoUrl: tmdbLogoUrl,
      backgroundUrl: tmdbBackdropUrl || null,
      source: 'tmdb',
      fallbackText: titleName,
    };
  }

  return {
    logoUrl: null,
    backgroundUrl: tmdbBackdropUrl || null,
    source: 'text',
    fallbackText: titleName,
  };
}
