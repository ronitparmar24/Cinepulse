'use client';
/**
 * The frame every Home shelf shares (Trending trailers, Most anticipated, Streaming radar, Taste
 * Pulse): a plain header with a source credit, a segmented filter with a sliding highlight,
 * arrows and close, and a scrolling track whose cards cascade in when the shelf opens and again
 * when the filter changes. Styles: shelves.css.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import './shelves.css';

export type ShelfTone = 'sky' | 'violet' | 'amber' | 'mint';

export interface ShelfFilter<K extends string> { key: K; label: string; count?: number }

export function ShelfPanel<K extends string>({
  tone, icon, title, subtitle, source, filters, filter, onFilter, onClose, loading, empty, children, trackKey, label, active = true,
}: {
  tone: ShelfTone;
  icon: ReactNode;
  title: string;
  subtitle: string;
  source?: string;
  filters?: ShelfFilter<K>[];
  filter?: K;
  onFilter?: (key: K) => void;
  onClose?: () => void;
  loading?: boolean;
  /** Shown instead of the track when the current filter has no items. */
  empty?: ReactNode;
  children?: ReactNode;
  /** Changing it replays the card cascade (e.g. the filter key). */
  trackKey?: string;
  label: string;
  /** False while the shelf is collapsed; each time it turns true the entrance plays again. */
  active?: boolean;
}) {
  // A filter with nothing in it is hidden (unless it is the one selected).
  const shown = filters?.filter((f, i) => i === 0 || f.count !== 0 || f.key === filter);
  const trackRef = useRef<HTMLDivElement>(null);
  const segRef = useRef<HTMLDivElement>(null);
  const [can, setCan] = useState({ left: false, right: false });
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);

  const update = useCallback(() => {
    const t = trackRef.current;
    if (!t) return;
    setCan({ left: t.scrollLeft > 8, right: t.scrollLeft + t.clientWidth < t.scrollWidth - 8 });
  }, []);
  // Back to the first card only when the filter changes or the shelf reopens.
  useEffect(() => { trackRef.current?.scrollTo({ left: 0 }); }, [trackKey, active]);
  useEffect(() => {
    update();
    const onResize = () => update();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [update, children, trackKey, active]);

  const measure = useCallback(() => {
    const el = segRef.current?.querySelector<HTMLButtonElement>('button.is-on');
    setThumb(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
  }, []);
  const filterKey = shown?.map((f) => f.label + (f.count ?? '')).join() ?? '';
  useLayoutEffect(() => { measure(); }, [measure, filter, filterKey, active]);

  const step = (dir: -1 | 1) => {
    const t = trackRef.current;
    if (!t) return;
    t.scrollBy({ left: dir * Math.max(260, Math.floor(t.clientWidth * 0.8)), behavior: 'smooth' });
  };

  return (
    <section className={`sh sh-${tone}`} aria-label={title} aria-busy={loading || undefined}>
      {/* Remounted on each open so the header and cards animate in every time. */}
      <div key={active ? 'open' : 'closed'} className="sh-inner">
      <header className="sh-head">
        <span className="sh-icon" aria-hidden="true">{icon}</span>
        <div className="sh-titles">
          <h3>{title}</h3>
          <p>{subtitle}{source ? <span className="sh-source"> · {source}</span> : null}</p>
        </div>
        <div className="sh-tools">
          {shown && shown.length > 1 && (
            <div className="sh-seg" ref={segRef} role="group" aria-label={`Filter ${title}`}>
              {thumb && <span className="sh-seg-thumb" style={{ transform: `translateX(${thumb.x}px)`, width: thumb.w } as CSSProperties} aria-hidden="true" />}
              {shown.map((f) => (
                <button key={f.key} type="button" className={filter === f.key ? 'is-on' : ''} aria-pressed={filter === f.key} onClick={() => onFilter?.(f.key)}>
                  {f.label}{typeof f.count === 'number' && <i>{f.count}</i>}
                </button>
              ))}
            </div>
          )}
          <div className="sh-nav">
            <button type="button" onClick={() => step(-1)} disabled={!can.left} aria-label={`Scroll ${label} left`}><ChevronLeft size={16} /></button>
            <button type="button" onClick={() => step(1)} disabled={!can.right} aria-label={`Scroll ${label} right`}><ChevronRight size={16} /></button>
            {onClose && <button type="button" className="sh-close" onClick={onClose} aria-label={`Close ${title}`}><X size={15} /></button>}
          </div>
        </div>
      </header>

      {loading ? (
        <div className="sh-track sh-skel-track" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => <div key={i} className="sh-skel" style={{ '--i': i } as CSSProperties}><span /><b /><b className="short" /></div>)}
        </div>
      ) : empty ? (
        <div className="sh-empty">{empty}</div>
      ) : (
        <div key={trackKey} ref={trackRef} onScroll={update} className={`sh-track${can.left ? ' fade-l' : ''}${can.right ? ' fade-r' : ''}`} role="region" aria-label={label}>
          {children}
        </div>
      )}
      </div>
    </section>
  );
}

/** Index-based stagger for cards inside a ShelfPanel track. */
export const cascade = (i: number) => ({ '--i': Math.min(i, 10) } as CSSProperties);
