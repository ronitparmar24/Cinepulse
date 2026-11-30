import { useEffect, useState } from 'react';
import { Dna, Award, Sparkles, Film, Clock, Compass, Shield, Flame, CheckCircle2, Lock } from 'lucide-react';
import type { TasteDna } from '@/lib/tasteDna';
import { api } from './client';
import { useReducedMotion } from './hooks/useReducedMotion';
import { FeedbackControls } from './FeedbackControls';
import { YourTastePanel } from './YourTastePanel';

const ONBOARDING_TITLES = [
  { id: 'movie-693134', title: 'Dune: Part Two', genres: ['Sci-Fi', 'Adventure'], director: 'Denis Villeneuve', releaseDate: '2024-03-01', poster: 'https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg' },
  { id: 'movie-496243', title: 'Parasite', genres: ['Thriller', 'Drama'], director: 'Bong Joon-ho', releaseDate: '2019-05-30', poster: 'https://image.tmdb.org/t/p/w500/7IiTTgloJzvGI1TAYymCfbfl3vT.jpg' },
  { id: 'movie-129', title: 'Spirited Away', genres: ['Animation', 'Fantasy'], director: 'Hayao Miyazaki', releaseDate: '2001-07-20', poster: 'https://image.tmdb.org/t/p/w500/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg' },
  { id: 'movie-155', title: 'The Dark Knight', genres: ['Action', 'Crime'], director: 'Christopher Nolan', releaseDate: '2008-07-18', poster: 'https://image.tmdb.org/t/p/w500/qJ2tW6WMUDux911r6m7haRef0WH.jpg' },
  { id: 'movie-545611', title: 'Everything Everywhere All at Once', genres: ['Sci-Fi', 'Comedy', 'Adventure'], director: 'Daniel Kwan', releaseDate: '2022-03-24', poster: 'https://image.tmdb.org/t/p/w500/w3LxiVYP7gOGQawYcKqrqDsCeAH.jpg' },
  { id: 'movie-120467', title: 'The Grand Budapest Hotel', genres: ['Comedy', 'Drama'], director: 'Wes Anderson', releaseDate: '2014-02-26', poster: 'https://image.tmdb.org/t/p/w500/eWdyYQreja6JGCzqHWX9NZkt5BW.jpg' },
  { id: 'movie-244786', title: 'Whiplash', genres: ['Drama', 'Music'], director: 'Damien Chazelle', releaseDate: '2014-10-10', poster: 'https://image.tmdb.org/t/p/w500/7fn624j5lj3xTme2SgiLCeuedmO.jpg' },
  { id: 'movie-419430', title: 'Get Out', genres: ['Horror', 'Mystery'], director: 'Jordan Peele', releaseDate: '2017-02-24', poster: 'https://image.tmdb.org/t/p/w500/tFXcEccSQMf3lfhfXKSU9iRBpa3.jpg' },
];

export function TasteDnaView({
  username,
  compact = false,
  userRatingCount = 0
}: {
  username: string;
  compact?: boolean;
  userRatingCount?: number;
}) {
  const [dna, setDna] = useState<TasteDna | null>(null);
  const [ratedCount, setRatedCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const prefersReduced = useReducedMotion();
  const [animated, setAnimated] = useState(false);

  useEffect(() => {
    if (prefersReduced) {
      setAnimated(true);
      return;
    }
    const t = setTimeout(() => setAnimated(true), 80);
    return () => clearTimeout(t);
  }, [dna, prefersReduced]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api<{ tasteDna: TasteDna | null; ratedCount?: number }>(`/user/${encodeURIComponent(username)}/taste-dna`, 'GET', undefined, controller.signal)
      .then(res => {
        // A real user under the sample-size gate gets tasteDna: null plus their count.
        setDna(res.tasteDna ?? null);
        setRatedCount(typeof res.ratedCount === 'number' ? res.ratedCount : null);
        setLoading(false);
      })
      .catch(err => {
        // May fail if user has < 5 ratings or user doesn't exist
        setDna(null);
        setLoading(false);
      });
    return () => controller.abort();
  }, [username]);

  if (loading) {
    return (
      <div className="taste-dna-skeleton glass pad-card">
        <div className="skeleton-line" style={{ width: '50%', height: 24, marginBottom: 16 }} />
        <div className="skeleton-line" style={{ width: '80%', height: 16, marginBottom: 8 }} />
        <div className="skeleton-line" style={{ width: '60%', height: 16 }} />
      </div>
    );
  }

  // Sample-Size Gate Locked State (< 5 ratings)
  if (!dna) {
    const rated = ratedCount ?? userRatingCount;
    const needed = Math.max(1, 5 - rated);
    const progressPct = Math.min(100, Math.round((rated / 5) * 100));

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <div className="taste-dna-locked-card glass pad-card">
          <div className="locked-icon-wrap">
            <Dna size={28} className="amber" />
          </div>
          <div className="locked-content">
            <span className="eyebrow amber">SAMPLE-SIZE GATE ACTIVE</span>
            <h3>Rate {needed} more {needed === 1 ? 'film' : 'films'} to unlock your Taste DNA</h3>
            <p className="muted-text">
              To prevent premature or misleading profiles, CinePulse activates your cinematic archetype, tendencies, and Bayesian creator affinities once you have rated 5 movies.
            </p>
            <div className="dna-unlock-progress-bar">
              <div className="dna-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <span className="mono text-xs text-muted">
              {rated} of 5 ratings completed
            </span>
          </div>
        </div>

        {/* Taste Onboarding Calibration Widget */}
        <div className="onboarding-calibration-card glass pad-card" style={{ padding: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <Sparkles size={18} className="mint" />
            <h4 style={{ margin: 0, fontSize: '15px' }}>Taste Calibration (Instant Onboarding)</h4>
          </div>
          <p className="muted-text" style={{ fontSize: '12px', marginBottom: '16px' }}>
            Tap <strong>Interested</strong> or <strong>Not for me</strong> on these 8 diverse anchor titles to shape your recommendation engine immediately, before writing your first review.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
            {ONBOARDING_TITLES.map((movie) => (
              <div key={movie.id} className="glass pad-card" style={{ padding: '12px', borderRadius: '10px' }}>
                <strong style={{ fontSize: '13px', display: 'block', marginBottom: '3px' }}>{movie.title}</strong>
                <span className="mono text-xs text-muted" style={{ display: 'block', marginBottom: '8px' }}>
                  {movie.genres.join(' · ')} {movie.director ? `(${movie.director})` : ''}
                </span>
                <FeedbackControls title={movie} surface="onboarding" compact showSocialProof={false} />
              </div>
            ))}
          </div>
        </div>

        <YourTastePanel />
      </div>
    );
  }

  // Compact View (for profile preview)
  if (compact) {
    return (
      <div className="taste-dna-compact-card glass">
        <div className="compact-header">
          <div className="archetype-badge-pill">
            <Dna size={14} className="mint" />
            <span className="archetype-name">{dna.archetype.name}</span>
          </div>
          <span className="mono text-xs text-muted">{dna.sampleSize} ratings</span>
        </div>
        <p className="compact-tagline">"{dna.archetype.tagline}"</p>
        <div className="compact-keywords">
          {dna.archetype.signatureKeywords.slice(0, 3).map((kw, i) => (
            <span key={i} className="kw-badge">{kw}</span>
          ))}
        </div>
      </div>
    );
  }

  // Full View
  return (
    <div className="taste-dna-full-container">
      {/* Hero: Archetype Spotlight */}
      <div className="dna-archetype-hero glass pad-card">
        <div className="archetype-meta-top">
          <div className="dna-icon-pill">
            <Dna size={18} className="mint" />
            <span>CINEMATIC ARCHETYPE</span>
          </div>
          <span className="mono text-xs text-muted">
            Calibrated on {dna.sampleSize} verified user ratings
          </span>
        </div>

        <h2 className="archetype-title">{dna.archetype.name}</h2>
        <p className="archetype-tagline">"{dna.archetype.tagline}"</p>
        <p className="archetype-desc">{dna.archetype.description}</p>

        <div className="archetype-keywords-row">
          {dna.archetype.signatureKeywords.map((kw, i) => (
            <span key={i} className="archetype-kw-pill">
              #{kw}
            </span>
          ))}
        </div>
      </div>

      <div className="dna-grid-two-col">
        {/* Left: Key Empirical Statistical Tendencies */}
        <div className="dna-column glass pad-card">
          <div className="column-header">
            <Compass size={16} className="mint" />
            <h4>Empirical Tendencies</h4>
          </div>
          <ul className="dna-tendencies-list">
            {dna.tendencies.statements.map((stmt, idx) => (
              <li key={idx} className="tendency-item">
                <span className="tendency-bullet mint">▸</span>
                <span>{stmt}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right: Bayesian Creator Affinities */}
        <div className="dna-column glass pad-card">
          <div className="column-header">
            <Film size={16} className="mint" />
            <h4>Top Directors (Bayesian Weighted)</h4>
          </div>
          <div className="creator-ranking-list">
            {dna.topCreators.directors.length > 0 ? (
              dna.topCreators.directors.map((dir, idx) => (
                <div key={idx} className="creator-rank-row">
                  <span className="rank-num mono">#{idx + 1}</span>
                  <div className="creator-info">
                    <span className="creator-name">{dir.name}</span>
                    <span className="creator-stats mono text-xs text-muted">
                      {dir.count} logged · Avg {dir.avgRating}★ (Score: {dir.bayesianScore})
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <p className="muted-text">Log more films by favorite directors to rank affinities.</p>
            )}
          </div>
        </div>
      </div>

      {/* Genre & Era Spread */}
      <div className="dna-grid-two-col">
        <div className="dna-column glass pad-card">
          <div className="column-header">
            <Flame size={16} className="amber" />
            <h4>Genre Distribution</h4>
          </div>
          <div className="dna-distribution-bars">
            {dna.genreDistribution.map(g => (
              <div key={g.genre} className="dist-row">
                <div className="dist-label-row">
                  <span>{g.genre}</span>
                  <span className="mono text-xs">{g.pct}% ({g.count})</span>
                </div>
                <div className="dist-track">
                  <div
                    className="dist-fill fill-mint"
                    style={{
                      width: animated ? `${g.pct}%` : '0%',
                      transition: prefersReduced ? 'none' : undefined
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="dna-column glass pad-card">
          <div className="column-header">
            <Clock size={16} className="amber" />
            <h4>Era Spread</h4>
          </div>
          <div className="dna-distribution-bars">
            {dna.eraDistribution.map(e => (
              <div key={e.decade} className="dist-row">
                <div className="dist-label-row">
                  <span>{e.decade}</span>
                  <span className="mono text-xs">{e.pct}% ({e.count})</span>
                </div>
                <div className="dist-track">
                  <div
                    className="dist-fill fill-amber"
                    style={{
                      width: animated ? `${e.pct}%` : '0%',
                      transition: prefersReduced ? 'none' : undefined
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Badges Grid */}
      <div className="dna-badges-card glass pad-card">
        <div className="column-header">
          <Award size={16} className="mint" />
          <h4>Taste & Community Badges</h4>
        </div>
        <div className="badges-grid">
          {dna.badges.map(b => (
            <div key={b.id} className={`badge-item ${b.unlocked ? 'unlocked' : 'locked'}`}>
              <div className="badge-icon-box">{b.icon}</div>
              <div className="badge-meta">
                <div className="badge-name-row">
                  <span className="badge-name">{b.name}</span>
                  {b.unlocked ? (
                    <CheckCircle2 size={13} className="mint" />
                  ) : (
                    <Lock size={12} className="muted-text" />
                  )}
                </div>
                <span className="badge-desc">{b.description}</span>
                {b.progress && <span className="badge-progress mono">{b.progress}</span>}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ marginTop: '20px' }}>
        <YourTastePanel />
      </div>
    </div>
  );
}
