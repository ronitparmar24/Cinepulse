'use client';
import { useEffect, useState } from 'react';
import { Play, Sparkles, X } from 'lucide-react';
import { useApp } from './Context';
import { openWrapped, wrappedSeason, wrappedYear } from '@/lib/wrappedClient';
import './quick-rail.css';

/** Home banner for signed-in members from mid-November to January; dismissible per year. */
export function WrappedTeaser() {
  const { user } = useApp();
  const [visible, setVisible] = useState(false);
  const [closing, setClosing] = useState(false);
  const year = wrappedYear();
  const key = `cinepulse_wrapped_teaser_${year}`;

  useEffect(() => {
    if (!user || !wrappedSeason()) { setVisible(false); return; }
    let dismissed = false;
    try { dismissed = localStorage.getItem(key) === '1'; } catch {}
    setVisible(!dismissed);
  }, [user, key]);

  if (!visible) return null;
  const dismiss = () => {
    try { localStorage.setItem(key, '1'); } catch {}
    setClosing(true);
    // Collapse first, then unmount.
    setTimeout(() => setVisible(false), 450);
  };

  return (
    <div className={`wr2${closing ? ' is-closing' : ''}`} role="region" aria-label={`${year} Wrapped`}>
      <div className="wr2-inner">
        <div className="wr2-card">
          <button type="button" className="wr2-open" onClick={openWrapped}>
            <span className="wr2-orb" aria-hidden="true"><Sparkles size={21} /></span>
            <span className="wr2-text">
              <small>CinePulse Wrapped · {year}</small>
              <b>Your {year} in film is ready</b>
              <span>Your genres, hours watched, top-rated films and opening calls, in about a minute.</span>
            </span>
            <span className="wr2-cta"><i><Play size={11} fill="currentColor" /></i><em>Watch</em></span>
          </button>
          <button type="button" className="wr2-close" onClick={dismiss} aria-label="Hide the Wrapped banner"><X size={15} /></button>
        </div>
      </div>
    </div>
  );
}
