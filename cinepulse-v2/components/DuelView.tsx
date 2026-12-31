'use client';
/**
 * Daily Box-Office Duel (lib/duel.ts). Five rounds: tap the film you think earned more worldwide;
 * both grosses count up, the winner lights up, then the next round slides in. The finish screen
 * has the score ring, a shareable emoji grid, the streak and how people you follow did.
 * Guests can play too (progress kept on the device); signing in keeps the streak.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Copy, Flame, LogIn, Share2, Snowflake, Swords, Trophy, Users, X } from 'lucide-react';
import { api, money, scrollBehavior, tmdbImg } from './client';
import { useApp } from './Context';
import { ErrorBox } from './UI';
import { Ring, useReveal } from './PredictKit';
import { useReducedMotion } from './hooks/useReducedMotion';
import { celebrate } from './motion/confetti';
import './duel.css';

type Pick = 'a' | 'b';
interface Film { id: string; title: string; poster: string | null; year: string | null }
interface Result { pick: Pick; correct: boolean; winner: Pick; grossA: number; grossB: number }
interface Duel {
  day: string; number: number; rounds: Array<{ a: Film; b: Film }>;
  results: Array<Result | null>; score: number; done: boolean;
  streak: { current: number; best: number; freezeUsed: boolean } | null;
  friends: Array<{ username: string | null; name: string; avatarUrl: string | null; score: number; done: boolean }>;
  nextAt: string;
}

const guestKey = (day: string) => `cinepulse:duel:${day}`;

/** A gross that counts up from zero when revealed. */
function Gross({ value, run }: { value: number; run: boolean }) {
  const still = useReducedMotion();
  const [shown, setShown] = useState(run && !still ? 0 : value);
  useEffect(() => {
    if (!run || still) { setShown(value); return; }
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / 900);
      setShown(value * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, run, still]);
  return <span className="dl-gross">{money(Math.round(shown))}</span>;
}

function FilmCard({ film, side, result, busy, onPick }: { film: Film; side: Pick; result: Result | null; busy: boolean; onPick: () => void }) {
  const revealed = Boolean(result);
  const won = result?.winner === side;
  const picked = result?.pick === side;
  const cls = ['dl-card', `is-${side}`, revealed ? 'is-revealed' : '', won ? 'is-winner' : '', picked && !result?.correct ? 'is-wrong' : '', picked ? 'is-picked' : ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} onClick={onPick} disabled={revealed || busy} aria-label={revealed ? `${film.title}: ${money(side === 'a' ? result!.grossA : result!.grossB)}` : `Pick ${film.title}`}>
      <span className="dl-poster">
        {film.poster ? <img src={tmdbImg(film.poster, 342)} alt="" decoding="async" /> : <span className="dl-poster-ph">{film.title}</span>}
        {won && <span className="dl-badge is-win"><Trophy size={16} aria-hidden="true" /></span>}
        {picked && !result?.correct && <span className="dl-badge is-miss"><X size={16} aria-hidden="true" /></span>}
      </span>
      <span className="dl-meta">
        <b>{film.title}</b>
        <small>{film.year ?? ''}</small>
        {revealed ? <Gross value={side === 'a' ? result!.grossA : result!.grossB} run /> : <span className="dl-gross is-hidden">$ ? ? ?</span>}
      </span>
    </button>
  );
}

function Countdown({ to }: { to: string }) {
  const [left, setLeft] = useState(() => Math.max(0, Date.parse(to) - Date.now()));
  useEffect(() => { const t = window.setInterval(() => setLeft(Math.max(0, Date.parse(to) - Date.now())), 1000); return () => window.clearInterval(t); }, [to]);
  const h = Math.floor(left / 3_600_000), m = Math.floor((left % 3_600_000) / 60_000), s = Math.floor((left % 60_000) / 1000);
  return <span className="dl-countdown">{String(h).padStart(2, '0')}:{String(m).padStart(2, '0')}:{String(s).padStart(2, '0')}</span>;
}

export function DuelView() {
  const { user, showAuth, toast } = useApp();
  const still = useReducedMotion();
  const [duel, setDuel] = useState<Duel | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [round, setRound] = useState(0);
  const advanceTimer = useRef<number | undefined>(undefined);
  const scoreRef = useRef<HTMLDivElement | null>(null);
  const afterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<Duel>('/duel', 'GET', undefined, controller.signal)
      .then((d) => {
        // Guests: restore today's progress from this device.
        if (!user) {
          try {
            const saved = JSON.parse(localStorage.getItem(guestKey(d.day)) || 'null') as Array<Result | null> | null;
            if (Array.isArray(saved) && saved.length === d.rounds.length) {
              d.results = saved;
              d.score = saved.filter((r) => r?.correct).length;
              d.done = saved.every(Boolean);
            }
          } catch { /* storage unavailable: start fresh */ }
        }
        setDuel(d);
        const firstOpen = d.results.findIndex((r) => !r);
        setRound(firstOpen === -1 ? d.rounds.length : firstOpen);
      })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'Today’s duel could not load.'); });
    return () => { controller.abort(); window.clearTimeout(advanceTimer.current); };
  }, [attempt, user?.id]);

  const pick = useCallback(async (side: Pick) => {
    if (!duel || busy || duel.results[round]) return;
    setBusy(true);
    try {
      const res = await api<Result & { score: number; done: boolean }>('/duel/guess', 'POST', { round, pick: side });
      setDuel((d) => {
        if (!d) return d;
        const results = d.results.map((r, i) => (i === round ? { pick: res.pick, correct: res.correct, winner: res.winner, grossA: res.grossA, grossB: res.grossB } : r));
        const score = results.filter((r) => r?.correct).length;
        const done = results.every(Boolean);
        if (!user) { try { localStorage.setItem(guestKey(d.day), JSON.stringify(results)); } catch { /* ignore */ } }
        return { ...d, results, score, done };
      });
      // On phones the verdict can sit under the tab bar: bring it into view.
      window.requestAnimationFrame(() => {
        const el = afterRef.current;
        if (el && el.getBoundingClientRect().bottom > window.innerHeight - 110) el.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      });
      if (!still) advanceTimer.current = window.setTimeout(() => setRound((r) => r + 1), 2600);
    } catch (e) {
      toast((e as Error).message || 'That pick didn’t go through. Try again.');
    } finally {
      setBusy(false);
    }
  }, [duel, busy, round, user, still, toast]);

  const finished = duel ? round >= duel.rounds.length : false;
  // The score ring sweeps in when the finish screen appears.
  const revealRef = useReveal<HTMLElement>(finished);

  // Finish: refresh streak/friends (they changed), and a confetti burst for a perfect day.
  useEffect(() => {
    if (!finished || !duel) return;
    if (duel.score === duel.rounds.length && !still) celebrate(scoreRef.current);
    if (user) api<Duel>('/duel').then((d) => setDuel((cur) => (cur ? { ...cur, streak: d.streak, friends: d.friends } : d))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  const grid = duel ? duel.results.map((r) => (r ? (r.correct ? '🟩' : '🟥') : '⬜')).join('') : '';
  const shareText = duel ? `CinePulse Duel #${duel.number} 🎬 ${duel.score}/${duel.rounds.length}\n${grid}${duel.streak?.current ? `\n🔥 ${duel.streak.current}-day streak` : ''}` : '';
  const share = async () => {
    const url = `${window.location.origin}/?view=duel`;
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    try {
      if (nav.share) { await nav.share({ text: shareText, url }); return; }
      await navigator.clipboard.writeText(`${shareText}\n${url}`);
      toast('Result copied. Paste it anywhere.');
    } catch (e) { if ((e as Error).name !== 'AbortError') toast('Couldn’t share right now.'); }
  };

  if (error && !duel) return <div className="section"><ErrorBox message={error} retry={() => setAttempt((a) => a + 1)} /></div>;
  if (!duel) return <div className="section dl-page"><div className="dl-skel" aria-hidden="true"><div className="ex-skel" /><div className="ex-skel" /></div></div>;

  const current = !finished ? duel.rounds[round] : null;
  const result = !finished ? duel.results[round] : null;

  return (
    <div className="section dl-page">
      <header className="dl-head">
        <span className="dl-kicker"><Swords size={14} aria-hidden="true" /> Daily Duel #{duel.number}</span>
        <h1>Which film <em>earned more?</em></h1>
        <p>Five pairs a day, the same for everyone. Worldwide box office, as reported to TMDB.</p>
        <ol className="dl-pips" aria-label={`Round ${Math.min(round + 1, duel.rounds.length)} of ${duel.rounds.length}`}>
          {duel.rounds.map((_, i) => {
            const r = duel.results[i];
            return <li key={i} className={`${r ? (r.correct ? 'is-hit' : 'is-miss') : ''} ${i === round && !finished ? 'is-now' : ''}`} style={{ '--i': i } as CSSProperties} />;
          })}
        </ol>
      </header>

      {current ? (
        <section className="dl-round" key={round} aria-live="polite">
          <div className="dl-pair">
            <FilmCard film={current.a} side="a" result={result} busy={busy} onPick={() => void pick('a')} />
            <span className={`dl-vs ${result ? 'is-done' : ''}`} aria-hidden="true">VS</span>
            <FilmCard film={current.b} side="b" result={result} busy={busy} onPick={() => void pick('b')} />
          </div>
          <div className="dl-after" ref={afterRef}>
            {result ? (
              <>
                <p className={`dl-verdict ${result.correct ? 'is-hit' : 'is-miss'}`}>
                  {result.correct ? <><Check size={16} aria-hidden="true" /> Right!</> : <><X size={16} aria-hidden="true" /> Not this time.</>}
                  {' '}{(result.winner === 'a' ? current.a : current.b).title} earned {money(Math.abs(result.grossA - result.grossB))} more.
                </p>
                <button type="button" className="button primary" onClick={() => { window.clearTimeout(advanceTimer.current); setRound((r) => r + 1); }}>
                  {round + 1 < duel.rounds.length ? 'Next pair' : 'See my result'}
                </button>
              </>
            ) : <p className="dl-hint">Tap a poster.</p>}
          </div>
        </section>
      ) : (
        <section className="dl-done" key="done" ref={revealRef}>
          <div className="dl-score" ref={scoreRef}>
            <Ring fill={duel.score / duel.rounds.length} size={150} stroke={11} tone={duel.score >= 4 ? 'mint' : duel.score >= 2 ? 'amber' : 'coral'} label={`${duel.score} out of ${duel.rounds.length}`}>
              <b>{duel.score}<small>/{duel.rounds.length}</small></b>
            </Ring>
            <div className="dl-score-text">
              <h2>{duel.score === duel.rounds.length ? 'A perfect read.' : duel.score >= 3 ? 'Sharp instincts.' : 'The box office is a tricky beast.'}</h2>
              <p className="dl-grid" role="img" aria-label="Your rounds">{grid}</p>
              <div className="dl-actions">
                <button type="button" className="button primary" onClick={() => void share()}><Share2 size={15} /> Share result</button>
                <button type="button" className="button secondary" onClick={() => void navigator.clipboard?.writeText(shareText).then(() => toast('Copied.')).catch(() => {})}><Copy size={15} /> Copy</button>
              </div>
            </div>
          </div>

          <div className="dl-tiles">
            {user ? (
              <div className="dl-tile is-streak">
                <Flame size={22} aria-hidden="true" />
                <b>{duel.streak?.current ?? 0}<small>-day streak</small></b>
                <span>Best {duel.streak?.best ?? 0}{duel.streak?.freezeUsed ? <> · <Snowflake size={12} aria-hidden="true" /> freeze used</> : ''}</span>
              </div>
            ) : (
              <button type="button" className="dl-tile is-guest" onClick={showAuth}>
                <LogIn size={20} aria-hidden="true" />
                <b>Keep your streak</b>
                <span>Sign in and your days add up (one missed day a week is forgiven).</span>
              </button>
            )}
            <div className="dl-tile">
              <span className="dl-tile-k">Next duel in</span>
              <Countdown to={duel.nextAt} />
            </div>
          </div>

          {user && (
            <div className="dl-friends">
              <h3><Users size={15} aria-hidden="true" /> People you follow today</h3>
              {duel.friends.length ? (
                <ol>
                  {duel.friends.map((f, i) => (
                    <li key={`${f.username}-${i}`} style={{ '--i': i } as CSSProperties}>
                      <span className="dl-f-rank">{i + 1}</span>
                      {f.avatarUrl ? <img src={f.avatarUrl} alt="" width={28} height={28} /> : <span className="dl-f-av">{(f.name || '?').slice(0, 1)}</span>}
                      <span className="dl-f-name">{f.name}{f.username ? <small>@{f.username}</small> : null}</span>
                      <b>{f.score}/{duel.rounds.length}</b>{!f.done && <small className="dl-f-live">playing</small>}
                    </li>
                  ))}
                </ol>
              ) : <p className="dl-empty">No one you follow has played today. Share your result and challenge them.</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
