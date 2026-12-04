'use client';
import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { api } from './client';

interface Notice { id: string; text: string; tone: 'info' | 'warn' | 'success'; link: string | null }
const KEY = 'cinepulse_notice_dismissed';

/** The banner an admin can post from the console (System tab). Dismissed per notice, per device. */
export function SiteNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ notice: Notice | null }>('/site-notice').then((r) => {
      if (!alive || !r.notice) return;
      try { if (localStorage.getItem(KEY) === r.notice.id) return; } catch {}
      setNotice(r.notice);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!notice) return null;
  const Icon = notice.tone === 'warn' ? AlertTriangle : notice.tone === 'success' ? CheckCircle2 : Info;
  const dismiss = () => { try { localStorage.setItem(KEY, notice.id); } catch {} setNotice(null); };
  return (
    <div className={`site-notice is-${notice.tone}`} role="status">
      <Icon size={15} aria-hidden="true" />
      <p>{notice.text}{notice.link && <> <a href={notice.link} target={notice.link.startsWith('http') ? '_blank' : undefined} rel="noreferrer">Learn more</a></>}</p>
      <button type="button" onClick={dismiss} aria-label="Dismiss notice"><X size={15} /></button>
    </div>
  );
}
