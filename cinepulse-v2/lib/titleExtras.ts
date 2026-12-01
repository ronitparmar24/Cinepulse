/**
 * Extra provider data for one title, assembled from as few outbound calls as possible:
 *
 *   TMDB   ONE details call with append_to_response=watch/providers,recommendations,videos,
 *          images,external_ids,release_dates|content_ratings (watch providers for every region
 *          arrive in that one response, so any region is served from one cache entry)
 *   OMDb   IMDb / Rotten Tomatoes / Metacritic (7d cache, daily quota)
 *   Fanart clear logo (movies by TMDB id, series by TVDB id; 30d+ cache)
 *   Trakt  watchers / plays / lists (12h cache, needs a User-Agent)
 *   Watchmode direct deep links for the region (7d cache, one call per title)
 *
 * Every source is optional: a missing key or a slow provider only drops that block. The
 * assembled result is cached per (title, region) for an hour with a day of
 * stale-while-revalidate, so a page view normally costs one shared-cache read.
 */
import { cached, cachedJson, dedupe, fetchJson } from './apiCache';
import { titleById } from './catalog';
import type { Title, WatchProvider } from './types';

export interface ExtrasRatings {
  imdb: number | null;
  rottenTomatoes: number | null;
  metacritic: number | null;
  rated: string | null;
  awards: string | null;
  imdbUrl: string | null;
}
export interface ExtrasWatch {
  region: string;
  link: string | null;
  flatrate: WatchProvider[];
  free: WatchProvider[];
  ads: WatchProvider[];
  rent: WatchProvider[];
  buy: WatchProvider[];
  direct: Array<{ name: string; type: string; webUrl: string; format: string | null; price: number | null }>;
}
export interface ExtrasTrailer { key: string; name: string; official: boolean }
export interface ExtrasLogo { url: string; source: 'fanart' | 'tmdb' }
export interface ExtrasTrakt { watchers: number; plays: number; lists: number; collectors: number; comments: number; url: string }
export interface ExtrasTitleCard { id: string; title: string; mediaType: 'movie' | 'tv'; poster: string | null; releaseDate: string | null; voteAverage: number | null }
export interface TitleExtras {
  id: string;
  region: string;
  certification: string | null;
  ratings: ExtrasRatings | null;
  watch: ExtrasWatch | null;
  trailer: ExtrasTrailer | null;
  logo: ExtrasLogo | null;
  trakt: ExtrasTrakt | null;
  moreLikeThis: ExtrasTitleCard[];
  /** True when the TMDB block could not be loaded; such results are cached for minutes, not an hour. */
  partial: boolean;
}

export function emptyExtras(id: string, region: string): TitleExtras {
  return { id, region, certification: null, ratings: null, watch: null, trailer: null, logo: null, trakt: null, moreLikeThis: [], partial: true };
}

/** Concurrent callers for one title share one titleById (TMDB details) request. */
export function sharedTitle(id: string): Promise<Title> {
  return dedupe(`title:${id}`, () => titleById(id));
}

// ─── TMDB: one appended details call, compacted before it is cached ──────────

type RawProvider = { provider_id?: number; provider_name?: string; logo_path?: string | null };
type RegionProviders = { link?: string; flatrate?: RawProvider[]; free?: RawProvider[]; ads?: RawProvider[]; rent?: RawProvider[]; buy?: RawProvider[] };

export interface CompactTmdb {
  imdbId: string | null;
  tvdbId: number | null;
  providers: Record<string, { link: string | null; flatrate: WatchProvider[]; free: WatchProvider[]; ads: WatchProvider[]; rent: WatchProvider[]; buy: WatchProvider[] }>;
  certifications: Record<string, string>;
  videos: Array<{ key: string; name: string; type: string; official: boolean; lang: string | null; publishedAt: string | null }>;
  logos: Array<{ path: string; lang: string | null; votes: number }>;
  recommendations: ExtrasTitleCard[];
}

function mapProviders(list: RawProvider[] | undefined): WatchProvider[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => Number.isInteger(p?.provider_id) && typeof p?.provider_name === 'string')
    .slice(0, 8)
    .map((p) => ({ providerId: Number(p.provider_id), providerName: String(p.provider_name), logoPath: p.logo_path ? `https://image.tmdb.org/t/p/w92${p.logo_path}` : '' }));
}

/** Maps a TMDB details response (with the appended blocks) to the compact cached shape. Exported for tests. */
export function compactTmdbExtras(raw: any, kind: 'movie' | 'tv'): CompactTmdb {
  const providers: CompactTmdb['providers'] = {};
  const byRegion = raw?.['watch/providers']?.results;
  if (byRegion && typeof byRegion === 'object') {
    for (const [region, value] of Object.entries(byRegion as Record<string, RegionProviders>)) {
      if (!/^[A-Z]{2}$/.test(region)) continue;
      providers[region] = {
        link: typeof value?.link === 'string' ? value.link : null,
        flatrate: mapProviders(value?.flatrate), free: mapProviders(value?.free), ads: mapProviders(value?.ads),
        rent: mapProviders(value?.rent), buy: mapProviders(value?.buy),
      };
    }
  }
  const certifications: Record<string, string> = {};
  if (kind === 'movie' && Array.isArray(raw?.release_dates?.results)) {
    for (const r of raw.release_dates.results) {
      const dates = Array.isArray(r?.release_dates) ? r.release_dates : [];
      // Prefer the theatrical (3) certificate, then any non-empty one.
      const pick = dates.find((d: any) => d?.type === 3 && d?.certification) || dates.find((d: any) => d?.certification);
      if (typeof r?.iso_3166_1 === 'string' && pick?.certification) certifications[r.iso_3166_1] = String(pick.certification).trim();
    }
  }
  if (kind === 'tv' && Array.isArray(raw?.content_ratings?.results)) {
    for (const r of raw.content_ratings.results) {
      if (typeof r?.iso_3166_1 === 'string' && r?.rating) certifications[r.iso_3166_1] = String(r.rating).trim();
    }
  }
  const videos = (Array.isArray(raw?.videos?.results) ? raw.videos.results : [])
    .filter((v: any) => v?.site === 'YouTube' && typeof v?.key === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(v.key))
    .slice(0, 20)
    .map((v: any) => ({ key: v.key, name: String(v.name || ''), type: String(v.type || ''), official: v.official !== false, lang: v.iso_639_1 || null, publishedAt: v.published_at || null }));
  const logos = (Array.isArray(raw?.images?.logos) ? raw.images.logos : [])
    .filter((l: any) => typeof l?.file_path === 'string')
    .slice(0, 8)
    .map((l: any) => ({ path: l.file_path, lang: l.iso_639_1 || null, votes: Number(l.vote_count) || 0 }));
  const recommendations: ExtrasTitleCard[] = (Array.isArray(raw?.recommendations?.results) ? raw.recommendations.results : [])
    .filter((r: any) => Number.isInteger(r?.id) && (r?.poster_path || r?.backdrop_path))
    .slice(0, 12)
    .map((r: any) => {
      const mediaType: 'movie' | 'tv' = r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : kind;
      const date = mediaType === 'movie' ? r.release_date : r.first_air_date;
      return {
        id: `${mediaType}-${r.id}`,
        title: String(r.title || r.name || 'Untitled'),
        mediaType,
        poster: r.poster_path ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : null,
        releaseDate: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
        voteAverage: typeof r.vote_average === 'number' && r.vote_count > 20 ? r.vote_average : null,
      };
    });
  const imdb = raw?.external_ids?.imdb_id || raw?.imdb_id;
  const tvdb = Number(raw?.external_ids?.tvdb_id);
  return {
    imdbId: typeof imdb === 'string' && /^tt\d+$/.test(imdb) ? imdb : null,
    tvdbId: Number.isInteger(tvdb) && tvdb > 0 ? tvdb : null,
    providers, certifications, videos, logos, recommendations,
  };
}

/** The best trailer: an official YouTube "Trailer" (English or original first), newest first; teasers last. Exported for tests. */
export function pickTrailer(videos: CompactTmdb['videos']): ExtrasTrailer | null {
  const score = (v: CompactTmdb['videos'][number]) =>
    (v.type === 'Trailer' ? 100 : v.type === 'Teaser' ? 40 : 0) + (v.official ? 20 : 0) + (v.lang === 'en' ? 5 : 0) + (/official/i.test(v.name) ? 3 : 0);
  const best = [...videos]
    .filter((v) => v.type === 'Trailer' || v.type === 'Teaser')
    .sort((a, b) => score(b) - score(a) || String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')))[0];
  return best ? { key: best.key, name: best.name, official: best.official } : null;
}

function tmdbConfig(): { base: string; token: string | undefined; language: string } {
  const base = ((process.env.VERCEL ? '' : process.env.TMDB_API_BASE) || 'https://api.themoviedb.org/3').replace(/\/$/, '');
  return { base, token: process.env.TMDB_READ_TOKEN, language: process.env.TMDB_LANGUAGE || '' };
}

async function tmdbExtras(kind: 'movie' | 'tv', numeric: string): Promise<CompactTmdb | null> {
  const { base, token, language } = tmdbConfig();
  return cached<CompactTmdb | null>(
    {
      key: `tmdb:extras:v1:${kind}-${numeric}:${language}`,
      ttlMs: 6 * 60 * 60 * 1000,
      staleMs: 24 * 60 * 60 * 1000,
      timeoutMs: 3500,
      fallback: null,
      requires: ['TMDB_READ_TOKEN'],
    },
    async (signal) => {
      const url = new URL(`${base}/${kind}/${numeric}`);
      url.searchParams.set('append_to_response', ['watch/providers', 'recommendations', 'videos', 'images', 'external_ids', kind === 'movie' ? 'release_dates' : 'content_ratings'].join(','));
      url.searchParams.set('include_image_language', 'en,null');
      if (language) url.searchParams.set('language', language);
      const headers: Record<string, string> = {};
      if (token!.length === 32) url.searchParams.set('api_key', token!);
      else headers.Authorization = `Bearer ${token}`;
      let raw: any;
      try {
        raw = await fetchJson<any>(url.toString(), { signal, headers }, { nullOn404: true });
      } catch (error) {
        // One quick retry for dropped connections (seen as ECONNRESET on some networks), not for HTTP errors.
        if (signal.aborted || (error instanceof Error && /^HTTP /.test(error.message))) throw error;
        raw = await fetchJson<any>(url.toString(), { signal, headers }, { nullOn404: true });
      }
      return raw ? compactTmdbExtras(raw, kind) : null;
    },
  );
}

// ─── Other providers ─────────────────────────────────────────────────────────

const TRAKT_UA = 'CinePulse/2.4 (+https://cinepulse.app)';

async function traktStats(kind: 'movie' | 'tv', imdbId: string): Promise<ExtrasTrakt | null> {
  const clientId = process.env.TRAKT_CLIENT_ID;
  if (!clientId) return null;
  const type = kind === 'tv' ? 'shows' : 'movies';
  const res = await cachedJson<{ watchers?: number; plays?: number; lists?: number; collectors?: number; comments?: number }>({
    provider: 'trakt',
    key: `trakt:stats:${type}:${imdbId}`,
    // Trakt accepts an IMDb id in place of its own id, so no search call is needed.
    url: `https://api.trakt.tv/${type}/${imdbId}/stats`,
    headers: { 'trakt-api-key': clientId, 'trakt-api-version': '2', 'Content-Type': 'application/json', 'User-Agent': TRAKT_UA },
    ttlMs: 12 * 60 * 60 * 1000,
    timeoutMs: 3000,
    staleWhileRevalidate: true,
  });
  const d = res.data;
  if (!d || typeof d.watchers !== 'number') return null;
  return {
    watchers: d.watchers, plays: Number(d.plays) || 0, lists: Number(d.lists) || 0,
    collectors: Number(d.collectors) || 0, comments: Number(d.comments) || 0,
    url: `https://trakt.tv/search/imdb/${imdbId}`,
  };
}

async function omdbRatings(imdbId: string, released: boolean): Promise<ExtrasRatings | null> {
  if (!process.env.OMDB_API_KEY) return null;
  const { getOmdbRatings, getOmdbRatingsCached } = await import('./fetchers/omdb');
  const r = (await getOmdbRatingsCached(imdbId)) ?? (await getOmdbRatings(imdbId, { isReleased: released }));
  if (!r || (r.imdbRating === null && r.rottenTomatoesPct === null && r.metascore === null)) return null;
  return { imdb: r.imdbRating, rottenTomatoes: r.rottenTomatoesPct, metacritic: r.metascore, rated: r.rated, awards: r.awards, imdbUrl: `https://www.imdb.com/title/${imdbId}/` };
}

async function fanartLogo(kind: 'movie' | 'tv', numeric: string, tvdbId: number | null): Promise<string | null> {
  if (!process.env.FANART_API_KEY) return null;
  const { getFanartMovieArtwork, getFanartTvArtwork } = await import('./fetchers/fanart');
  const art = kind === 'movie' ? await getFanartMovieArtwork(numeric) : tvdbId ? await getFanartTvArtwork(tvdbId) : null;
  return art?.titleLogoUrl && /^https:\/\//.test(art.titleLogoUrl) ? art.titleLogoUrl : null;
}

/** Bounded wait: a slow optional source never holds the whole response. */
function soon<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

export function defaultRegion(): string {
  const r = (process.env.TMDB_REGION || 'IN').toUpperCase();
  return /^[A-Z]{2}$/.test(r) ? r : 'IN';
}

async function assemble(id: string, region: string): Promise<TitleExtras> {
  const m = /^(movie|tv)-([1-9][0-9]*)$/.exec(id);
  if (!m) return emptyExtras(id, region);
  const kind = m[1] as 'movie' | 'tv';
  const numeric = m[2];
  const tmdb = await tmdbExtras(kind, numeric);
  const imdbId = tmdb?.imdbId ?? null;
  const [ratings, trakt, fanart, direct] = await Promise.all([
    imdbId ? soon(omdbRatings(imdbId, true), 3500, null) : Promise.resolve(null),
    imdbId ? soon(traktStats(kind, imdbId), 3500, null) : Promise.resolve(null),
    soon(fanartLogo(kind, numeric, tmdb?.tvdbId ?? null), 3500, null),
    soon(import('./fetchers/watchmode').then((w) => w.getWatchmodeDirectSources(numeric, kind, region)), 3500, []),
  ]);
  const regional = tmdb?.providers[region];
  const watch: ExtrasWatch | null = regional || direct.length
    ? {
        region,
        link: regional?.link ?? null,
        flatrate: regional?.flatrate ?? [], free: regional?.free ?? [], ads: regional?.ads ?? [],
        rent: regional?.rent ?? [], buy: regional?.buy ?? [],
        direct: direct.slice(0, 6).map((d) => ({ name: d.name, type: d.type, webUrl: d.webUrl, format: d.format ?? null, price: d.price ?? null })),
      }
    : null;
  return {
    id,
    region,
    certification: tmdb?.certifications[region] || tmdb?.certifications.US || null,
    ratings,
    watch,
    trailer: tmdb ? pickTrailer(tmdb.videos) : null,
    logo: pickLogo(fanart, tmdb),
    trakt,
    moreLikeThis: tmdb?.recommendations ?? [],
    partial: !tmdb,
  };
}

/**
 * TMDB's best logo (English, then most voted) first, else Fanart's. TMDB logos follow the current
 * title; Fanart's can be stale (Avengers: Doomsday still had its "The Kang Dynasty" logo there).
 */
function pickLogo(fanart: string | null, tmdb: CompactTmdb | null): ExtrasLogo | null {
  const best = tmdb?.logos.slice().sort((a, b) => (b.lang === 'en' ? 1 : 0) - (a.lang === 'en' ? 1 : 0) || b.votes - a.votes)[0];
  if (best) return { url: `https://image.tmdb.org/t/p/w500${best.path}`, source: 'tmdb' };
  return fanart ? { url: fanart, source: 'fanart' } : null;
}

/**
 * Just the clear-logo art for a title, for heroes that show many titles (the Home spotlight).
 * Reuses the shared TMDB details cache plus Fanart (films by TMDB id, series by TVDB id), without
 * the ratings / Trakt / Watchmode calls the full extras make. Cached for a week.
 */
export async function titleLogo(id: string): Promise<ExtrasLogo | null> {
  const m = /^(movie|tv)-([1-9][0-9]*)$/.exec(id);
  if (!m) return null;
  const kind = m[1] as 'movie' | 'tv';
  const numeric = m[2]!;
  return cached<ExtrasLogo | null>(
    {
      key: `logo:v2:${id}`,
      ttlMs: 7 * 24 * 60 * 60 * 1000,
      staleMs: 30 * 24 * 60 * 60 * 1000,
      timeoutMs: 5000,
      fallback: null,
      // No logo yet (common for new releases): look again in 12 hours, not a week.
      isEmpty: (x) => x === null,
      negativeTtlMs: 12 * 60 * 60 * 1000,
    },
    async () => {
      const tmdb = await tmdbExtras(kind, numeric);
      const fanart = await soon(fanartLogo(kind, numeric, tmdb?.tvdbId ?? null), 3500, null);
      return pickLogo(fanart, tmdb);
    },
  );
}

export async function titleExtras(id: string, region?: string): Promise<TitleExtras> {
  const r = region && /^[A-Z]{2}$/.test(region) ? region : defaultRegion();
  if (!/^(movie|tv)-[1-9][0-9]*$/.test(id)) return emptyExtras(id, r);
  return cached<TitleExtras>(
    {
      key: `extras:v3:${id}:${r}`,
      ttlMs: 60 * 60 * 1000,
      staleMs: 23 * 60 * 60 * 1000,
      // Each source has its own bounded wait; this is the overall ceiling.
      timeoutMs: 6000,
      fallback: emptyExtras(id, r),
      // A partial result (TMDB block missing) is retried after 5 minutes, not an hour.
      isEmpty: (x) => x.partial,
      negativeTtlMs: 5 * 60 * 1000,
    },
    () => assemble(id, r),
  );
}

// ─── "Buzzing now": what Trakt users are watching right now ──────────────────

export interface BuzzingItem { id: string; title: string; mediaType: 'movie' | 'tv'; poster: string | null; backdrop: string | null; watchers: number; releaseDate: string | null; genres: string[] }

type TraktTrending = Array<{ watchers?: number; movie?: { title?: string; ids?: { tmdb?: number } }; show?: { title?: string; ids?: { tmdb?: number } } }>;

/** Interleaves Trakt film + series trending lists by live watchers. Exported for tests. */
export function mergeTrending(movies: TraktTrending | null, shows: TraktTrending | null, limit: number): Array<{ id: string; watchers: number; title: string }> {
  const rows: Array<{ id: string; watchers: number; title: string }> = [];
  for (const [list, kind] of [[movies, 'movie'], [shows, 'tv']] as const) {
    for (const e of Array.isArray(list) ? list : []) {
      const media = kind === 'movie' ? e.movie : e.show;
      const tmdb = Number(media?.ids?.tmdb);
      if (!Number.isInteger(tmdb) || tmdb <= 0) continue;
      rows.push({ id: `${kind}-${tmdb}`, watchers: Math.max(0, Number(e.watchers) || 0), title: String(media?.title || '') });
    }
  }
  const seen = new Set<string>();
  return rows.sort((a, b) => b.watchers - a.watchers).filter((r) => !seen.has(r.id) && seen.add(r.id)).slice(0, limit);
}

export async function buzzingNow(limit = 12): Promise<BuzzingItem[]> {
  const n = Math.max(4, Math.min(20, Math.floor(limit) || 12));
  return cached<BuzzingItem[]>(
    {
      key: `trakt:buzzing:v1:${n}`,
      ttlMs: 30 * 60 * 1000,
      staleMs: 6 * 60 * 60 * 1000,
      timeoutMs: 5000,
      fallback: [],
      requires: ['TRAKT_CLIENT_ID', 'TMDB_READ_TOKEN'],
      negativeTtlMs: 10 * 60 * 1000,
    },
    async () => {
      const headers = { 'trakt-api-key': process.env.TRAKT_CLIENT_ID!, 'trakt-api-version': '2', 'Content-Type': 'application/json', 'User-Agent': TRAKT_UA };
      const get = (type: 'movies' | 'shows') => cachedJson<TraktTrending>({ provider: 'trakt', key: `trakt:trending:${type}:${n}`, url: `https://api.trakt.tv/${type}/trending?limit=${n}`, headers, ttlMs: 30 * 60 * 1000, timeoutMs: 3000 });
      const [movies, shows] = await Promise.all([get('movies'), get('shows')]);
      const top = mergeTrending(movies.data, shows.data, n + 4);
      // titleById is cached (and de-duplicated here), so this is cold at most once an hour.
      const details = await Promise.allSettled(top.map((t) => sharedTitle(t.id)));
      const items: BuzzingItem[] = [];
      top.forEach((t, i) => {
        const d = details[i];
        if (d.status !== 'fulfilled' || !(d.value.poster || d.value.backdrop)) return;
        items.push({ id: t.id, title: d.value.title, mediaType: d.value.mediaType, poster: d.value.poster, backdrop: d.value.backdrop, watchers: t.watchers, releaseDate: d.value.releaseDate, genres: d.value.genres.slice(0, 2) });
      });
      return items.slice(0, n);
    },
  );
}
