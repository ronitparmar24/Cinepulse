'use client';
/**
 * One shared source for `/api/prediction/:id` on the client.
 *
 * Posters, the title's mini badge, the Prediction desk and the library cards used to fetch the same
 * prediction separately (up to three times for one title, one request per poster on a grid). This
 * module shares requests that are already running, remembers results for a few minutes, and keeps
 * at most a few requests in flight so a grid of 40 posters never stampedes the API.
 *
 * Callers pass their own AbortSignal: aborting stops waiting for the result but never cancels the
 * shared request, which another component may still need.
 */
import { api } from './client';
import type { Prediction } from '@/lib/types';

const TTL_MS = 5 * 60_000;
const CONCURRENCY = 4;
const TIMEOUT_MS = 25_000;

type Fetcher = (id: string, signal: AbortSignal) => Promise<Prediction>;

const defaultFetcher: Fetcher = async (id, signal) => {
  const d = await api<{ prediction: Prediction }>(`/prediction/${encodeURIComponent(id)}`, 'GET', undefined, signal);
  if (!d?.prediction) throw new Error('No prediction in the response.');
  return d.prediction;
};

let fetcher: Fetcher = defaultFetcher;
const cache = new Map<string, { at: number; promise: Promise<Prediction> }>();
let active = 0;
const waiting: Array<() => void> = [];

async function run(id: string): Promise<Prediction> {
  if (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  try {
    return await fetcher(id, timeout.signal);
  } catch (e) {
    throw new Error(timeout.signal.aborted ? 'The forecast took too long to load.' : e instanceof Error ? e.message : 'The forecast could not be loaded.');
  } finally {
    clearTimeout(timer);
    active--;
    waiting.shift()?.();
  }
}

/** The prediction for a title: shared with any request already running, cached for 5 minutes. */
export function getPrediction(id: string, signal?: AbortSignal, opts: { fresh?: boolean } = {}): Promise<Prediction> {
  const now = Date.now();
  let entry = cache.get(id);
  if (!entry || opts.fresh || now - entry.at > TTL_MS) {
    const promise = run(id);
    entry = { at: now, promise };
    cache.set(id, entry);
    // Failures are not remembered: the next caller tries again.
    promise.catch(() => { if (cache.get(id)?.promise === promise) cache.delete(id); });
  }
  if (!signal) return entry.promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<Prediction>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    entry!.promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** Tests only: swap the network call and clear the cache. */
export function __setPredictionFetcherForTests(f: Fetcher | null): void {
  fetcher = f ?? defaultFetcher;
  cache.clear();
}
