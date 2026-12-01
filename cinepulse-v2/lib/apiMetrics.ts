/**
 * Outbound API call counters (development / opt-in only).
 *
 * When NODE_ENV !== 'production' or API_METRICS=1, this subscribes once per process to undici's
 * diagnostics channels (which every Node `fetch` reports to), so each outbound request is
 * counted per host with its wall time — including TMDB calls made by modules this file never
 * touches. The counters are read at GET /api/extras/metrics (same gating) and are what the
 * before/after "outbound calls per page" numbers are measured with. Nothing is patched; in
 * production nothing is subscribed.
 */
import diagnosticsChannel from 'node:diagnostics_channel';

type HostStats = { calls: number; ms: number; errors: number };
interface MetricsState { installed: boolean; since: number; hosts: Record<string, HostStats>; paths: Record<string, number> }

const KEY = Symbol.for('cinepulse.apiMetrics.v4');
type G = typeof globalThis & { [KEY]?: MetricsState };

function state(): MetricsState {
  const g = globalThis as G;
  if (!g[KEY]) g[KEY] = { installed: false, since: Date.now(), hosts: {}, paths: {} };
  g[KEY]!.paths ??= {};
  return g[KEY]!;
}

export function apiMetricsEnabled(): boolean {
  return process.env.API_METRICS === '1' || process.env.NODE_ENV !== 'production';
}

export function hostOf(origin: unknown): string | null {
  try {
    const u = origin instanceof URL ? origin : new URL(String(origin));
    const h = u.hostname;
    if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1') return null;
    return h;
  } catch {
    return null;
  }
}

type UndiciRequest = { origin?: unknown; path?: unknown };

/** host + path with ids folded and the query dropped (queries can carry API keys). */
function pathKey(host: string, path: unknown): string {
  const p = typeof path === 'string' ? path.split('?')[0] : '';
  return `${host}${p.replace(/\/\d+/g, '/:n').replace(/\/tt\d+/g, '/:imdb').slice(0, 80)}`;
}

/** Idempotent: subscribes to undici's request lifecycle channels once per process. */
export function installApiMetrics(): void {
  if (!apiMetricsEnabled()) return;
  const s = state();
  if (s.installed) return;
  s.installed = true;
  const open = new WeakMap<object, { host: string; started: number }>();
  const finish = (request: object, error: boolean) => {
    const entry = open.get(request);
    if (!entry) return;
    open.delete(request);
    const bucket = (s.hosts[entry.host] ??= { calls: 0, ms: 0, errors: 0 });
    bucket.ms += Date.now() - entry.started;
    if (error) bucket.errors += 1;
  };
  try {
    diagnosticsChannel.subscribe('undici:request:create', (message) => {
      const request = (message as { request?: UndiciRequest }).request;
      if (!request) return;
      const host = hostOf(request.origin);
      if (!host) return;
      (s.hosts[host] ??= { calls: 0, ms: 0, errors: 0 }).calls += 1;
      const pk = pathKey(host, request.path);
      s.paths[pk] = (s.paths[pk] ?? 0) + 1;
      open.set(request, { host, started: Date.now() });
    });
    diagnosticsChannel.subscribe('undici:request:trailers', (message) => {
      const request = (message as { request?: object }).request;
      if (request) finish(request, false);
    });
    diagnosticsChannel.subscribe('undici:request:error', (message) => {
      const request = (message as { request?: object }).request;
      if (request) finish(request, true);
    });
  } catch { /* metrics are optional */ }
}

export function readApiMetrics(reset = false): { since: string; total: number; totalMs: number; hosts: Record<string, HostStats>; paths: Record<string, number> } {
  const s = state();
  const hosts = Object.fromEntries(Object.entries(s.hosts).map(([h, v]) => [h, { ...v }]));
  const total = Object.values(hosts).reduce((n, v) => n + v.calls, 0);
  const totalMs = Object.values(hosts).reduce((n, v) => n + v.ms, 0);
  const paths = Object.fromEntries(Object.entries(s.paths).sort((a, b) => b[1] - a[1]).slice(0, 40));
  const out = { since: new Date(s.since).toISOString(), total, totalMs, hosts, paths };
  if (reset) { s.hosts = {}; s.paths = {}; s.since = Date.now(); }
  return out;
}

installApiMetrics();
