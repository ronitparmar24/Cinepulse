'use client';
/**
 * Prediction desk, "100 releases" (after FiveThirtyEight's forecasts).
 *   1. The headline   — "If it opened 100 times, it would be a hit in about 64", as a dot grid,
 *                        next to the spread of possible grosses with the hit line (2.5x budget).
 *   2. What's driving it — the signals behind the call and the sources checked.
 *   3. Who thinks it'll hit — model, people, AI crew and you on one 0-100 line.
 *   4. Your call      — hit or flop, how sure, saved and scored after release.
 *   5. Under the hood — how the estimate was built, a break-even lab, how scoring works.
 * Flat, editorial styling in prediction-desk.css (pdx- classes).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, Check, ChevronDown, LockKeyhole, Minus, RotateCcw, TrendingDown, TrendingUp } from 'lucide-react';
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
  return Number.isFinite(t) ? Math.ceil((t - Date.now()) / 86_400_000) : null;
}

const modelScore = (pred: Prediction | null): number | null =>
  pred && pred.kind !== 'abstain' ? (pred.kind === 'buzz' && pred.buzz ? pred.buzz.score : pred.hitProbability) : null;

/** Lognormal through the P10 / P50 / P90 range: the spread of grosses the forecast implies. */
function outcomeBins(p10: number, p50: number, p90: number, n = 22) {
  const mu = Math.log(p50);
  const sigma = Math.max(0.05, (Math.log(p90) - Math.log(p10)) / (2 * 1.2816));
  const lo = Math.exp(mu - 2.6 * sigma);
  const hi = Math.exp(mu + 2.6 * sigma);
  const step = (Math.log(hi) - Math.log(lo)) / n;
  const pdf = (x: number) => Math.exp(-((x - mu) ** 2) / (2 * sigma * sigma));
  const bins = Array.from({ length: n }, (_, i) => {
    const a = Math.log(lo) + i * step;
    return { from: Math.exp(a), to: Math.exp(a + step), w: pdf(a + step / 2) };
  });
  const max = Math.max(...bins.map((b) => b.w));
  return { bins: bins.map((b) => ({ ...b, h: b.w / max })), lo, hi };
}

// ─── 1. Headline: 100 dots + the spread of outcomes ──────────────────────────

/** Adds `is-in` once the element scrolls into view, so sections animate as you reach them. */
function useInView<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setInView(true); io.disconnect(); }
    }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);
  return [ref, inView];
}

/** Counts up to `to` when `run` turns true. */
function useCountUp(to: number, run: boolean, ms = 1100): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (!run) return;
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
  }, [to, run, ms]);
  return v;
}

/** A shuffled reveal order per run, so the dots land like simulations coming in. */
function shuffledDelays(seed: number): number[] {
  const order = Array.from({ length: 100 }, (_, i) => i);
  let s = seed * 9301 + 49297;
  for (let i = order.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const delay = new Array<number>(100);
  order.forEach((dot, k) => { delay[dot] = k * 11; });
  return delay;
}

function DotRuns({ count, isTv, run }: { count: number; isTv: boolean; run: boolean }) {
  const [round, setRound] = useState(1);
  const delays = useMemo(() => shuffledDelays(round), [round]);
  const shown = useCountUp(count, run, 1100);
  return (
    <div className="pdx-runs">
      <div className="pdx-runs-head">
        <span className="pdx-runs-num"><b>{run ? shown : 0}</b><small>/100</small></span>
        <button type="button" className="pdx-replay" onClick={() => setRound((r) => r + 1)} aria-label="Run the 100 simulations again">
          <RotateCcw size={13} /> Run again
        </button>
      </div>
      <div key={round} className={`pdx-dots${run ? ' is-run' : ''}`} role="img" aria-label={`${count} of 100 simulated ${isTv ? 'premieres catch on' : 'releases are hits'}`}>
        {delays.map((d, i) => <i key={i} className={i < count ? 'is-on' : ''} style={{ '--d': `${d}ms` } as CSSProperties} />)}
      </div>
      <p className="pdx-legend"><span><i className="is-on" /> {isTv ? 'Catches on' : 'Hit'}</span><span><i /> {isTv ? "Doesn't" : 'Falls short'}</span></p>
    </div>
  );
}

function Outcomes({ p10, p50, p90, hitLine, actual, currency, estimated, run }: { p10: number; p50: number; p90: number; hitLine: number | null; actual: number | null; currency: Currency; estimated: boolean; run: boolean }) {
  const { bins, lo, hi } = useMemo(() => outcomeBins(p10, p50, p90), [p10, p50, p90]);
  const [active, setActive] = useState<number | null>(null);
  const W = 600, H = 170, base = H - 4, top = 26;
  const x = (v: number) => ((Math.log(Math.max(lo, Math.min(hi, v))) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * W;
  const bw = W / bins.length;
  const total = bins.reduce((s, b) => s + b.w, 0);
  const shownLine = hitLine !== null && hitLine > lo * 0.9 && hitLine < hi * 1.1 ? hitLine : null;
  const pct = (v: number) => `${(x(v) / W) * 100}%`;
  const a = active !== null ? bins[active]! : null;

  return (
    <figure className={`pdx-outcomes${run ? ' is-run' : ''}`} onMouseLeave={() => setActive(null)}>
      <div className="pdx-readout" aria-live="polite">
        {a ? (
          <><b>{formatAmount(a.from, currency)}–{formatAmount(a.to, currency)}</b> · about {Math.max(1, Math.round((a.w / total) * 100))} in 100 runs{shownLine !== null ? (a.from >= shownLine ? ' · clears the hit line' : ' · short of the hit line') : ''}</>
        ) : (
          <>Possible worldwide gross · <span className="pdx-hint">hover a bar for its range</span></>
        )}
      </div>
      <div className="pdx-chart">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Possible worldwide grosses from ${formatAmount(p10, currency)} to ${formatAmount(p90, currency)}, most likely ${formatAmount(p50, currency)}${shownLine ? `; the hit line is ${formatAmount(shownLine, currency)}` : ''}.`}>
          {bins.map((b, i) => {
            const h = Math.max(3, b.h * (base - top));
            const over = shownLine !== null && b.from >= shownLine;
            return (
              <rect
                key={i}
                className={`${over ? 'is-hit' : ''}${active === i ? ' is-active' : ''}${active !== null && active !== i ? ' is-dim' : ''}`}
                x={i * bw + 1.5} y={base - h} width={bw - 3} height={h} rx="2"
                style={{ '--i': i } as CSSProperties}
                onMouseEnter={() => setActive(i)}
              />
            );
          })}
          {shownLine !== null && <line className="pdx-hitline" x1={x(shownLine)} y1="2" x2={x(shownLine)} y2={base} />}
          {actual !== null && <line className="pdx-actual" x1={x(actual)} y1="0" x2={x(actual)} y2={base} />}
        </svg>
        {shownLine !== null && <span className="pdx-flag" style={{ left: pct(shownLine) }}>Hit line</span>}
        {actual !== null && <span className="pdx-flag is-actual" style={{ left: pct(actual) }}>Actual</span>}
      </div>
      <div className="pdx-ticks" aria-hidden="true">
        <span style={{ left: pct(p10) }}>{formatAmount(p10, currency)}</span>
        <span className="is-mid" style={{ left: pct(p50) }}>{formatAmount(p50, currency)}</span>
        <span style={{ left: pct(p90) }}>{formatAmount(p90, currency)}</span>
      </div>
      <figcaption>
        {shownLine !== null
          ? <>Hit line {formatAmount(shownLine, currency)} = 2.5× {estimated ? 'an estimated' : 'the'} budget. Green bars clear it.</>
          : 'No budget for this film yet, so there is no hit line to draw.'}
      </figcaption>
    </figure>
  );
}

function Headline({ title, pred }: { title: Title; pred: Prediction }) {
  const isTv = title.mediaType === 'tv';
  const nativeCurrency: Currency = pred.range?.currency === 'INR' ? 'INR' : 'USD';
  const [currency, setCurrency] = useState<Currency>(nativeCurrency);
  const [ref, inView] = useInView<HTMLElement>();
  const score = modelScore(pred);
  const days = daysUntil(title.releaseDate);
  const released = days !== null && days <= 0;
  const updated = ago(pred.computedAt);
  const n = score === null ? 0 : Math.round(score);
  const shownN = useCountUp(n, inView, 1100);

  const fx = pred.range?.fxRate || 1;
  const toCur = (usd: number) => (currency === 'INR' && nativeCurrency === 'INR' ? usd * fx : usd);
  const usd = pred.p10RevenueUsd && pred.p50RevenueUsd && pred.p90RevenueUsd
    ? { low: pred.p10RevenueUsd, mid: pred.p50RevenueUsd, high: pred.p90RevenueUsd }
    : pred.range ? { low: pred.range.low / fx, mid: pred.range.mid / fx, high: pred.range.high / fx } : null;
  const budget = pred.budget?.usd ?? title.budget ?? null;
  const estimated = pred.budget ? pred.budget.estimated : false;
  const actual = title.status === 'released' && title.revenue && title.revenue > 0 ? title.revenue : null;

  const chips = [
    { text: `${{ high: 'High', medium: 'Medium', low: 'Low', 'very-low': 'Very low' }[pred.confidence] ?? 'Some'} confidence`, tone: `conf-${pred.confidence}` },
    { text: pred.locked ? 'Locked on release day' : days !== null && days > 0 ? (days === 1 ? 'Opens tomorrow' : `Opens in ${days} days`) : title.releaseDate ? `Out since ${dateLabel(title.releaseDate)}` : '', tone: '' },
    { text: updated ? `Updated ${updated}` : '', tone: 'is-quiet' },
  ].filter((c) => c.text);

  if (score === null) {
    return (
      <section ref={ref} className={`pdx-card pdx-hero${inView ? ' is-in' : ''}`} aria-labelledby="pdx-headline">
        <div className="pdx-hero-top"><span className="pdx-kicker">CinePulse Forecast</span></div>
        <h3 id="pdx-headline" className="pdx-headline">Not enough to go on yet.</h3>
        <p className="pdx-dek">{pred.reason || 'A call appears once trailer, tracking or press data arrives.'}</p>
      </section>
    );
  }

  const num = <b className={`pdx-n is-${n >= 50 ? 'hit' : 'flop'}`}>{shownN}</b>;
  const name = <em>{title.title}</em>;
  const sentence = isTv
    ? <>If {name} premiered 100 times, it would catch on in about {num} of them.</>
    : released
      ? pred.locked
        ? <>Before release, the forecast gave {name} a hit in about {num} of 100 runs.</>
        : <>Run today, the forecast gives {name} a hit in about {num} of 100 runs.</>
      : <>If {name} opened 100 times, it would be a hit in about {num} of them.</>;

  return (
    <section ref={ref} className={`pdx-card pdx-hero${inView ? ' is-in' : ''}`} aria-labelledby="pdx-headline">
      <div className="pdx-hero-top">
        <span className="pdx-kicker">CinePulse Forecast</span>
        <div className="pdx-chips">
          {chips.map((c) => <span key={c.text} className={`pdx-chip ${c.tone}`}>{c.text}</span>)}
          {!isTv && usd && nativeCurrency === 'INR' && (
            <div className="pdx-cur" role="group" aria-label="Currency">
              {(['INR', 'USD'] as const).map((c) => <button key={c} type="button" className={currency === c ? 'is-on' : ''} onClick={() => setCurrency(c)}>{c === 'INR' ? '₹' : '$'}</button>)}
            </div>
          )}
        </div>
      </div>
      <h3 id="pdx-headline" className="pdx-headline">{sentence}</h3>

      <div className={`pdx-figure${!isTv && !usd ? ' is-single' : ''}`}>
        <DotRuns count={n} isTv={isTv} run={inView} />
        {isTv ? (
          <div className="pdx-aside">
            {pred.buzz && <p className="pdx-aside-big">Hype is <b>{pred.buzz.level}</b></p>}
            <p>This is an outlook on audience reception, built from trailer views, early interest, the network and the source material. It isn&apos;t a renewal call or a ratings forecast.</p>
          </div>
        ) : usd ? (
          <Outcomes
            p10={toCur(usd.low)} p50={toCur(usd.mid)} p90={toCur(usd.high)}
            hitLine={budget ? toCur(budget * 2.5) : null}
            actual={actual !== null ? toCur(actual) : null}
            currency={currency} estimated={estimated} run={inView}
          />
        ) : null}
      </div>

      {!isTv && usd && (
        <dl className="pdx-stats">
          <div><dt>Floor</dt><dd>{formatAmount(toCur(usd.low), currency)}</dd></div>
          <div className="is-mid"><dt>Most likely</dt><dd>{formatAmount(toCur(usd.mid), currency)}</dd></div>
          <div><dt>Ceiling</dt><dd>{formatAmount(toCur(usd.high), currency)}</dd></div>
          {actual !== null
            ? <div><dt>Actual</dt><dd className={actual >= toCur(usd.low) ? 'is-hit' : 'is-flop'}>{formatAmount(toCur(actual), currency)}</dd></div>
            : budget ? <div><dt>Budget{estimated ? ' (est.)' : ''}</dt><dd>{formatAmount(toCur(budget), currency)}</dd></div> : null}
        </dl>
      )}
    </section>
  );
}

/** A card that fades up when it scrolls into view. */
function Reveal({ className = '', children, as: Tag = 'section', ...rest }: { className?: string; children: React.ReactNode; as?: 'section' | 'div' } & React.HTMLAttributes<HTMLElement>) {
  const [ref, inView] = useInView<HTMLElement>();
  return <Tag ref={ref as React.RefObject<HTMLDivElement>} className={`${className}${inView ? ' is-in' : ''}`} {...rest}>{children}</Tag>;
}

// ─── 2. What's driving it ──────────────────────────────────────────────────────

const SOURCES: Array<{ key: string; label: string }> = [
  { key: 'tmdb', label: 'TMDB' },
  { key: 'youtube', label: 'trailer views' },
  { key: 'trakt', label: 'Trakt' },
  { key: 'gnews', label: 'press' },
  { key: 'omdb', label: 'OMDb' },
];

function Drivers({ pred }: { pred: Prediction }) {
  const drivers: PredictionFactor[] = (pred.drivers?.length ? pred.drivers : pred.buzz?.drivers?.length ? pred.buzz.drivers : pred.factors) ?? [];
  const used = SOURCES.filter((s) => pred.sources?.includes(s.key)).map((s) => s.label);
  if (!drivers.length) return null;
  return (
    <section className="pdx-sec" aria-labelledby="pdx-drivers">
      <h4 id="pdx-drivers" className="pdx-h">What&apos;s driving it</h4>
      <ul className="pdx-drivers">
        {drivers.slice(0, 5).map((d, i) => (
          <li key={d.label} className={`is-${d.impact}`} style={{ '--i': i } as CSSProperties}>
            <span className="pdx-dir" aria-label={d.impact === 'positive' ? 'Helps' : d.impact === 'negative' ? 'Hurts' : 'Neutral'}>
              {d.impact === 'positive' ? <TrendingUp size={14} /> : d.impact === 'negative' ? <TrendingDown size={14} /> : <Minus size={14} />}
            </span>
            {d.label}
          </li>
        ))}
      </ul>
      {used.length > 0 && <p className="pdx-note">Based on {used.join(', ')}.</p>}
    </section>
  );
}

// ─── 3. Who thinks it'll hit ───────────────────────────────────────────────────

/** The Ask the Crew panel's hit-or-flop answer, used when no AI crew forecasts are stored for a title. */
export interface CrewLean { lean: number; yes: number; total: number }

interface Marker { key: string; label: React.ReactNode; value: number; note: string; mine?: boolean }

function WhoThinks({ title, pred, pulse, myPct, crew }: { title: Title; pred: Prediction | null; pulse: Pulse; myPct: number | null; crew: CrewLean | null }) {
  const isTv = title.mediaType === 'tv';
  const model = modelScore(pred);
  const humanCount = pulse.humanCount ?? pulse.count;
  const human = pulse.humanHitShare !== undefined && pulse.humanHitShare !== null ? Math.round(pulse.humanHitShare * 100) : null;
  const stored = pulse.aiHitShare !== undefined && pulse.aiHitShare !== null ? Math.round(pulse.aiHitShare * 100) : null;
  const ai = stored ?? crew?.lean ?? null;

  const markers: Marker[] = [];
  if (model !== null) markers.push({ key: 'model', label: 'Model', value: model, note: isTv ? 'hype score' : 'hit chance' });
  if (human !== null) markers.push({ key: 'people', label: 'People', value: human, note: `${humanCount} call${humanCount === 1 ? '' : 's'}` });
  if (ai !== null) markers.push({ key: 'crew', label: <>AI crew <AiBadge size="sm" /></>, value: ai, note: pulse.aiCount ? `${pulse.aiCount} simulated critics` : `${crew?.yes ?? 0} of ${crew?.total ?? 0} critics` });
  if (myPct !== null) markers.push({ key: 'you', label: 'You', value: myPct, note: 'your call', mine: true });
  // Alternate labels above and below the line so close values don't collide.
  const placed = [...markers].sort((a, b) => a.value - b.value).map((m, i) => ({ ...m, row: i % 2 }));

  const spread = [model, humanCount >= 5 ? human : null, ai].filter((v): v is number => v !== null);
  const split = spread.length >= 2 ? Math.max(...spread) - Math.min(...spread) : 0;

  return (
    <section className="pdx-sec" aria-labelledby="pdx-who">
      <h4 id="pdx-who" className="pdx-h">Who thinks it&apos;ll {isTv ? 'catch on' : 'hit'}</h4>
      <div className="pdx-strip" role="img" aria-label={markers.map((m) => `${m.key} ${m.value}%`).join(', ')}>
        <div className="pdx-strip-line">
          <span className="pdx-strip-half" />
          {placed.map((m, i) => (
            <span key={m.key} className={`pdx-mark row-${m.row}${m.mine ? ' is-mine' : ''}${m.value >= 85 ? ' edge-r' : m.value <= 15 ? ' edge-l' : ''} is-${m.value >= 50 ? 'hit' : 'flop'}`} style={{ left: `${m.value}%`, '--i': i } as CSSProperties}>
              <i />
              <span className="pdx-mark-label"><b>{m.label}</b> {m.value}%</span>
            </span>
          ))}
        </div>
        <div className="pdx-strip-scale" aria-hidden="true"><span>{isTv ? 'Misses' : 'Flop'}</span><span>Toss-up</span><span>{isTv ? 'Catches on' : 'Hit'}</span></div>
      </div>
      <p className="pdx-note">
        {humanCount === 0 ? 'No one has made a call yet. ' : ''}
        {split >= 25 ? `They disagree by ${split} points. ` : ''}
        Each mark is the share leaning {isTv ? 'positive' : 'hit'}{ai !== null && !pulse.aiCount ? '; the AI crew is the Ask the Crew panel' : ''}.
      </p>
    </section>
  );
}

// ─── 4. Your call ──────────────────────────────────────────────────────────────

function sureWord(c: number): string {
  if (c >= 90) return 'certain';
  if (c >= 75) return 'confident';
  if (c >= 60) return 'leaning';
  return 'a coin flip';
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

  const yourPct = choice === 'hit' ? confidence : 100 - confidence;
  const gap = model === null ? null : yourPct - model;
  const compare = gap === null ? null
    : Math.abs(gap) < 6 ? 'That matches the model.'
      : gap > 0 ? `That's ${gap} points more bullish than the model.` : `That's ${-gap} points more cautious than the model.`;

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
      <section className="pdx-sec pdx-call" aria-labelledby="pdx-call">
        <h4 id="pdx-call" className="pdx-h">Your call</h4>
        <p className="pdx-closed"><LockKeyhole size={14} /> Calls closed on release day{title.releaseDate ? ` (${dateLabel(title.releaseDate)})` : ''}. They're scored once the numbers are in.</p>
        {pulse.myForecast && <p className="pdx-receipt">You called <b className={`is-${pulse.myForecast.choice}`}>{pulse.myForecast.choice === 'hit' ? 'hit' : 'flop'}</b> at {pulse.myForecast.confidence}%.</p>}
      </section>
    );
  }

  return (
    <form className={`pdx-sec pdx-call is-${choice}`} onSubmit={submit} aria-busy={busy} aria-labelledby="pdx-call">
      <div className="pdx-call-head">
        <h4 id="pdx-call" className="pdx-h">Your call</h4>
        {pulse.myForecast && !stamped && <span className="pdx-saved"><Check size={12} /> Saved {new Date(pulse.myForecast.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
      </div>
      <div className={`pdx-choice is-${choice}`} role="radiogroup" aria-label="Hit or flop">
        <span className="pdx-choice-thumb" aria-hidden="true" />
        <button type="button" role="radio" aria-checked={choice === 'hit'} className={choice === 'hit' ? 'is-on' : ''} onClick={() => setChoice('hit')} disabled={busy}>{isTv ? 'Catches on' : 'Hit'}</button>
        <button type="button" role="radio" aria-checked={choice === 'flop'} className={choice === 'flop' ? 'is-on' : ''} onClick={() => setChoice('flop')} disabled={busy}>{isTv ? "Doesn't" : 'Flop'}</button>
      </div>
      <label className="pdx-sure">
        <span>How sure? <b>{confidence}%</b>, {sureWord(confidence)}</span>
        <input
          type="range" min={50} max={100} step={5} value={confidence} disabled={busy}
          onChange={(e) => setConfidence(Number(e.target.value))}
          style={{ '--fill': `${((confidence - 50) / 50) * 100}%` } as CSSProperties}
          aria-label="How sure you are"
        />
      </label>
      {compare && <p className="pdx-note">{compare}</p>}
      <textarea aria-label="Why you think so (optional)" disabled={busy} rows={2} maxLength={500} placeholder="Why? (optional, shown with your call)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className={`pdx-submit${stamped ? ' is-stamped' : ''}`} disabled={busy}>
        {busy ? 'Saving…' : stamped ? <><Check size={15} /> Saved</> : !user ? 'Sign in to make your call' : pulse.myForecast ? 'Update my call' : 'Lock in my call'}
        {!busy && !stamped && <ArrowRight size={15} />}
      </button>
      <p className="pdx-fine">You can change it until release day. Scored after release; surer calls win or lose more.</p>
      {error && <ErrorBox message={error} />}
    </form>
  );
}

// ─── 5. Under the hood ─────────────────────────────────────────────────────────

function UnderTheHood({ title, pred, pulse }: { title: Title; pred: Prediction | null; pulse: Pulse }) {
  const steps = pred?.explanation?.waterfall ?? [];
  const maxAbs = Math.max(1, ...steps.slice(1).map((s) => Math.abs(s.deltaUsd)));
  const maxHistory = Math.max(1, ...pulse.history.map((h) => h.count));
  return (
    <section className="pdx-sec pdx-hood" aria-label="Under the hood">
      {steps.length > 1 && (
        <details>
          <summary>How the estimate was built <ChevronDown size={14} /></summary>
          <p className="pdx-note">Starting from comparable films, each signal moves the most-likely gross up or down.</p>
          <div className="pdx-steps">
            {steps.map((s, i) => (
              <div key={i} className={`is-${s.impact}`}>
                <span>{s.name}</span>
                <span className="pdx-step-bar" aria-hidden="true">{i > 0 && <i style={{ width: `${(Math.abs(s.deltaUsd) / maxAbs) * 100}%` }} />}</span>
                <span className="pdx-step-val">{i === 0 ? money(s.deltaUsd) : `${s.deltaUsd >= 0 ? '+' : '−'}${money(Math.abs(s.deltaUsd))}`}</span>
              </div>
            ))}
            <div className="is-total"><span>Most likely</span><span /><span className="pdx-step-val">{money(pred!.explanation!.finalP50Usd)}</span></div>
          </div>
        </details>
      )}
      {pulse.history.length >= 2 && (
        <details>
          <summary>How the conversation grew <ChevronDown size={14} /></summary>
          <div className="pdx-history" role="img" aria-label="New forecasters per day">
            {pulse.history.slice(-14).map((h) => (
              <span key={h.date} title={`${h.date}: ${h.count} new, ${h.hit} hit`}><i style={{ height: `${Math.max(6, (h.count / maxHistory) * 100)}%` }} /><small>{h.date.slice(8)}</small></span>
            ))}
          </div>
        </details>
      )}
      {title.mediaType !== 'tv' && <BreakEvenLab title={title} />}
      <details>
        <summary>How scoring works <ChevronDown size={14} /></summary>
        <p className="pdx-note">{pulse.target}</p>
        <p className="pdx-note">The people mark is hit calls divided by all current calls from real accounts{pulse.interval ? ` (95% range ${Math.round(pulse.interval[0] * 100)}–${Math.round(pulse.interval[1] * 100)}%)` : ''}. AI crew calls are simulated, labelled, and kept out of the people count. Every call, including the model&apos;s, gets a Brier score after release. The model&apos;s track record is on the Accuracy page.</p>
        {pred?.disclaimer && <p className="pdx-fine">{pred.disclaimer}</p>}
      </details>
    </section>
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
      <summary>Break-even lab <ChevronDown size={14} /></summary>
      <p className="pdx-note">Try your own numbers in USD millions. Reported production budget: {money(title.budget)}.</p>
      <div className="pdx-lab">
        <label>Production ($m)<input type="number" min="0.01" step="any" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="100" /></label>
        <label>Marketing ($m)<input type="number" min="0" step="any" value={marketing} onChange={(e) => setMarketing(e.target.value)} placeholder="50" /></label>
        <label>Studio share (%)<input type="number" min="1" max="100" step="any" value={share} onChange={(e) => setShare(e.target.value)} /></label>
      </div>
      <p className="pdx-lab-out">Gross needed to break even: <b>{target === null ? '—' : money(target * 1e6)}</b></p>
      <p className="pdx-fine">(Production + marketing) ÷ studio share. A simplification that ignores financing, taxes and non-theatrical revenue. Not saved.</p>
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

  // Ask the Crew answers hit-or-flop for every title; its lean fills the AI crew mark when no
  // crew forecasts are stored. Same cached request as the panel on the Overview tab.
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

  const whoThinks = pulse ? <WhoThinks title={title} pred={pred} pulse={pulse} myPct={myPct} crew={crew} /> : null;

  return (
    <div className="pdx" aria-live="polite">
      {pred ? <Headline title={title} pred={pred} /> : predError ? (
        <section className="pdx-card pdx-hero is-in"><div className="pdx-hero-top"><span className="pdx-kicker">CinePulse Forecast</span></div><h3 className="pdx-headline">The forecast didn&apos;t load.</h3><p className="pdx-dek">{predError}</p></section>
      ) : (
        <section className="pdx-card pdx-hero is-in" aria-busy="true"><div className="pdx-hero-top"><span className="pdx-kicker">CinePulse Forecast</span></div><span className="pdx-skel w80" /><span className="pdx-skel w50" /><div className="pdx-skel block" /></section>
      )}

      <div className="pdx-cols">
        <div className="pdx-col">
          {pred && <Reveal as="div" className="pdx-card"><Drivers pred={pred} /></Reveal>}
          {pulse?.forecastOpen && whoThinks && <Reveal as="div" className="pdx-card">{whoThinks}</Reveal>}
        </div>
        <div className="pdx-col">
          <Reveal as="div" className="pdx-card pdx-card-call">
            {pulse ? <YourCall key={title.id} title={title} pulse={pulse} model={model} onSaved={() => setRevision((r) => r + 1)} />
              : pulseError ? <ErrorBox message={pulseError} retry={() => setRevision((r) => r + 1)} /> : <div className="pdx-skel block" />}
          </Reveal>
          {/* With calls closed the call box is short, so the comparison moves up beside the drivers. */}
          {pulse && !pulse.forecastOpen && whoThinks && <Reveal as="div" className="pdx-card">{whoThinks}</Reveal>}
        </div>
      </div>

      {pulse && <Reveal as="div" className="pdx-card pdx-card-hood"><UnderTheHood title={title} pred={pred} pulse={pulse} /></Reveal>}
    </div>
  );
}
