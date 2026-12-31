'use client';
/** Pieces shared by the admin console's tabs. */
import { useEffect, useState, type ReactNode } from 'react';
import { Laptop, Smartphone, Tablet } from 'lucide-react';
import { VerifiedBadge } from '@/components/VerifiedBadge';
import { parseTime } from '@/lib/time';

// ─── Helpers ─────────────────────────────────────────────────────────────────
export const toMs = parseTime;
export function ago(v: string | number | null): string {
  if (v === null) return 'never';
  if (!Number.isFinite(toMs(v))) return 'time unknown';
  const s = Math.max(0, Math.round((Date.now() - toMs(v)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
const when = (v: string | number, o: Intl.DateTimeFormatOptions) => { const ms = toMs(v); return Number.isFinite(ms) ? new Date(ms).toLocaleString([], o) : 'Time unknown'; };
export const dateOf = (v: string | number) => when(v, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const fullDate = (v: string | number) => when(v, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const timeOf = (v: string | number) => when(v, { hour: '2-digit', minute: '2-digit' });
/** "Today", "Yesterday" or the date, in the reader's own time zone: the headings of the logs. */
export function dayOf(v: string | number): string {
  const ms = toMs(v);
  if (!Number.isFinite(ms)) return 'Time unknown';
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const back = Math.round((start(new Date()) - start(new Date(ms))) / 86_400_000);
  return back === 0 ? 'Today' : back === 1 ? 'Yesterday' : new Date(ms).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
export const span = (a: number, b: number) => { const m = Math.max(1, Math.round((b - a) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`; };
export const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = window.setTimeout(() => setV(value), ms); return () => window.clearTimeout(t); }, [value, ms]);
  return v;
}

/** Fetches a file from the admin API and saves it. Throws when the server refuses. */
export async function downloadFile(path: string, name: string) {
  const res = await fetch(path, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Export failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export function DeviceIcon({ device }: { device: string }) {
  return device === 'phone' ? <Smartphone size={14} /> : device === 'tablet' ? <Tablet size={14} /> : <Laptop size={14} />;
}
export function Avatar({ name, src }: { name: string | null; src?: string | null }) {
  return <span className="cpa-ava">{src ? <img src={src} alt="" /> : (name || 'G').trim().charAt(0).toUpperCase()}</span>;
}
export function Who({ name, username, sub, src, onOpen }: { name: string | null; username: string | null; sub?: string; src?: string | null; onOpen?: () => void }) {
  const inner = (
    <>
      <Avatar name={name} src={src} />
      <span className="cpa-who-txt"><b>{username || name ? name || username : 'Guest'}<VerifiedBadge username={username} size={13} /></b><small>{sub ?? (username ? `@${username}` : 'Anonymous visitor')}</small></span>
    </>
  );
  return onOpen ? <button type="button" className="cpa-who is-link" onClick={onOpen}>{inner}</button> : <span className="cpa-who">{inner}</span>;
}
export function Card({ title, icon, children, extra, wide }: { title: string; icon: ReactNode; children: ReactNode; extra?: ReactNode; wide?: boolean }) {
  return (
    <section className={`cpa-card${wide ? ' is-wide' : ''}`}>
      <header><h2>{icon}{title}</h2>{extra}</header>
      {children}
    </section>
  );
}
export function Seg<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: Array<[T, string]> }) {
  return (
    <div className="cpa-seg" role="group">
      {options.map(([k, l]) => <button key={k} type="button" className={value === k ? 'is-on' : ''} onClick={() => onChange(k)} aria-pressed={value === k}>{l}</button>)}
    </div>
  );
}
/** A button that asks "Sure?" on the first click and acts on the second. */
export function ConfirmButton({ children, onConfirm, tone = 'danger', disabled }: { children: ReactNode; onConfirm: () => void | Promise<void>; tone?: 'danger' | 'ok' | 'plain'; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = window.setTimeout(() => setArmed(false), 3500); return () => window.clearTimeout(t); }, [armed]);
  return (
    <button type="button" className={`cpa-btn is-${tone}${armed ? ' is-armed' : ''}`} disabled={disabled} onClick={() => { if (armed) { setArmed(false); void onConfirm(); } else setArmed(true); }}>
      {armed ? 'Click again to confirm' : children}
    </button>
  );
}

export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p className="cpa-empty" role="alert">
      {message || 'Couldn’t load this right now.'}{' '}
      <button type="button" className="cpa-link" onClick={onRetry}>Retry</button>
    </p>
  );
}
