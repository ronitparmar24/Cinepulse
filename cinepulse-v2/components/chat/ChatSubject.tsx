'use client';
/**
 * The film an answer is about, shown above the text: poster, title, year, runtime, director,
 * genres and the TMDB score, so the reader can see at a glance it's the right one. "Not this one?"
 * opens other titles with a similar name (as posters); tapping one asks about it instead.
 */
import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Star } from 'lucide-react';
import { tmdbImg } from '../client';

export interface ChatSubjectData {
  id: string;
  title: string;
  poster: string | null;
  releaseDate?: string | null;
  runtime?: number | null;
  director?: string | null;
  genres?: string[];
  voteAverage?: number | null;
  mediaType?: string;
  otherMatches?: Array<{ id: string; title: string; year: string | null; poster: string | null; mediaType?: string }>;
}

const runtimeText = (m?: number | null) => (m && m > 0 ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)}h ` : ''}${m % 60 ? `${m % 60}m` : ''}`.trim() : null);

export function ChatSubject({ subject, onOpen, onAskAbout, busy }: {
  subject: ChatSubjectData;
  onOpen?: (id: string) => void;
  onAskAbout?: (text: string) => void;
  busy?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const year = subject.releaseDate ? subject.releaseDate.slice(0, 4) : null;
  const facts = [year, subject.mediaType === 'tv' ? 'Series' : null, runtimeText(subject.runtime), subject.director ? `Dir. ${subject.director}` : null].filter(Boolean);
  const others = (subject.otherMatches || []).filter((o) => o.poster).slice(0, 4);

  return (
    <div className="chs">
      <div className="chs-main">
        <button type="button" className={`chs-poster ${loaded ? 'is-loaded' : ''}`} onClick={() => onOpen?.(subject.id)} aria-label={`Open ${subject.title}`} disabled={!onOpen}>
          {subject.poster ? <img src={tmdbImg(subject.poster, 185)} alt="" onLoad={() => setLoaded(true)} decoding="async" /> : <span className="chs-poster-ph">{subject.title.slice(0, 1)}</span>}
        </button>
        <div className="chs-info">
          <span className="chs-kicker">About this title</span>
          <b className="chs-title">{subject.title}</b>
          {facts.length > 0 && <span className="chs-facts">{facts.join(' · ')}</span>}
          <span className="chs-chips">
            {typeof subject.voteAverage === 'number' && subject.voteAverage > 0 && <span className="chs-chip is-score"><Star size={11} aria-hidden="true" /> {subject.voteAverage} TMDB</span>}
            {(subject.genres || []).slice(0, 3).map((g) => <span key={g} className="chs-chip">{g}</span>)}
          </span>
          <span className="chs-actions">
            {onOpen && <button type="button" className="chs-open" onClick={() => onOpen(subject.id)}>Open title <ArrowUpRight size={13} aria-hidden="true" /></button>}
            {others.length > 0 && onAskAbout && (
              <button type="button" className={`chs-other ${showOthers ? 'is-open' : ''}`} onClick={() => setShowOthers((v) => !v)} aria-expanded={showOthers}>
                Not this one? <ChevronDown size={13} aria-hidden="true" />
              </button>
            )}
          </span>
        </div>
      </div>
      {showOthers && others.length > 0 && (
        <div className="chs-others" role="list" aria-label="Other titles with a similar name">
          {others.map((o, i) => (
            <button key={o.id} type="button" role="listitem" className="chs-alt" style={{ '--i': i } as React.CSSProperties} disabled={busy}
              onClick={() => onAskAbout?.(`Tell me about ${o.title}${o.year ? ` (${o.year})` : ''}${o.mediaType === 'tv' ? ' (series)' : ''}`)}>
              {o.poster && <img src={tmdbImg(o.poster, 92)} alt="" loading="lazy" decoding="async" />}
              <span><b>{o.title}</b><small>{[o.year, o.mediaType === 'tv' ? 'Series' : 'Film'].filter(Boolean).join(' · ')}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
