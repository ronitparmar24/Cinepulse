'use client';
/**
 * The row of shortcuts under the Home spotlight.
 *   Shelves (Trending trailers, Most anticipated, Streaming radar, Taste Pulse) behave like tabs:
 *   one opens at a time, and a highlight slides to it.
 *   Actions (Now in theaters, Nearby cinemas, The Opening Call) sit after a divider with an arrow,
 *   because they switch the view or open something rather than a shelf.
 * Each icon has its own small hover motion; counts pop in when they load. Styles: quick-rail.css.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Activity, ArrowUpRight, Check, Clapperboard, Clock, Dna, MapPin, Popcorn, Sparkles } from 'lucide-react';
import './quick-rail.css';

export type ShelfKey = 'trailers' | 'anticipated' | 'leaving' | 'taste';

interface Shelf { key: ShelfKey; label: string; icon: typeof Clapperboard; badge: string | null; hint: string; tone: 'mint' | 'amber' | 'violet' | 'sky' }

export function QuickRail({
  active, onToggle, counts, nowPlaying, onToggleNowPlaying, onNearby, onOpeningCall,
}: {
  active: ShelfKey | null;
  onToggle: (key: ShelfKey) => void;
  counts: { trailers: number | null; anticipated: number | null; streaming: { total: number; expiringCount: number; dropsCount: number } | null; taste: number };
  nowPlaying: boolean;
  onToggleNowPlaying: () => void;
  onNearby: () => void;
  onOpeningCall: () => void;
}) {
  const leavingOnly = !!counts.streaming && counts.streaming.expiringCount > 0 && counts.streaming.dropsCount === 0;
  const shelves: Shelf[] = [
    { key: 'trailers', label: 'Trending trailers', icon: Clapperboard, tone: 'sky', badge: counts.trailers !== null ? String(counts.trailers) : null, hint: 'Trailers gaining the most views this week' },
    { key: 'anticipated', label: 'Most anticipated', icon: Sparkles, tone: 'violet', badge: counts.anticipated !== null ? String(counts.anticipated) : null, hint: 'Upcoming films people are waiting for most' },
    { key: 'leaving', label: leavingOnly ? 'Leaving soon' : 'Streaming radar', icon: Clock, tone: 'amber', badge: counts.streaming ? (leavingOnly ? `${counts.streaming.expiringCount} leaving` : String(counts.streaming.total)) : null, hint: 'New on streaming, and what leaves soon' },
    { key: 'taste', label: 'Taste Pulse', icon: Dna, tone: 'mint', badge: counts.taste > 0 ? String(counts.taste) : null, hint: 'Picks shaped by your ratings and saves' },
  ];

  const scrollRef = useRef<HTMLDivElement>(null);
  const chipRefs = useRef<Partial<Record<ShelfKey, HTMLButtonElement | null>>>({});
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  // The highlight follows the open shelf (and re-measures when labels or the layout change).
  const measure = useCallback(() => {
    const el = active ? chipRefs.current[active] : null;
    setThumb(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
  }, [active]);
  const labelKey = shelves.map((s) => s.label + s.badge).join();
  useLayoutEffect(() => { measure(); }, [measure, labelKey]);

  const updateEdges = useCallback(() => {
    const s = scrollRef.current;
    if (!s) return;
    setEdges({ left: s.scrollLeft > 4, right: s.scrollLeft + s.clientWidth < s.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    updateEdges();
    const onResize = () => { measure(); updateEdges(); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [measure, updateEdges]);

  // On small screens, bring the opened chip into view.
  useEffect(() => {
    const el = active ? chipRefs.current[active] : null;
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [active]);

  const activeTone = shelves.find((s) => s.key === active)?.tone ?? 'mint';

  return (
    <nav className={`qr${edges.left ? ' fade-l' : ''}${edges.right ? ' fade-r' : ''}`} aria-label="Explore more">
      <div className="qr-scroll" ref={scrollRef} onScroll={updateEdges}>
        <div className="qr-group" role="group" aria-label="Open a shelf">
          {thumb && <span className={`qr-thumb tone-${activeTone}`} style={{ transform: `translateX(${thumb.x}px)`, width: thumb.w } as CSSProperties} aria-hidden="true" />}
          {shelves.map((s) => {
            const Icon = s.icon;
            const on = active === s.key;
            return (
              <button
                key={s.key}
                ref={(el) => { chipRefs.current[s.key] = el; }}
                type="button"
                className={`qr-chip tone-${s.tone}${on ? ' is-on' : ''}`}
                aria-expanded={on}
                onClick={() => onToggle(s.key)}
                title={s.hint}
              >
                <span className={`qr-icon qr-i-${s.key}`}><Icon size={15} /></span>
                <span className="qr-label">{s.label}</span>
                {s.badge !== null
                  ? <span key={s.badge} className="qr-badge">{s.badge}</span>
                  : <span className="qr-live" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        <span className="qr-sep" aria-hidden="true" />
        <div className="qr-group" role="group" aria-label="Go to">
          <button type="button" className={`qr-chip is-action${nowPlaying ? ' is-toggled' : ''}`} aria-pressed={nowPlaying} onClick={onToggleNowPlaying} title={nowPlaying ? 'Back to trending' : 'Show films in cinemas now'}>
            <span className="qr-icon qr-i-theaters">{nowPlaying ? <Check size={15} /> : <Popcorn size={15} />}</span>
            <span className="qr-label">{nowPlaying ? 'In theaters' : 'Now in theaters'}</span>
          </button>
          <button type="button" className="qr-chip is-action" onClick={onNearby} title="Find cinemas near you">
            <span className="qr-icon qr-i-cinemas"><MapPin size={15} /></span>
            <span className="qr-label">Nearby cinemas</span>
            <ArrowUpRight size={13} className="qr-go" aria-hidden="true" />
          </button>
          <button type="button" className="qr-chip is-action" onClick={onOpeningCall} title="Call upcoming releases hit or flop">
            <span className="qr-icon qr-i-opening"><Activity size={15} /></span>
            <span className="qr-label">The Opening Call</span>
            <ArrowUpRight size={13} className="qr-go" aria-hidden="true" />
          </button>
        </div>
      </div>
    </nav>
  );
}
