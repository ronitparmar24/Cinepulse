'use client';
/**
 * "More like this" rail for the title modal. Poster-first cards with a match ring, the reason each
 * was picked, and feedback that changes the rail as you use it, like a feed that learns:
 *  - "Not for me" fades the card with Undo, then folds it away and slides in the next-best pick;
 *  - "Interested" adds a couple of films like that one right after it ("Because you liked …");
 *  - signed-in feedback also trains the server's taste profile; a guest's is kept on the device
 *    and sent as an exclude list, so dismissed films stay gone;
 *  - when every pick is dismissed the rail shows an empty state with "Find new picks".
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Compass, EyeOff, Film, Flame, Heart, RotateCcw, Sparkles, Tag, Wand2 } from 'lucide-react';
import type { RecommendedMovieWithReason } from '@/lib/recommendations';
import type { FeedbackSignal } from '@/lib/feedback/signals';
import { getLocalFeedback } from '@/lib/clientLocalFeedback';
import { api, trackEvent } from './client';
import { useApp } from './Context';
import { FeedbackControls } from './FeedbackControls';

const SHOWN = 8;        // cards on screen
const POOL = 18;        // fetched, so dismissed picks are replaced at once
const UNDO_MS = 6000;   // matches FeedbackControls' undo window
const HIDE_SIGNALS: FeedbackSignal[] = ['not_interested', 'already_seen', 'snooze'];

type Pick = RecommendedMovieWithReason & { boostedBy?: string; fresh?: boolean };

function MatchRing({ value }: { value: number }) {
  const r = 14;
  const c = 2 * Math.PI * r;
  return (
    <span className="wx-match" title={`${value}% match with this title`}>
      <svg viewBox="0 0 34 34" aria-hidden="true">
        <circle className="wx-match-track" cx="17" cy="17" r={r} />
        <circle className="wx-match-value" cx="17" cy="17" r={r} style={{ strokeDasharray: c, strokeDashoffset: c * (1 - value / 100) }} />
      </svg>
      <b>{value}</b>
    </span>
  );
}

/** A guest's "not interested" titles (kept on the device), sent so the server leaves them out. */
function localExcludes(): string[] {
  try {
    return getLocalFeedback().filter((f) => HIDE_SIGNALS.includes(f.signal)).map((f) => String(f.title?.id)).filter(Boolean);
  } catch { return []; }
}

export function WhyThisMovie({ titleId }: { titleId: string }) {
  const { openTitle, user } = useApp();
  const [picks, setPicks] = useState<Pick[]>([]);
  const reserve = useRef<Pick[]>([]);
  const [hiding, setHiding] = useState<Map<string, FeedbackSignal>>(new Map()); // in the undo window
  const [leaving, setLeaving] = useState<Set<string>>(new Set());               // folding away
  const [loading, setLoading] = useState(true);
  const [refilling, setRefilling] = useState(false);
  const [everLoaded, setEverLoaded] = useState(false);
  const seen = useRef<Set<string>>(new Set());
  const timers = useRef<Map<string, number>>(new Map());
  const railRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const fetchPicks = useCallback(async (forId: string, limit: number, extraExclude: string[] = [], signal?: AbortSignal) => {
    const exclude = [...new Set([...(user ? [] : localExcludes()), ...extraExclude])].slice(0, 100);
    const qs = `?limit=${limit}${exclude.length ? `&exclude=${encodeURIComponent(exclude.join(','))}` : ''}`;
    const res = await api<{ recommendations: RecommendedMovieWithReason[] }>(`/recommendations/why/${forId}${qs}`, 'GET', undefined, signal);
    return (res.recommendations || []) as Pick[];
  }, [user]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    seen.current = new Set([titleId]);
    fetchPicks(titleId, POOL, [], controller.signal)
      .then((list) => {
        list.forEach((p) => seen.current.add(p.title.id));
        setPicks(list.slice(0, SHOWN));
        reserve.current = list.slice(SHOWN);
        setEverLoaded(list.length > 0);
        setLoading(false);
      })
      .catch((e: { name?: string }) => { if (e?.name !== 'AbortError') { setPicks([]); reserve.current = []; setLoading(false); } });
    const pending = timers.current;
    return () => { controller.abort(); pending.forEach((t) => window.clearTimeout(t)); pending.clear(); };
  }, [titleId, fetchPicks]);

  function updateEdges() {
    const el = railRef.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 });
  }
  useEffect(updateEdges, [picks.length]);

  function scrollRail(dir: 1 | -1) {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: 'smooth' });
  }

  /** Remove a dismissed card for good: fold it away, then bring in the next pick from the reserve. */
  const finalize = useCallback((id: string) => {
    timers.current.delete(id);
    setLeaving((s) => new Set(s).add(id));
    window.setTimeout(() => {
      setLeaving((s) => { const n = new Set(s); n.delete(id); return n; });
      setHiding((m) => { const n = new Map(m); n.delete(id); return n; });
      const next = reserve.current.shift();
      setPicks((prev) => {
        const without = prev.filter((p) => p.title.id !== id);
        return next && !without.some((p) => p.title.id === next.title.id) ? [...without, { ...next, fresh: true }] : without;
      });
    }, 380);
  }, []);

  function onFeedback(pick: Pick, sig: FeedbackSignal) {
    const id = pick.title.id;
    if (HIDE_SIGNALS.includes(sig)) {
      setHiding((m) => new Map(m).set(id, sig));
      window.clearTimeout(timers.current.get(id));
      timers.current.set(id, window.setTimeout(() => finalize(id), UNDO_MS));
      return;
    }
    if (sig === 'interested') {
      // More like the one you liked, right after it.
      fetchPicks(id, 6, [...seen.current])
        .then((more) => {
          const add = more.filter((m) => !seen.current.has(m.title.id)).slice(0, 2);
          if (!add.length) return;
          add.forEach((m) => seen.current.add(m.title.id));
          setPicks((prev) => {
            const at = prev.findIndex((p) => p.title.id === id);
            const boosted = add.map((m) => ({ ...m, boostedBy: pick.title.title, fresh: true }));
            return at < 0 ? [...prev, ...boosted] : [...prev.slice(0, at + 1), ...boosted, ...prev.slice(at + 1)];
          });
          trackEvent('recommendation_boosted', { fromTitleId: titleId, likedTitleId: id, added: add.length });
        })
        .catch(() => {});
    }
  }

  function onUndo(id: string) {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setHiding((m) => { const n = new Map(m); n.delete(id); return n; });
  }

  async function findNew() {
    setRefilling(true);
    try {
      const list = await fetchPicks(titleId, POOL, [...seen.current]);
      list.forEach((p) => seen.current.add(p.title.id));
      setPicks(list.slice(0, SHOWN).map((p) => ({ ...p, fresh: true })));
      reserve.current = list.slice(SHOWN);
    } catch {} finally {
      setRefilling(false);
    }
  }

  if (loading) {
    return (
      <section className="why-this-movie-section wx" aria-busy="true">
        <div className="wx-head"><span className="ovx-eyebrow"><Compass size={13} /> More like this</span></div>
        <div className="wx-rail">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="wx-card wx-skeleton" />)}
        </div>
      </section>
    );
  }

  // Nothing for this title at all: no section. Everything dismissed: an empty state instead.
  if (!everLoaded) return null;
  const cleared = picks.length === 0;

  return (
    <section className="why-this-movie-section wx" aria-label="More like this">
      <div className="wx-head">
        <div>
          <span className="ovx-eyebrow"><Compass size={13} aria-hidden="true" /> More like this</span>
          <h3>Why these picks?</h3>
          <p>{user ? 'Every suggestion shows why it was chosen, and learns from 👍 and 👎.' : 'Every suggestion shows why it was chosen. 👍 and 👎 tune what you see next.'}</p>
        </div>
        {!cleared && (
          <div className="wx-nav">
            <button type="button" onClick={() => scrollRail(-1)} disabled={edges.start} aria-label="Scroll suggestions left"><ChevronLeft size={16} /></button>
            <button type="button" onClick={() => scrollRail(1)} disabled={edges.end} aria-label="Scroll suggestions right"><ChevronRight size={16} /></button>
          </div>
        )}
      </div>

      {cleared ? (
        <div className="wx-empty">
          <span className="wx-empty-icon" aria-hidden="true"><Wand2 size={22} /></span>
          <b>You’ve cleared these picks</b>
          <p>{user ? 'We’ll show fewer films like the ones you passed on.' : 'We’ll leave those out next time too.'}</p>
          <button type="button" className="wx-empty-btn" onClick={() => void findNew()} disabled={refilling}>
            <RotateCcw size={14} className={refilling ? 'is-spinning' : ''} aria-hidden="true" /> {refilling ? 'Finding…' : 'Find new picks'}
          </button>
        </div>
      ) : (
        <div className="wx-rail" ref={railRef} onScroll={updateEdges}>
          {picks.map((item, i) => {
            const t = item.title;
            const r = item.reason;
            const id = t.id;
            const year = t.releaseDate ? t.releaseDate.slice(0, 4) : 'TBA';
            const ReasonIcon = item.boostedBy ? Heart : r.reasonType === 'box_office_momentum' ? Flame : r.reasonType === 'genre_affinity' ? Tag : Sparkles;
            const hidden = hiding.get(id);
            const open = () => {
              trackEvent('recommendation_clicked', { fromTitleId: titleId, toTitleId: id, mode: r.reasonType });
              openTitle(id);
            };
            return (
              <article
                key={id}
                className={`wx-card${hidden ? ' is-hidden' : ''}${leaving.has(id) ? ' is-leaving' : ''}${item.fresh ? ' is-fresh' : ''}${item.boostedBy ? ' is-boosted' : ''}`}
                style={{ '--i': Math.min(i, 8) } as CSSProperties}
              >
                <button type="button" className="wx-poster" onClick={open} aria-label={`Open ${t.title} (${year})`} tabIndex={hidden ? -1 : 0}>
                  {t.poster ? <img src={t.poster} alt="" loading="lazy" /> : <span className="wx-poster-fallback"><Film size={28} /></span>}
                  <span className="wx-shade" aria-hidden="true" />
                  {item.tasteMatchScore ? <MatchRing value={item.tasteMatchScore} /> : null}
                  <span className="wx-play" aria-hidden="true"><ChevronRight size={18} /></span>
                  <span className="wx-caption">
                    <b>{t.title}</b>
                    <small>{year}{t.director ? ` · ${t.director}` : ''}</small>
                  </span>
                  {hidden && (
                    <span className="wx-hidden-veil" aria-hidden="true">
                      <EyeOff size={18} />
                      <b>{hidden === 'already_seen' ? 'Marked as seen' : hidden === 'snooze' ? 'Snoozed' : 'Hidden'}</b>
                      <small>We’ll show fewer like this</small>
                    </span>
                  )}
                </button>
                <p className="wx-reason" title={r.sharedSignals?.length ? `Shared: ${r.sharedSignals.join(', ')}` : undefined}>
                  <ReasonIcon size={11} aria-hidden="true" />
                  <span>{item.boostedBy ? `Because you liked ${item.boostedBy}` : r.reasonText}</span>
                </p>
                <FeedbackControls
                  title={t}
                  surface="why_this_movie"
                  compact
                  onFeedbackGiven={(sig) => onFeedback(item, sig)}
                  onUndo={() => onUndo(id)}
                />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
