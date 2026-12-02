'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Download, PlusSquare, Share, X } from 'lucide-react';
import {
  DISMISS_KEY,
  VISITS_KEY,
  dismissalActive,
  installMode,
  isIosSafari,
  isStandalone,
  promptInstall,
  startInstallSupport,
  subscribeInstall,
  wasInstalled,
  type InstallMode,
} from '@/lib/installPrompt';

export function useInstallMode(): InstallMode {
  return useSyncExternalStore(subscribeInstall, installMode, () => null);
}

/**
 * Offers to install CinePulse once someone is clearly using it: from their second visit, or after
 * 40 seconds on the first. Dismissing hides it for three weeks. Never shown inside the installed app.
 */
export function InstallPrompt({ toast }: { toast?: (text: string) => void }) {
  const mode = useInstallMode();
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    startInstallSupport();
    let dismissedAt: number | null = null;
    let visits = 0;
    try {
      dismissedAt = Number(localStorage.getItem(DISMISS_KEY)) || null;
      visits = (Number(localStorage.getItem(VISITS_KEY)) || 0) + 1;
      localStorage.setItem(VISITS_KEY, String(visits));
    } catch {}
    if (dismissalActive(dismissedAt)) return;
    const timer = window.setTimeout(() => setReady(true), visits >= 2 ? 6000 : 40000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeInstall(() => {
      if (wasInstalled()) {
        setOpen(false);
        toast?.('CinePulse is installed. Open it from your home screen.');
      }
    });
    return () => { unsubscribe(); };
  }, [toast]);

  useEffect(() => {
    setOpen(ready && mode !== null);
  }, [ready, mode]);

  // Publish the card's height so the chat button can sit just above it on phones instead of
  // under it (chrome.css). Cleared when the card goes away.
  const cardRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const card = cardRef.current;
    if (!open || !card) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--install-card-h', `${Math.round(card.offsetHeight)}px`);
    publish();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(publish) : null;
    observer?.observe(card);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--install-card-h');
    };
  }, [open, mode]);

  if (!open || !mode) return null;

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch {}
    setOpen(false);
  };
  const install = async () => {
    const accepted = await promptInstall();
    if (!accepted) dismiss();
  };

  return (
    <aside ref={cardRef} className="install-card" role="dialog" aria-label="Install CinePulse">
      <img src="/icons/icon-192.png" alt="" width={44} height={44} />
      <div className="install-card-text">
        <b>Get the CinePulse app</b>
        {mode === 'ios' ? (
          <small>
            Tap <Share size={13} aria-label="Share" /> then <span className="install-ios-step"><PlusSquare size={13} aria-hidden="true" /> Add to Home Screen</span>
          </small>
        ) : (
          <small>Full screen, one tap from your home screen, no app store.</small>
        )}
      </div>
      {mode === 'prompt' && (
        <button type="button" className="install-card-btn" onClick={() => void install()}>
          <Download size={15} /> Install
        </button>
      )}
      <button type="button" className="install-card-close" onClick={dismiss} aria-label="Not now"><X size={16} /></button>
    </aside>
  );
}

/** True inside the installed app, or once this browser has installed it. */
function useInstalled(): boolean {
  return useSyncExternalStore(subscribeInstall, () => isStandalone() || wasInstalled(), () => false);
}

/** How to install from this browser's own menu, for when it gives us no install prompt. */
function manualSteps(): string {
  const ua = navigator.userAgent;
  if (isIosSafari()) return 'In Safari, tap Share, then Add to Home Screen.';
  if (/Firefox/i.test(ua) && !/Android/i.test(ua)) return 'Firefox on desktop can’t install web apps. Open CinePulse in Chrome, Edge or Safari to install it.';
  if (/Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua)) return 'In Safari, choose File › Add to Dock.';
  if (/Android/i.test(ua)) return 'Open your browser menu (⋮) and tap Install app or Add to Home screen.';
  return 'Open your browser menu (⋮) and choose Install CinePulse. In Edge it’s Apps › Install this site as an app.';
}

/**
 * Always-there "Get the app" card for the footer. Installs in one click where the browser allows
 * it, otherwise explains how to do it from the browser menu. Inside the installed app it says so.
 */
export function FooterInstall({ toast }: { toast?: (text: string) => void }) {
  const mode = useInstallMode();
  const installed = useInstalled();
  const [help, setHelp] = useState<string | null>(null);

  useEffect(() => { startInstallSupport(); }, []);

  if (installed) {
    return (
      <div className="footer-app is-installed">
        <img src="/icons/icon-192.png" alt="" width={40} height={40} loading="lazy" />
        <span className="footer-app-text"><b>You’re on the CinePulse app</b><small>Installed on this device</small></span>
        <Check size={18} className="footer-app-check" aria-hidden="true" />
      </div>
    );
  }

  const onClick = async () => {
    if (mode === 'prompt') {
      const accepted = await promptInstall();
      if (accepted) toast?.('Installing CinePulse…');
      return;
    }
    setHelp((h) => (h ? null : manualSteps()));
  };

  return (
    <div className={`footer-app${help ? ' is-open' : ''}`}>
      <img src="/icons/icon-192.png" alt="" width={40} height={40} loading="lazy" />
      <span className="footer-app-text">
        <b>Get the CinePulse app</b>
        <small>Free for phone and desktop · no app store</small>
      </span>
      <button type="button" className="footer-app-btn" onClick={() => void onClick()} aria-expanded={mode === 'prompt' ? undefined : !!help}>
        {mode === 'ios' ? <PlusSquare size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
        {mode === 'prompt' ? 'Download' : mode === 'ios' ? 'Add to Home' : 'Download'}
      </button>
      {help && <p className="footer-app-help" role="status">{help}</p>}
    </div>
  );
}
