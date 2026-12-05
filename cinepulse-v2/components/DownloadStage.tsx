'use client';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Check, Copy, Download, Laptop, Share2, Smartphone } from 'lucide-react';
import type { Title } from '@/lib/types';
import { apiShared } from './client';
import { useInstallMode } from './InstallPrompt';
import { isIosSafari, isStandalone, promptInstall, startInstallSupport, subscribeInstall, wasInstalled } from '@/lib/installPrompt';
import './download-stage.css';

type Device = 'phone' | 'pc';

/** True inside the installed app, or once this browser has installed it. */
function useInstalled(): boolean {
  return useSyncExternalStore(subscribeInstall, () => isStandalone() || wasInstalled(), () => false);
}

/** Phone or computer, and the platform's name, worked out after mount so server and client agree. */
function useDevice(): { device: Device; name: string | null } {
  const [state, setState] = useState<{ device: Device; name: string | null }>({ device: 'pc', name: null });
  useEffect(() => {
    const ua = navigator.userAgent;
    const ipad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    const name = /Android/i.test(ua) ? 'Android' : /iPhone|iPod/i.test(ua) ? 'iPhone' : ipad ? 'iPad'
      : /Windows/i.test(ua) ? 'Windows' : /Macintosh/i.test(ua) ? 'Mac' : /CrOS/i.test(ua) ? 'Chromebook' : /Linux/i.test(ua) ? 'Linux' : null;
    setState({ device: /Android|iPhone|iPod/i.test(ua) || ipad ? 'phone' : 'pc', name });
  }, []);
  return state;
}

/** How to install on this device from the browser's own menu (when it gives us no install prompt). */
function hereSteps(): string {
  const ua = navigator.userAgent;
  if (isIosSafari()) return 'In Safari, tap Share, then Add to Home Screen.';
  if (/CriOS|FxiOS|EdgiOS/i.test(ua)) return 'On iPhone and iPad, open CinePulse in Safari, tap Share, then Add to Home Screen.';
  if (/Firefox/i.test(ua) && !/Android/i.test(ua)) return 'Firefox on desktop can’t install web apps. Open CinePulse in Chrome, Edge or Safari to install it.';
  if (/Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua)) return 'In Safari, choose File › Add to Dock.';
  if (/Android/i.test(ua)) return 'Open your browser menu (⋮) and tap Install app or Add to Home screen.';
  return 'Click the install icon at the right of the address bar, or open the browser menu (⋮) and choose Install CinePulse.';
}

/** How to get it on the other kind of device. */
function otherSteps(target: Device): string {
  return target === 'phone'
    ? 'Open this link on your phone. On Android, tap Install app in the browser menu; on iPhone, tap Share, then Add to Home Screen.'
    : 'Open this link on your computer in Chrome, Edge or Safari, then click Install in the address bar or browser menu.';
}

/**
 * The footer's download section: a big heading and one button per device over a slowly drifting
 * wall of posters. CinePulse installs as an app from the browser (no app store), so the button for
 * this device installs it in one click where the browser allows; the other explains how to get it
 * on that device and offers the link.
 */
export function DownloadStage({ toast }: { toast?: (text: string) => void }) {
  const mode = useInstallMode();
  const installed = useInstalled();
  const { device, name } = useDevice();
  const [panel, setPanel] = useState<{ target: Device; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [posters, setPosters] = useState<Title[]>([]);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => { startInstallSupport(); }, []);

  // Posters load only when the section is about to scroll into view.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let done = false;
    const load = () => {
      if (done) return;
      done = true;
      apiShared<{ items: Title[] }>('/catalog?collection=trending&media=all&page=1')
        .then((r) => setPosters((r.items || []).filter((t) => t.poster).slice(0, 18)))
        .catch(() => {});
    };
    if (typeof IntersectionObserver === 'undefined') { load(); return; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const press = async (target: Device) => {
    setCopied(false);
    if (target === device) {
      if (installed) { setPanel({ target, text: 'CinePulse is already installed here. Open it from your home screen or apps.' }); return; }
      if (mode === 'prompt') {
        setPanel(null);
        if (await promptInstall()) toast?.('Installing CinePulse…');
        return;
      }
      setPanel((p) => (p?.target === target ? null : { target, text: hereSteps() }));
      return;
    }
    setPanel((p) => (p?.target === target ? null : { target, text: otherSteps(target) }));
  };

  const link = typeof window !== 'undefined' ? window.location.origin : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { toast?.('Couldn’t copy. The link is ' + link); }
  };
  const share = async () => {
    try { await navigator.share({ title: 'CinePulse', text: 'Get the CinePulse app', url: link }); } catch {}
  };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const order: Device[] = device === 'phone' ? ['phone', 'pc'] : ['pc', 'phone'];
  const label = (d: Device) => {
    if (d === device && installed) return 'Installed on this device';
    if (d === device && name) return `Download for ${name}`;
    return d === 'phone' ? 'Download for Phone' : 'Download for PC';
  };

  // Three rows of posters drifting in opposite directions (each row doubled for a seamless loop).
  const rows = posters.length >= 6 ? [0, 1, 2].map((r) => {
    const row = posters.filter((_, i) => i % 3 === r);
    return [...row, ...row, ...row];
  }) : [];

  return (
    <section ref={ref} className="dls" aria-labelledby="dls-title">
      <div className="dls-wall" aria-hidden="true">
        {rows.map((row, r) => (
          <div key={r} className="dls-row" style={{ '--dir': r === 1 ? 'reverse' : 'normal', '--dur': `${70 + r * 14}s` } as CSSProperties}>
            {row.map((t, i) => <img key={`${t.id}-${i}`} src={t.poster!.replace('/w500/', '/w342/')} alt="" loading="lazy" decoding="async" />)}
          </div>
        ))}
      </div>
      <div className="dls-shade" aria-hidden="true" />

      <div className="dls-copy">
        <span className="dls-kicker">Free · phone and computer · no app store</span>
        <h2 id="dls-title" className="dls-title">Download CinePulse</h2>
        <div className="dls-actions">
          {order.map((d, i) => (
            <button
              key={d}
              type="button"
              className={`dls-btn${i === 0 ? ' is-primary' : ''}${panel?.target === d ? ' is-on' : ''}`}
              onClick={() => void press(d)}
              aria-expanded={panel ? panel.target === d : false}
            >
              {d === device && installed ? <Check size={18} aria-hidden="true" /> : d === 'phone' ? <Smartphone size={18} aria-hidden="true" /> : <Laptop size={18} aria-hidden="true" />}
              <span>{label(d)}</span>
              {i === 0 && !(d === device && installed) && <Download size={16} className="dls-btn-dl" aria-hidden="true" />}
            </button>
          ))}
        </div>
        {panel && (
          <div className="dls-panel" role="status" key={panel.target + panel.text}>
            <p>{panel.text}</p>
            {panel.target !== device && (
              <div className="dls-link">
                <code>{link.replace(/^https?:\/\//, '')}</code>
                <button type="button" onClick={() => void copy()}>{copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy link</>}</button>
                {canShare && <button type="button" onClick={() => void share()}><Share2 size={14} /> Share</button>}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
