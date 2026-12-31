'use client';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Activity, AlertCircle, Check, Sparkles, Star, Trophy, TrendingUp, Tv2, Users } from 'lucide-react';
import type { ScoreCardLive, ScoreCardShared } from '@/lib/scoreCard';
import { api } from './client';
import { useReducedMotion } from './hooks/useReducedMotion';
import './score-card.css';

/** Fired by the Prediction desk after a call is saved, so the card's live part refreshes at once. */
export const CALL_SAVED_EVENT = 'cinepulse:call-saved';

// The shared part is the same for everyone, so a recent copy is reused across modal opens.
const SHARED_TTL = 20 * 60_000;
const sharedMemory = new Map<string, { data: ScoreCardShared; at: number }>();
const liveMemory = new Map<string, ScoreCardLive>();

function readShared(id: string): ScoreCardShared | null {
  const m = sharedMemory.get(id);
  if (m && Date.now() - m.at < SHARED_TTL) return m.data;
  try {
    const raw = sessionStorage.getItem(`cp_sc2_${id}`);
    if (raw) {
      const parsed = JSON.parse(raw) as { data: ScoreCardShared; at: number };
      if (Date.now() - parsed.at < SHARED_TTL) { sharedMemory.set(id, parsed); return parsed.data; }
    }
  } catch {}
  return null;
}
function writeShared(id: string, data: ScoreCardShared) {
  const entry = { data, at: Date.now() };
  sharedMemory.set(id, entry);
  try { sessionStorage.setItem(`cp_sc2_${id}`, JSON.stringify(entry)); } catch {}
}

function Counter({ value, decimals = 0, suffix = '' }: { value: number; decimals?: number; suffix?: string }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  useEffect(() => {
    if (reduced) { setShown(value); return; }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 750);
      setShown(value * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);
  return <>{shown.toFixed(decimals)}{suffix}</>;
}

/** A small score ring that fills to `pct` (0–100). */
function Ring({ pct, color, children, label }: { pct: number; color: string; children: ReactNode; label: string }) {
  const r = 19;
  const c = 2 * Math.PI * r;
  return (
    <div className="sc2-ring" title={label}>
      <svg viewBox="0 0 46 46" aria-hidden="true">
        <circle cx="23" cy="23" r={r} className="sc2-ring-track" />
        <circle cx="23" cy="23" r={r} className="sc2-ring-fill" style={{ stroke: color, strokeDasharray: c, '--off': c * (1 - Math.max(0, Math.min(100, pct)) / 100) } as CSSProperties} />
      </svg>
      <b>{children}</b>
      <small>{label}</small>
    </div>
  );
}

function Tile({ icon, label, tone, i, wide, loading, children, foot }: {
  icon: ReactNode; label: string; tone: string; i: number; wide?: boolean; loading?: boolean; children?: ReactNode; foot?: ReactNode;
}) {
  return (
    <div className={`sc2-tile ovx-spot is-${tone}${wide ? ' is-wide' : ''}${loading ? ' is-loading' : ''}`} style={{ '--i': i } as CSSProperties}>
      <span className="sc2-label"><span className="sc2-ico" aria-hidden="true">{icon}</span>{label}</span>
      {loading ? (
        <div className="sc2-skel" aria-hidden="true"><i /><i /></div>
      ) : (
        <>
          <div className="sc2-body">{children}</div>
          {foot && <span className="sc2-foot">{foot}</span>}
        </>
      )}
    </div>
  );
}

export function CinePulseScoreCard({ titleId, mediaType, onCall }: {
  titleId: string;
  mediaType?: 'movie' | 'tv';
  /** Opens the Prediction desk (where calls are made). */
  onCall?: () => void;
}) {
  const [shared, setShared] = useState<ScoreCardShared | null>(() => (typeof window === 'undefined' ? null : readShared(titleId)));
  const [live, setLive] = useState<ScoreCardLive | null>(() => liveMemory.get(titleId) ?? null);
  const [sharedError, setSharedError] = useState(false);
  const [retry, setRetry] = useState(0);
  const isSeries = (shared?.title?.mediaType ?? mediaType ?? (titleId.startsWith('tv-') ? 'tv' : 'movie')) === 'tv';

  // Shared part: cached copy at once, network only when it's missing or old.
  useEffect(() => {
    const cached = readShared(titleId);
    setShared(cached);
    setSharedError(false);
    if (cached && !cached.boxOfficeForecast.pending) return;
    const controller = new AbortController();
    api<ScoreCardShared>(`/score-card/${titleId}`, 'GET', undefined, controller.signal)
      .then((d) => { writeShared(titleId, d); setShared(d); })
      .catch((e: { name?: string }) => { if (e?.name !== 'AbortError' && !cached) setSharedError(true); });
    return () => controller.abort();
  }, [titleId, retry]);

  // Live part: always fresh; again after you make a call and when the tab comes back.
  const liveCtl = useRef<AbortController | null>(null);
  const loadLive = useCallback(() => {
    liveCtl.current?.abort();
    const controller = new AbortController();
    liveCtl.current = controller;
    api<ScoreCardLive>(`/score-card/${titleId}/live`, 'GET', undefined, controller.signal)
      .then((d) => { liveMemory.set(titleId, d); setLive(d); })
      .catch(() => {});
  }, [titleId]);
  useEffect(() => {
    setLive(liveMemory.get(titleId) ?? null);
    loadLive();
    const onSaved = (e: Event) => { if ((e as CustomEvent<{ titleId?: string }>).detail?.titleId === titleId) loadLive(); };
    const onVisible = () => { if (document.visibilityState === 'visible') loadLive(); };
    window.addEventListener(CALL_SAVED_EVENT, onSaved);
    document.addEventListener('visibilitychange', onVisible);
    return () => { liveCtl.current?.abort(); window.removeEventListener(CALL_SAVED_EVENT, onSaved); document.removeEventListener('visibilitychange', onVisible); };
  }, [titleId, loadLive]);

  if (sharedError && !shared) {
    return (
      <div className="sc2 sc2-error">
        <AlertCircle size={15} aria-hidden="true" />
        <span>Ratings and forecast are unavailable right now.</span>
        <button type="button" onClick={() => setRetry((n) => n + 1)}>Try again</button>
      </div>
    );
  }

  const loadingShared = !shared;
  const pulse = live?.communityPulse;
  const taste = live?.tasteMatch;
  const omdb = shared?.omdb;
  const tmdb = shared?.criticsTmdb;
  const bo = shared?.boxOfficeForecast;
  // One entry per service: "Netflix Standard with Ads" is folded into "Netflix".
  const providers = (shared?.streaming.flatrate ?? []).filter((p, k, all) =>
    !all.slice(0, k).some((q) => p.providerName.toLowerCase().startsWith(q.providerName.toLowerCase())));
  const rentBuy = [...new Set([...(shared?.streaming.rent ?? []), ...(shared?.streaming.buy ?? [])].map((p) => p.providerName))];

  const ratings: Array<{ key: string; pct: number; color: string; value: ReactNode; label: string }> = [];
  if (tmdb && tmdb.voteCount > 0 && tmdb.voteAverage > 0) ratings.push({ key: 'tmdb', pct: tmdb.voteAverage * 10, color: '#6ee7b7', value: <Counter value={tmdb.voteAverage} decimals={1} />, label: 'TMDB' });
  if (typeof omdb?.imdbRating === 'number' && omdb.imdbRating > 0) ratings.push({ key: 'imdb', pct: omdb.imdbRating * 10, color: '#f5c518', value: <Counter value={omdb.imdbRating} decimals={1} />, label: 'IMDb' });
  if (typeof omdb?.rottenTomatoesPct === 'number') ratings.push({ key: 'rt', pct: omdb.rottenTomatoesPct, color: omdb.rottenTomatoesPct >= 60 ? '#fb7185' : '#a3e635', value: <Counter value={omdb.rottenTomatoesPct} suffix="%" />, label: 'Tomatometer' });
  if (typeof omdb?.metascore === 'number') ratings.push({ key: 'meta', pct: omdb.metascore, color: omdb.metascore >= 60 ? '#34d399' : omdb.metascore >= 40 ? '#fbbf24' : '#f87171', value: <Counter value={omdb.metascore} />, label: 'Metascore' });

  // Box office: where the most likely gross sits inside the P10–P90 range.
  const rangeDot = (() => {
    const m = bo?.predictedGrossRange.match(/\$?([\d.]+)\s*([KMB])?.*?\$?([\d.]+)\s*([KMB])?/i);
    if (!m || !bo?.pointEstimate) return 50;
    const unit = (u?: string) => (u?.toUpperCase() === 'B' ? 1e9 : u?.toUpperCase() === 'K' ? 1e3 : 1e6);
    const lo = Number(m[1]) * unit(m[2] || m[4]);
    const hi = Number(m[3]) * unit(m[4]);
    return hi > lo ? Math.max(4, Math.min(96, ((bo.pointEstimate - lo) / (hi - lo)) * 100)) : 50;
  })();

  let i = 0;
  return (
    <section className="sc2" aria-label="CinePulse at a glance" aria-busy={loadingShared || !live}>
      <header className="sc2-head">
        <span className={`sc2-dot${loadingShared || !live ? ' is-busy' : ''}`} aria-hidden="true" />
        <span className="sc2-title">At a glance</span>
        <span className="sc2-src">{isSeries ? 'TMDB · OMDb · community' : 'TMDB · OMDb · CinePulse model · community'}</span>
      </header>

      <div className="sc2-grid">
        {taste?.available && taste.matchScore !== null && (
          <Tile icon={<Sparkles size={13} />} label="Your taste match" tone="mint" i={i++} foot={`From your ${taste.sampleSize} ratings`}>
            <span className="sc2-big"><Counter value={taste.matchScore} suffix="%" /></span>
          </Tile>
        )}

        {!isSeries && (
          <Tile icon={<TrendingUp size={13} />} label="Box office" tone="mint" i={i++} loading={loadingShared}
            foot={bo?.available ? `Likely range · ${bo.confidenceLevel} confidence` : bo?.pending ? 'The model is still working on this one' : 'Not enough signal for a range yet'}>
            {bo?.available ? (
              <>
                <span className="sc2-big sc2-range">{bo.predictedGrossRange}</span>
                <span className="sc2-rangebar" aria-hidden="true"><i style={{ '--at': `${rangeDot}%` } as CSSProperties} /></span>
              </>
            ) : bo?.pending ? (
              <span className="sc2-calc">Calculating<i /><i /><i /></span>
            ) : (
              <span className="sc2-muted">No forecast</span>
            )}
          </Tile>
        )}

        <Tile icon={<Users size={13} />} label="Community" tone="amber" i={i++} loading={!live}>
          {pulse && (pulse.available && pulse.hitPercentage !== null ? (
            <>
              <span className="sc2-big"><Counter value={pulse.hitPercentage} suffix="%" /> <em>say hit</em></span>
              <span className="sc2-split" role="img" aria-label={`${pulse.hitPercentage}% hit, ${100 - pulse.hitPercentage}% flop`}>
                <i style={{ '--w': `${pulse.hitPercentage}%` } as CSSProperties} />
              </span>
              <span className="sc2-foot">{pulse.totalCalls.toLocaleString()} calls{pulse.myCall ? <> · <b className={`sc2-mine is-${pulse.myCall}`}>You: {pulse.myCall}</b></> : null}</span>
            </>
          ) : !pulse.open ? (
            <>
              <span className="sc2-muted">Calls closed</span>
              <span className="sc2-foot">{pulse.totalCalls ? `${pulse.totalCalls} call${pulse.totalCalls === 1 ? '' : 's'} before release` : 'No calls were made before release'}{pulse.myCall ? <> · <b className={`sc2-mine is-${pulse.myCall}`}>You: {pulse.myCall}</b></> : null}</span>
            </>
          ) : (
            <>
              <span className="sc2-big">{pulse.totalCalls}<em>/ {pulse.needed} calls</em></span>
              <span className="sc2-dots" role="img" aria-label={`${pulse.totalCalls} of ${pulse.needed} calls`}>
                {Array.from({ length: pulse.needed }, (_, k) => <i key={k} className={k < pulse.totalCalls ? 'is-on' : ''} style={{ '--k': k } as CSSProperties} />)}
              </span>
              {pulse.myCall ? (
                <span className="sc2-foot"><b className={`sc2-mine is-${pulse.myCall}`}><Check size={11} /> You called {pulse.myCall}</b> · split shows at {pulse.needed}</span>
              ) : onCall ? (
                <button type="button" className="sc2-cta" onClick={onCall}><Activity size={13} /> {pulse.totalCalls ? 'Add your call' : 'Make the first call'}</button>
              ) : (
                <span className="sc2-foot">The split shows at {pulse.needed} calls</span>
              )}
              {pulse.crewLean && <span className="sc2-crew">AI crew leans {pulse.crewLean.hit} hit · {pulse.crewLean.flop} flop</span>}
            </>
          ))}
        </Tile>

        <Tile icon={<Star size={13} />} label="Ratings" tone="gold" i={i++} wide={ratings.length > 2} loading={loadingShared}
          foot={ratings.length ? undefined : 'Ratings open once it’s released'}>
          {ratings.length ? (
            <div className="sc2-rings">{ratings.map((r) => <Ring key={r.key} pct={r.pct} color={r.color} label={r.label}>{r.value}</Ring>)}</div>
          ) : (
            <span className="sc2-muted">Not rated yet</span>
          )}
        </Tile>

        <Tile icon={<Tv2 size={13} />} label="Watch on" tone="sky" i={i++} loading={loadingShared}
          foot={providers.length ? providers.slice(0, 2).map((p) => p.providerName).join(' · ') + (providers.length > 2 ? ` +${providers.length - 2}` : '')
            : rentBuy.length ? rentBuy.slice(0, 2).join(' · ') + (rentBuy.length > 2 ? ` +${rentBuy.length - 2}` : '')
            : shared?.title.status === 'released' ? 'Nothing listed in your region' : 'Not announced yet'}>
          {providers.length ? (
            <div className="sc2-logos">
              {providers.slice(0, 4).map((p, k) => (
                <span key={p.providerId} style={{ '--k': k } as CSSProperties} title={p.providerName}>
                  {p.logoPath ? <img src={p.logoPath} alt={p.providerName} loading="lazy" /> : p.providerName.slice(0, 2)}
                </span>
              ))}
              {providers.length > 4 && <span className="sc2-more">+{providers.length - 4}</span>}
            </div>
          ) : (
            <span className="sc2-muted">{rentBuy.length ? 'Rent or buy' : shared?.title.status === 'released' ? 'Not streaming' : shared?.title.status === 'upcoming' ? 'Coming soon' : 'TBA'}</span>
          )}
        </Tile>
      </div>

      {(omdb?.rated && omdb.rated !== 'N/A') || (omdb?.awards && omdb.awards !== 'N/A') ? (
        <div className="sc2-aux">
          {omdb?.rated && omdb.rated !== 'N/A' && <span className="sc2-chip"><b>Rated</b> {omdb.rated}</span>}
          {omdb?.awards && omdb.awards !== 'N/A' && <span className="sc2-chip is-award" title={omdb.awards}><Trophy size={12} /> {omdb.awards}</span>}
        </div>
      ) : null}
    </section>
  );
}
