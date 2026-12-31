'use client';
/**
 * Prediction desk: a "release board" that borrows from three places and copies none of them.
 *   - Film first (Letterboxd): poster over the backdrop, title and timing.
 *   - The odds (prediction markets): a big chance of a hit, a trend chip, and two outcome buttons
 *     that start your own call.
 *   - Chance over time and the money range (Apple Stocks / Weather): a scrubbable line from the
 *     model's real daily calls, and a high/low bar for the gross with the hit line marked.
 * Then the signals behind the call, who's calling it, your call, and the details under the hood.
 * Styles: prediction-desk.css (pdb- classes).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CALL_SAVED_EVENT } from './CinePulseScoreCard';
import {
  ArrowRight, Calendar, Check, ChevronDown, Clapperboard, Flame, Layers, ListChecks, LockKeyhole,
  MessageSquare, Minus, Newspaper, PlaySquare, Star, TrendingDown, TrendingUp, Tv,
} from 'lucide-react';
import type { Prediction, PredictionFactor, Pulse, Title } from '@/lib/types';
import { getPrediction } from './predictionCache';
import { api, dateLabel, money } from './client';
import { useApp } from './Context';
import { ErrorBox } from './UI';
import { AiBadge } from './AiBadge';
import './prediction-desk.css';

// ─── Helpers ───────────────────────────────────────────────────────────────────

type Currency = 'USD' | 'INR';
interface HistoryPoint { date: string; hitProbability: number }

function formatAmount(amount: number, currency: Currency): string {
  if (currency === 'INR') {
    const cr = amount / 10_000_000;
    if (cr >= 1) return `₹${cr >= 100 ? Math.round(cr).toLocaleString('en-IN') : cr.toFixed(cr >= 10 ? 0 : 1)} Cr`;
    return `₹${(amount / 100_000).toFixed(1)} L`;
  }
  return money(amount);
}

function ago(iso: string | undefined): string | null {
  if (!iso) return null;
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return null;
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

function daysUntil(date: string | null): number | null {
  if (!date) return null;
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? Math.ceil((t - Date.now()) / 86_400_000) : null;
}

const shortDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const modelScore = (pred: Prediction | null): number | null =>
  pred && pred.kind !== 'abstain' ? (pred.kind === 'buzz' && pred.buzz ? pred.buzz.score : pred.hitProbability) : null;

/** Adds `is-in` once the element scrolls into view, so each card animates as you reach it. */
function useInView<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setInView(true); io.disconnect(); }
    }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);
  return [ref, inView];
}

function Card({ className = '', children, innerRef }: { className?: string; children: React.ReactNode; innerRef?: React.MutableRefObject<HTMLElement | null> }) {
  const [ref, inView] = useInView<HTMLElement>();
  const setRefs = (el: HTMLElement | null) => {
    ref.current = el;
    if (innerRef) innerRef.current = el;
  };
  return <section ref={setRefs} className={`pdb-card ${className}${inView ? ' is-in' : ''}`}>{children}</section>;
}

function driverIcon(label: string) {
  const l = label.toLowerCase();
  if (/trailer/.test(l)) return PlaySquare;
  if (/trakt|watchlist/.test(l)) return ListChecks;
  if (/press|news|coverage/.test(l)) return Newspaper;
  if (/cast|star|director/.test(l)) return Star;
  if (/season|holiday|festival|window|week|month|diwali|christmas|summer/.test(l)) return Calendar;
  if (/franchise|sequel|known|book|property|adapted|universe/.test(l)) return Layers;
  if (/reaction|rating|review/.test(l)) return MessageSquare;
  if (/netflix|prime|disney|hbo|apple|hulu|network|studio|pictures|release$/.test(l)) return Tv;
  if (/interest|buzz|hype|climbing|cooling/.test(l)) return Flame;
  return Clapperboard;
}

// ─── Odometer: digits roll into place ─────────────────────────────────────────

function Odometer({ value, run }: { value: number; run: boolean }) {
  const digits = String(Math.max(0, Math.round(value))).split('');
  return (
    <span className="pdb-odo" role="img" aria-label={String(Math.round(value))}>
      {digits.map((d, i) => (
        <span key={`${digits.length}-${i}`} className="pdb-odo-col" aria-hidden="true">
          <span className="pdb-odo-strip" style={{ transform: `translateY(-${run ? Number(d) * 10 : 0}%)`, transitionDelay: `${120 + i * 110}ms` }}>
            {'0123456789'.split('').map((n) => <span key={n}>{n}</span>)}
          </span>
        </span>
      ))}
    </span>
  );
}

// ─── 1. Hero: poster, odds, outcome buttons, money range ─────────────────────

function trendOf(points: HistoryPoint[], current: number | null): { delta: number; since: string } | null {
  if (current === null || points.length < 2) return null;
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const base = points.find((p) => p.date >= weekAgo) ?? points[0]!;
  if (base.date === points[points.length - 1]!.date) return null;
  return { delta: Math.round(current - base.hitProbability), since: base.date };
}

function OddsHero({ title, pred, history, open, onPick }: { title: Title; pred: Prediction; history: HistoryPoint[]; open: boolean; onPick: (side: 'hit' | 'flop') => void }) {
  const [ref, inView] = useInView<HTMLElement>();
  const isTv = title.mediaType === 'tv';
  const score = modelScore(pred);
  const days = daysUntil(title.releaseDate);
  const released = days !== null && days <= 0;
  const trend = isTv ? null : trendOf(history, score);
  const updated = ago(pred.computedAt);
  const actual = title.status === 'released' && title.revenue && title.revenue > 0 ? title.revenue : null;
  const budget = pred.budget?.usd ?? title.budget ?? null;

  const timing = pred.locked ? 'Locked on release day'
    : days !== null && days > 0 ? (days === 1 ? 'Opens tomorrow' : `Opens in ${days} days`)
      : title.releaseDate ? `Out since ${dateLabel(title.releaseDate)}` : 'Date to be announced';

  let label = isTv ? 'hype score' : 'chance of a hit';
  let line = isTv ? 'An audience outlook, not a renewal call.' : 'A hit means grossing 2.5× its budget.';
  if (!isTv && released && pred.locked) {
    label = 'called before release';
    line = actual && budget ? `Grossed ${money(actual)}, ${actual >= budget * 2.5 ? 'a hit' : 'short of a hit'}.` : 'Waiting for the final gross.';
  } else if (!isTv && released) {
    label = 'forecast today';
    if (actual && budget) line = `Grossed ${money(actual)}, ${actual >= budget * 2.5 ? 'a hit' : 'short of a hit'}.`;
  }

  return (
    <section ref={ref} className={`pdb-card pdb-hero${inView ? ' is-in' : ''}`} aria-labelledby="pdb-odds">
      {title.backdrop && <div className="pdb-hero-bg" style={{ backgroundImage: `url(${title.backdrop})` }} aria-hidden="true" />}
      <div className="pdb-hero-main">
        <div className="pdb-hero-info">
          <div className="pdb-hero-top">
            <h3 className="pdb-kicker">CinePulse Forecast</h3>
            <div className="pdb-chips">
              <span className="pdb-chip">{timing}</span>
              {score !== null && <span className={`pdb-chip conf-${pred.confidence}`}>{{ high: 'High', medium: 'Medium', low: 'Low', 'very-low': 'Very low' }[pred.confidence] ?? 'Some'} confidence</span>}
            </div>
          </div>

          {score === null ? (
            <div className="pdb-odds">
              <p className="pdb-odds-none" id="pdb-odds">Not enough signal yet</p>
              <p className="pdb-line">{pred.reason || 'A call appears once trailer, tracking or press data arrives.'}</p>
            </div>
          ) : (
            <div className="pdb-odds">
              <div className="pdb-odds-row">
                <p className={`pdb-odds-num is-${score >= 50 ? 'hit' : 'flop'}`} id="pdb-odds">
                  <Odometer value={score} run={inView} /><span className="pdb-odds-unit">{isTv ? '' : '%'}</span>
                </p>
                <div className="pdb-odds-meta">
                  <span className="pdb-odds-label">{label}</span>
                  {trend && trend.delta !== 0 && (
                    <span className={`pdb-trend is-${trend.delta > 0 ? 'hit' : 'flop'}`}>
                      {trend.delta > 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                      {trend.delta > 0 ? '+' : ''}{trend.delta} pts since {shortDate(trend.since)}
                    </span>
                  )}
                  {isTv && pred.buzz && <span className="pdb-trend is-hit"><Flame size={13} /> {pred.buzz.level[0]!.toUpperCase() + pred.buzz.level.slice(1)}</span>}
                </div>
              </div>
              <p className="pdb-line">{line}{updated ? <span className="pdb-quiet"> · Updated {updated}</span> : null}</p>
            </div>
          )}
        </div>
      </div>

      {score !== null && (
        <div className="pdb-outcomes" role="group" aria-label={open ? 'Start your call' : 'Model odds'}>
          {(['hit', 'flop'] as const).map((side) => {
            const pct = side === 'hit' ? Math.round(score) : 100 - Math.round(score);
            const word = side === 'hit' ? (isTv ? 'Catches on' : 'Hit') : (isTv ? "Doesn't" : 'Flop');
            return (
              <button key={side} type="button" className={`pdb-outcome is-${side}`} disabled={!open} onClick={() => onPick(side)} style={{ '--p': `${pct}%` } as CSSProperties} title={open ? `Call it: ${word.toLowerCase()}` : 'Calls are closed'}>
                <span className="pdb-outcome-fill" aria-hidden="true" />
                <span className="pdb-outcome-word">{word}</span>
                <span className="pdb-outcome-pct">{pct}%</span>
              </button>
            );
          })}
        </div>
      )}

      {!isTv && score !== null && <RangeRow title={title} pred={pred} run={inView} />}
    </section>
  );
}

/** The gross as a high/low bar: floor to ceiling, the most likely point, the hit line and the actual. */
function RangeRow({ title, pred, run }: { title: Title; pred: Prediction; run: boolean }) {
  const nativeCurrency: Currency = pred.range?.currency === 'INR' ? 'INR' : 'USD';
  const [currency, setCurrency] = useState<Currency>(nativeCurrency);
  const fx = pred.range?.fxRate || 1;
  const usd = pred.p10RevenueUsd && pred.p50RevenueUsd && pred.p90RevenueUsd
    ? { low: pred.p10RevenueUsd, mid: pred.p50RevenueUsd, high: pred.p90RevenueUsd }
    : pred.range ? { low: pred.range.low / fx, mid: pred.range.mid / fx, high: pred.range.high / fx } : null;
  if (!usd) return null;
  const toCur = (v: number) => (currency === 'INR' && nativeCurrency === 'INR' ? v * fx : v);
  const budget = pred.budget?.usd ?? title.budget ?? null;
  const estimated = pred.budget ? pred.budget.estimated : false;
  const hitLine = budget ? budget * 2.5 : null;
  const actual = title.status === 'released' && title.revenue && title.revenue > 0 ? title.revenue : null;

  const vals = [usd.low, usd.high, hitLine, actual].filter((v): v is number => v !== null && v > 0);
  const lo = Math.log(Math.min(...vals) * 0.75);
  const hi = Math.log(Math.max(...vals) * 1.25);
  const at = (v: number) => ((Math.log(v) - lo) / (hi - lo)) * 100;
  const fmt = (v: number) => formatAmount(toCur(v), currency);
  const bandLeft = at(usd.low), bandWidth = at(usd.high) - at(usd.low);
  const origin = bandWidth > 0 ? ((at(usd.mid) - bandLeft) / bandWidth) * 100 : 50;

  return (
    <div className={`pdb-range${run ? ' is-run' : ''}`}>
      <div className="pdb-range-head">
        <span>Worldwide gross</span>
        {nativeCurrency === 'INR' && (
          <span className="pdb-cur" role="group" aria-label="Currency">
            {(['INR', 'USD'] as const).map((c) => <button key={c} type="button" className={currency === c ? 'is-on' : ''} onClick={() => setCurrency(c)}>{c === 'INR' ? '₹' : '$'}</button>)}
          </span>
        )}
      </div>
      <div className="pdb-range-row">
        <span className="pdb-range-end">{fmt(usd.low)}</span>
        <div className="pdb-range-track" role="img" aria-label={`Floor ${fmt(usd.low)}, most likely ${fmt(usd.mid)}, ceiling ${fmt(usd.high)}${hitLine ? `, hit line ${fmt(hitLine)}` : ''}${actual ? `, actual ${fmt(actual)}` : ''}`}>
          <span className="pdb-range-band" style={{ left: `${bandLeft}%`, width: `${bandWidth}%`, transformOrigin: `${origin}% 50%` }} />
          {hitLine && <span className="pdb-range-tick" style={{ left: `${at(hitLine)}%` }} />}
          {actual && <span className="pdb-range-tick is-actual" style={{ left: `${at(actual)}%` }} />}
          <span className="pdb-range-dot" style={{ left: `${at(usd.mid)}%` }} />
        </div>
        <span className="pdb-range-end is-right">{fmt(usd.high)}</span>
      </div>
      <p className="pdb-range-key">
        <span><i className="pdb-key-dot" /> Most likely <b>{fmt(usd.mid)}</b></span>
        {hitLine && <span><i className="pdb-key-tick" /> Hit line <b>{fmt(hitLine)}</b>{estimated ? ' (est. budget)' : ''}</span>}
        {actual && <span><i className="pdb-key-tick is-actual" /> Actual <b className={hitLine && actual >= hitLine ? 'is-hit' : ''}>{fmt(actual)}</b></span>}
      </p>
    </div>
  );
}

// ─── 2. Chance over time ───────────────────────────────────────────────────────

/** A smooth path through the points (Catmull-Rom as cubic Béziers). */
function smoothPath(pts: Array<[number, number]>): string {
  if (pts.length < 2) return '';
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

function ChanceChart({ history, current }: { history: HistoryPoint[]; current: number | null }) {
  const [range, setRange] = useState<'7' | '30' | 'all'>('all');
  const [hover, setHover] = useState<number | null>(null);
  const [ref, inView] = useInView<HTMLDivElement>();
  const today = new Date().toISOString().slice(0, 10);

  const all = useMemo(() => {
    const pts = history.filter((p) => p.date !== today);
    if (current !== null) pts.push({ date: today, hitProbability: Math.round(current) });
    return pts;
  }, [history, current, today]);
  const points = useMemo(() => {
    if (range === 'all') return all;
    const from = new Date(Date.now() - Number(range) * 86_400_000).toISOString().slice(0, 10);
    const cut = all.filter((p) => p.date >= from);
    return cut.length >= 2 ? cut : all.slice(-2);
  }, [all, range]);

  const W = 600, H = 190, padY = 14;
  const y = (v: number) => padY + (1 - v / 100) * (H - padY * 2);
  const x = (i: number) => (points.length === 1 ? W / 2 : (i / (points.length - 1)) * W);
  const xy = points.map((p, i) => [x(i), y(p.hitProbability)] as [number, number]);
  const line = smoothPath(xy);
  const area = line ? `${line} L${W},${H} L0,${H} Z` : '';
  const last = points[points.length - 1];
  const active = hover !== null ? points[hover] : last;
  const up = points.length >= 2 ? last!.hitProbability >= points[0]!.hitProbability : true;
  const tone = (last?.hitProbability ?? 50) >= 50 ? 'hit' : 'flop';
  const dot = xy[hover ?? xy.length - 1];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  };

  return (
    <div ref={ref} className={`pdb-chart is-${tone}${inView ? ' is-run' : ''}`}>
      <div className="pdb-chart-head">
        <div>
          <h4 className="pdb-h">Chance over time</h4>
          {active && (
            <p className="pdb-chart-readout">
              <b>{active.hitProbability}%</b> <span>{active.date === today ? 'today' : shortDate(active.date)}</span>
              {hover === null && points.length >= 2 && last!.hitProbability !== points[0]!.hitProbability && (
                <span className={`pdb-trend is-${up ? 'hit' : 'flop'}`}>{up ? <TrendingUp size={12} /> : <TrendingDown size={12} />}{up ? '+' : ''}{last!.hitProbability - points[0]!.hitProbability} pts</span>
              )}
            </p>
          )}
        </div>
        {all.length > 2 && (
          <div className="pdb-pills" role="group" aria-label="Time range">
            {([['7', '7D'], ['30', '30D'], ['all', 'All']] as const).map(([k, l]) => <button key={k} type="button" className={range === k ? 'is-on' : ''} onClick={() => { setRange(k); setHover(null); }}>{l}</button>)}
          </div>
        )}
      </div>
      {points.length >= 2 ? (
        <svg key={`${range}-${points.length}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="pdb-chart-svg" onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={`Chance of a hit from ${points[0]!.hitProbability}% on ${shortDate(points[0]!.date)} to ${last!.hitProbability}% ${last!.date === today ? 'today' : `on ${shortDate(last!.date)}`}`}>
          <defs>
            <linearGradient id="pdb-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[25, 50, 75].map((g) => <line key={g} className={`pdb-gl${g === 50 ? ' is-mid' : ''}`} x1="0" x2={W} y1={y(g)} y2={y(g)} />)}
          <path className="pdb-area" d={area} fill="url(#pdb-area)" />
          <path className="pdb-line-path" d={line} pathLength={1} />
          {hover !== null && <line className="pdb-cursor" x1={dot![0]} x2={dot![0]} y1="0" y2={H} />}
          <circle className="pdb-chart-dot" cx={dot![0]} cy={dot![1]} r="5" />
        </svg>
      ) : (
        <div className="pdb-chart-empty">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="pdb-chart-svg" aria-hidden="true">
            {[25, 50, 75].map((g) => <line key={g} className={`pdb-gl${g === 50 ? ' is-mid' : ''}`} x1="0" x2={W} y1={y(g)} y2={y(g)} />)}
            {last && <line className="pdb-line-stub" x1="0" x2={W - 8} y1={y(last.hitProbability)} y2={y(last.hitProbability)} />}
          </svg>
          {last && <span className="pdb-chart-seed" style={{ top: `${(y(last.hitProbability) / H) * 100}%` }} aria-hidden="true" />}
          <p>Tracking started {last ? (last.date === today ? 'today' : shortDate(last.date)) : 'today'}. The model re-checks this film every day, and the line grows from here.</p>
        </div>
      )}
      {points.length >= 2 && (
        <div className="pdb-chart-axis" aria-hidden="true"><span>{shortDate(points[0]!.date)}</span><span>Dashed line: 50/50</span><span>{last!.date === today ? 'Today' : shortDate(last!.date)}</span></div>
      )}
    </div>
  );
}

// ─── 3. Signals ────────────────────────────────────────────────────────────────

const SOURCES: Array<{ key: string; label: string }> = [
  { key: 'tmdb', label: 'TMDB' }, { key: 'youtube', label: 'trailer views' }, { key: 'trakt', label: 'Trakt' }, { key: 'gnews', label: 'press' }, { key: 'omdb', label: 'OMDb' },
];

function SignalTiles({ pred }: { pred: Prediction }) {
  const drivers: PredictionFactor[] = (pred.drivers?.length ? pred.drivers : pred.buzz?.drivers?.length ? pred.buzz.drivers : pred.factors) ?? [];
  const used = SOURCES.filter((s) => pred.sources?.includes(s.key)).map((s) => s.label);
  if (!drivers.length) return <><h4 className="pdb-h">What&apos;s moving it</h4><p className="pdb-note">No signals yet.</p></>;
  return (
    <>
      <h4 className="pdb-h">What&apos;s moving it</h4>
      <ul className="pdb-tiles">
        {drivers.slice(0, 4).map((d, i) => {
          const Icon = driverIcon(d.label);
          return (
            <li key={d.label} className={`pdb-tile is-${d.impact}`} style={{ '--i': i } as CSSProperties}>
              <span className="pdb-tile-top">
                <span className="pdb-tile-icon"><Icon size={16} /></span>
                <span className="pdb-tile-dir" role="img" aria-label={d.impact === 'positive' ? 'Helps' : d.impact === 'negative' ? 'Hurts' : 'Neutral'}>
                  {d.impact === 'positive' ? <TrendingUp size={14} /> : d.impact === 'negative' ? <TrendingDown size={14} /> : <Minus size={14} />}
                </span>
              </span>
              <span className="pdb-tile-text">{d.label}</span>
            </li>
          );
        })}
      </ul>
      {used.length > 0 && <p className="pdb-note">Based on {used.join(', ')}.</p>}
    </>
  );
}

// ─── 4. Who's calling it ───────────────────────────────────────────────────────

/** The Ask the Crew panel's hit-or-flop answer, used when no AI crew forecasts are stored for a title. */
export interface CrewLean { lean: number; yes: number; total: number }

function Sentiment({ title, pred, pulse, myPct, crew }: { title: Title; pred: Prediction | null; pulse: Pulse; myPct: number | null; crew: CrewLean | null }) {
  const isTv = title.mediaType === 'tv';
  const model = modelScore(pred);
  const humanCount = pulse.humanCount ?? pulse.count;
  const human = pulse.humanHitShare !== undefined && pulse.humanHitShare !== null ? Math.round(pulse.humanHitShare * 100) : null;
  const stored = pulse.aiHitShare !== undefined && pulse.aiHitShare !== null ? Math.round(pulse.aiHitShare * 100) : null;
  const ai = stored ?? crew?.lean ?? null;
  const rows: Array<{ key: string; who: React.ReactNode; value: number | null; note: string; mine?: boolean }> = [
    { key: 'model', who: 'CinePulse model', value: model, note: model === null ? 'no call yet' : isTv ? 'hype score' : 'forecast' },
    { key: 'people', who: 'People', value: human, note: humanCount ? `${humanCount} call${humanCount === 1 ? '' : 's'}` : 'no calls yet' },
    { key: 'crew', who: <>AI crew <AiBadge size="sm" /></>, value: ai, note: pulse.aiCount ? `${pulse.aiCount} simulated critics` : crew ? `${crew.yes} of ${crew.total} critics` : 'no crew calls' },
  ];
  if (myPct !== null) rows.push({ key: 'you', who: 'You', value: myPct, note: 'your call', mine: true });
  const spread = [model, humanCount >= 5 ? human : null, ai].filter((v): v is number => v !== null);
  const split = spread.length >= 2 ? Math.max(...spread) - Math.min(...spread) : 0;

  return (
    <>
      <div className="pdb-h-row">
        <h4 className="pdb-h">Who&apos;s calling it</h4>
        {split >= 25 && <span className="pdb-split"><Flame size={12} /> Split by {split} pts</span>}
      </div>
      <div className="pdb-sent">
        {rows.map((r, i) => {
          const v = r.value;
          const side = v === null ? 'none' : v >= 50 ? 'hit' : 'flop';
          return (
            <div key={r.key} className={`pdb-sent-row is-${side}${r.mine ? ' is-mine' : ''}`} style={{ '--i': i } as CSSProperties}>
              <span className="pdb-sent-who"><span className="pdb-sent-name">{r.who}</span><small>{r.note}</small></span>
              <span className="pdb-sent-bar" aria-hidden="true">
                <i className="pdb-sent-mid" />
                {v !== null && <span className={`pdb-sent-fill ${v >= 50 ? 'to-r' : 'to-l'}`} style={v >= 50 ? { left: '50%', width: `${v - 50}%` } : { right: '50%', width: `${50 - v}%` }} />}
              </span>
              <span className="pdb-sent-val">{v === null ? '—' : `${v}%`}</span>
            </div>
          );
        })}
      </div>
      <div className="pdb-sent-scale" aria-hidden="true"><span /><span className="pdb-sent-scale-in"><span>{isTv ? 'Misses' : 'Flop'}</span><span>50/50</span><span>{isTv ? 'Catches on' : 'Hit'}</span></span><span /></div>
    </>
  );
}

// ─── 5. Your call ──────────────────────────────────────────────────────────────

function sureWord(c: number): string {
  if (c >= 90) return 'certain';
  if (c >= 75) return 'confident';
  if (c >= 60) return 'leaning';
  return 'a coin flip';
}

function YourCall({ title, pulse, model, pick, onSaved }: { title: Title; pulse: Pulse; model: number | null; pick: { side: 'hit' | 'flop'; n: number } | null; onSaved: () => void }) {
  const { user, needAuth, toast } = useApp();
  const isTv = title.mediaType === 'tv';
  const [choice, setChoice] = useState<'hit' | 'flop'>(pulse.myForecast?.choice ?? 'hit');
  const [confidence, setConfidence] = useState(pulse.myForecast?.confidence ?? 65);
  const [reason, setReason] = useState(pulse.myForecast?.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stamped, setStamped] = useState(false);
  const [flash, setFlash] = useState(false);

  // Anything changed after saving is not saved yet, so the button must offer to save again.
  useEffect(() => { setStamped(false); }, [choice, confidence, reason]);

  // An outcome button in the hero picks a side here.
  useEffect(() => {
    if (!pick) return;
    setChoice(pick.side);
    setStamped(false);
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 900);
    return () => clearTimeout(t);
  }, [pick]);

  const yourPct = choice === 'hit' ? confidence : 100 - confidence;
  const gap = model === null ? null : yourPct - model;
  const compare = gap === null ? null
    : Math.abs(gap) < 6 ? 'That matches the model.'
      : gap > 0 ? `${gap} pts more bullish than the model.` : `${-gap} pts more cautious than the model.`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!needAuth()) return;
    setBusy(true);
    setError('');
    try {
      await api(`/pulse/${title.id}`, 'POST', { choice, confidence, reason });
      // The title page's "At a glance" card refreshes its community count right away.
      window.dispatchEvent(new CustomEvent(CALL_SAVED_EVENT, { detail: { titleId: title.id } }));
      setStamped(true);
      toast('Your call is saved. It will be scored after release.');
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!pulse.forecastOpen) {
    return (
      <>
        <h4 className="pdb-h">Your call</h4>
        <p className="pdb-closed"><LockKeyhole size={14} /> Calls closed on release day{title.releaseDate ? ` (${dateLabel(title.releaseDate)})` : ''}. They&apos;re scored once the numbers are in.</p>
        {pulse.myForecast && <p className="pdb-receipt">You called <b className={`is-${pulse.myForecast.choice}`}>{pulse.myForecast.choice}</b> at {pulse.myForecast.confidence}%.</p>}
      </>
    );
  }

  return (
    <form className={`pdb-call is-${choice}${flash ? ' is-flash' : ''}`} onSubmit={submit} aria-busy={busy}>
      <div className="pdb-h-row">
        <h4 className="pdb-h">Your call</h4>
        {pulse.myForecast && !stamped && <span className="pdb-saved"><Check size={12} /> Saved {new Date(pulse.myForecast.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
      </div>
      <div className={`pdb-switch is-${choice}`} role="radiogroup" aria-label="Hit or flop">
        <span className="pdb-switch-thumb" aria-hidden="true" />
        <button type="button" role="radio" aria-checked={choice === 'hit'} className={choice === 'hit' ? 'is-on' : ''} onClick={() => setChoice('hit')} disabled={busy}><TrendingUp size={16} /> {isTv ? 'Catches on' : 'Hit'}</button>
        <button type="button" role="radio" aria-checked={choice === 'flop'} className={choice === 'flop' ? 'is-on' : ''} onClick={() => setChoice('flop')} disabled={busy}><TrendingDown size={16} /> {isTv ? "Doesn't" : 'Flop'}</button>
      </div>
      <label className="pdb-sure">
        <span className="pdb-sure-row"><span>How sure?</span><span><b>{confidence}%</b> {sureWord(confidence)}</span></span>
        <input type="range" min={50} max={100} step={5} value={confidence} disabled={busy} onChange={(e) => setConfidence(Number(e.target.value))} style={{ '--fill': `${((confidence - 50) / 50) * 100}%` } as CSSProperties} aria-label="How sure you are" />
      </label>
      {compare && <p className="pdb-compare">{compare}</p>}
      <textarea aria-label="Why you think so (optional)" disabled={busy} rows={2} maxLength={500} placeholder="Why? (optional, shown with your call)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className={`pdb-submit${stamped ? ' is-stamped' : ''}`} disabled={busy}>
        {busy ? 'Saving…' : stamped ? <><Check size={16} /> Saved</> : !user ? 'Sign in to make your call' : pulse.myForecast ? 'Update my call' : 'Lock in my call'}
        {!busy && !stamped && <ArrowRight size={16} />}
      </button>
      <p className="pdb-fine">Change it any time before release. Scored after release; surer calls win or lose more.</p>
      {error && <ErrorBox message={error} />}
    </form>
  );
}

// ─── 6. Under the hood ─────────────────────────────────────────────────────────

function UnderTheHood({ title, pred, pulse }: { title: Title; pred: Prediction | null; pulse: Pulse }) {
  const steps = pred?.explanation?.waterfall ?? [];
  const maxAbs = Math.max(1, ...steps.slice(1).map((s) => Math.abs(s.deltaUsd)));
  return (
    <div className="pdb-hood">
      {steps.length > 1 && (
        <details>
          <summary>How the estimate was built <ChevronDown size={15} /></summary>
          <p className="pdb-note">Starting from comparable films, each signal moves the most-likely gross up or down.</p>
          <div className="pdb-steps">
            {steps.map((s, i) => (
              <div key={i} className={`is-${s.impact}`}>
                <span>{s.name}</span>
                <span className="pdb-step-bar" aria-hidden="true">{i > 0 && <i style={{ width: `${(Math.abs(s.deltaUsd) / maxAbs) * 100}%` }} />}</span>
                <span className="pdb-step-val">{i === 0 ? money(s.deltaUsd) : `${s.deltaUsd >= 0 ? '+' : '−'}${money(Math.abs(s.deltaUsd))}`}</span>
              </div>
            ))}
            <div className="is-total"><span>Most likely</span><span /><span className="pdb-step-val">{money(pred!.explanation!.finalP50Usd)}</span></div>
          </div>
        </details>
      )}
      {title.mediaType !== 'tv' && <BreakEvenLab title={title} />}
      <details>
        <summary>How scoring works <ChevronDown size={15} /></summary>
        <p className="pdb-note">{pulse.target}</p>
        <p className="pdb-note">The people bar is hit calls divided by all current calls from real accounts{pulse.interval ? ` (95% range ${Math.round(pulse.interval[0] * 100)}–${Math.round(pulse.interval[1] * 100)}%)` : ''}. AI crew calls are simulated, labelled, and kept out of the people count. Every call, including the model&apos;s, gets a Brier score after release; the model&apos;s track record is on the Accuracy page.</p>
        {pred?.disclaimer && <p className="pdb-fine">{pred.disclaimer}</p>}
      </details>
    </div>
  );
}

function BreakEvenLab({ title }: { title: Title }) {
  const [budget, setBudget] = useState(title.budget ? String(Math.round(title.budget / 1e6)) : '');
  const [marketing, setMarketing] = useState('');
  const [share, setShare] = useState('50');
  const b = Number(budget), m = Number(marketing), s = Number(share);
  const valid = budget !== '' && marketing !== '' && share !== '' && b > 0 && m >= 0 && s > 0 && s <= 100;
  const target = valid ? (b + m) / (s / 100) : null;
  return (
    <details>
      <summary>Break-even lab <ChevronDown size={15} /></summary>
      <p className="pdb-note">Try your own numbers in USD millions. Reported production budget: {money(title.budget)}.</p>
      <div className="pdb-lab">
        <label>Production ($m)<input type="number" min="0.01" step="any" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="100" /></label>
        <label>Marketing ($m)<input type="number" min="0" step="any" value={marketing} onChange={(e) => setMarketing(e.target.value)} placeholder="50" /></label>
        <label>Studio share (%)<input type="number" min="1" max="100" step="any" value={share} onChange={(e) => setShare(e.target.value)} /></label>
      </div>
      <p className="pdb-lab-out">Gross needed to break even: <b>{target === null ? '—' : money(target * 1e6)}</b></p>
      <p className="pdb-fine">(Production + marketing) ÷ studio share. A simplification that ignores financing, taxes and non-theatrical revenue. Not saved.</p>
    </details>
  );
}

// ─── Panel ─────────────────────────────────────────────────────────────────────

export function ForecastPanel({ title }: { title: Title }) {
  const { user } = useApp();
  const [pred, setPred] = useState<Prediction | null>(null);
  const [predError, setPredError] = useState('');
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [pulseError, setPulseError] = useState('');
  const [revision, setRevision] = useState(0);
  const [crew, setCrew] = useState<CrewLean | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [pick, setPick] = useState<{ side: 'hit' | 'flop'; n: number } | null>(null);
  const callRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setPredError('');
    getPrediction(title.id, controller.signal)
      .then((p) => setPred(p))
      .catch((e) => { if (e.name !== 'AbortError') setPredError(e.message); });
    api<{ points: HistoryPoint[] }>(`/prediction/${title.id}/history`, 'GET', undefined, controller.signal)
      .then((d) => setHistory(Array.isArray(d.points) ? d.points : []))
      .catch(() => {});
    return () => controller.abort();
  }, [title.id]);

  useEffect(() => {
    const controller = new AbortController();
    setPulseError('');
    api<{ pulse: Pulse }>(`/pulse/${title.id}`, 'GET', undefined, controller.signal)
      .then(({ pulse: p }) => setPulse(p))
      .catch((e) => { if (e.name !== 'AbortError') setPulseError(e.message); });
    return () => controller.abort();
  }, [title.id, user?.id, revision]);

  // Ask the Crew answers hit-or-flop for every title; its lean fills the AI crew bar when no crew
  // forecasts are stored. Same cached request as the panel on the Overview tab.
  useEffect(() => {
    const controller = new AbortController();
    setCrew(null);
    api<{ questions?: Array<{ key: string; verdict: { lean: number; yes: number; total: number; tone: string } | null }> }>(`/ai/ask-the-crew?titleId=${encodeURIComponent(title.id)}`, 'GET', undefined, controller.signal)
      .then((d) => {
        const v = d.questions?.find((q) => q.key === 'hit_or_flop')?.verdict;
        if (v && v.tone !== 'neutral') setCrew({ lean: v.lean, yes: v.yes, total: v.total });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [title.id]);

  const model = modelScore(pred);
  const myPct = useMemo(() => {
    const f = pulse?.myForecast;
    return f ? (f.choice === 'hit' ? f.confidence : 100 - f.confidence) : null;
  }, [pulse?.myForecast]);
  const isTv = title.mediaType === 'tv';
  const open = Boolean(pulse?.forecastOpen);

  const onPick = (side: 'hit' | 'flop') => {
    setPick((p) => ({ side, n: (p?.n ?? 0) + 1 }));
    callRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const showChart = !isTv && model !== null;
  const callCard = (
    <Card className="pdb-card-call" innerRef={callRef}>
      {pulse ? <YourCall key={title.id} title={title} pulse={pulse} model={model} pick={pick} onSaved={() => setRevision((r) => r + 1)} />
        : pulseError ? <ErrorBox message={pulseError} retry={() => setRevision((r) => r + 1)} /> : <div className="pdb-skel tall" />}
    </Card>
  );

  return (
    <div className="pdb" aria-live="polite">
      {pred ? <OddsHero title={title} pred={pred} history={history} open={open} onPick={onPick} /> : predError ? (
        <section className="pdb-card pdb-hero is-in"><div className="pdb-hero-main"><div className="pdb-hero-info"><h3 className="pdb-kicker">CinePulse Forecast</h3><p className="pdb-odds-none">The forecast didn&apos;t load</p><p className="pdb-line">{predError}</p></div></div></section>
      ) : (
        <section className="pdb-card pdb-hero is-in" aria-busy="true"><div className="pdb-hero-main"><div className="pdb-hero-info"><span className="pdb-skel w40" /><span className="pdb-skel w70 big" /><span className="pdb-skel w50" /></div></div></section>
      )}

      <div className="pdb-grid">
        {showChart ? <Card className="pdb-card-chart"><ChanceChart history={history} current={model} /></Card> : pred ? <Card><SignalTiles pred={pred} /></Card> : null}
        {callCard}
      </div>

      <div className="pdb-grid is-even">
        {showChart && pred && <Card><SignalTiles pred={pred} /></Card>}
        {pulse && <Card className={showChart ? '' : 'is-wide'}><Sentiment title={title} pred={pred} pulse={pulse} myPct={myPct} crew={crew} /></Card>}
      </div>

      {pulse && <Card className="pdb-card-hood"><UnderTheHood title={title} pred={pred} pulse={pulse} /></Card>}
    </div>
  );
}
