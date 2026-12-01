/**
 * CinePulse — Upstash Redis REST Integration
 *
 * Distributed rate-limiting and provider quota accounting for serverless deployments.
 * Automatically falls back to local SQLite / memory counters when Upstash env vars are absent.
 */

// No import from ../fetchers/base: that module reads this one (shared cache), so keep the graph acyclic.
let warnedMissing = false;
function warnMissingOnce(): void {
  if (warnedMissing) return;
  warnedMissing = true;
  console.warn('[CINEPULSE FETCHERS] UPSTASH_REDIS_REST_URL is not configured. upstash features will degrade gracefully to null.');
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
}

export function isUpstashConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

/** Upstash is in the request path (rate limits, shared cache), so every command is time-boxed. */
const UPSTASH_TIMEOUT_MS = 800;

/**
 * Execute an arbitrary command via Upstash REST API.
 */
async function upstashCommand<T = any>(command: (string | number)[], timeoutMs = UPSTASH_TIMEOUT_MS): Promise<T | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    warnMissingOnce();
    return null;
  }

  try {
    const res = await fetch(`${url.replace(/\/$/, '')}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
      // Redis is a cache / counter: a slow round trip must never hold a page open.
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) return null;
    const body = (await res.json()) as { result?: T; error?: string };
    if (body.error) return null;
    return body.result !== undefined ? body.result : null;
  } catch {
    return null;
  }
}

/**
 * Distributed rate limiter using fixed window in Redis:
 * increments key and sets TTL if key is new.
 * Returns null if Upstash is not configured or fails (to allow in-memory fallback).
 */
export async function upstashRateLimit(
  identifier: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult | null> {
  if (!isUpstashConfigured()) return null;

  const key = `ratelimit:${identifier}`;
  const windowMs = windowSeconds * 1000;

  try {
    // One round trip instead of three: create the window (NX keeps an existing one), count, read TTL.
    const results = await upstashPipeline([
      ['SET', key, '0', 'PX', windowMs, 'NX'],
      ['INCR', key],
      ['PTTL', key],
    ]);
    if (!results) return null;
    const count = Number(results[1]);
    if (!Number.isFinite(count)) return null;
    const pttl = Number(results[2]);
    const resetMs = pttl > 0 ? pttl : windowMs;

    return {
      success: count <= limit,
      limit,
      remaining: Math.max(0, limit - count),
      resetMs,
    };
  } catch {
    return null;
  }
}

/** Several commands in one HTTP request (Upstash /pipeline). Null if any command failed. */
async function upstashPipeline(commands: (string | number)[][]): Promise<unknown[] | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    if (!Array.isArray(body) || body.some((r) => r?.error)) return null;
    return body.map((r) => r.result);
  } catch {
    return null;
  }
}

/**
 * Distributed provider usage increment.
 */
export async function upstashBumpProviderUsage(
  provider: string,
  date: string,
  cost: number
): Promise<number | null> {
  if (!isUpstashConfigured()) return null;

  const key = `provider_usage:${provider}:${date}`;
  try {
    const result = await upstashCommand<number>(['INCRBY', key, cost]);
    if (result === cost) {
      // Set 48h TTL on daily key
      await upstashCommand(['EXPIRE', key, 172800]);
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Read distributed provider usage count for today.
 */
export async function upstashGetProviderUsage(provider: string, date: string): Promise<number | null> {
  if (!isUpstashConfigured()) return null;

  const key = `provider_usage:${provider}:${date}`;
  try {
    const val = await upstashCommand<string | number>(['GET', key]);
    return val !== null ? Number(val) : 0;
  } catch {
    return null;
  }
}

/** Shared-cache read: parsed JSON stored under `key`, or null (miss, not configured, or slow). */
export async function upstashGetJson<T>(key: string): Promise<T | null> {
  if (!isUpstashConfigured()) return null;
  const raw = await upstashCommand<string>(['GET', key]);
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Shared-cache write with a TTL (milliseconds). Best-effort: failures are ignored. */
export async function upstashSetJson(key: string, value: unknown, ttlMs: number): Promise<boolean> {
  if (!isUpstashConfigured()) return false;
  const px = Math.max(1000, Math.round(ttlMs));
  const ok = await upstashCommand<string>(['SET', key, JSON.stringify(value), 'PX', px]);
  return ok === 'OK';
}
