'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Clapperboard, LoaderCircle, Pause, Play, RotateCcw, Share2, Sparkles, Star, Target, X } from 'lucide-react';
import type { WrappedSummary } from '@/lib/wrapped';
import { cinemaStatus } from '@/lib/wrappedStatus';
import { WrappedObject } from './WrappedObject';
import { api } from './client';
import { useReducedMotion } from './hooks/useReducedMotion';
import './wrapped-story.css';

const SLIDE_MS = 6500;
const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const STYLE_COPY = {
  generous: { label: 'Generous rater', text: 'You go in hoping to love it, and usually do.' },
  balanced: { label: 'Balanced critic', text: 'Fair, measured, and hard to fool.' },
  tough: { label: 'Tough critic', text: 'Stars are earned with you, never given.' },
} as const;

type Slide = { key: string; tone: string; body: React.ReactNode };

function useCountUp(target: number, run: boolean, reduced: boolean): number {
  const [value, setValue] = useState(reduced ? target : 0);
  useEffect(() => {
    if (!run) return;
    if (reduced || target <= 0) { setValue(target); return; }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 1100);
      setValue(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, run, reduced]);
  return value;
}

function Big({ n, reduced }: { n: number; reduced: boolean }) {
  return <>{useCountUp(n, true, reduced).toLocaleString()}</>;
}

function Stars({ rating }: { rating: number | null }) {
  if (rating === null) return null;
  const full = Math.floor(rating);
  return <span className="wr-stars" role="img" aria-label={`${rating} stars`}>{'★'.repeat(full)}{rating - full >= 0.5 ? '½' : ''}</span>;
}

type CardFormat = 'story' | 'post' | 'square' | 'wide';
/** One design in each platform's shape (server renders them: lib/wrappedCard.tsx). */
const FORMATS: Array<{ key: CardFormat; label: string; ratio: string; where: string }> = [
  { key: 'story', label: 'Story', ratio: '9:16', where: 'Instagram · WhatsApp Status · Snapchat' },
  { key: 'post', label: 'Post', ratio: '4:5', where: 'Instagram feed' },
  { key: 'square', label: 'Square', ratio: '1:1', where: 'Facebook · WhatsApp chats' },
  { key: 'wide', label: 'Wide', ratio: '16:9', where: 'X · LinkedIn · Discord' },
];

async function fetchCard(year: number, format: CardFormat): Promise<Blob> {
  const res = await fetch(`/api/wrapped/card?year=${year}&format=${format}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('The share card could not be made right now.');
  return res.blob();
}

async function shareCard(year: number, format: CardFormat, blob: Blob, caption: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], `cinepulse-wrapped-${year}-${format}.png`, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: `My ${year} on CinePulse`, text: caption });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'downloaded';
}

export function WrappedStory({ year, name, onClose, onNavigate }: { year: number; name: string; onClose: () => void; onNavigate?: (view: 'predictions' | 'discover') => void }) {
  const reduced = useReducedMotion();
  const [data, setData] = useState<WrappedSummary | null>(null);
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [held, setHeld] = useState(false);
  const [paused, setPaused] = useState(false);
  const [shareState, setShareState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [shareNote, setShareNote] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [cards, setCards] = useState<Partial<Record<CardFormat, { blob: Blob; url: string } | 'loading' | 'error'>>>({});
  const closeRef = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; t: number; target: EventTarget | null } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<{ wrapped: WrappedSummary }>(`/wrapped?year=${year}`, 'GET', undefined, controller.signal)
      .then((d) => setData(d.wrapped))
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message || 'Your Wrapped could not be loaded.'); });
    return () => controller.abort();
  }, [year]);

  // Lock the page behind, focus the close button, and give focus back when done.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const html = document.documentElement.style.overflow;
    const body = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.documentElement.style.overflow = html;
      document.body.style.overflow = body;
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const status = useMemo(() => (data && data.hasData ? cinemaStatus(data) : null), [data]);

  // Every slide shares one layout (inspired by story-style recap cards): a small label, one big
  // word or number, a glossy object, and a first-person line around one bold figure.
  const slides = useMemo<Slide[]>(() => {
    if (!data) return [];
    const w = data;
    if (!w.hasData) {
      return [{
        key: 'empty', tone: 'violet', body: (
          <div className="ws">
            <span className="ws-label">CinePulse Wrapped {w.year}</span>
            <h2 className="ws-word">Coming soon</h2>
            <WrappedObject kind="reel" size={200} />
            <p className="ws-line">Mark films as watched or log them in your diary, and your {w.year} Wrapped fills itself in.</p>
            <button type="button" className="wr-btn is-primary" onClick={() => { onClose(); onNavigate?.('discover'); }}>Find something to watch</button>
          </div>
        ),
      }];
    }
    const out: Slide[] = [];
    out.push({
      key: 'intro', tone: 'violet', body: (
        <div className="ws">
          <span className="ws-label">CinePulse Wrapped</span>
          <h2 className="ws-word ws-year">{w.year}</h2>
          <WrappedObject kind="reel" size={230} />
          <p className="ws-line">{name ? <><b>{name}</b>, this </> : 'This '}was your year in film: everything you watched, rated and called.</p>
          <span className="wr-hint">Tap to start</span>
        </div>
      ),
    });
    out.push({
      key: 'count', tone: 'indigo', body: (
        <div className="ws">
          <span className="ws-label">My year in titles</span>
          <h2 className="ws-word ws-num"><Big n={w.filmsWatched} reduced={reduced} /></h2>
          <WrappedObject kind="ticket" size={170} />
          <p className="ws-line">
            <b>{w.moviesWatched}</b> {w.moviesWatched === 1 ? 'film' : 'films'} and <b>{w.seriesWatched}</b> series
            {w.hoursWatched > 0 ? <>, about <b>{w.hoursWatched}</b> hours of film</> : null}.
            {w.firstWatch ? <> It all started with <b>{w.firstWatch.title}</b>.</> : null}
          </p>
        </div>
      ),
    });
    if (status) {
      out.push({
        key: 'status', tone: 'magenta', body: (
          <div className="ws ws-status">
            <span className="ws-label">My Cinema Status</span>
            <h2 className="ws-word">{status.title}</h2>
            <WrappedObject kind={status.object} size={250} />
            <p className="ws-line">{status.line[0]}<b>{status.line[1]}</b>{status.line[2]}</p>
          </div>
        ),
      });
    }
    if (w.topGenres.length) {
      const max = w.topGenres[0].count || 1;
      out.push({
        key: 'genres', tone: 'amber', body: (
          <div className="ws">
            <span className="ws-label">My top genre</span>
            <h2 className="ws-word">{w.topGenres[0].name}</h2>
            <WrappedObject kind="popcorn" size={140} />
            <ol className="wr-bars ws-bars">
              {w.topGenres.map((g, i) => (
                <li key={g.name} style={{ '--w': `${Math.max(18, (g.count / max) * 100)}%`, '--i': i } as React.CSSProperties}>
                  <span>{g.name}</span><b>{g.count}</b><i />
                </li>
              ))}
            </ol>
            <p className="ws-line"><b>{w.genreCount}</b> {w.genreCount === 1 ? 'genre' : 'genres'} in all{w.favoriteDecade ? <>, mostly from the <b>{w.favoriteDecade}</b></> : null}.</p>
          </div>
        ),
      });
    }
    if (w.busiestMonth) {
      const peak = Math.max(1, ...w.months);
      out.push({
        key: 'months', tone: 'blue', body: (
          <div className="ws">
            <span className="ws-label">My busiest month</span>
            <h2 className="ws-word">{w.busiestMonth.label}</h2>
            <div className="wr-months ws-months" aria-hidden="true">
              {w.months.map((n, i) => (
                <span key={i} className={i === Number(w.busiestMonth!.month.slice(5)) - 1 ? 'is-peak' : ''} style={{ '--h': `${Math.max(4, (n / peak) * 100)}%`, '--i': i } as React.CSSProperties}>
                  <i /><small>{MONTH_LETTERS[i]}</small>
                </span>
              ))}
            </div>
            <p className="ws-line"><b>{w.busiestMonth.count}</b> {w.busiestMonth.count === 1 ? 'title' : 'titles'} that month. The screen was rarely off.</p>
          </div>
        ),
      });
    }
    if (w.topFilms.length) {
      const rated = w.topFilms.some((f) => f.rating !== null);
      out.push({
        key: 'top', tone: 'rose', body: (
          <div className="ws">
            <span className="ws-label">{rated ? 'My highest rated' : 'My year in posters'}</span>
            <h2 className="ws-word">Top {w.topFilms.length === 1 ? 'pick' : w.topFilms.length}</h2>
            <ol className="ws-posters">
              {w.topFilms.slice(0, 5).map((f, i) => (
                <li key={f.titleId} style={{ '--i': i, '--n': Math.min(5, w.topFilms.length) } as React.CSSProperties}>
                  {f.poster ? <img src={f.poster} alt="" loading="eager" /> : <span className="wr-poster-fallback">{f.title}</span>}
                  <span className="ws-rank">{i + 1}</span>
                </li>
              ))}
            </ol>
            <p className="ws-line"><b>{w.topFilms[0].title}</b>{w.topFilms[0].rating !== null ? <> led the year at <Stars rating={w.topFilms[0].rating} /></> : ' topped my year'}.</p>
          </div>
        ),
      });
    }
    if (w.ratings.count > 0) {
      const style = w.ratings.style ? STYLE_COPY[w.ratings.style] : null;
      out.push({
        key: 'ratings', tone: 'gold', body: (
          <div className="ws">
            <span className="ws-label">My rating style</span>
            <h2 className="ws-word">{style ? style.label : `${w.ratings.average?.toFixed(1)}★ average`}</h2>
            <WrappedObject kind="glasses" size={200} />
            <p className="ws-line">{style ? `${style.text} ` : ''}<b>{w.ratings.count}</b> ratings, averaging <b>{w.ratings.average?.toFixed(1)}★</b>{w.ratings.fiveStars > 0 ? <>, with <b>{w.ratings.fiveStars}</b> five-star {w.ratings.fiveStars === 1 ? 'pick' : 'picks'}</> : null}.</p>
          </div>
        ),
      });
    }
    out.push({
      key: 'calls', tone: 'indigo', body: w.predictions.calls > 0 ? (
        <div className="ws">
          <span className="ws-label">My opening calls</span>
          <h2 className="ws-word ws-num">{w.predictions.accuracy !== null ? `${w.predictions.accuracy}%` : w.predictions.calls}</h2>
          <WrappedObject kind="crystal" size={190} />
          <p className="ws-line">{w.predictions.resolved > 0
            ? <><b>{w.predictions.correct}</b> of <b>{w.predictions.resolved}</b> resolved hit-or-flop calls landed, from <b>{w.predictions.calls}</b> made.</>
            : <><b>{w.predictions.calls}</b> {w.predictions.calls === 1 ? 'call' : 'calls'} made. The box office hasn’t had its say yet.</>}</p>
        </div>
      ) : (
        <div className="ws">
          <span className="ws-label">My opening calls</span>
          <h2 className="ws-word">Next year</h2>
          <WrappedObject kind="crystal" size={190} />
          <p className="ws-line">Call a film hit or flop before it opens and see how your instincts stack up.</p>
          <button type="button" className="wr-btn" onClick={() => { onClose(); onNavigate?.('predictions'); }}>Make a call</button>
        </div>
      ),
    });
    out.push({ key: 'finale', tone: 'violet', body: null });
    return out;
  }, [data, name, reduced, onClose, onNavigate, status]);

  const count = slides.length;
  const last = count - 1;
  const go = useCallback((delta: number) => setIndex((i) => Math.max(0, Math.min(last, i + delta))), [last]);
  const isFinale = slides[index]?.key === 'finale';
  const autoPlay = !reduced && !paused && !held && count > 1 && index < last;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === ' ' && !(e.target as HTMLElement)?.closest?.('button')) { e.preventDefault(); setPaused((p) => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    press.current = { x: e.clientX, y: e.clientY, t: performance.now(), target: e.target };
    setHeld(true);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const p = press.current;
    press.current = null;
    setHeld(false);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (dy > 90 && Math.abs(dy) > Math.abs(dx)) { onClose(); return; }
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) { go(dx < 0 ? 1 : -1); return; }
    if (performance.now() - p.t > 350 || Math.abs(dx) > 12 || Math.abs(dy) > 12) return; // a hold or drag, not a tap
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    go(e.clientX - rect.left < rect.width / 3 ? -1 : 1);
  };

  const caption = data && status
    ? `My ${data.year} on CinePulse: ${status.title}. ${status.line.join('')} #CinePulseWrapped`
    : `My year in film on CinePulse #CinePulseWrapped`;

  // Opening the picker renders each shape once (previews), one after another; sharing reuses them.
  const openShare = async () => {
    if (!data) return;
    setShareOpen(true);
    setShareNote('');
    for (const f of FORMATS) {
      if (cards[f.key] && cards[f.key] !== 'error') continue;
      setCards((c) => ({ ...c, [f.key]: 'loading' }));
      try {
        const blob = await fetchCard(data.year, f.key);
        setCards((c) => ({ ...c, [f.key]: { blob, url: URL.createObjectURL(blob) } }));
      } catch {
        setCards((c) => ({ ...c, [f.key]: 'error' }));
      }
    }
  };
  // Preview images are freed only when Wrapped closes (not on every update, which would break them).
  const previewUrls = useRef<string[]>([]);
  useEffect(() => { Object.values(cards).forEach((c) => { if (c && typeof c === 'object' && !previewUrls.current.includes(c.url)) previewUrls.current.push(c.url); }); }, [cards]);
  useEffect(() => () => { previewUrls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const doShare = async (format: CardFormat) => {
    if (!data) return;
    setShareState('busy');
    setShareNote('');
    try {
      const ready = cards[format];
      const blob = ready && typeof ready === 'object' ? ready.blob : await fetchCard(data.year, format);
      const result = await shareCard(data.year, format, blob, caption);
      setShareState(result === 'cancelled' ? 'idle' : 'done');
      setShareNote(result === 'downloaded' ? 'Saved to your downloads. Post it anywhere.' : result === 'shared' ? 'Shared!' : '');
    } catch (e) {
      setShareState('error');
      setShareNote((e as Error).message);
    }
  };
  const copyCaption = async () => {
    try { await navigator.clipboard.writeText(`${caption} ${window.location.origin}`); setShareNote('Caption copied.'); } catch { setShareNote('Couldn’t copy the caption.'); }
  };

  const finale = data && data.hasData ? (
    <div className="ws ws-finale">
      <span className="ws-label">That was my {data.year}</span>
      <h2 className="ws-word">{status?.title ?? 'Here’s to the next one'}</h2>
      {status && <WrappedObject kind={status.object} size={150} />}
      <div className="wr-summary ws-summary">
        <div><small>Titles</small><b>{data.filmsWatched}</b></div>
        <div><small>Hours</small><b>{data.hoursWatched}</b></div>
        <div><small>Top genre</small><b>{data.topGenres[0]?.name ?? '—'}</b></div>
        <div><small>Calls</small><b>{data.predictions.calls}</b></div>
      </div>
      <button type="button" className="wr-btn is-primary" onClick={() => void openShare()}>
        <Share2 size={17} /> Share my Wrapped
      </button>
      {shareNote && <p className={`wr-note ${shareState === 'error' ? 'is-error' : ''}`} role="status">{shareNote}</p>}
      <button type="button" className="wr-btn" onClick={() => setIndex(0)}><RotateCcw size={16} /> Watch again</button>
    </div>
  ) : null;

  const tone = slides[index]?.tone ?? 'mint';

  const content = (
    <div className="wr" role="dialog" aria-modal="true" aria-label={`Your ${year} CinePulse Wrapped`} data-tone={tone}>
      <div className="wr-bg" aria-hidden="true"><i /><i /><i /></div>
      <button type="button" className="wr-side wr-side-prev" onClick={() => go(-1)} disabled={index === 0} aria-label="Previous"><ChevronLeft size={22} /></button>
      <div className="wr-frame" ref={frameRef}>
        <div className="wr-progress" aria-hidden="true">
          {(count ? slides : [{ key: 'x' }]).map((s, i) => (
            <span key={s.key} className={i < index ? 'is-done' : i === index ? 'is-active' : ''}>
              {i === index && count > 1 && index < last && !reduced && (
                <i key={`${index}-${s.key}`} style={{ animationDuration: `${SLIDE_MS}ms`, animationPlayState: autoPlay ? 'running' : 'paused' }} onAnimationEnd={() => go(1)} />
              )}
            </span>
          ))}
        </div>
        <header className="wr-top">
          <span className="wr-brand"><Sparkles size={14} /> Wrapped {year}</span>
          {count > 1 && !reduced && index < last && (
            <button type="button" className="wr-icon-btn" onClick={() => setPaused((p) => !p)} aria-label={paused ? 'Play' : 'Pause'}>
              {paused ? <Play size={16} /> : <Pause size={16} />}
            </button>
          )}
          <button type="button" ref={closeRef} className="wr-icon-btn" onClick={onClose} aria-label="Close Wrapped"><X size={18} /></button>
        </header>
        <div className="wr-stage" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { press.current = null; setHeld(false); }}>
          {error ? (
            <div className="wr-center">
              <span className="wr-icon"><Clapperboard size={30} /></span>
              <h2 className="wr-h">Wrapped didn’t load</h2>
              <p className="wr-p">{error}</p>
              <button type="button" className="wr-btn" onClick={onClose}>Close</button>
            </div>
          ) : !data ? (
            <div className="wr-center" aria-busy="true"><LoaderCircle size={34} className="spin" /><p className="wr-p">Rewinding your year…</p></div>
          ) : (
            <section key={slides[index]?.key} className="wr-slide" aria-live="polite">
              {isFinale ? finale : slides[index]?.body}
            </section>
          )}
        </div>
        {shareOpen && (
          <div className="ws-share" role="dialog" aria-label="Share your Wrapped">
            <div className="ws-share-head">
              <b>Share to…</b>
              <button type="button" className="wr-icon-btn" onClick={() => setShareOpen(false)} aria-label="Close sharing"><X size={16} /></button>
            </div>
            <div className="ws-share-grid">
              {FORMATS.map((f) => {
                const c = cards[f.key];
                return (
                  <button key={f.key} type="button" className={`ws-share-tile is-${f.key}`} onClick={() => void doShare(f.key)} disabled={shareState === 'busy' || c === 'error'}>
                    <span className="ws-share-preview">
                      {c && typeof c === 'object' ? <img src={c.url} alt={`${f.label} card preview`} /> : c === 'error' ? <small>Couldn’t render</small> : <LoaderCircle size={18} className="spin" />}
                    </span>
                    <b>{f.label} <i>{f.ratio}</i></b>
                    <small>{f.where}</small>
                  </button>
                );
              })}
            </div>
            <button type="button" className="wr-btn" onClick={() => void copyCaption()}>Copy caption</button>
            {shareNote && <p className={`wr-note ${shareState === 'error' ? 'is-error' : ''}`} role="status">{shareNote}</p>}
          </div>
        )}
        <footer className="ws-foot" aria-hidden="true">
          <span className="ws-mark"><i /><i /><i /> cinepulse</span>
          <span>#CinePulseWrapped</span>
        </footer>
      </div>
      <button type="button" className="wr-side wr-side-next" onClick={() => go(1)} disabled={index >= last} aria-label="Next"><ChevronRight size={22} /></button>
    </div>
  );

  return createPortal(content, document.body);
}
