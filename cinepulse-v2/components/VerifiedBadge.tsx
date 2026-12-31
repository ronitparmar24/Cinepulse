'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from './client';
import './verified.css';

/**
 * The blue tick. Who wears it comes from one small public list (GET /api/verified), loaded once and
 * shared by every badge on the page, so a name shows its tick wherever it appears.
 */
let verified: ReadonlySet<string> = new Set();
let loadedAt = 0;
let loading = false;
const listeners = new Set<() => void>();
const FRESH_MS = 5 * 60_000;

async function load(force = false) {
  if (loading || (!force && Date.now() - loadedAt < FRESH_MS)) return;
  loading = true;
  loadedAt = Date.now();
  try {
    // A forced reload (you were just verified) goes past the shared cache.
    const res = await api<{ members: Array<{ id: string; username: string | null }> }>(force ? `/verified?t=${Date.now()}` : '/verified');
    verified = new Set(res.members.flatMap((m) => (m.username ? [m.id, `@${m.username.toLowerCase()}`] : [m.id])));
    listeners.forEach((l) => l());
  } catch {
    loadedAt = Date.now() - FRESH_MS + 30_000; // try again in half a minute
  } finally {
    loading = false;
  }
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => verified;
const serverSnapshot = (): ReadonlySet<string> => EMPTY;
const EMPTY: ReadonlySet<string> = new Set();

/** Call after a tick is given or taken so names on this page update. */
export function refreshVerified() { void load(true); }

export function VerifiedMark({ size = 15, className = '' }: { size?: number; className?: string }) {
  return (
    <span className={`vf-mark ${className}`.trim()} role="img" aria-label="Verified" title="Verified by CinePulse" style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path className="vf-seal" d="M12 1.2l2.7 2 3.35-.3 1.4 3.05 3.05 1.4-.3 3.35 2 2.7-2 2.7.3 3.35-3.05 1.4-1.4 3.05-3.35-.3-2.7 2-2.7-2-3.35.3-1.4-3.05-3.05-1.4.3-3.35-2-2.7 2-2.7-.3-3.35 3.05-1.4 1.4-3.05 3.35.3z" transform="translate(0 -1.4)" />
        <path className="vf-check" d="M7.4 12.2l3.1 3.1 6.1-6.4" />
      </svg>
    </span>
  );
}

/** The tick beside a member's name, or nothing. Give it the member's id or username. */
export function VerifiedBadge({ id, username, size, className }: { id?: string | null; username?: string | null; size?: number; className?: string }) {
  const set = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  useEffect(() => { void load(); }, []);
  const on = (id && set.has(id)) || (username && set.has(`@${username.toLowerCase()}`));
  return on ? <VerifiedMark size={size} className={className} /> : null;
}
