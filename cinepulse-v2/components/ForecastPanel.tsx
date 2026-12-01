'use client';
/**
 * Prediction desk: one story, top to bottom.
 *   1. The call      — the model's verdict as a gauge, plus the money range (films) or hype (series).
 *   2. Why           — the 2-4 signals behind it and which data sources were actually checked.
 *   3. Face-off      — model vs people vs the AI crew vs you, on one scale.
 *   4. Your call     — hit or flop, how sure, saved and scored after release.
 *   5. Under the hood — how the estimate was built, a scenario lab, and how scoring works.
 * Styles: prediction-desk.css.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ArrowRight, BarChart3, Calendar, Check, ChevronDown, Clapperboard, Flame, Info, Layers,
  ListChecks, LockKeyhole, MessageSquare, Minus, Newspaper, PlaySquare, Sparkles, Star,
  TrendingDown, TrendingUp, Tv, Users,
} from 'lucide-react';
import type { Prediction, PredictionFactor, Pulse, Title } from '@/lib/types';
import { api, dateLabel, money } from './client';
import { useApp } from './Context';
import { ErrorBox } from './UI';
import { AiBadge } from './AiBadge';
import './prediction-desk.css';

// ─── Helpers ───────────────────────────────────────────────────────────────────

type Currency = 'USD' | 'INR';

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
  if (!Number.isFinite(t)) return null;
  return Math.ceil((t - Date.now()) / 86_400_000);
}

/** Counts up to `to` once, for the gauge and face-off numbers. */
function useCountUp(to: number, ms = 900): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { setV(to); return; }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

/** Tone of a 0-100 "lands well" score. */
const toneOf = (p: number) => (p >= 60 ? 'hit' : p >= 45 ? 'even' : 'flop');

function verdictWords(p: number, isTv: boolean): { head: string; sub: string } {
  if (isTv) {
    if (p >= 65) return { head: 'Hype is rising', sub: 'Signals point to a series people will talk about.' };
    if (p >= 45) return { head: 'Steady interest', sub: 'A solid audience, without a breakout yet.' };
    return { head: 'Quiet so far', sub: 'Little buzz yet. It could slip past most people.' };
  }
  if (p >= 72) return { head: 'Likely hit', sub: 'Most signals point the same way.' };
  if (p >= 58) return { head: 'Leaning hit', sub: 'More signals for it than against.' };
  if (p >= 45) return { head: 'Toss-up', sub: 'The signals are split. This one could go either way.' };
  if (p >= 30) return { head: 'Leaning short', sub: 'More signals against it than for.' };
  return { head: 'Likely to underperform', sub: 'Most signals point to a soft run.' };
}

/** An icon for a driver, from its wording. */
function driverIcon(label: string) {
  const l = label.toLowerCase();
  if (/trailer/.test(l)) return PlaySquare;
  if (/trakt|watchlist/.test(l)) return ListChecks;
  if (/press|news|coverage/.test(l)) return Newspaper;
  if (/cast|star|director/.test(l)) return Star;
  if (/season|holiday|festival|window|week|month|release date|diwali|christmas|summer/.test(l)) return Calendar;
  if (/franchise|sequel|known|book|property|adapted|universe/.test(l)) return Layers;
  if (/reaction|rating|review/.test(l)) return MessageSquare;
  if (/netflix|prime|disney|hbo|apple|hulu|network|studio|release$/.test(l)) return Tv;
  if (/interest|buzz|hype|climbing|cooling/.test(l)) return Flame;
  return Clapperboard;
}

const SOURCES: Array<{ key: string; label: string }> = [
  { key: 'tmdb', label: 'TMDB' },
  { key: 'youtube', label: 'Trailer views' },
  { key: 'trakt', label: 'Trakt' },
  { key: 'gnews', label: 'Press' },
  { key: 'omdb', label: 'Ratings' },
];

// ─── 1. The call ───────────────────────────────────────────────────────────────

function Gauge({ value, tone, label }: { value: number; tone: string; label: string }) {
  const shown = useCountUp(value);
  // 270° arc: r = 52, circumference 326.7, visible 245.
  const arc = 245;
  return (
    <div className={`pdk-gauge is-${tone}`} role="img" aria-label={`${label}: ${value} out of 100`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <linearGradient id="pdk-gauge-grad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#f87171" />
            <stop offset="50%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#4ade80" />
          </linearGradient>
        </defs>
        <circle className="pdk-gauge-track" cx="60" cy="60" r="52" strokeDasharray={`${arc} 400`} />
        <circle
          className="pdk-gauge-fill"
          cx="60" cy="60" r="52"
          stroke="url(#pdk-gauge-grad)"
          strokeDasharray={`${(arc * value) / 100} 400`}
          style={{ '--arc': `${(arc * value) / 100}` } as CSSProperties}
        />
      </svg>
      <div className="pdk-gauge-num">
        <strong>{shown}</strong>
        <small>{label}</small>
      </div>
    </div>
  );
}

function RangeBar({ low, mid, high, actual, currency }: { low: number; mid: number; high: number; actual: number | null; currency: Currency }) {
  // Scale: a little room either side, and room for an actual result outside the range.
  const lo = Math.min(low, actual ?? low) * 0.8;
  const hi = Math.max(high, actual ?? high) * 1.12;
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  const verdict = actual === null ? null : actual > high ? 'Beat the ceiling' : actual < low ? 'Fell below the floor' : 'Landed inside the range';
  return (
    <div className="pdk-range">
      <div className="pdk-range-head">
        <span>Worldwide gross</span>
        {verdict && <b className={actual! >= low ? 'is-hit' : 'is-flop'}>{verdict}</b>}
      </div>
      {/* "Most likely" sits right above its marker, kept inside the card at the edges. */}
      <div className="pdk-range-bubble-row">
        <span className="pdk-range-bubble" style={{ '--x': pos(mid) } as CSSProperties}>
          <small>Most likely</small>{formatAmount(mid, currency)}
        </span>
      </div>
      <div className="pdk-range-track" aria-hidden="true">
        <span className="pdk-range-band" style={{ left: pos(low), width: `calc(${pos(high)} - ${pos(low)})` }} />
        <span className="pdk-range-mid" style={{ left: pos(mid) }} />
        {actual !== null && <span className="pdk-range-actual" style={{ left: pos(actual) }} />}
      </div>
      <div className="pdk-range-labels">
        <span><small>Floor</small>{formatAmount(low, currency)}</span>
        <span><small>Ceiling</small>{formatAmount(high, currency)}</span>
      </div>
      {actual !== null && <p className="pdk-range-actual-note"><i /> Actual: {formatAmount(actual, currency)}</p>}
    </div>
  );
}

function TheCall({ title, pred }: { title: Title; pred: Prediction }) {
  const isTv = title.mediaType === 'tv';
  const nativeCurrency: Currency = pred.range?.currency === 'INR' ? 'INR' : 'USD';
  const [currency, setCurrency] = useState<Currency>(nativeCurrency);
  const abstain = pred.kind === 'abstain' || (pred.hitProbability === 0 && pred.flopProbability === 0 && !pred.buzz);
  const score = pred.kind === 'buzz' && pred.buzz ? pred.buzz.score : pred.hitProbability;
  const tone = abstain ? 'even' : toneOf(score);
  const words = verdictWords(score, isTv);
  const days = daysUntil(title.releaseDate);
  const updated = ago(pred.computedAt);

  // Money in either currency: pred.range is native, p10/p50/p90 are USD.
  const fx = pred.range?.fxRate || 1;
  const toCur = (usd: number) => (currency === 'USD' ? usd : usd * (nativeCurrency === 'INR' ? fx : 1));
  const usd = pred.p10RevenueUsd && pred.p50RevenueUsd && pred.p90RevenueUsd
    ? { low: pred.p10RevenueUsd, mid: pred.p50RevenueUsd, high: pred.p90RevenueUsd }
    : pred.range ? { low: pred.range.low / fx, mid: pred.range.mid / fx, high: pred.range.high / fx } : null;
  const actual = title.status === 'released' && title.revenue && title.revenue > 0 ? title.revenue : null;

  const timing = pred.locked
    ? { icon: LockKeyhole, text: 'Locked on release day' }
    : days !== null && days > 0
      ? { icon: Calendar, text: days === 1 ? 'Opens tomorrow' : `Opens in ${days} days` }
      : title.releaseDate ? { icon: Calendar, text: `Out since ${dateLabel(title.releaseDate)}` } : null;

  return (
    <section className={`pdk-call is-${tone}`} aria-labelledby="pdk-call-head">
      <div className="pdk-call-glow" aria-hidden="true" />
      {abstain ? (
        <div className="pdk-call-empty">
          <Minus size={20} />
          <div>
            <h3 id="pdk-call-head">No call yet</h3>
            <p>{pred.reason || 'There is not enough pre-release signal for an honest estimate. It will appear as trailer, tracking and press data arrive.'}</p>
          </div>
        </div>
      ) : (
        <div className="pdk-call-main">
          <Gauge value={score} tone={tone} label={isTv ? 'hype score' : 'hit chance'} />
          <div className="pdk-call-text">
            <span className="pdk-eyebrow"><Sparkles size={12} /> CinePulse Forecast{updated ? ` · updated ${updated}` : ''}</span>
            <h3 id="pdk-call-head">{words.head}</h3>
            <p>{words.sub} {isTv ? 'This is an audience outlook, not a renewal call.' : 'A hit means a worldwide gross of at least 2.5× the budget.'}</p>
            <div className="pdk-chips">
              <span className={`pdk-chip conf-${pred.confidence}`}>{{ high: 'High', medium: 'Medium', low: 'Low', 'very-low': 'Very low' }[pred.confidence] ?? 'Some'} confidence</span>
              {timing && <span className="pdk-chip"><timing.icon size={12} /> {timing.text}</span>}
              {!isTv && usd && nativeCurrency === 'INR' && (
                <button type="button" className="pdk-chip pdk-chip-btn" onClick={() => setCurrency((c) => (c === 'USD' ? 'INR' : 'USD'))} aria-label="Switch currency">
                  {currency === 'INR' ? '₹ INR' : '$ USD'} <ChevronDown size={11} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {!isTv && !abstain && usd && (
        <RangeBar low={toCur(usd.low)} mid={toCur(usd.mid)} high={toCur(usd.high)} actual={actual !== null ? toCur(actual) : null} currency={currency} />
      )}
    </section>
  );
}

// ─── 2. Why ────────────────────────────────────────────────────────────────────

function Why({ pred }: { pred: Prediction }) {
  const drivers: PredictionFactor[] = (pred.drivers?.length ? pred.drivers : pred.buzz?.drivers?.length ? pred.buzz.drivers : pred.factors) ?? [];
  const used = new Set(pred.sources ?? []);
  if (!drivers.length && !used.size) return null;
  return (
    <section className="pdk-why" aria-labelledby="pdk-why-head">
      <h4 id="pdk-why-head" className="pdk-section-title">Why this call</h4>
      <ul className="pdk-signals">
        {drivers.slice(0, 5).map((d, i) => {
          const Icon = driverIcon(d.label);
          return (
            <li key={d.label} className={`pdk-signal is-${d.impact}`} style={{ '--i': i } as CSSProperties}>
              <span className="pdk-signal-icon"><Icon size={15} /></span>
              <span className="pdk-signal-text">{d.label}</span>
              <span className="pdk-signal-dir" aria-label={d.impact === 'positive' ? 'helps' : d.impact === 'negative' ? 'hurts' : 'neutral'}>
                {d.impact === 'positive' ? <TrendingUp size={14} /> : d.impact === 'negative' ? <TrendingDown size={14} /> : <Minus size={14} />}
              </span>
            </li>
          );
        })}
      </ul>
      {used.size > 0 && (
        <div className="pdk-sources" aria-label="Data sources checked">
          <span>Checked</span>
          {SOURCES.map((s) => (
            <span key={s.key} className={`pdk-source ${used.has(s.key) ? 'is-on' : ''}`} title={used.has(s.key) ? 'Used in this call' : 'Not available for this title'}>
              {used.has(s.key) ? <Check size={11} /> : <Minus size={11} />} {s.label}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

// ─── 3. Face-off ───────────────────────────────────────────────────────────────

function FaceRow({ who, icon, pct, note, tone, mine }: { who: React.ReactNode; icon: React.ReactNode; pct: number | null; note: string; tone: string; mine?: boolean }) {
  const shown = useCountUp(pct ?? 0, 800);
  return (
    <div className={`pdk-face-row is-${tone}${mine ? ' is-mine' : ''}`}>
      <span className="pdk-face-who">{icon}{who}</span>
      <span className="pdk-face-bar" aria-hidden="true">
        {pct !== null && <span style={{ width: `${pct}%` }} />}
        <i className="pdk-face-mid" />
      </span>
      <span className="pdk-face-pct">{pct === null ? '—' : `${shown}%`}</span>
      <small className="pdk-face-note">{note}</small>
    </div>
  );
}

/** The Ask the Crew panel's hit-or-flop answer, used when no AI crew forecasts are stored for a title. */
export interface CrewLean { lean: number; yes: number; total: number }

function FaceOff({ title, pred, pulse, myPct, crew }: { title: Title; pred: Prediction | null; pulse: Pulse; myPct: number | null; crew: CrewLean | null }) {
  const isTv = title.mediaType === 'tv';
  const model = pred && pred.kind !== 'abstain' ? (pred.kind === 'buzz' && pred.buzz ? pred.buzz.score : pred.hitProbability) : null;
  const humanCount = pulse.humanCount ?? pulse.count;
  const human = pulse.humanHitShare !== undefined && pulse.humanHitShare !== null ? Math.round(pulse.humanHitShare * 100) : null;
  const stored = pulse.aiHitShare !== undefined && pulse.aiHitShare !== null ? Math.round(pulse.aiHitShare * 100) : null;
  const ai = stored ?? crew?.lean ?? null;
  const aiNote = pulse.aiCount ? `${pulse.aiCount} simulated critics` : crew ? `${crew.yes} of ${crew.total} critics in Ask the Crew` : 'No crew calls yet';
  // A handful of people calls is noise, not a split.
  const spread = [model, humanCount >= 5 ? human : null, ai].filter((v): v is number => v !== null);
  const split = spread.length >= 2 ? Math.max(...spread) - Math.min(...spread) : 0;

  return (
    <section className="pdk-face" aria-labelledby="pdk-face-head">
      <div className="pdk-face-headrow">
        <h4 id="pdk-face-head" className="pdk-section-title">Who thinks it&apos;ll {isTv ? 'land' : 'hit'}?</h4>
        {split >= 25 && <span className="pdk-split"><Flame size={12} /> Opinions split by {split} points</span>}
      </div>
      <div className="pdk-face-rows">
        <FaceRow who="CinePulse model" icon={<Sparkles size={13} />} pct={model} tone={model === null ? 'even' : toneOf(model)} note={model === null ? 'No call yet' : isTv ? 'hype score' : 'hit chance'} />
        <FaceRow who="People" icon={<Users size={13} />} pct={human} tone={human === null ? 'even' : toneOf(human)} note={humanCount ? `${humanCount} call${humanCount === 1 ? '' : 's'}` : 'No calls yet. Be the first.'} />
        <FaceRow who={<>AI crew <AiBadge size="sm" /></>} icon={null} pct={ai} tone={ai === null ? 'even' : toneOf(ai)} note={aiNote} />
        {myPct !== null && <FaceRow who="You" icon={<Check size={13} />} pct={myPct} tone={toneOf(myPct)} note="your call" mine />}
      </div>
      <p className="pdk-face-foot">Each bar is the share leaning {isTv ? 'positive' : 'hit'}. The line marks 50/50.</p>
    </section>
  );
}

// ─── 4. Your call ──────────────────────────────────────────────────────────────

function sureWord(c: number): string {
  if (c >= 90) return 'Certain';
  if (c >= 75) return 'Confident';
  if (c >= 60) return 'Leaning';
  return 'Coin flip';
}

function YourCall({ title, pulse, model, onSaved }: { title: Title; pulse: Pulse; model: number | null; onSaved: () => void }) {
  const { user, needAuth, toast } = useApp();
  const isTv = title.mediaType === 'tv';
  const [choice, setChoice] = useState<'hit' | 'flop'>(pulse.myForecast?.choice ?? 'hit');
  const [confidence, setConfidence] = useState(pulse.myForecast?.confidence ?? 65);
  const [reason, setReason] = useState(pulse.myForecast?.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stamped, setStamped] = useState(false);

  // Your call as "% chance it lands", to compare with the model.
  const yourPct = choice === 'hit' ? confidence : 100 - confidence;
  const gap = model === null ? null : yourPct - model;
  const compare = gap === null
    ? null
    : Math.abs(gap) < 6 ? 'You and the model agree.'
      : gap > 0 ? `You're ${gap} points more bullish than the model.` : `You're ${-gap} points more cautious than the model.`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!needAuth()) return;
    setBusy(true);
    setError('');
    try {
      await api(`/pulse/${title.id}`, 'POST', { choice, confidence, reason });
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
      <section className="pdk-your is-closed" aria-labelledby="pdk-your-head">
        <h4 id="pdk-your-head" className="pdk-section-title">Your call</h4>
        <p className="pdk-closed"><LockKeyhole size={15} /> Calls closed on release day{title.releaseDate ? ` (${dateLabel(title.releaseDate)})` : ''}. Results are scored once the numbers are in.</p>
        {pulse.myForecast && (
          <div className="pdk-receipt">
            <span>You called</span>
            <b className={`is-${pulse.myForecast.choice}`}>{pulse.myForecast.choice === 'hit' ? 'Hit' : 'Flop'}</b>
            <span>at {pulse.myForecast.confidence}%</span>
          </div>
        )}
      </section>
    );
  }

  return (
    <form className={`pdk-your is-${choice}`} onSubmit={submit} aria-busy={busy} aria-labelledby="pdk-your-head">
      <div className="pdk-your-head">
        <h4 id="pdk-your-head" className="pdk-section-title">Your call</h4>
        {pulse.myForecast && !stamped && <span className="pdk-saved"><Check size={12} /> Saved {new Date(pulse.myForecast.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
      </div>

      <div className="pdk-choice" role="radiogroup" aria-label="Hit or flop">
        <span className="pdk-choice-thumb" aria-hidden="true" />
        <button type="button" role="radio" aria-checked={choice === 'hit'} className={choice === 'hit' ? 'is-on' : ''} onClick={() => setChoice('hit')} disabled={busy}>
          <TrendingUp size={17} /> {isTv ? 'Lands' : 'Hit'}
        </button>
        <button type="button" role="radio" aria-checked={choice === 'flop'} className={choice === 'flop' ? 'is-on' : ''} onClick={() => setChoice('flop')} disabled={busy}>
          <TrendingDown size={17} /> {isTv ? 'Misses' : 'Flop'}
        </button>
      </div>

      <label className="pdk-sure">
        <span className="pdk-sure-row">
          <span>How sure?</span>
          <b>{confidence}% <small>{sureWord(confidence)}</small></b>
        </span>
        <input
          type="range" min={50} max={100} step={5} value={confidence} disabled={busy}
          onChange={(e) => setConfidence(Number(e.target.value))}
          style={{ '--fill': `${((confidence - 50) / 50) * 100}%` } as CSSProperties}
          aria-label="How sure you are"
        />
      </label>
      {compare && <p className="pdk-compare">{compare}</p>}

      <textarea
        aria-label="Why you think so (optional)" disabled={busy} rows={2} maxLength={500}
        placeholder="Why? (optional, shown with your call)"
        value={reason} onChange={(e) => setReason(e.target.value)}
      />
      <button className={`pdk-submit${stamped ? ' is-stamped' : ''}`} disabled={busy}>
        {busy ? 'Saving…' : stamped ? <><Check size={16} /> Saved</> : !user ? 'Sign in to make your call' : pulse.myForecast ? 'Update my call' : 'Lock in my call'}
        {!busy && !stamped && <ArrowRight size={16} />}
      </button>
      <small className="pdk-fine">You can change it until release day. Scored for accuracy after release; surer calls win or lose more.</small>
      {error && <div className="pdk-error"><ErrorBox message={error} /></div>}
    </form>
  );
}

// ─── 5. Under the hood ─────────────────────────────────────────────────────────

function UnderTheHood({ title, pred, pulse }: { title: Title; pred: Prediction | null; pulse: Pulse }) {
  const steps = pred?.explanation?.waterfall ?? [];
  const maxAbs = Math.max(1, ...steps.slice(1).map((s) => Math.abs(s.deltaUsd)));
  const maxHistory = Math.max(1, ...pulse.history.map((h) => h.count));
  return (
    <section className="pdk-hood" aria-label="Under the hood">
      <h4 className="pdk-section-title">Under the hood</h4>
      {steps.length > 1 && (
        <details className="pdk-fold">
          <summary><BarChart3 size={15} /> How the estimate was built <ChevronDown size={14} className="pdk-fold-caret" /></summary>
          <p className="pdk-fold-intro">Starting from comparable films, each signal moves the most-likely gross up or down.</p>
          <div className="pdk-steps">
            {steps.map((s, i) => (
              <div key={i} className={`pdk-step is-${s.impact}`}>
                <span className="pdk-step-name">{s.name}</span>
                <span className="pdk-step-bar" aria-hidden="true">
                  {i > 0 && <span style={{ width: `${(Math.abs(s.deltaUsd) / maxAbs) * 100}%` }} />}
                </span>
                <span className="pdk-step-val">{i === 0 ? money(s.deltaUsd) : `${s.deltaUsd >= 0 ? '+' : '−'}${money(Math.abs(s.deltaUsd))}`}</span>
              </div>
            ))}
            <div className="pdk-step is-total">
              <span className="pdk-step-name">Most likely</span>
              <span />
              <span className="pdk-step-val">{money(pred!.explanation!.finalP50Usd)}</span>
            </div>
          </div>
        </details>
      )}
      {pulse.history.length >= 2 && (
        <details className="pdk-fold">
          <summary><Users size={15} /> How the conversation grew <ChevronDown size={14} className="pdk-fold-caret" /></summary>
          <div className="pdk-history" role="img" aria-label="New forecasters per day">
            {pulse.history.slice(-14).map((h) => (
              <span key={h.date} title={`${h.date}: ${h.count} new, ${h.hit} hit`}>
                <i style={{ height: `${Math.max(6, (h.count / maxHistory) * 100)}%` }} />
                <small>{h.date.slice(8)}</small>
              </span>
            ))}
          </div>
        </details>
      )}
      {title.mediaType !== 'tv' && <ScenarioCalculator title={title} />}
      <details className="pdk-fold">
        <summary><Info size={15} /> How scoring works <ChevronDown size={14} className="pdk-fold-caret" /></summary>
        <p>{pulse.target}</p>
        <p>The people bar is hit calls divided by all current calls from real accounts{pulse.interval ? ` (95% range ${Math.round(pulse.interval[0] * 100)}–${Math.round(pulse.interval[1] * 100)}%)` : ''}. AI crew calls are simulated, labelled, and kept out of the people count. Every call, including the model&apos;s, is scored with a Brier score after release and shows on the leaderboard.</p>
        {pred?.disclaimer && <p className="pdk-fine">{pred.disclaimer}</p>}
      </details>
    </section>
  );
}

function ScenarioCalculator({ title }: { title: Title }) {
  const [budget, setBudget] = useState(title.budget ? String(Math.round(title.budget / 1e6)) : '');
  const [marketing, setMarketing] = useState('');
  const [share, setShare] = useState('50');
  const b = Number(budget), m = Number(marketing), s = Number(share);
  const valid = budget !== '' && marketing !== '' && share !== '' && b > 0 && m >= 0 && s > 0 && s <= 100;
  const target = valid ? (b + m) / (s / 100) : null;
  return (
    <details className="pdk-fold">
      <summary><Clapperboard size={15} /> Break-even scenario lab <ChevronDown size={14} className="pdk-fold-caret" /></summary>
      <p className="pdk-fold-intro">Try your own assumptions in USD millions. Reported production budget: <b>{money(title.budget)}</b>.</p>
      <div className="pdk-lab">
        <label>Production ($m)<input type="number" min="0.01" step="any" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="e.g. 100" /></label>
        <label>Marketing ($m)<input type="number" min="0" step="any" value={marketing} onChange={(e) => setMarketing(e.target.value)} placeholder="e.g. 50" /></label>
        <label>Studio share (%)<input type="number" min="1" max="100" step="any" value={share} onChange={(e) => setShare(e.target.value)} /></label>
      </div>
      <div className="pdk-lab-result">
        <span>Gross needed to break even</span>
        <strong>{target === null ? 'Enter your numbers' : money(target * 1e6)}</strong>
      </div>
      <p className="pdk-fine">(Production + marketing) ÷ studio share. A simplification: it ignores financing, taxes, participations and non-theatrical revenue. Not saved.</p>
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

  useEffect(() => {
    const controller = new AbortController();
    setPredError('');
    api<{ prediction: Prediction }>(`/prediction/${title.id}`, 'GET', undefined, controller.signal)
      .then((d) => setPred(d.prediction))
      .catch((e) => { if (e.name !== 'AbortError') setPredError(e.message); });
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

  // Ask the Crew answers hit-or-flop for every title; its lean fills the AI crew row when no crew
  // forecasts are stored. Same request (and CDN cache) as the panel on the Overview tab.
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

  const model = pred && pred.kind !== 'abstain' ? (pred.kind === 'buzz' && pred.buzz ? pred.buzz.score : pred.hitProbability) : null;
  const myPct = useMemo(() => {
    const f = pulse?.myForecast;
    return f ? (f.choice === 'hit' ? f.confidence : 100 - f.confidence) : null;
  }, [pulse?.myForecast]);

  const faceOff = pulse ? <FaceOff title={title} pred={pred} pulse={pulse} myPct={myPct} crew={crew} /> : null;

  return (
    <div className="pdk" aria-live="polite">
      {pred ? <TheCall title={title} pred={pred} /> : predError ? (
        <section className="pdk-call is-even"><div className="pdk-call-empty"><Info size={20} /><div><h3>The forecast didn&apos;t load</h3><p>{predError}</p></div></div></section>
      ) : (
        <section className="pdk-call is-loading" aria-busy="true">
          <div className="pdk-call-main"><div className="pdk-gauge pdk-skel-circle" /><div className="pdk-call-text"><span className="pdk-skel w40" /><span className="pdk-skel w70 tall" /><span className="pdk-skel w90" /></div></div>
        </section>
      )}

      <div className="pdk-grid">
        <div className="pdk-col">
          {pred && <Why pred={pred} />}
          {/* With calls closed, the face-off moves right so the columns stay balanced. */}
          {pulse ? pulse.forecastOpen && faceOff : !pulseError && <section className="pdk-face pdk-skel-block" />}
        </div>
        <div className="pdk-col">
          {pulse ? <YourCall key={title.id} title={title} pulse={pulse} model={model} onSaved={() => setRevision((r) => r + 1)} />
            : pulseError ? <ErrorBox message={pulseError} retry={() => setRevision((r) => r + 1)} /> : <section className="pdk-your pdk-skel-block" />}
          {pulse && !pulse.forecastOpen && faceOff}
        </div>
      </div>

      {pulse && <UnderTheHood title={title} pred={pred} pulse={pulse} />}
    </div>
  );
}
