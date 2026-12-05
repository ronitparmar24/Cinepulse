/**
 * Shared cached fetch for third-party JSON APIs (YouTube, Trakt, GNews, OMDb, ...).
 *
 *   cachedJson({ provider, key, url, ttlMs })
 *
 * - One cache for every instance: Upstash Redis (REST) when UPSTASH_REDIS_REST_URL/TOKEN
 *   are set, plus the app's DB / in-memory cache (lib/db cacheGet/cacheSet) as the
 *   local layer and fallback.
 * - Concurrent identical calls share one in-flight request (keyed by `key`).
 * - Hard timeout (default 3 s), no retries: a slow provider costs one bounded wait,
 *   then the caller gets the last stale value (if any) or null.
 * - Daily quota guard: the provider's registry quota (lib/providers/usage tryReserve),
 *   plus an optional per-feature `dailyBudget` so one feature cannot drain a small
 *   shared quota (e.g. GNews ~100/day).
 * - Failures are negative-cached briefly so a down/over-quota provider is not hammered.
 *
 * - Optional stale-while-revalidate (`staleWhileRevalidate: true`): an expired-but-kept value
 *   is returned at once and refreshed in the background.
 *
 * `key` must not contain secrets: build it from the request's meaningful parts, never
 * from a URL that carries an API key. Values are JSON-serialisable responses.
 *
 * For calls that are not a single GET (several requests, custom parsing, POST), use the
 * loader form further down: `cached({ key, ttlMs, fallback, requires, provider }, (signal) => ...)`,
 * plus `dedupe()` for in-flight sharing without caching. Both share this file's storage.
 */
import { runAfterResponse } from './background';
import { cacheGet, cacheGetStale, cacheSet } from './db';
import { recordCacheHit, recordError, recordSuccess, tryReserve } from './providers/usage';

export interface CachedJsonOptions {
  provider: string;
  /** Stable, secret-free cache key, e.g. `youtube:videos:abc,def`. */
  key: string;
  url: string;
  headers?: Record<string, string>;
  ttlMs: number;
  timeoutMs?: number;
  /** Quota units this call consumes (YouTube videos.list = 1 per 50 ids). */
  cost?: number;
  /** Max live calls per UTC day for this feature (on top of the provider quota). */
  dailyBudget?: { name: string; limit: number };
  /** How long to remember a failure before trying the provider again. */
  failTtlMs?: number;
  /** Serve an expired (still stored) value immediately and refresh it in the background. */
  staleWhileRevalidate?: boolean;
}

export interface CachedJsonResult<T> {
  data: T | null;
  source: 'cache' | 'live' | 'stale' | 'none';
  reason?: 'timeout' | 'http-error' | 'quota' | 'budget' | 'error' | 'recent-failure';
}

const PREFIX = 'apicache:v1:';
const inflight = new Map<string, Promise<CachedJsonResult<unknown>>>();

// ─── Upstash REST (optional shared layer) ────────────────────────────────────

function upstash(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function redis<T>(command: (string | number)[]): Promise<T | null> {
  const cfg = upstash();
  if (!cfg) return null;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(800),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { result?: T; error?: string };
    return body.error ? null : (body.result ?? null);
  } catch {
    return null;
  }
}

type Stored<T> = { v: T; at: number };

async function readShared<T>(key: string): Promise<Stored<T> | null> {
  const local = await cacheGet<Stored<T>>(key).catch(() => null);
  if (local) return local;
  const raw = await redis<string>(['GET', key]);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Stored<T>;
    return parsed && typeof parsed.at === 'number' ? parsed : null;
  } catch { return null; }
}

async function writeShared<T>(key: string, value: Stored<T>, ttlMs: number): Promise<void> {
  await cacheSet(key, value, ttlMs).catch(() => {});
  // Keep a stale copy around 4x longer for degraded reads.
  await redis(['SET', key, JSON.stringify(value), 'PX', Math.max(1000, Math.round(ttlMs))]);
}

// ─── Daily per-feature budget ────────────────────────────────────────────────

function utcDay(): string { return new Date().toISOString().slice(0, 10); }

async function takeBudget(name: string, limit: number): Promise<boolean> {
  const key = `${PREFIX}budget:${name}:${utcDay()}`;
  const shared = await redis<number>(['INCR', key]);
  if (shared !== null) {
    if (shared === 1) await redis(['EXPIRE', key, 26 * 3600]);
    return shared <= limit;
  }
  const used = (await cacheGet<number>(key).catch(() => null)) ?? 0;
  if (used >= limit) return false;
  await cacheSet(key, used + 1, 26 * 3600_000).catch(() => {});
  return true;
}

// ─── Main ────────────────────────────────────────────────────────────────────

export async function cachedJson<T>(opts: CachedJsonOptions): Promise<CachedJsonResult<T>> {
  const key = PREFIX + opts.key;
  const hit = await readShared<T>(key);
  if (hit && Date.now() - hit.at < opts.ttlMs) {
    void recordCacheHit(opts.provider).catch(() => {});
    return { data: hit.v, source: 'cache' };
  }
  const running = inflight.get(key);
  if (running) return hit && opts.staleWhileRevalidate ? { data: hit.v, source: 'stale' } : (running as Promise<CachedJsonResult<T>>);
  const p = live<T>(key, opts, hit).finally(() => inflight.delete(key));
  inflight.set(key, p as Promise<CachedJsonResult<unknown>>);
  if (hit && opts.staleWhileRevalidate) {
    // The refresh finishes after the response (Vercel would otherwise freeze it half-way).
    runAfterResponse('cache refresh', () => p);
    return { data: hit.v, source: 'stale' };
  }
  return p;
}

async function live<T>(key: string, opts: CachedJsonOptions, hit: Stored<T> | null): Promise<CachedJsonResult<T>> {
  const failKey = `${key}:fail`;
  const stale = async (reason: CachedJsonResult<T>['reason']): Promise<CachedJsonResult<T>> => {
    const old = hit ?? (await cacheGetStale<Stored<T>>(key).catch(() => null))?.value ?? null;
    return old ? { data: old.v, source: 'stale', reason } : { data: null, source: 'none', reason };
  };
  if (await cacheGet<boolean>(failKey).catch(() => null)) return stale('recent-failure');
  const fail = async (reason: CachedJsonResult<T>['reason'], message: string) => {
    await cacheSet(failKey, true, opts.failTtlMs ?? 10 * 60_000).catch(() => {});
    if (reason !== 'quota' && reason !== 'budget') void recordError(opts.provider, message).catch(() => {});
    return stale(reason);
  };

  if (opts.dailyBudget && !(await takeBudget(opts.dailyBudget.name, opts.dailyBudget.limit))) return stale('budget');
  if (!(await tryReserve(opts.provider, opts.cost ?? 1).catch(() => true))) return stale('quota');

  try {
    const res = await fetch(opts.url, {
      headers: { Accept: 'application/json', ...opts.headers },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 3000),
      cache: 'no-store',
    });
    if (!res.ok) return fail('http-error', `HTTP ${res.status}`);
    const data = (await res.json()) as T;
    await writeShared(key, { v: data, at: Date.now() }, opts.ttlMs * 4);
    void recordSuccess(opts.provider).catch(() => {});
    return { data, source: 'live' };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return fail(timeout ? 'timeout' : 'error', timeout ? 'timeout' : (error instanceof Error ? error.message : 'error'));
  }
}

/** For tests: forget in-flight requests. */
export function _resetApiCacheForTests(): void { inflight.clear(); }

// ─── Loader form: cached(opts, loader) ───────────────────────────────────────
//
// Layers: in-process memory (bounded LRU) → shared store (Upstash when configured, else the
// app DB) → the live loader, with in-flight de-dup, a soft timeout (callers get stale/fallback
// while the call may finish in the background up to `hardTimeoutMs`), stale-while-revalidate,
// a missing-key guard (`requires`), a quota guard (`provider`) and negative caching.

interface Envelope<T> {
  /** value */
  v: T;
  /** fresh until (epoch ms) */
  f: number;
  /** keep serving (stale) until (epoch ms) */
  s: number;
}

export interface CachedOptions<T> {
  key: string;
  /** How long a value is fresh. */
  ttlMs: number;
  /** Extra window after `ttlMs` during which the old value is served while it refreshes. Default: ttlMs. */
  staleMs?: number;
  /** Soft deadline for the live call before the caller gets stale/fallback. Default 3500 ms. */
  timeoutMs?: number;
  /** Hard abort for the live call (lets it finish in the background up to this). Default 3 × timeoutMs, max 12 s. */
  hardTimeoutMs?: number;
  /** Returned when there is nothing usable (missing key, quota, failure, timeout with no stale). */
  fallback: T;
  /** Env vars that must all be set; otherwise no call is made. */
  requires?: string[];
  /** Quota-tracked provider name (lib/providers/registry); reserves `cost` units before the call. */
  provider?: string;
  cost?: number;
  /** Empty results are cached this long instead of `ttlMs`. Default min(ttlMs, 30 min). */
  negativeTtlMs?: number;
  /** Decides what counts as empty. Default: null/undefined, [] and objects with no keys. */
  isEmpty?: (value: T) => boolean;
  /** Failures are remembered in memory this long so callers do not retry immediately. Default 60 s. */
  errorBackoffMs?: number;
}

export type CacheSource = 'memory' | 'shared' | 'live' | 'stale' | 'fallback';
export interface CachedResult<T> { value: T; source: CacheSource }

const KEY_PREFIX = PREFIX + 'fn:';
const MEMORY_MAX = 600;
const memory = new Map<string, Envelope<unknown>>();
const loading = new Map<string, Promise<Envelope<unknown> | null>>();
const backoffUntil = new Map<string, number>();

const stats = { memoryHits: 0, sharedHits: 0, staleServed: 0, liveCalls: 0, dedupJoins: 0, timeouts: 0, errors: 0, fallbacks: 0, missingKey: 0, quotaSkips: 0 };
export function readCacheStats(reset = false): typeof stats {
  const out = { ...stats };
  if (reset) for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
  return out;
}

/** Test hook: forget everything held in this process (the shared layer is untouched). */
export function resetApiCacheMemory(): void {
  memory.clear();
  loading.clear();
  backoffUntil.clear();
}

function remember(key: string, env: Envelope<unknown>): void {
  if (memory.has(key)) memory.delete(key);
  else if (memory.size >= MEMORY_MAX) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, env);
}

function defaultIsEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;
  return false;
}

async function sharedGet<T>(key: string): Promise<Envelope<T> | null> {
  try {
    if (upstash()) {
      const raw = await redis<string>(['GET', KEY_PREFIX + key]);
      if (!raw) return null;
      const env = JSON.parse(raw) as Envelope<T>;
      return env && typeof env.f === 'number' ? env : null;
    }
    const row = await cacheGetStale<Envelope<T>>(KEY_PREFIX + key);
    const env = row?.value;
    return env && typeof env.f === 'number' ? env : null;
  } catch {
    return null;
  }
}

async function sharedSet(key: string, env: Envelope<unknown>): Promise<void> {
  const retain = Math.max(1000, env.s - Date.now());
  try {
    if (upstash()) {
      const ok = await redis<string>(['SET', KEY_PREFIX + key, JSON.stringify(env), 'PX', Math.round(retain)]);
      if (ok === 'OK') return;
    }
    await cacheSet(KEY_PREFIX + key, env, retain);
  } catch { /* the shared cache is best-effort */ }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false; timedOut: boolean }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, timedOut: true }), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve({ ok: true, value }); },
      () => { clearTimeout(timer); resolve({ ok: false, timedOut: false }); },
    );
  });
}

function startLoad<T>(opts: CachedOptions<T>, loader: (signal: AbortSignal) => Promise<T>): Promise<Envelope<unknown> | null> {
  const existing = loading.get(opts.key);
  if (existing) {
    stats.dedupJoins += 1;
    return existing;
  }
  const timeoutMs = opts.timeoutMs ?? 3500;
  const hard = Math.min(12_000, opts.hardTimeoutMs ?? timeoutMs * 3);
  const run = (async (): Promise<Envelope<unknown> | null> => {
    if (opts.provider && !(await tryReserve(opts.provider, opts.cost ?? 1))) {
      stats.quotaSkips += 1;
      return null;
    }
    stats.liveCalls += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), hard);
    try {
      const value = await loader(controller.signal);
      const now = Date.now();
      const empty = (opts.isEmpty ?? defaultIsEmpty)(value as T);
      const ttl = empty ? (opts.negativeTtlMs ?? Math.min(opts.ttlMs, 30 * 60_000)) : opts.ttlMs;
      const env: Envelope<unknown> = { v: value, f: now + ttl, s: now + ttl + (empty ? 0 : (opts.staleMs ?? opts.ttlMs)) };
      remember(opts.key, env);
      backoffUntil.delete(opts.key);
      await sharedSet(opts.key, env);
      return env;
    } catch {
      stats.errors += 1;
      backoffUntil.set(opts.key, Date.now() + (opts.errorBackoffMs ?? 60_000));
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();
  loading.set(opts.key, run);
  void run.finally(() => { if (loading.get(opts.key) === run) loading.delete(opts.key); });
  return run;
}

export async function cachedWithMeta<T>(opts: CachedOptions<T>, loader: (signal: AbortSignal) => Promise<T>): Promise<CachedResult<T>> {
  if (opts.requires?.some((name) => !process.env[name])) {
    stats.missingKey += 1;
    return { value: opts.fallback, source: 'fallback' };
  }
  const now = Date.now();
  let env = memory.get(opts.key) as Envelope<T> | undefined;
  if (env && env.f > now) {
    stats.memoryHits += 1;
    remember(opts.key, env);
    return { value: env.v, source: 'memory' };
  }
  if (!env || env.s <= now) {
    const shared = await sharedGet<T>(opts.key);
    if (shared && shared.s > now) {
      env = shared;
      remember(opts.key, shared);
      if (shared.f > now) {
        stats.sharedHits += 1;
        return { value: shared.v, source: 'shared' };
      }
    }
  }
  const usableStale = env && env.s > now ? env : undefined;
  const backingOff = (backoffUntil.get(opts.key) ?? 0) > now;

  if (usableStale) {
    // Stale-while-revalidate: answer now, refresh in the background (de-duplicated).
    stats.staleServed += 1;
    if (!backingOff) runAfterResponse('cache refresh', () => startLoad(opts, loader));
    return { value: usableStale.v, source: 'stale' };
  }
  if (backingOff) {
    stats.fallbacks += 1;
    return { value: opts.fallback, source: 'fallback' };
  }

  // If the request stops waiting (timeout), the load still completes after the response, so the
  // next visitor gets a warm cache instead of another timeout.
  const load = startLoad(opts, loader);
  runAfterResponse('cache load', () => load);
  const outcome = await withTimeout(load, opts.timeoutMs ?? 3500);
  if (outcome.ok && outcome.value) return { value: outcome.value.v as T, source: 'live' };
  if (!outcome.ok && outcome.timedOut) stats.timeouts += 1;
  stats.fallbacks += 1;
  return { value: opts.fallback, source: 'fallback' };
}

export async function cached<T>(opts: CachedOptions<T>, loader: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return (await cachedWithMeta(opts, loader)).value;
}

/**
 * In-flight de-duplication without caching: concurrent callers with the same key share one
 * promise (e.g. the title page, its score card and its forecast all asking for one TMDB title).
 */
const joined = new Map<string, Promise<unknown>>();
export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = joined.get(key) as Promise<T> | undefined;
  if (existing) {
    stats.dedupJoins += 1;
    return existing;
  }
  const p = fn();
  joined.set(key, p);
  const clear = () => { if (joined.get(key) === p) joined.delete(key); };
  p.then(clear, clear);
  return p;
}

/**
 * Fetch JSON with an abort signal. Non-2xx throws (so `cached` treats it as a failure and backs
 * off), except 404 with `nullOn404`, which returns null — a real "no data", negatively cached.
 */
export async function fetchJson<T = unknown>(url: string, init: RequestInit & { signal: AbortSignal }, opts?: { nullOn404?: boolean }): Promise<T | null> {
  const res = await fetch(url, { ...init, headers: { Accept: 'application/json', ...(init.headers || {}) } });
  if (res.status === 404 && opts?.nullOn404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
