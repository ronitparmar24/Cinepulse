'use client';
/**
 * Taste Blend dialog (lib/blend.ts), opened from someone's profile: your avatars slide together,
 * the blend score sweeps in, genre bars grow out from a shared centre line (you left, them right),
 * then where you agree, where you clash, and what to watch together.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { Blend as BlendIcon, Heart, Swords, Popcorn, Lock, Share2 } from 'lucide-react';
import type { Blend } from '@/lib/blend';
import { api, tmdbImg } from './client';
import { useApp } from './Context';
import { ErrorBox, Modal } from './UI';
import { Ring, useReveal } from './PredictKit';
import './blend.css';

function Avatar({ person, side }: { person: Blend['me']; side: 'me' | 'them' }) {
  return (
    <span className={`bl-av is-${side}`}>
      {person.avatarUrl ? <img src={person.avatarUrl} alt="" /> : <span>{(person.name || '?').slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

const stars = (n: number) => `${n % 1 ? n.toFixed(1) : n}★`;

function Mini({ t, onOpen, i, children }: { t: { id: string; title: string; poster: string | null; year: string | null }; onOpen: () => void; i: number; children?: React.ReactNode }) {
  return (
    <button type="button" className="bl-mini" style={{ '--i': i } as CSSProperties} onClick={onOpen}>
      {t.poster ? <img src={tmdbImg(t.poster, 185)} alt="" loading="lazy" decoding="async" /> : <span className="bl-mini-ph">{t.title}</span>}
      <b>{t.title}</b>
      {children}
    </button>
  );
}

export function BlendDialog({ username, onClose }: { username: string; onClose: () => void }) {
  const { openTitle, toast } = useApp();
  const [blend, setBlend] = useState<Blend | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const revealRef = useReveal<HTMLDivElement>(blend);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<Blend>(`/blend/${encodeURIComponent(username)}`, 'GET', undefined, controller.signal)
      .then(setBlend)
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'The blend could not load.'); });
    return () => controller.abort();
  }, [username, attempt]);

  const open = (id: string) => { onClose(); openTitle(id); };
  const first = (n: string) => n.split(' ')[0];
  const basisText = !blend ? '' : blend.basis === 'ratings' ? `Based on ${blend.coRated} films you both rated` : blend.basis === 'genres' ? 'Based on your genre mixes (rate 5 of the same films for a sharper read)' : 'Not enough to compare yet';
  const share = async () => {
    if (!blend) return;
    const text = `Our CinePulse Taste Blend: ${blend.score ?? '–'}% 🎬 ${first(blend.me.name)} × ${first(blend.them.name)}${blend.genres[0] ? ` · we both love ${blend.genres[0].name.toLowerCase()}` : ''}`;
    try {
      const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
      if (nav.share) await nav.share({ text, url: window.location.href });
      else { await navigator.clipboard.writeText(`${text}\n${window.location.href}`); toast('Blend copied.'); }
    } catch (e) { if ((e as Error).name !== 'AbortError') toast('Couldn’t share right now.'); }
  };

  return (
    <Modal onClose={onClose} label="Taste Blend" wide>
      <div className="bl" ref={revealRef}>
        {error && !blend ? (
          <ErrorBox message={error} retry={() => setAttempt((a) => a + 1)} />
        ) : !blend ? (
          <div className="bl-skel" aria-hidden="true"><div className="ex-skel bl-skel-hero" /><div className="ex-skel bl-skel-row" /><div className="ex-skel bl-skel-row" /></div>
        ) : (
          <>
            <header className="bl-hero">
              <span className="bl-kicker"><BlendIcon size={13} aria-hidden="true" /> Taste Blend</span>
              <div className="bl-duo">
                <Avatar person={blend.me} side="me" />
                <Ring fill={(blend.score ?? 0) / 100} size={128} stroke={10} tone={(blend.score ?? 0) >= 70 ? 'mint' : (blend.score ?? 0) >= 45 ? 'amber' : 'coral'} label={`Blend score ${blend.score ?? 'unknown'}`}>
                  <b className="bl-score">{blend.score ?? '–'}<small>%</small></b>
                </Ring>
                <Avatar person={blend.them} side="them" />
              </div>
              <h2>{first(blend.me.name)} <span>×</span> {first(blend.them.name)}</h2>
              <p>{basisText}</p>
              <button type="button" className="button secondary small bl-share" onClick={() => void share()}><Share2 size={14} /> Share blend</button>
            </header>

            {(blend.private.ratings || blend.private.watchlist) && (
              <p className="bl-private"><Lock size={13} aria-hidden="true" /> {first(blend.them.name)} keeps their {blend.private.ratings && blend.private.watchlist ? 'ratings and watchlist' : blend.private.ratings ? 'ratings' : 'watchlist'} private, so the blend uses what you can see.</p>
            )}

            {blend.genres.length > 0 && (
              <section className="bl-sec">
                <h3>Your genre mix</h3>
                <div className="bl-legend"><span className="is-me">{first(blend.me.name)}</span><span className="is-them">{first(blend.them.name)}</span></div>
                <ul className="bl-genres">
                  {blend.genres.map((g, i) => {
                    const max = Math.max(...blend.genres.map((x) => Math.max(x.mine, x.theirs)), 1);
                    return (
                      <li key={g.name} style={{ '--i': i } as CSSProperties}>
                        <span className="bl-bar is-me"><i style={{ '--w': g.mine / max } as CSSProperties} /></span>
                        <b>{g.name}</b>
                        <span className="bl-bar is-them"><i style={{ '--w': g.theirs / max } as CSSProperties} /></span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {(blend.agree.length > 0 || blend.clash.length > 0) && (
              <div className="bl-two">
                {blend.agree.length > 0 && (
                  <section className="bl-sec">
                    <h3><Heart size={15} aria-hidden="true" /> You both loved</h3>
                    <div className="bl-row">{blend.agree.map((t, i) => <Mini key={t.id} t={t} i={i} onOpen={() => open(t.id)}><small>{stars(t.mine)} · {stars(t.theirs)}</small></Mini>)}</div>
                  </section>
                )}
                {blend.clash.length > 0 && (
                  <section className="bl-sec">
                    <h3><Swords size={15} aria-hidden="true" /> Where you clash</h3>
                    <div className="bl-row">{blend.clash.map((t, i) => <Mini key={t.id} t={t} i={i} onOpen={() => open(t.id)}><small className="bl-clash">You {stars(t.mine)} · {first(blend.them.name)} {stars(t.theirs)}</small></Mini>)}</div>
                  </section>
                )}
              </div>
            )}

            <section className="bl-sec">
              <h3><Popcorn size={15} aria-hidden="true" /> Watch together</h3>
              {blend.together.length ? (
                <div className="bl-grid">{blend.together.map((t, i) => <Mini key={t.id} t={t} i={i} onOpen={() => open(t.id)}><small>{t.reason}</small></Mini>)}</div>
              ) : <p className="bl-empty">Add a few films to your watchlists and rate what you’ve seen; picks you’d both enjoy show up here.</p>}
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
