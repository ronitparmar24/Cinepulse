'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from './client';

/**
 * Clear-logo art for titles (Home spotlight, title pages): fetched once per title, the image
 * downloaded and decoded before it is shown, and remembered for a day in localStorage so it is
 * instant on return visits. `useTitleLogo` adds a short grace period so the plain text title never
 * flashes up just before the logo replaces it.
 */
const STORE = 'cinepulse_hero_logos_v1';
const TTL = 24 * 3600_000;
const results = new Map<string, string | null>();
const jobs = new Map<string, Promise<string | null>>();
let storeRead = false;

function readStore() {
  if (storeRead || typeof window === 'undefined') return;
  storeRead = true;
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '{}') as Record<string, { u: string | null; at: number }>;
    for (const [id, v] of Object.entries(raw)) if (v && Date.now() - v.at < TTL) results.set(id, v.u);
  } catch {}
}

function writeStore(id: string, url: string | null) {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '{}') as Record<string, { u: string | null; at: number }>;
    raw[id] = { u: url, at: Date.now() };
    const kept = Object.entries(raw).sort((a, b) => b[1].at - a[1].at).slice(0, 120);
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(kept)));
  } catch {}
}

function decodeImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { (img.decode ? img.decode() : Promise.resolve()).then(() => resolve(true), () => resolve(true)); };
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

/** What's already known for a title: a URL, null (no logo), or undefined (not looked up yet). */
export function peekTitleLogo(id: string): string | null | undefined {
  readStore();
  return results.has(id) ? results.get(id) ?? null : undefined;
}

/** Starts (or joins) the lookup for a title's logo; resolves once the image is ready to paint. */
export function loadTitleLogo(id: string, name?: string): Promise<string | null> {
  readStore();
  const running = jobs.get(id);
  if (running) return running;
  const known = peekTitleLogo(id);
  const job = (async (): Promise<string | null> => {
    let url: string | null | undefined = known;
    if (url === undefined) {
      try {
        const res = await api<{ logoUrl: string | null }>(`/artwork/${encodeURIComponent(id)}${name ? `?title=${encodeURIComponent(name)}` : ''}`);
        url = res?.logoUrl || null;
      } catch {
        jobs.delete(id); // a failed lookup isn't remembered; the next view tries again
        return null;
      }
    }
    const ready: string | null = url && (await decodeImage(url)) ? url : null;
    results.set(id, ready);
    writeStore(id, ready);
    return ready;
  })();
  jobs.set(id, job);
  return job;
}

export type LogoState = 'wait' | 'logo' | 'text';

/**
 * The logo for a title plus what to show: 'logo' when it's ready, 'text' when there is none (or
 * it's taking longer than `graceMs`), 'wait' before that. `late` is true when the logo arrived
 * after the text was already showing, so callers can crossfade without an entrance delay.
 */
export function useTitleLogo(id: string | null | undefined, name?: string, graceMs = 650) {
  const [logo, setLogo] = useState<string | null | undefined>(() => (id ? peekTitleLogo(id) : null));
  const [waited, setWaited] = useState(false);
  const [late, setLate] = useState(false);
  const waitedRef = useRef(false);
  useEffect(() => {
    if (!id) { setLogo(null); return; }
    let alive = true;
    waitedRef.current = false;
    setWaited(false);
    setLate(false);
    setLogo(peekTitleLogo(id));
    void loadTitleLogo(id, name).then((url) => {
      if (!alive) return;
      if (url && waitedRef.current) setLate(true);
      setLogo(url);
    });
    const timer = window.setTimeout(() => { if (alive) { waitedRef.current = true; setWaited(true); } }, graceMs);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [id, name, graceMs]);
  const state: LogoState = logo ? 'logo' : logo === null || waited ? 'text' : 'wait';
  return { logo: logo || null, state, late, broken: () => setLogo(null) };
}
