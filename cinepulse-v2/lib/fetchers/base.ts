import { cacheGet, cacheGetStale, cacheSet } from '../db';
import { runAfterResponse } from '../background';
import { costPerCallFor } from '../providers/registry';
import { tryReserve, recordCacheHit, recordError, recordSuccess } from '../providers/usage';
import { isUpstashConfigured, upstashGetJson, upstashSetJson } from '../providers/upstash';

export interface FetcherOptions {
  provider: string;
  endpoint: string;
  params?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
  timeoutMs?: number;
  maxRetries?: number;
  ttlMs?: number;
  skipCache?: boolean;
  /** Quota units this call consumes (defaults to the registry's costPerCall). */
  cost?: number;
}

export interface FetcherResponse<T> {
  data: T | null;
  fromCache: boolean;
  status: number;
  error?: string;
  /** True when data came from an expired cache entry because the live call was skipped or failed. */
  stale?: boolean;
  /** True when the call was skipped because the provider's daily quota is exhausted. */
  quotaExceeded?: boolean;
}

// Token bucket rate limiter state per provider
interface Bucket {
  tokens: number;
  lastRefill: number;
  capacity: number;
  refillRatePerSec: number;
}

const BUCKETS: Record<string, Bucket> = {
  wikipedia: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 5 },
  wikidata: { tokens: 5, lastRefill: Date.now(), capacity: 5, refillRatePerSec: 2 },
  youtube: { tokens: 30, lastRefill: Date.now(), capacity: 30, refillRatePerSec: 10 },
  reddit: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 1 },
  omdb: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  tvmaze: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  jikan: { tokens: 3, lastRefill: Date.now(), capacity: 3, refillRatePerSec: 1 },
  frankfurter: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  gemini: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 1 },
  groq: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  gnews: { tokens: 2, lastRefill: Date.now(), capacity: 2, refillRatePerSec: 1 },
  hf: { tokens: 5, lastRefill: Date.now(), capacity: 5, refillRatePerSec: 1 },
  cloudflare: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  trakt: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  streaming: { tokens: 5, lastRefill: Date.now(), capacity: 5, refillRatePerSec: 1 },
  fanart: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 2 },
  anilist: { tokens: 10, lastRefill: Date.now(), capacity: 10, refillRatePerSec: 3 },
  default: { tokens: 20, lastRefill: Date.now(), capacity: 20, refillRatePerSec: 5 },
};

const loggedMissingKeys = new Set<string>();

export function logMissingKeyOnce(provider: string, envVar: string): void {
  const key = `${provider}:${envVar}`;
  if (!loggedMissingKeys.has(key)) {
    loggedMissingKeys.add(key);
    console.warn(`[CINEPULSE FETCHERS] ${envVar} is not configured. ${provider} features will degrade gracefully to null.`);
  }
}

async function acquireToken(provider: string): Promise<void> {
  const bucket = BUCKETS[provider] || BUCKETS.default;
  const now = Date.now();
  const elapsed = (now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillRatePerSec);
  bucket.lastRefill = now;

  if (bucket.tokens < 1) {
    const waitMs = Math.ceil(((1 - bucket.tokens) / bucket.refillRatePerSec) * 1000);
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 2000)));
    bucket.tokens = Math.max(0, bucket.tokens - 1);
  } else {
    bucket.tokens -= 1;
  }
}

/** Credentials never become part of a cache key (keys live in the DB and in Redis). */
const SECRET_PARAM = /^(api_?key|apikey|key|token|access_token|client_id|client_secret|secret)$/i;

function hashParams(params?: Record<string, unknown>): string {
  if (!params) return 'none';
  const keys = Object.keys(params).filter((k) => !SECRET_PARAM.test(k)).sort();
  if (keys.length === 0) return 'none';
  return keys.map(k => `${k}=${String(params[k])}`).join('&');
}

/** Upstash copy of a fetch-cache entry: `f` is fresh-until; the key is kept 2× longer for stale fallbacks. */
interface SharedEntry<T> { data: T; f: number }
const SHARED_PREFIX = 'cp:fx:';

/** Concurrent identical GETs share one live request (and one quota unit). */
const inflight = new Map<string, Promise<FetcherResponse<unknown>>>();

/** Cache key used by unifiedFetch for GET requests (exported for cache-only readers). */
export function fetchCacheKey(provider: string, endpoint: string, params?: Record<string, unknown>): string {
  return `fetch:${provider}:${endpoint}:${hashParams(params)}`;
}

export async function unifiedFetch<T>(options: FetcherOptions): Promise<FetcherResponse<T>> {
  if ((options.method ?? 'GET') !== 'GET' || options.skipCache) return unifiedFetchOnce<T>(options);
  const key = fetchCacheKey(options.provider, options.endpoint, options.params);
  const existing = inflight.get(key) as Promise<FetcherResponse<T>> | undefined;
  if (existing) return existing;
  const p = unifiedFetchOnce<T>(options);
  inflight.set(key, p as Promise<FetcherResponse<unknown>>);
  const clear = () => { if (inflight.get(key) === p) inflight.delete(key); };
  p.then(clear, clear);
  return p;
}

async function unifiedFetchOnce<T>(options: FetcherOptions): Promise<FetcherResponse<T>> {
  const {
    provider,
    endpoint,
    params,
    headers = {},
    method = 'GET',
    body,
    // Page requests wait on GETs: keep each attempt short and retry once at most. POSTs are
    // LLM / embedding calls that legitimately take longer, so they keep the old budget.
    timeoutMs = (options.method ?? 'GET') === 'GET' ? 4000 : 8000,
    maxRetries = (options.method ?? 'GET') === 'GET' ? 1 : 3,
    ttlMs = 12 * 60 * 60 * 1000, // default 12h
    skipCache = false,
    cost = costPerCallFor(provider),
  } = options;

  const cacheKey = fetchCacheKey(provider, endpoint, params);
  const cacheable = method === 'GET';

  if (!skipCache && cacheable) {
    const cached = (await cacheGet<{ data: T; etag?: string; miss?: boolean }>(cacheKey));
    // Remembered 404 ("this provider has nothing for this title"): don't ask again yet.
    if (cached?.miss) return { data: null, fromCache: true, status: 404 };
    if (cached && cached.data) {
      (await recordCacheHit(provider));
      return { data: cached.data, fromCache: true, status: 200 };
    }
    // Shared tier: another serverless instance may already have fetched this.
    if (isUpstashConfigured()) {
      const shared = await upstashGetJson<SharedEntry<T>>(SHARED_PREFIX + cacheKey);
      if (shared?.data && shared.f > Date.now()) {
        try { await cacheSet(cacheKey, { data: shared.data }, shared.f - Date.now()); } catch { /* local copy is optional */ }
        (await recordCacheHit(provider));
        return { data: shared.data, fromCache: true, status: 200 };
      }
    }
  }

  /** Degraded path: serve an expired cache entry (marked stale) if we have one. */
  const staleOr = async (fallback: FetcherResponse<T>): Promise<FetcherResponse<T>> => {
    if (cacheable) {
      try {
        const stale = (await cacheGetStale<{ data: T }>(cacheKey));
        if (stale?.value?.data) {
          return { data: stale.value.data, fromCache: true, status: 200, stale: true, error: fallback.error, quotaExceeded: fallback.quotaExceeded };
        }
        const shared = await upstashGetJson<SharedEntry<T>>(SHARED_PREFIX + cacheKey);
        if (shared?.data) {
          return { data: shared.data, fromCache: true, status: 200, stale: true, error: fallback.error, quotaExceeded: fallback.quotaExceeded };
        }
      } catch { /* ignore */ }
    }
    return fallback;
  };

  await acquireToken(provider);

  let url = endpoint;
  if (params && Object.keys(params).length > 0) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) query.append(k, String(v));
    }
    const qStr = query.toString();
    if (qStr) url += (url.includes('?') ? '&' : '?') + qStr;
  }

  let attempt = 0;
  let delay = 300;

  const defaultHeaders: Record<string, string> = {
    'User-Agent': 'CinePulse/3.0 (Cinema analytics and box-office engine; contact: github.com/ronitparmar24/Cinepulse)',
    'Accept': 'application/json',
    ...headers,
  };

  while (attempt <= maxRetries) {
    attempt++;

    // Reserve quota BEFORE calling out. Every attempt (including retries) is a
    // real billable request, so each one is counted.
    if (!(await tryReserve(provider, cost))) {
      return staleOr({ data: null, fromCache: false, status: 429, error: 'Daily quota exhausted', quotaExceeded: true, stale: true });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method,
        headers: defaultHeaders,
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 304 && cacheable) {
        const cached = (await cacheGet<{ data: T }>(cacheKey));
        if (cached) return { data: cached.data, fromCache: true, status: 200 };
      }

      if (!res.ok) {
        if ((res.status >= 500 || res.status === 429) && attempt <= maxRetries) {
          const jitter = Math.random() * 200;
          await new Promise((r) => setTimeout(r, delay + jitter));
          delay *= 2;
          continue;
        }
        if (res.status === 404 && cacheable) {
          await cacheSet(cacheKey, { data: null, miss: true }, Math.min(ttlMs, 24 * 60 * 60 * 1000)).catch(() => {});
          return { data: null, fromCache: false, status: 404, error: 'HTTP 404' };
        }
        (await recordError(provider, `HTTP ${res.status}`));
        return staleOr({ data: null, fromCache: false, status: res.status, error: `HTTP ${res.status}` });
      }

      const json = (await res.json()) as T;
      const etag = res.headers.get('etag') || undefined;

      if (cacheable) {
        (await cacheSet(cacheKey, { data: json, etag }, ttlMs));
        if (isUpstashConfigured()) {
          runAfterResponse('shared cache write', () => upstashSetJson(SHARED_PREFIX + cacheKey, { data: json, f: Date.now() + ttlMs } satisfies SharedEntry<T>, ttlMs * 2));
        }
      }
      (await recordSuccess(provider));

      return { data: json, fromCache: false, status: res.status };
    } catch (err: any) {
      clearTimeout(timer);
      if (attempt <= maxRetries && err.name !== 'AbortError') {
        const jitter = Math.random() * 200;
        await new Promise((r) => setTimeout(r, delay + jitter));
        delay *= 2;
        continue;
      }
      const status = err.name === 'AbortError' ? 408 : 500;
      (await recordError(provider, err.message || 'Network error'));
      return staleOr({
        data: null,
        fromCache: false,
        status,
        error: err.message || 'Network error',
      });
    }
  }

  (await recordError(provider, 'Max retries exceeded'));
  return staleOr({ data: null, fromCache: false, status: 504, error: 'Max retries exceeded' });
}

