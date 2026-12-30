import demoMetadata from './demo-catalog.json';
import type { CatalogHealth, CatalogResponse, CatalogOrdering, MediaType, Title, WatchProvider, WatchProviderInfo, Person, PersonCredit, SeriesStatus } from './types';
import { bad, HttpError, notFound, upstream } from './errors';
import { cacheGet, cacheSet } from './db';
import { isReleased, isValidDate } from './eligibility';

// This projection intentionally carries metadata only. The original catalog's
// synthetic scores, trend lines, popularity and discussion counts are omitted.
const DEMO = demoMetadata as [string,string,MediaType,string[],string,string|null,string,string,string][];

function today(): string {
  const now = new Date();
  return [now.getUTCFullYear(), String(now.getUTCMonth() + 1).padStart(2, '0'), String(now.getUTCDate()).padStart(2, '0')].join('-');
}
function normalizedDate(value: unknown): string | null {
  return typeof value === 'string' && isValidDate(value) ? value : null;
}
function titleStatus(date: string | null): Title['status'] {
  if (!date) return 'unknown';
  return isReleased(date) ? 'released' : 'upcoming';
}
function parseRuntime(value: string): number | null {
  const h = /([0-9]+)h/.exec(value)?.[1]; const m = /([0-9]+)m/.exec(value)?.[1];
  return h || m ? Number(h || 0) * 60 + Number(m || 0) : null;
}
function demoTitle(row: typeof DEMO[number]): Title {
  const [id,title,mediaType,genres,releaseDate,runtime,tagline,overview,director] = row;
  const asset = id;
  const date = normalizedDate(releaseDate);
  return { id:`demo-${id}`, source:'demo', mediaType, title, overview, tagline,
    poster:`/assets/${asset}.webp`, backdrop:id === 'dunes' ? '/assets/hero.webp' : `/assets/${asset}.webp`,
    releaseDate:date, releaseDateSource:'fictional-demo-date', releaseDateRegion:null, genres:[...genres], runtime: runtime ? parseRuntime(runtime) : null, seasons:null,
    status:titleStatus(date), voteAverage:null, voteCount:0,
    popularity:null, cast:[], trailerKey:null, director, budget:null, revenue:null };
}
// Rebuild the small projection on access so status never becomes stale when a
// long-running server crosses a release date.
function loadDemo(): Title[] { return DEMO.map(demoTitle); }
function mode(): 'demo'|'tmdb' { return process.env.CATALOG_MODE === 'tmdb' ? 'tmdb' : 'demo'; }
function validId(id: string): boolean { return /^demo-[a-z0-9-]+$/.test(id) || /^(movie|tv)-[1-9][0-9]*$/.test(id); }
export function validateTitleId(id: string): void { if (!validId(id)) throw notFound('Unknown title'); }
/** True when the id can be opened in the current catalog (e.g. old demo ids are not, in TMDB mode). */
export function titleIdAvailable(id: string): boolean {
  if (typeof id !== 'string' || !validId(id)) return false;
  return mode() === 'tmdb' ? !id.startsWith('demo-') : id.startsWith('demo-');
}
function assertModeForId(id: string): void {
  if (mode() === 'demo' && !id.startsWith('demo-')) throw notFound('Title is unavailable in demo mode');
  if (mode() === 'tmdb' && id.startsWith('demo-')) throw notFound('Title is unavailable in TMDB mode');
}

function config() { return { token: process.env.TMDB_READ_TOKEN, region: process.env.TMDB_REGION || 'IN', language: process.env.TMDB_LANGUAGE || '' }; }
const HEALTH_TIMEOUT_MS = 8_000;
const MAX_REQUEST_TIME_MS = 12_000;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 2_000;
class TmdbResponseError extends Error {
  constructor(public readonly code: number, public readonly retryAfterMs: number | null = null) { super('TMDB request failed'); }
}
function transientStatus(status: number): boolean { return status === 408 || status === 425 || status === 429 || status >= 500; }
function retryAfter(response: Response): number | null {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}
function retryDelay(attempt: number, retryAfterMs: number | null): number {
  // Provider instructions win, but a malformed/absurd instruction can never
  // make a browser request wait unboundedly.
  return Math.min(MAX_RETRY_DELAY_MS, retryAfterMs ?? Math.min(1_000, 100 * (2 ** attempt)));
}
function sanitizeTmdbError(error: unknown): never {
  // TMDB's own 404 means the title really doesn't exist; anything else is an upstream failure.
  if (error instanceof TmdbResponseError) throw error.code === 404 ? notFound('Title not found') : upstream('TMDB request failed');
  throw error;
}
function validPath(path: string): boolean {
  return /^[a-z]+(?:\/[0-9]+)?(?:\/[a-z0-9_-]+)*(?:\/[a-z0-9_-]+)?$/.test(path);
}
// Concurrent identical TMDB reads (a title view, its score card and its forecast all asking
// for one title at once) share one request instead of racing N copies into TMDB's rate limit.
const tmdbInflight = new Map<string, Promise<any>>();
function tmdb(path: string, params: Record<string,string|number> = {}): Promise<any> {
  const key = `${path}?${JSON.stringify(params)}`;
  const running = tmdbInflight.get(key);
  if (running) return running;
  const p = tmdbOnce(path, params);
  tmdbInflight.set(key, p);
  const clear = () => { if (tmdbInflight.get(key) === p) tmdbInflight.delete(key); };
  p.then(clear, clear);
  return p;
}
async function tmdbOnce(path: string, params: Record<string,string|number> = {}): Promise<any> {
  const {token, region} = config();
  if (!token) throw upstream('TMDB mode requires TMDB_READ_TOKEN');
  // Paths are assembled only from the allowlisted route fragments below.
  if (!validPath(path)) throw upstream('TMDB request failed');
  // TMDB_API_BASE points at a mock TMDB for offline end-to-end tests; never set it in production.
  const base = (process.env.VERCEL ? '' : process.env.TMDB_API_BASE) || 'https://api.themoviedb.org/3';
  const url = new URL(`${base.replace(/\/$/, '')}/${path}`);
  for (const [key,value] of Object.entries({...params, region, ...(config().language ? {language:config().language} : {})})) url.searchParams.set(key, String(value));
  
  // v3 API keys are 32 chars long. v4 Read Access Tokens are much longer JWTs.
  const isV3Key = token.length === 32;
  if (isV3Key) {
    url.searchParams.set('api_key', token);
  }

  const deadline = Date.now() + MAX_REQUEST_TIME_MS;
  let lastError: unknown = new TmdbResponseError(503);
  for (let attempt = 0; attempt < MAX_ATTEMPTS && Date.now() < deadline; attempt += 1) {
    const remaining = Math.max(1, Math.min(HEALTH_TIMEOUT_MS, deadline - Date.now()));
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, remaining);
    try {
      let response: Response;
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (!isV3Key) headers.Authorization = `Bearer ${token}`;
        response = await fetch(url, {headers, signal:controller.signal, cache:'no-store'});
      } catch (error) {
        if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
          lastError = upstream('TMDB request timed out');
          if (attempt + 1 < MAX_ATTEMPTS && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, retryDelay(attempt, null)));
            continue;
          }
          throw lastError;
        }
        lastError = upstream('TMDB request failed');
        if (attempt + 1 < MAX_ATTEMPTS && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, retryDelay(attempt, null))); continue; }
        throw lastError;
      }
      if (response.ok) {
        try { return await response.json(); } catch { throw upstream('TMDB returned invalid data'); }
      }
      const retry = new TmdbResponseError(response.status, retryAfter(response));
      // Do not retry earlier than a long Retry-After. Return a safe error instead of holding the UI open.
      if (retry.retryAfterMs !== null && retry.retryAfterMs > MAX_RETRY_DELAY_MS) throw upstream('TMDB is rate limited or temporarily unavailable; please try again later');
      if (!transientStatus(response.status) || attempt + 1 >= MAX_ATTEMPTS) throw retry;
      lastError = retry;
      const delay = retryDelay(attempt, retry.retryAfterMs);
      if (Date.now() + delay >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, delay));
    } catch (error) {
      if (error instanceof HttpError) {
        // Network errors are already safe generic upstream errors. A timeout
        // is not retried after an attempt consumed its full timeout budget.
        if (error.message === 'TMDB request timed out') throw error;
        throw error;
      }
      if (error instanceof TmdbResponseError) {
        lastError = error;
        if (!transientStatus(error.code) || attempt + 1 >= MAX_ATTEMPTS) throw error;
        continue;
      }
      throw upstream('TMDB request failed');
    } finally { clearTimeout(timer); }
  }
  if (lastError instanceof HttpError) throw lastError;
  throw lastError;
}

type HealthSignature = string;
let healthSignature: HealthSignature | null = null;
let health: CatalogHealth = {status:'unavailable', checkedAt:null, message:'Demo mode is active; live TMDB data is not requested.'};
let healthCheck: Promise<CatalogHealth> | null = null;
function signature(): HealthSignature { const {token,region}=config(); return `${mode()}:${token ? 'configured' : 'missing'}:${region}`; }
function syncHealth(): void {
  const next = signature();
  if (next === healthSignature) return;
  healthSignature = next;
  if (mode() !== 'tmdb') health = {status:'unavailable',checkedAt:null,message:'Demo mode is active; live TMDB data is not requested.'};
  else if (!config().token) health = {status:'unavailable',checkedAt:null,message:'TMDB mode is configured without a read access token.'};
  else health = {status:'configured',checkedAt:null,message:'TMDB read access token is present; reachability has not been checked.'};
}
export function catalogHealth(): CatalogHealth { syncHealth(); return {...health}; }
function healthFailure(error: unknown): string {
  if (error instanceof HttpError && error.message.includes('requires')) return 'TMDB read access token is missing.';
  if (error instanceof TmdbResponseError && (error.code === 401 || error.code === 403)) return 'TMDB rejected the configured read access token.';
  if (error instanceof HttpError && error.message.includes('timed out')) return 'TMDB did not respond before the bounded timeout.';
  return 'TMDB is currently unavailable; try again later.';
}
export async function checkCatalogHealth(force = false): Promise<CatalogHealth> {
  syncHealth();
  if (mode() !== 'tmdb' || !config().token) return catalogHealth();
  if (!force && (health.status === 'verified' || (health.status === 'unavailable' && health.checkedAt))) return catalogHealth();
  if (healthCheck) return healthCheck;
  health = {status:'checking',checkedAt:health.checkedAt,message:'Checking TMDB reachability…'};
  healthCheck = (async () => {
    try {
      const data=await tmdb('configuration');
      if (!data?.images || typeof (data.images.secure_base_url || data.images.base_url)!=='string') throw upstream('TMDB returned invalid configuration data');
      health = {status:'verified',checkedAt:new Date().toISOString(),message:'TMDB is reachable with the configured token.'};
    } catch (error) {
      health = {status:'unavailable',checkedAt:new Date().toISOString(),message:healthFailure(error)};
    } finally { healthCheck = null; }
    return catalogHealth();
  })();
  return healthCheck;
}
export function catalogConfig(): {mode:'demo'|'tmdb'; region:string; message:string; health:CatalogHealth} {
  const currentMode=mode();
  return {mode:currentMode,region:config().region,health:catalogHealth(),message:currentMode==='tmdb'
    ? 'Catalog uses TMDB server-side. Health is based on the last bounded reachability check, not token presence alone.'
    : 'Demo catalog; titles are fictional and community/forecast data comes from this installation.'};
}

 type GenreMap = Map<number,string>;
function cacheKey(s: string): string { return `catalog:v3:${mode()}:${process.env.TMDB_REGION || 'IN'}:${process.env.TMDB_LANGUAGE || ''}:${s}`; }
async function genreMap(kind: MediaType): Promise<GenreMap> {
  const key = cacheKey(`genre-map:${kind}`); const cached = (await cacheGet<[number,string][]>(key));
  if (cached) return new Map(cached);
  let data:any; try { data = await tmdb(`genre/${kind}/list`); } catch (error) { return sanitizeTmdbError(error); }
  if (!Array.isArray(data?.genres)) throw upstream('TMDB returned invalid genre data');
  const entries: [number,string][] = Array.isArray(data?.genres) ? data.genres
    .filter((g:any) => Number.isInteger(g?.id) && typeof g?.name === 'string')
    .map((g:any) => [Number(g.id),String(g.name)]) : [];
  (await cacheSet(key, entries, 86_400_000)); return new Map(entries);
}
async function namesFor(kind: MediaType): Promise<string[]> { return Array.from((await genreMap(kind)).values()).sort((a,b)=>a.localeCompare(b)); }

function mappedTmdb(raw: any, mediaType: MediaType, genreNames?: GenreMap): Title {
  const rawDate = mediaType === 'movie' ? raw.release_date : raw.first_air_date;
  const date = normalizedDate(rawDate);
  const genres = Array.isArray(raw.genre_ids) ? raw.genre_ids.map((n:any) => genreNames?.get(Number(n))).filter((x:unknown): x is string => typeof x === 'string').slice(0,5)
    : (Array.isArray(raw.genres) ? raw.genres.map((g:any)=>String(g.name)).filter(Boolean).slice(0,5) : []);
  const id = `${mediaType}-${Number(raw.id)}`;
  const releaseDateSource = mediaType === 'movie' ? 'tmdb-primary-release-date' : 'tmdb-first-air-date';
  return {id,source:'tmdb',mediaType,title:String(raw.title || raw.name || 'Untitled'),overview:typeof raw.overview==='string'?raw.overview:'',tagline:typeof raw.tagline==='string'?raw.tagline:'',poster:raw.poster_path?`https://image.tmdb.org/t/p/w500${raw.poster_path}`:null,backdrop:raw.backdrop_path?`https://image.tmdb.org/t/p/w1280${raw.backdrop_path}`:null,releaseDate:date,releaseDateSource,releaseDateRegion:config().region,genres,runtime:typeof raw.runtime==='number'?raw.runtime:null,seasons:typeof raw.number_of_seasons==='number'?raw.number_of_seasons:null,status:titleStatus(date),voteAverage:typeof raw.vote_average==='number'?raw.vote_average:null,voteCount:typeof raw.vote_count==='number'?raw.vote_count:0,popularity:typeof raw.popularity==='number'?raw.popularity:null,cast:[],trailerKey:null,director:null,budget:null,revenue:null};
}

/**
 * Orders mixed film + series search results by how well the title matches, then by how well known
 * the title is — so "The Bear" puts the hit series beside the 1989 film instead of after every film.
 */
export function rankSearchResults(items: Title[], query: string): Title[] {
  const norm = (v: string) => v.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
  const q = norm(query);
  const score = (t: Title, i: number) => {
    const name = norm(t.title);
    let s = 0;
    if (name === q) s += 400;
    else if (name.startsWith(`${q} `) || name.startsWith(q)) s += 300;
    else if (name.includes(q)) s += 120;
    s += Math.log10(1 + (t.popularity ?? 0)) * 60;
    s += Math.log10(1 + (t.voteCount ?? 0)) * 50; // popularity and votes together mark well-known titles
    return s - i * 0.01; // keep the provider's order as the tie-breaker
  };
  return items.map((t, i) => ({ t, s: score(t, i) })).sort((a, b) => b.s - a.s).map((x) => x.t);
}

/** Maps TMDB's tv `status` ("Returning Series", "Ended", ...) to a short enum. */
export function seriesStatus(raw: unknown): SeriesStatus | null {
  switch (typeof raw === 'string' ? raw.toLowerCase() : '') {
    case 'returning series': return 'returning';
    case 'ended': return 'ended';
    case 'canceled': case 'cancelled': return 'canceled';
    case 'in production': return 'in-production';
    case 'planned': case 'pilot': return 'planned';
    default: return null;
  }
}
export async function titleById(id: string): Promise<Title> {
  validateTitleId(id); assertModeForId(id);
  if (id.startsWith('demo-')) { const found = loadDemo().find(x => x.id === id); if (!found) throw notFound('Unknown title'); return found; }
  const key = cacheKey(`title:${id}`); const cached = (await cacheGet<Title>(key));
  if (cached) { const copy={...cached, genres:[...cached.genres], cast:[...cached.cast]}; copy.status=titleStatus(copy.releaseDate); return copy; }
  const [kind,numeric] = id.split('-');
  let raw:any; try { raw = await tmdb(`${kind}/${numeric}`, {append_to_response:'credits,videos,external_ids'}); } catch (error) { return sanitizeTmdbError(error); }
  // Details responses carry named genres directly; list responses use the
  // media-specific genre map above. Avoid an unnecessary extra API request for
  // a details lookup while preserving dynamic list mapping.
  if (!raw || Number(raw.id)!==Number(numeric)) throw upstream('TMDB returned invalid title data');
  const title = mappedTmdb(raw, kind as MediaType, Array.isArray(raw?.genres) ? undefined : await genreMap(kind as MediaType));
  title.cast = Array.isArray(raw.credits?.cast) ? raw.credits.cast.slice(0,10).map((c:any)=>({id:Number(c.id),name:String(c.name),character:String(c.character||''),profile:c.profile_path?`https://image.tmdb.org/t/p/w185${c.profile_path}`:null})) : [];
  const dir = Array.isArray(raw.credits?.crew) ? raw.credits.crew.find((c:any)=>c.job==='Director') : null;
  title.director = dir ? String(dir.name) : null;
  title.directorId = dir && Number.isInteger(dir.id) ? Number(dir.id) : null;
  title.trailerKey = Array.isArray(raw.videos?.results) ? raw.videos.results.find((v:any)=>v.site==='YouTube' && v.type==='Trailer')?.key || null : null;
  title.budget = typeof raw.budget === 'number' && raw.budget > 0 ? raw.budget : null;
  title.revenue = typeof raw.revenue === 'number' && raw.revenue > 0 ? raw.revenue : null;
  title.imdbId = raw.external_ids?.imdb_id || (typeof raw.imdb_id === 'string' ? raw.imdb_id : null);
  if (kind === 'tv') title.seriesStatus = seriesStatus(raw.status);
  (await cacheSet(key,title,3_600_000)); return title;
}

export async function genres(media: 'all'|'movie'|'tv'): Promise<{genres:string[]}> {
  if (mode() !== 'tmdb') return {genres:Array.from(new Set(loadDemo().flatMap(x=>x.genres))).sort((a,b)=>a.localeCompare(b))};
  const key = cacheKey(`genres:${media}`); const cached = (await cacheGet<string[]>(key)); if (cached) return {genres:cached};
  const kinds: MediaType[] = media === 'all' ? ['movie','tv'] : [media];
  const values = new Set<string>(); for (const kind of kinds) for (const name of await namesFor(kind)) values.add(name);
  const result = Array.from(values).sort((a,b)=>a.localeCompare(b)); (await cacheSet(key,result,86_400_000)); return {genres:result};
}

function pageNumber(page:number): number { if (!Number.isInteger(page) || page < 1 || page > 500) throw bad('page is invalid'); return page; }
function normalName(value:string): string { return value.trim().toLocaleLowerCase(); }
async function genreId(kind: MediaType, name:string): Promise<number|null> {
  const map=await genreMap(kind); const wanted=normalName(name); for (const [id,label] of map) if (normalName(label)===wanted) return id; return null;
}

type Source = {results:any[];total_pages:number;total_results:number};
function emptySource(): Source { return {results:[],total_pages:1,total_results:0}; }
function sourceData(value: any): Source {
  if (!value || !Array.isArray(value.results)) throw upstream('TMDB returned invalid catalog data');
  return {results:value.results,total_pages:Number.isInteger(value.total_pages)&&value.total_pages>0?value.total_pages:1,total_results:Number.isInteger(value.total_results)&&value.total_results>=0?value.total_results:value.results.length};
}
function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join('-');
}
/** How far ahead the Open calls desk looks for titles still taking forecasts. */
export const OPEN_CALL_WINDOW_DAYS = 120;
/** How far ahead the release calendar / Upcoming collection looks. */
export const UPCOMING_WINDOW_DAYS = 180;
/** A call is open until release day (UTC); undated titles have no window. */
export function callIsOpen(releaseDate: string | null | undefined, nowMs = Date.now()): boolean {
  if (!releaseDate || !isValidDate(releaseDate)) return false;
  return Date.parse(`${releaseDate}T00:00:00Z`) > nowMs;
}
/** Upcoming feed: drop titles TMDB matched on a later season or regional date but whose own date has passed; order by date. */
export function upcomingInWindow(items: Title[], todayIso = today()): Title[] {
  return sortBySoonestClose(items.filter(x=>!x.releaseDate || x.releaseDate>=todayIso));
}
/** Open calls first, soonest close first. */
export function sortBySoonestClose(items: Title[]): Title[] {
  return [...items].sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));
}
function daysAheadIso(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join('-');
}

async function fetchSource(kind: MediaType, query: {collection:'trending'|'upcoming'|'top'|'now-playing';search?:string;genre?:string;page:number;year?:number;minRating?:number;sortBy?:string;language?:string;window?:'open'}): Promise<Source> {
  const params:Record<string,string|number>={page:query.page}; let path:string;
  if (query.search) {
    path=`search/${kind}`; params.query=query.search.trim(); params.include_adult='false';
    // "Dune 1984": honour the year on searches too.
    if (query.year) { if (kind==='movie') params.primary_release_year=query.year; else params.first_air_date_year=query.year; }
  }
  else if (query.collection==='trending') path=`trending/${kind}/week`;
  else if (query.collection==='top') path=`${kind}/top_rated`;
  else if (query.collection==='now-playing' && kind==='movie') path=`movie/now_playing`;
  else if (query.collection==='now-playing') path=`tv/on_the_air`;
  else path=`discover/${kind}`;
  if (!query.search && query.genre) {
    const id=await genreId(kind,query.genre); if (id===null) return emptySource();
    path=`discover/${kind}`; params.sort_by=query.collection==='top'?'vote_average.desc':'popularity.desc';
    params.with_genres=id;
    if(query.collection==='top')params['vote_count.gte']=kind==='movie'?200:50;
  }
  // Track M2: Language filter support (with_original_language)
  if (!query.search && query.language) {
    path=`discover/${kind}`;
    params.with_original_language=query.language;
    if (!params.sort_by) params.sort_by='popularity.desc';
  }
  // Advanced discover filters
  if (!query.search && query.year) {
    path=`discover/${kind}`;
    if (kind==='movie') params.primary_release_year=query.year; else params.first_air_date_year=query.year;
  }
  if (!query.search && query.minRating) { path=`discover/${kind}`; params['vote_average.gte']=query.minRating; params['vote_count.gte']=kind==='movie'?50:20; }
  if (!query.search && query.sortBy) { path=`discover/${kind}`; params.sort_by=query.sortBy; }
  if (!query.search && query.collection==='upcoming' && query.window==='open') {
    // Open calls: forecasts lock on release day (UTC), so start tomorrow. Take the
    // most-followed titles in the next OPEN_CALL_WINDOW_DAYS; the caller orders
    // them by soonest close (an ascending-date sort would surface only obscure
    // same-day releases).
    const prefix=kind==='tv' ? 'first_air_date' : 'primary_release_date';
    params[`${prefix}.gte`]=daysAheadIso(1); params[`${prefix}.lte`]=daysAheadIso(OPEN_CALL_WINDOW_DAYS);
    params.sort_by='popularity.desc';
  } else if (!query.search && query.collection==='upcoming') {
    // Release calendar / "Upcoming": the most-followed titles from today to
    // UPCOMING_WINDOW_DAYS out; catalog() orders each page by release date.
    // (An ascending-date sort returned only the hundreds of obscure titles dated
    // today, e.g. every 1 Dec advent-calendar series, so the calendar showed one
    // day with 40 releases and nothing after it.)
    const prefix=kind==='tv' ? 'first_air_date' : 'primary_release_date';
    params[`${prefix}.gte`]=today(); params[`${prefix}.lte`]=daysAheadIso(UPCOMING_WINDOW_DAYS);
    if (!query.sortBy) params.sort_by='popularity.desc';
  }
  if (!query.search && query.collection==='now-playing' && kind==='movie' && path==='discover/movie' && !query.year) {
    params['with_release_type'] = '2|3';
    params['primary_release_date.gte'] = daysAgoIso(45);
    params['primary_release_date.lte'] = daysAheadIso(3);
    if (!params.sort_by) params.sort_by = 'popularity.desc';
  }
  try { return sourceData(await tmdb(path,params)); }
  catch (error) {
    // TMDB rejects pages beyond a source's individual total with 400. A
    // mixed movie+TV page should still be valid when only one source ran out.
    if (error instanceof TmdbResponseError && error.code === 400 && query.page > 1) return emptySource();
    return sanitizeTmdbError(error);
  }
}
function sourceItems(source:Source, kind:MediaType, names?:GenreMap): Title[] {
  return (Array.isArray(source.results)?source.results:[]).flatMap((raw:any) => {
    if (!raw || !Number.isInteger(Number(raw.id))) return [];
    const actual=(raw.media_type==='movie'||raw.media_type==='tv') ? raw.media_type : kind;
    return actual===kind || (kind==='movie'&&actual==='movie') || (kind==='tv'&&actual==='tv') ? [mappedTmdb(raw,actual,names)] : [];
  });
}
function resultMeta(modeValue:'demo'|'tmdb', query: {media:'all'|'movie'|'tv';collection:'trending'|'upcoming'|'top'|'now-playing';search?:string}, scope: CatalogResponse['totalResultsScope'], complete:boolean, ordering:CatalogOrdering, completeness:CatalogResponse['completeness']): Pick<CatalogResponse,'mode'|'totalResultsScope'|'totalResultsComplete'|'ordering'|'searchSemantics'|'completeness'> {
  return {mode:modeValue,totalResultsScope:scope,totalResultsComplete:complete,ordering,searchSemantics:query.search?'all-matching-titles':undefined,completeness};
}

export async function catalog(query: {media:'all'|'movie'|'tv',collection:'trending'|'upcoming'|'top'|'now-playing',search?:string,genre?:string,page:number,year?:number,minRating?:number,sortBy?:string,language?:string,window?:'open'}): Promise<CatalogResponse> {
  const page=pageNumber(query.page); const search=query.search?.trim() || undefined;
  if (search && query.genre) throw bad('Search and genre cannot be combined; clear search to browse by genre');
  const openWindow=query.collection==='upcoming' && query.window==='open' && !search;
  // Upcoming pages come back by popularity within a date window; list them by release date.
  const upcomingFeed=query.collection==='upcoming' && !search;
  const normalizedQuery={...query,search,window:openWindow?'open' as const:undefined};
  const catalogMode=mode();
  if (catalogMode === 'demo') {
    let items=loadDemo().filter(x=>query.media==='all'||x.mediaType===query.media);
    if (query.collection==='upcoming' && !search) items=items.filter(x=>x.status==='upcoming');
    if (openWindow) items=sortBySoonestClose(items.filter(x=>callIsOpen(x.releaseDate)));
    if (query.collection==='now-playing' && !search) items=items.filter(x=>x.mediaType==='movie' && x.status==='released');
    if (search) { const term=search.toLocaleLowerCase(); items=items.filter(x=>`${x.title} ${x.overview}`.toLocaleLowerCase().includes(term)); }
    if (query.genre) items=items.filter(x=>x.genres.some(g=>normalName(g)===normalName(query.genre!)));
    const pageSize=12,totalResults=items.length,totalPages=Math.max(1,Math.ceil(totalResults/pageSize)),safePage=Math.min(page,totalPages);
    return {items:items.slice((safePage-1)*pageSize,safePage*pageSize),page:safePage,totalPages,totalResults,...resultMeta('demo',normalizedQuery,'complete-local',true,search?'demo-filter-order':'demo-source-order','complete-local')};
  }
  if (query.genre) {
    const available=await genres(query.media); if (!available.genres.some(x=>normalName(x)===normalName(query.genre!))) throw bad('Unknown genre');
  }
  // `feed` versions the upcoming query so pages cached under the old date-ascending feed are not reused.
  // "withpop": list items now carry TMDB popularity (the Hype Radar reads it); older cached lists did not.
  const key=cacheKey(`catalog:withpop:${JSON.stringify({...normalizedQuery,page,...(upcomingFeed?{feed:'popular-window-v2'}:{})})}`);
  const cached=(await cacheGet<CatalogResponse>(key));
  if (cached) {
    if (page === 1 && !search && cached.items && cached.items.length < 24 && cached.totalPages > 1) {
      // Incomplete page 1 cache (e.g. 20 items instead of 24) must be bypassed to top up to 24
    } else {
      return cached;
    }
  }
  let items:Title[]=[]; let totalPages=1,totalResults=0;
  let meta: Pick<CatalogResponse,'totalResultsScope'|'totalResultsComplete'|'ordering'|'searchSemantics'|'completeness'>;
  if (query.media==='all' && query.collection==='trending' && !search && !query.genre && !query.language) {
    const movieMap=await genreMap('movie'),tvMap=await genreMap('tv');
    let data:Source;
    let nextData:Source|null=null;
    try {
      const [res1, res2] = await Promise.all([
        tmdb('trending/all/week',{page}),
        tmdb('trending/all/week',{page: page + 1}).catch(()=>null)
      ]);
      data=sourceData(res1);
      if (res2) nextData=sourceData(res2);
    } catch (error) { return sanitizeTmdbError(error); }
    // trending/all also contains people; only media records are titles. TMDB's
    // total_results includes people, so report only this page's retained title
    // count rather than presenting that provider total as a title total.
    items=data.results.flatMap((raw:any)=>raw?.media_type==='movie'?[mappedTmdb(raw,'movie',movieMap)]:raw?.media_type==='tv'?[mappedTmdb(raw,'tv',tvMap)]:[]);
    totalPages=data.total_pages; totalResults=items.length;
    meta={totalResultsScope:'loaded-page-titles',totalResultsComplete:false,ordering:'provider-page-order',completeness:'loaded-page-titles'};
    // When a page has fewer than 24 items and more pages exist, top up from concurrently fetched nextData to complete the 6-column grid (24 items = 4 full rows of 6)
    if (items.length < 24 && nextData && data.total_pages > page) {
      const nextItems = nextData.results.flatMap((raw: any) =>
        raw?.media_type === 'movie' ? [mappedTmdb(raw, 'movie', movieMap)] :
        raw?.media_type === 'tv' ? [mappedTmdb(raw, 'tv', tvMap)] : []
      );
      for (const item of nextItems) {
        if (items.length >= 24) break;
        if (!items.some(x => x.id === item.id)) {
          items.push(item);
        }
      }
      totalResults = items.length;
    }
  } else if (query.media==='all' && query.collection==='now-playing' && !search) {
    // Movie theaters play films, not TV soap operas (`tv/on_the_air`), so keep 'In Theaters' strictly theatrical when Everything is selected.
    const [source, nextSource] = await Promise.all([
      fetchSource('movie',{collection:query.collection,search,genre:query.genre,page,year:query.year,minRating:query.minRating,sortBy:query.sortBy,language:query.language}),
      fetchSource('movie',{collection:query.collection,search,genre:query.genre,page:page+1,year:query.year,minRating:query.minRating,sortBy:query.sortBy,language:query.language}).catch(()=>null)
    ]);
    items=sourceItems(source,'movie',await genreMap('movie')); totalPages=Math.max(1,Number(source.total_pages||1)); totalResults=Math.max(0,Number(source.total_results||items.length));
    meta={totalResultsScope:'provider-total',totalResultsComplete:true,ordering:'provider-page-order',completeness:'provider-paginated'};
    if (items.length < 24 && nextSource && totalPages > page) {
      const nextItems = sourceItems(nextSource, 'movie', await genreMap('movie'));
      for (const item of nextItems) {
        if (items.length >= 24) break;
        if (!items.some(x => x.id === item.id)) items.push(item);
      }
      totalResults = items.length;
    }
  } else if (query.media==='all') {
    const kinds:MediaType[]=['movie','tv'];
    const sources=await Promise.all(kinds.map(kind=>fetchSource(kind,{collection:query.collection,search,genre:query.genre,page,year:query.year,minRating:query.minRating,sortBy:query.sortBy,language:query.language,window:normalizedQuery.window})));
    const maps=await Promise.all(kinds.map(kind=>genreMap(kind)));
    items=sources.flatMap((source,i)=>sourceItems(source,kinds[i],maps[i]));
    // A combined search lists films and series together by relevance (not all films, then all series).
    if (search) items=rankSearchResults(items, search);
    if (openWindow) items=sortBySoonestClose(items.filter(x=>callIsOpen(x.releaseDate)));
    else if (upcomingFeed) items=upcomingInWindow(items);
    totalPages=Math.max(1,...sources.map(s=>Math.max(1,Number(s.total_pages||1)))); totalResults=sources.reduce((n,s)=>n+Math.max(0,Number(s.total_results||0)),0);
    meta={totalResultsScope:'mixed-provider-totals',totalResultsComplete:true,ordering:upcomingFeed&&!openWindow?'popular-in-window-by-date':'mixed-source-page-order',completeness:'mixed-provider-pages'};
  } else {
    const kind=query.media;
    const [source, nextSource] = await Promise.all([
      fetchSource(kind,{collection:query.collection,search,genre:query.genre,page,year:query.year,minRating:query.minRating,sortBy:query.sortBy,language:query.language,window:normalizedQuery.window}),
      (!search && query.collection !== 'upcoming')
        ? fetchSource(kind,{collection:query.collection,search,genre:query.genre,page:page+1,year:query.year,minRating:query.minRating,sortBy:query.sortBy,language:query.language}).catch(()=>null)
        : Promise.resolve(null)
    ]);
    items=sourceItems(source,kind,await genreMap(kind)); totalPages=Math.max(1,Number(source.total_pages||1)); totalResults=Math.max(0,Number(source.total_results||items.length));
    if (openWindow) items=sortBySoonestClose(items.filter(x=>callIsOpen(x.releaseDate)));
    else if (upcomingFeed) items=upcomingInWindow(items);
    meta={totalResultsScope:'provider-total',totalResultsComplete:true,ordering:upcomingFeed?'popular-in-window-by-date':'provider-page-order',completeness:'provider-paginated'};
    if (items.length < 24 && nextSource && totalPages > page && !search) {
      const nextItems = sourceItems(nextSource, kind, await genreMap(kind));
      for (const item of nextItems) {
        if (items.length >= 24) break;
        if (!items.some(x => x.id === item.id)) items.push(item);
      }
      totalResults = items.length;
    }
  }
  const result={items,page,totalPages:Math.min(500,totalPages),totalResults,mode:'tmdb' as const,...meta,searchSemantics:search?('all-matching-titles' as const):undefined}; (await cacheSet(key,result,3_600_000)); return result;
}

export async function season(id: string, number: number) {
  validateTitleId(id); assertModeForId(id); if (id.startsWith('demo-')) return {episodes:[]};
  const [kind,numeric]=id.split('-'); if (kind !== 'tv') throw bad('Seasons are available only for series');
  if (!Number.isInteger(number)||number<1||number>100) throw bad('Season number is invalid');
  const key=cacheKey(`season:${id}:${number}`); const cached=(await cacheGet<{episodes:any[]}>(key)); if (cached) return cached;
  let data:any; try { data=await tmdb(`tv/${numeric}/season/${number}`); } catch (error) { return sanitizeTmdbError(error); }
  const result={episodes:Array.isArray(data?.episodes)?data.episodes.map((e:any)=>({id:Number(e.id),name:String(e.name||''),overview:String(e.overview||''),episodeNumber:Number(e.episode_number),airDate:normalizedDate(e.air_date),still:e.still_path?`https://image.tmdb.org/t/p/w500${e.still_path}`:null})):[]};
  (await cacheSet(key,result,86_400_000)); return result;
}
export function demoCatalogForTests(): Title[] { return loadDemo().map(x=>({...x,genres:[...x.genres],cast:[]})); }

// ─── Feature 1: Watch Providers ───────────────────────────────────────────────
export async function watchProviders(id: string, customRegion?: string): Promise<WatchProviderInfo> {
  const targetRegion = customRegion || config().region;
  if (id.startsWith('demo-')) return {flatrate:[],rent:[],buy:[],link:null,region:targetRegion};
  if (mode()!=='tmdb') return {flatrate:[],rent:[],buy:[],link:null,region:targetRegion};
  const key=cacheKey(`providers:${id}:${targetRegion}`); const cached=(await cacheGet<WatchProviderInfo>(key)); if (cached) return cached;
  const [kind,numeric]=id.split('-');
  // TMDB returns every region in one response: keep it, so another region costs no new call.
  const rawKey=cacheKey(`providers-raw:${id}`);
  let data:any=(await cacheGet<any>(rawKey));
  if (!data) {
    try { data=await tmdb(`${kind}/${numeric}/watch/providers`); } catch { return {flatrate:[],rent:[],buy:[],link:null,region:targetRegion}; }
    if (data?.results) (await cacheSet(rawKey,{results:data.results},3_600_000));
  }
  const regionData=data?.results?.[targetRegion];
  function mapProviders(arr:any[]|undefined): WatchProvider[] {
    if (!Array.isArray(arr)) return [];
    return arr.slice(0,8).map((p:any)=>({providerId:Number(p.provider_id),providerName:String(p.provider_name),logoPath:p.logo_path?`https://image.tmdb.org/t/p/w92${p.logo_path}`:''}));
  }
  const result:WatchProviderInfo={flatrate:mapProviders(regionData?.flatrate),free:mapProviders(regionData?.free),ads:mapProviders(regionData?.ads),rent:mapProviders(regionData?.rent),buy:mapProviders(regionData?.buy),link:regionData?.link||data?.results?.US?.link||null,region:targetRegion};
  (await cacheSet(key,result,3_600_000)); return result;
}

// ─── Feature 2: Similar & Recommended ────────────────────────────────────────
async function fetchTitleList(id:string, endpoint:string): Promise<Title[]> {
  if (id.startsWith('demo-') || mode()!=='tmdb') return [];
  const key=cacheKey(`${endpoint}:${id}`); const cached=(await cacheGet<Title[]>(key)); if (cached) return cached;
  const [kind,numeric]=id.split('-');
  let data:any;
  try { data=await tmdb(`${kind}/${numeric}/${endpoint}`); } catch { return []; }
  const names=await genreMap(kind as MediaType);
  const items=sourceItems(sourceData(data),kind as MediaType,names).slice(0,12);
  (await cacheSet(key,items,1_800_000)); return items;
}
export async function similar(id:string): Promise<Title[]> { return fetchTitleList(id,'similar'); }
export async function recommended(id:string): Promise<Title[]> { return fetchTitleList(id,'recommendations'); }

// ─── Feature 3: Person / Actor / Director Profiles ────────────────────────────
// TMDB tv genres: News, Reality, Talk.
const APPEARANCE_TV_GENRES=new Set([10763,10764,10767]);
const SELF_ROLE=/\b(self|himself|herself|themselves|host|co-host|guest|guest star|presenter|archive footage)\b/i;

/** True for talk-show / awards / guest spots rather than a real role. */
export function isAppearanceCredit(c: any): boolean {
  if (c?._role==='crew') return false;
  if (SELF_ROLE.test(String(c?.character||''))) return true;
  const genres:number[]=Array.isArray(c?.genre_ids)?c.genre_ids.map(Number):[];
  return c?.media_type==='tv' && genres.some(g=>APPEARANCE_TV_GENRES.has(g));
}

/**
 * Orders raw TMDB combined_credits for a person page. Raw `popularity` reflects
 * what is trending this week (a long-running talk show or cartoon beats Iron
 * Man), so rank by audience size (vote count, then popularity), push guest /
 * self / talk-show spots and one-or-two-episode TV cameos down, and keep one
 * entry per title+role.
 */
export function rankPersonCredits<T extends Record<string, any>>(raw: T[]): T[] {
  const best=new Map<string,{c:T;score:number}>();
  for (const c of raw) {
    if (!c || c.id==null) continue;
    const votes=Math.max(0,Number(c.vote_count)||0), pop=Math.max(0,Number(c.popularity)||0);
    let score=Math.log10(1+votes)*2+Math.log10(1+pop)*0.5;
    if (isAppearanceCredit(c)) score-=100;
    else {
      // Cameos: an uncredited bit part, or one or two episodes of someone else's show.
      if (/\buncredited\b/i.test(String(c.character||''))) score-=3;
      const eps=Number(c.episode_count);
      if (c.media_type==='tv' && c._role!=='crew' && Number.isFinite(eps) && eps>0 && eps<=2) score-=3;
    }
    const key=`${c.media_type}-${c.id}-${c._role}`;
    const prev=best.get(key);
    if (!prev || score>prev.score) best.set(key,{c,score});
  }
  return [...best.values()].sort((a,b)=>b.score-a.score).map(x=>x.c);
}

export async function person(personId:number): Promise<Person> {
  if (!Number.isInteger(personId)||personId<1) throw bad('Invalid person id');
  if (mode()!=='tmdb') throw upstream('Person profiles require TMDB mode');
  const key=cacheKey(`person:${personId}`); const cached=(await cacheGet<Person>(key)); if (cached) return cached;
  let data:any;
  try { data=await tmdb(`person/${personId}`,{append_to_response:'combined_credits'}); } catch (error) { return sanitizeTmdbError(error); }
  if (!data||!Number.isInteger(data.id)) throw upstream('TMDB returned invalid person data');
  const allCredits:any[]=[
    ...(Array.isArray(data.combined_credits?.cast)?data.combined_credits.cast.map((c:any)=>({...c,_role:'cast'})):[]),
    ...(Array.isArray(data.combined_credits?.crew)?data.combined_credits.crew.filter((c:any)=>c.job==='Director').map((c:any)=>({...c,_role:'crew'})):[]),
  ];
  // Deduplicate by id+role, rank so signature work leads (see rankPersonCredits).
  const credits:PersonCredit[]=rankPersonCredits(allCredits)
    .slice(0,40)
    .map((c:any):PersonCredit=>({
      id:`${c.media_type}-${c.id}`,
      title:String(c.title||c.name||'Untitled'),
      character:c._role==='cast'?String(c.character||''):'',
      job:c._role==='crew'?String(c.job||''):'',
      poster:c.poster_path?`https://image.tmdb.org/t/p/w342${c.poster_path}`:null,
      releaseDate:normalizedDate(c.release_date||c.first_air_date),
      mediaType:(c.media_type==='movie'?'movie':'tv') as MediaType,
    }));
  const result:Person={
    id:Number(data.id),name:String(data.name),biography:String(data.biography||''),
    birthday:normalizedDate(data.birthday),placeOfBirth:data.place_of_birth?String(data.place_of_birth):null,
    profilePath:data.profile_path?`https://image.tmdb.org/t/p/w342${data.profile_path}`:null,
    knownForDepartment:String(data.known_for_department||'Acting'),
    credits,
  };
  (await cacheSet(key,result,3_600_000)); return result;
}

/** Jobs worth following someone for (besides acting). */
const FOLLOW_JOBS=new Set(['Director','Writer','Screenplay','Original Music Composer','Director of Photography','Creator']);
export interface PersonProjects {
  id:number; name:string; profilePath:string|null; department:string;
  /** Everything not out yet that has a date, soonest first. */
  projects:PersonCredit[];
  /** Every title id they are credited on, to spot new ones later. */
  allIds:string[];
  /** Credits with no date yet: possibly just announced, possibly an old obscure title. */
  undated:PersonCredit[];
}
/** A followed person's real upcoming work from TMDB (talk shows and "as themselves" left out). */
export async function personProjects(personId:number, options:{refresh?:boolean}={}): Promise<PersonProjects> {
  if (!Number.isInteger(personId)||personId<1) throw bad('Invalid person id');
  if (mode()!=='tmdb') throw upstream('Person profiles require TMDB mode');
  const key=cacheKey(`person-projects:${personId}`);
  const cached=options.refresh?null:(await cacheGet<PersonProjects>(key)); if (cached) return cached;
  let data:any;
  try { data=await tmdb(`person/${personId}`,{append_to_response:'combined_credits'}); } catch (error) { return sanitizeTmdbError(error); }
  if (!data||!Number.isInteger(data.id)) throw upstream('TMDB returned invalid person data');
  const raw:any[]=[
    ...(Array.isArray(data.combined_credits?.cast)?data.combined_credits.cast.map((c:any)=>({...c,_role:'cast'})):[]),
    ...(Array.isArray(data.combined_credits?.crew)?data.combined_credits.crew.filter((c:any)=>FOLLOW_JOBS.has(c.job)).map((c:any)=>({...c,_role:'crew'})):[]),
  ].filter((c:any)=>c&&c.id!=null&&!c.adult&&(c.media_type==='movie'||c.media_type==='tv')&&!isAppearanceCredit(c));
  const byId=new Map<string,PersonCredit>();
  for (const c of raw) {
    const id=`${c.media_type}-${c.id}`;
    if (byId.has(id)) continue;
    byId.set(id,{id,title:String(c.title||c.name||'Untitled'),character:c._role==='cast'?String(c.character||''):'',job:c._role==='crew'?String(c.job||''):'',
      poster:c.poster_path?`https://image.tmdb.org/t/p/w342${c.poster_path}`:null,releaseDate:normalizedDate(c.release_date||c.first_air_date),mediaType:c.media_type as MediaType});
  }
  const today=new Date().toISOString().slice(0,10);
  const all=[...byId.values()];
  const result:PersonProjects={
    id:Number(data.id),name:String(data.name),profilePath:data.profile_path?`https://image.tmdb.org/t/p/w342${data.profile_path}`:null,department:String(data.known_for_department||'Acting'),
    projects:all.filter(c=>c.releaseDate&&c.releaseDate>=today).sort((a,b)=>a.releaseDate!.localeCompare(b.releaseDate!)),
    allIds:all.map(c=>c.id),undated:all.filter(c=>!c.releaseDate),
  };
  (await cacheSet(key,result,12*3_600_000)); return result;
}
/** Is this undated title really being made? TMDB says so for announced work; "Rumored" does not count. */
export async function isInTheWorks(id:string): Promise<boolean> {
  if (mode()!=='tmdb'||!/^(movie|tv)-[1-9]\d{0,9}$/.test(id)) return false;
  const [kind,numeric]=id.split('-');
  try { const raw=await tmdb(`${kind}/${numeric}`); return ['Planned','In Production','Post Production','Pilot'].includes(String(raw?.status||'')); } catch { return false; }
}
export interface PersonSummary { id:number; name:string; profilePath:string|null; department:string; knownFor:string[] }
/**
 * TMDB rarely flags adult performers as such, and they show up in its trending people. Their titles
 * have a few dozen votes at most; anyone widely known has one with hundreds. So people are only
 * suggested with a widely rated title behind them, and a little-rated title is never named under one.
 */
const WIDELY_RATED=300;
const widelyRated=(k:any)=>!k?.adult&&Number(k?.vote_count||0)>=WIDELY_RATED;
export const isSuggestablePerson=(p:any):boolean=>!p?.adult&&Boolean(p?.profile_path)&&Array.isArray(p?.known_for)&&p.known_for.some(widelyRated);
export const toPeople=(data:any):PersonSummary[]=>(Array.isArray(data?.results)?data.results:[])
  .filter((p:any)=>Number.isInteger(p?.id)&&p.name&&!p.adult)
  .map((p:any)=>({id:p.id,name:String(p.name),profilePath:p.profile_path?`https://image.tmdb.org/t/p/w342${p.profile_path}`:null,department:String(p.known_for_department||'Acting'),
    knownFor:(Array.isArray(p.known_for)?p.known_for:[]).filter(widelyRated).map((k:any)=>String(k?.title||k?.name||'')).filter(Boolean).slice(0,2)}));
/** People TMDB visitors are looking up this week. */
export async function trendingPeople(): Promise<PersonSummary[]> {
  if (mode()!=='tmdb') return [];
  const key=cacheKey('people:trending'); const cached=(await cacheGet<PersonSummary[]>(key)); if (cached) return cached;
  let data:any;
  try { data=await tmdb('trending/person/week'); } catch (error) { return sanitizeTmdbError(error); }
  const people=toPeople({results:(Array.isArray(data?.results)?data.results:[]).filter(isSuggestablePerson)});
  (await cacheSet(key,people,6*3_600_000)); return people;
}

/** Actors, directors, writers and composers by name. */
export async function searchPeople(raw: string): Promise<PersonSummary[]> {
  const q=raw.trim().replace(/\s+/g,' ').slice(0,60);
  if (q.length<2||mode()!=='tmdb') return [];
  const key=cacheKey(`people:search:${q.toLowerCase()}`); const cached=(await cacheGet<PersonSummary[]>(key)); if (cached) return cached;
  let data:any;
  try { data=await tmdb('search/person',{query:q,include_adult:'false'}); } catch (error) { return sanitizeTmdbError(error); }
  const people=toPeople(data).slice(0,12);
  (await cacheSet(key,people,6*3_600_000)); return people;
}

export async function allTitles(): Promise<Title[]> {
  const res = await catalog({ media: 'all', collection: 'trending', page: 1 });
  return res.items;
}


// ─── Prediction signals (lazy, per title, cached) ─────────────────────────────

export interface TmdbComp { id: number; title: string; releaseDate: string | null; revenueUsd: number | null; budgetUsd: number | null; imdbId: string | null }
export interface TmdbPredictionSignals {
  id: string;
  mediaType: MediaType;
  title: string;
  popularity: number | null;
  voteCount: number;
  voteAverage: number | null;
  originalLanguage: string | null;
  productionCountries: string[];
  companies: string[];
  networks: string[];
  budgetUsd: number | null;
  runtime: number | null;
  genres: string[];
  releaseDate: string | null;
  imdbId: string | null;
  collection: { id: number; name: string; partsReleased: number; comps: TmdbComp[] } | null;
  cast: { name: string; popularity: number }[];
  director: { id: number; name: string; popularity: number } | null;
  directorComps: TmdbComp[];
  certification: string | null;
  /** TMDB release types by region (1 premiere, 2 limited, 3 theatrical, 4 digital, 5 physical, 6 TV). */
  releaseTypes: { region: string; types: number[] }[];
  keywords: string[];
  trailer: { key: string; publishedAt: string | null } | null;
  seasons: number | null;
  fetchedAt: string;
}

const SIGNAL_TTL_MS = 6 * 3_600_000;
const COMP_TTL_MS = 7 * 86_400_000;

async function compFilm(movieId: number): Promise<TmdbComp | null> {
  const key = cacheKey(`predsig:film:${movieId}`);
  const cached = await cacheGet<TmdbComp>(key); if (cached) return cached;
  const raw = await tmdb(`movie/${movieId}`).catch(() => null);
  if (!raw || Number(raw.id) !== movieId) return null;
  const comp: TmdbComp = {
    id: movieId, title: String(raw.title || ''), releaseDate: normalizedDate(raw.release_date),
    revenueUsd: typeof raw.revenue === 'number' && raw.revenue > 0 ? raw.revenue : null,
    budgetUsd: typeof raw.budget === 'number' && raw.budget > 0 ? raw.budget : null,
    imdbId: typeof raw.imdb_id === 'string' ? raw.imdb_id : null,
  };
  await cacheSet(key, comp, COMP_TTL_MS); return comp;
}

/** Earlier released films in the same collection, most recent first (max 3). */
async function collectionComps(collectionId: number, selfId: number, before: string): Promise<{ name: string; partsReleased: number; comps: TmdbComp[] } | null> {
  const key = cacheKey(`predsig:collection:${collectionId}`);
  let parts = await cacheGet<{ name: string; parts: { id: number; date: string | null }[] }>(key);
  if (!parts) {
    const raw = await tmdb(`collection/${collectionId}`).catch(() => null);
    if (!raw || !Array.isArray(raw.parts)) return null;
    parts = { name: String(raw.name || ''), parts: raw.parts.map((p: any) => ({ id: Number(p.id), date: normalizedDate(p.release_date) })) };
    await cacheSet(key, parts, COMP_TTL_MS);
  }
  const prior = parts.parts.filter((p) => p.id !== selfId && p.date && p.date < before).sort((a, b) => b.date!.localeCompare(a.date!));
  const comps = (await Promise.all(prior.slice(0, 3).map((p) => compFilm(p.id)))).filter((c): c is TmdbComp => !!c);
  return { name: parts.name, partsReleased: prior.length, comps };
}

/** The director's most recent notable released films (max 3). */
async function directorComps(personId: number, selfId: number, before: string): Promise<TmdbComp[]> {
  const key = cacheKey(`predsig:director:${personId}`);
  let films = await cacheGet<{ id: number; date: string | null; votes: number }[]>(key);
  if (!films) {
    const raw = await tmdb(`person/${personId}/movie_credits`).catch(() => null);
    if (!raw || !Array.isArray(raw.crew)) return [];
    films = raw.crew.filter((c: any) => c.job === 'Director').map((c: any) => ({ id: Number(c.id), date: normalizedDate(c.release_date), votes: Number(c.vote_count) || 0 }));
    await cacheSet(key, films, COMP_TTL_MS);
  }
  const picks = films!.filter((f) => f.id !== selfId && f.date && f.date < before && f.votes >= 50).sort((a, b) => b.date!.localeCompare(a.date!)).slice(0, 3);
  return (await Promise.all(picks.map((p) => compFilm(p.id)))).filter((c): c is TmdbComp => !!c);
}

const signalsInflight = new Map<string, Promise<TmdbPredictionSignals | null>>();

/**
 * Everything the forecaster can learn about one title from TMDB: details with credits,
 * release types, certification, keywords and trailer, plus comparable grosses from the
 * same collection and director. 0 calls when cached; at most ~9 on a cold cache.
 * Details are cached 6h, comparables 7 days; concurrent calls share one fetch.
 */
export async function predictionSignals(id: string): Promise<TmdbPredictionSignals | null> {
  if (!validId(id) || id.startsWith('demo-') || mode() !== 'tmdb') return null;
  const key = cacheKey(`predsig:v1:${id}`);
  const cached = await cacheGet<TmdbPredictionSignals>(key); if (cached) return cached;
  const running = signalsInflight.get(id); if (running) return running;
  const job = (async (): Promise<TmdbPredictionSignals | null> => {
    const [kind, numeric] = id.split('-') as [MediaType, string];
    const append = kind === 'movie' ? 'credits,release_dates,keywords,videos' : 'credits,content_ratings,keywords,videos,external_ids';
    let raw: any; try { raw = await tmdb(`${kind}/${numeric}`, { append_to_response: append }); } catch (error) { return sanitizeTmdbError(error); }
    if (!raw || Number(raw.id) !== Number(numeric)) throw upstream('TMDB returned invalid title data');
    const region = config().region;
    const releaseDate = normalizedDate(kind === 'movie' ? raw.release_date : raw.first_air_date);
    const releaseTypes: { region: string; types: number[] }[] = [];
    let certification: string | null = null;
    if (kind === 'movie') {
      for (const r of Array.isArray(raw.release_dates?.results) ? raw.release_dates.results : []) {
        const types = (Array.isArray(r.release_dates) ? r.release_dates : []).map((x: any) => Number(x.type)).filter((n: number) => n >= 1 && n <= 6);
        releaseTypes.push({ region: String(r.iso_3166_1), types });
      }
      const certOf = (code: string) => (raw.release_dates?.results || []).find((r: any) => r.iso_3166_1 === code)?.release_dates?.find((x: any) => x.certification)?.certification || null;
      certification = certOf(region) || certOf('US') || null;
    } else {
      const ratings = Array.isArray(raw.content_ratings?.results) ? raw.content_ratings.results : [];
      certification = ratings.find((r: any) => r.iso_3166_1 === region)?.rating || ratings.find((r: any) => r.iso_3166_1 === 'US')?.rating || null;
    }
    const crew = Array.isArray(raw.credits?.crew) ? raw.credits.crew : [];
    const dir = crew.find((c: any) => c.job === 'Director');
    const videos = Array.isArray(raw.videos?.results) ? raw.videos.results : [];
    const trailer = videos
      .filter((v: any) => v.site === 'YouTube' && v.type === 'Trailer')
      .sort((a: any, b: any) => Number(!!b.official) - Number(!!a.official) || String(a.published_at || '').localeCompare(String(b.published_at || '')))[0];
    const before = releaseDate || today();
    const selfId = Number(numeric);
    const [collection, dComps] = await Promise.all([
      kind === 'movie' && raw.belongs_to_collection?.id ? collectionComps(Number(raw.belongs_to_collection.id), selfId, before).catch(() => null) : Promise.resolve(null),
      kind === 'movie' && dir?.id ? directorComps(Number(dir.id), selfId, before).catch(() => [] as TmdbComp[]) : Promise.resolve([] as TmdbComp[]),
    ]);
    const signals: TmdbPredictionSignals = {
      id, mediaType: kind, title: String(raw.title || raw.name || ''),
      popularity: typeof raw.popularity === 'number' ? raw.popularity : null,
      voteCount: Number(raw.vote_count) || 0,
      voteAverage: typeof raw.vote_average === 'number' && raw.vote_average > 0 ? raw.vote_average : null,
      originalLanguage: typeof raw.original_language === 'string' ? raw.original_language : null,
      productionCountries: (raw.production_countries || []).map((c: any) => String(c.iso_3166_1)).filter(Boolean),
      companies: (raw.production_companies || []).map((c: any) => String(c.name)).filter(Boolean).slice(0, 6),
      networks: (raw.networks || []).map((c: any) => String(c.name)).filter(Boolean).slice(0, 4),
      budgetUsd: typeof raw.budget === 'number' && raw.budget > 0 ? raw.budget : null,
      runtime: typeof raw.runtime === 'number' && raw.runtime > 0 ? raw.runtime : null,
      genres: Array.isArray(raw.genres) ? raw.genres.map((g: any) => String(g.name)).filter(Boolean) : [],
      releaseDate,
      imdbId: raw.imdb_id || raw.external_ids?.imdb_id || null,
      collection: collection ? { id: Number(raw.belongs_to_collection.id), ...collection } : null,
      cast: (Array.isArray(raw.credits?.cast) ? raw.credits.cast : []).slice(0, 6).map((c: any) => ({ name: String(c.name), popularity: Number(c.popularity) || 0 })),
      director: dir ? { id: Number(dir.id), name: String(dir.name), popularity: Number(dir.popularity) || 0 } : null,
      directorComps: dComps,
      certification: certification ? String(certification) : null,
      releaseTypes,
      keywords: (raw.keywords?.keywords || raw.keywords?.results || []).map((k: any) => String(k.name)).slice(0, 20),
      trailer: trailer?.key ? { key: String(trailer.key), publishedAt: trailer.published_at || null } : null,
      seasons: typeof raw.number_of_seasons === 'number' ? raw.number_of_seasons : null,
      fetchedAt: new Date().toISOString(),
    };
    await cacheSet(key, signals, SIGNAL_TTL_MS);
    return signals;
  })().finally(() => signalsInflight.delete(id));
  signalsInflight.set(id, job);
  return job;
}

/** The catalog's TMDB region (e.g. 'IN'). */
export function catalogRegion(): string { return config().region; }
