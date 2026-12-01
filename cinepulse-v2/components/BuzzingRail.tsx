'use client';
/**
 * "Buzzing now" — what Trakt users are watching at this moment (films and series together),
 * mapped to TMDB titles server-side (/api/extras/buzzing, cached 30 min for everyone). Reuses
 * the Recently-viewed rail's wide frosted cards. Loads only when scrolled near, and renders
 * nothing when Trakt is not configured or returns nothing.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Clapperboard, Eye, Radio } from 'lucide-react';
import { useApp } from './Context';
import { api } from './client';

type BuzzingItem = { id: string; title: string; mediaType: 'movie' | 'tv'; poster: string | null; backdrop: string | null; watchers: number; releaseDate: string | null; genres: string[] };

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K` : String(n));

export function BuzzingRail() {
  const { openTitle } = useApp();
  const [items, setItems] = useState<BuzzingItem[] | null>(null);
  const [visible, setVisible] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    api<{ items: BuzzingItem[] }>('/extras/buzzing?limit=12', 'GET', undefined, controller.signal)
      .then((d) => setItems(Array.isArray(d.items) ? d.items : []))
      .catch((e) => { if (e?.name !== 'AbortError') setItems([]); });
    return () => controller.abort();
  }, [visible]);

  function updateEdges() {
    const el = railRef.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 });
  }
  useEffect(updateEdges, [items?.length]);
  function scrollRail(dir: 1 | -1) {
    railRef.current?.scrollBy({ left: dir * Math.max(280, (railRef.current?.clientWidth ?? 600) * 0.75), behavior: 'smooth' });
  }

  if (items !== null && items.length < 3) return null;

  return (
    <section ref={sectionRef} className="rv section buzz" aria-label="Buzzing now">
      {items && (
        <>
          <div className="top10-head">
            <div>
              <span className="eyebrow"><Radio size={12} aria-hidden="true" /> LIVE ON TRAKT</span>
              <h2>Buzzing now</h2>
            </div>
            <div className="rv-tools">
              <div className="top10-nav">
                <button type="button" onClick={() => scrollRail(-1)} disabled={edges.start} aria-label="Scroll buzzing titles left"><ChevronLeft size={18} /></button>
                <button type="button" onClick={() => scrollRail(1)} disabled={edges.end} aria-label="Scroll buzzing titles right"><ChevronRight size={18} /></button>
              </div>
            </div>
          </div>
          <div className={`rv-rail pl-mask${edges.start ? '' : ' is-scrolled'}${edges.end ? ' at-end' : ''}`} ref={railRef} onScroll={updateEdges}>
            {items.map((r, i) => {
              const art = r.backdrop || r.poster;
              return (
                <div key={r.id} className="rv-card" style={{ '--i': i } as CSSProperties}>
                  <button type="button" className="rv-open" onClick={() => openTitle(r.id)} aria-label={`Open ${r.title}, ${r.watchers} watching now on Trakt`}>
                    {art ? (
                      <img src={r.backdrop ? art.replace('/w1280/', '/w780/') : art.replace('/w500/', '/w342/')} alt="" loading="lazy" decoding="async" className={r.backdrop ? '' : 'is-poster'} />
                    ) : (
                      <span className="rv-fallback"><Clapperboard size={26} aria-hidden="true" /></span>
                    )}
                    <span className="rv-shade" aria-hidden="true" />
                    <span className="rv-info">
                      <b>{r.title}</b>
                      <small>{[r.mediaType === 'tv' ? 'Series' : 'Film', r.releaseDate?.slice(0, 4), r.genres[0]].filter(Boolean).join(' · ')}</small>
                    </span>
                    <span className="rv-when buzz-watchers"><Eye size={11} aria-hidden="true" /> {compact(r.watchers)} watching</span>
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
