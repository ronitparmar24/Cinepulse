/**
 * Reads any timestamp the app stores, whichever database wrote it, as UTC milliseconds:
 *   "2026-12-31T16:30:12.123Z"          (written by the app)
 *   "2026-12-31 16:30:12"               (SQLite's CURRENT_TIMESTAMP)
 *   "2026-12-31 16:30:12.123456+00"     (Postgres' CURRENT_TIMESTAMP kept as text)
 * plus millisecond numbers and plain dates. Anything else is NaN.
 */
export function parseTime(v: string | number | null | undefined): number {
  if (typeof v === 'number') return v;
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(?:(Z)|([+-]\d{2}):?(\d{2})?)?$/i.exec(String(v ?? '').trim());
  if (!m) return NaN;
  const [, date, hhmm, sec, frac, , zoneH, zoneM] = m;
  const ms = ((frac ?? '.').slice(1) + '000').slice(0, 3);
  return Date.parse(`${date}T${hhmm ?? '00:00'}:${sec ?? '00'}.${ms}${zoneH ? `${zoneH}:${zoneM ?? '00'}` : 'Z'}`);
}

/** The same moment as an ISO string; text that isn't a timestamp comes back as it was. */
export function isoTime(v: string | number): string {
  const ms = parseTime(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : String(v);
}
