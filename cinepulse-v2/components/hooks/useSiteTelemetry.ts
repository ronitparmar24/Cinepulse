'use client';
import { useEffect, useRef } from 'react';
import { isStandalone } from '@/lib/installPrompt';

/**
 * Feeds the admin dashboard: a light heartbeat (about once a minute while the tab is visible, and
 * on each section change) for "live now" and daily visitors, plus a ping when the app is installed
 * or opened as an installed app. Visitors are counted by a random id kept on this device; nothing
 * else identifies a guest.
 */
const VID_KEY = 'cinepulse_vid';
const HEARTBEAT_MS = 60_000;

function visitorId(): string | null {
  try {
    let id = localStorage.getItem(VID_KEY);
    if (!id || !/^[a-zA-Z0-9_-]{12,64}$/.test(id)) {
      id = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
      localStorage.setItem(VID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

function deviceInfo() {
  const ua = navigator.userAgent;
  const touch = navigator.maxTouchPoints > 1;
  const ipad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch);
  const w = Math.min(window.screen?.width || window.innerWidth, window.innerWidth);
  const device = ipad || (touch && w >= 768 && w < 1100) ? 'tablet' : /Mobi|Android|iPhone|iPod/i.test(ua) ? 'phone' : 'desktop';
  const platform = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) || ipad ? 'iOS' : /Windows/i.test(ua) ? 'Windows'
    : /CrOS/i.test(ua) ? 'ChromeOS' : /Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Other';
  return { device, platform };
}

function send(path: string, body: Record<string, unknown>) {
  // keepalive lets the last beat go out even while the page is closing.
  void fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true, credentials: 'same-origin' })
    .then((r) => r.text()) // read the reply, or the browser keeps the request open
    .catch(() => {});
}

export function useSiteTelemetry(view: string) {
  const viewRef = useRef(view);
  viewRef.current = view;

  // Heartbeat
  useEffect(() => {
    const id = visitorId();
    if (!id) return;
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      send('presence', { visitorId: id, path: location.pathname, view: viewRef.current, standalone: isStandalone(), ...deviceInfo() });
    };
    beat();
    const timer = window.setInterval(beat, HEARTBEAT_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') beat(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // A section change counts as activity right away (throttled to one beat per 10 s).
  const lastViewBeat = useRef(0);
  useEffect(() => {
    const id = visitorId();
    if (!id || Date.now() - lastViewBeat.current < 10_000) return;
    lastViewBeat.current = Date.now();
    send('presence', { visitorId: id, path: location.pathname, view, standalone: isStandalone(), ...deviceInfo() });
  }, [view]);

  // Installs: accepted from the browser's prompt, and each launch of the installed app.
  useEffect(() => {
    const id = visitorId();
    if (!id) return;
    if (isStandalone()) send('telemetry/install', { visitorId: id, source: 'standalone', ...deviceInfo() });
    const onInstalled = () => send('telemetry/install', { visitorId: id, source: 'prompt', ...deviceInfo() });
    window.addEventListener('appinstalled', onInstalled);
    return () => window.removeEventListener('appinstalled', onInstalled);
  }, []);
}
