'use client';
import { createPortal } from 'react-dom';
import { scrollBehavior } from './client';
import {useEffect,useState,useRef,useMemo} from 'react';
import {ArrowDown,ArrowRight,ArrowUpRight,Bookmark,CalendarDays,Check,ChevronLeft,ChevronRight,Clapperboard,Clock,Compass,Film,SlidersHorizontal,Sparkles,Star,Tv,Activity,Popcorn,RotateCcw,Dna,Zap,Languages,Pause,Play,MapPin,ChevronDown,Flame,ThumbsUp,X,Eye,TrendingUp} from 'lucide-react';
import type {CatalogResponse,Title} from '@/lib/types';
import type {RecommendedMovieWithReason} from '@/lib/recommendations';
import dynamic from 'next/dynamic';
import { FeedbackControls } from './FeedbackControls';
import { getLocalExcludedIds } from '@/lib/clientLocalFeedback';

// Track M2: Language filter chips
const LANGUAGES = [
  { code: '', label: 'All' },
  { code: 'hi', label: 'Hindi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'kn', label: 'Kannada' },
  { code: 'bn', label: 'Bengali' },
  { code: 'en', label: 'English' },
];
import {api,dateLabel,kindLabel} from './client';
import { loadTitleLogo, useTitleLogo } from './titleLogos';
import {useApp} from './Context';
import {Empty,ErrorBox,Poster,Modal} from './UI';
import {getCachedCatalog,setCachedCatalog,getCachedGenres,setCachedGenres,formatCacheAge} from './catalogCache';
import {useReducedMotion} from './hooks/useReducedMotion';
import { useAmbientColor } from './hooks/useAmbientColor';
import { TopTenRail } from './TopTenRail';
import { RecentlyViewedRail } from './RecentlyViewedRail';
import { BuzzingRail } from './BuzzingRail';
import { SurpriseMe } from './SurpriseMe';
import { WrappedTeaser } from './WrappedTeaser';
import { QuickRail } from './QuickRail';
import { ShelfPanel, cascade, type ShelfFilter } from './ShelfPanel';
import { useCardRemoval } from './motion/removal';
import { ShelfScroller } from './ShelfScroller';
import { ReleaseCalendar } from './ReleaseCalendar';

// Opened from a button; not needed for the first render.
const NearbyTheatersModal = dynamic(() => import('./NearbyTheatersModal').then((m) => m.NearbyTheatersModal), { ssr: false });

function CatalogNotice({meta,loaded,calendar,search}:{meta:CatalogResponse|null;loaded:number;calendar:boolean;search:string}) {
 if (!meta) return null;
 const notes:string[]=[];
 if (calendar) {
  notes.push(meta.completeness==='complete-local'?'Complete local release list.':'Loaded release pages only; this is not an exhaustive calendar.');
  notes.push('Movie dates use the provider primary release date; series use first-air date.');
  notes.push(meta.mode==='demo'?'Fictional demo dates.':'The requested region is not a guarantee of a territory-specific theatrical date.');
 } else if (search.trim()) {
  notes.push(meta.searchSemantics==='all-matching-titles'?'Search covers matching titles in the selected media type.':'Search results use the catalog search semantics.');
  notes.push(meta.totalResultsComplete?`${meta.totalResults.toLocaleString()} matching title${meta.totalResults===1?'':'s'} reported.`:`${loaded} title${loaded===1?'':'s'} loaded.`);
 } else if (meta.totalResultsComplete) {
  notes.push(`${meta.totalResults.toLocaleString()} title${meta.totalResults===1?'':'s'} reported; ${loaded} loaded here.`);
 } else {
  notes.push(`${loaded} title${loaded===1?'':'s'} loaded.`);
 }
 if (meta.ordering==='mixed-source-page-order') notes.push('Movies and series are shown in source-page order, not one global ranking.');
 return <p className="catalog-status muted" role="status">{notes.join(' ')}</p>;
}

function excerptText(text: string, maxLen = 155): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean || clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[.,;:!?\s-]+$/, '')}…`;
}

// Feature 5: In Theaters Now banner
function InTheatersBanner({
  titles,
  loading,
  onOpen,
  onFindTheaters,
  onExit,
}: {
  titles: Title[];
  loading?: boolean;
  onOpen: (id: string) => void;
  onFindTheaters?: () => void;
  onExit?: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const list = useMemo(() => {
    const films = titles.filter((t) => t.mediaType === 'movie');
    return films.length > 0 ? films : titles;
  }, [titles]);

  const leadId = list[0]?.id ?? '';
  useEffect(() => {
    setIdx(0);
  }, [leadId, list.length]);

  if (loading && list.length === 0) {
    return (
      <section className="theaters-banner glass theaters-skeleton" aria-busy="true" aria-label="Loading movies in theaters">
        <div className="theaters-content">
          <span className="eyebrow mint"><Popcorn size={13} /> NOW PLAYING IN THEATERS</span>
          <div className="theaters-skel-title" />
          <div className="theaters-skel-line" />
          <div className="theaters-skel-actions" />
        </div>
      </section>
    );
  }

  if (!list.length) return null;
  const safeIdx = ((idx % list.length) + list.length) % list.length;
  const t = list[safeIdx];
  const blurb = t.tagline?.trim() ? t.tagline.trim() : excerptText(t.overview || '', 155);
  const score = typeof t.voteAverage === 'number' && t.voteAverage > 0 ? t.voteAverage.toFixed(1) : null;

  return (
    <section
      className="theaters-banner"
      aria-label="Now playing in theaters"
      aria-roledescription="carousel"
    >
      {(t.backdrop || t.poster) && (
        <div
          className="theaters-art"
          key={`theater-art-${t.id}`}
          style={{ backgroundImage: `url("${t.backdrop || t.poster}")` }}
        />
      )}
      <div className="theaters-overlay" />
      <div className="theaters-top">
        <div className="theaters-badges">
          <span className="eyebrow mint"><Popcorn size={13} /> NOW PLAYING IN THEATERS</span>
          {t.releaseDate && (
            <span className="theaters-chip mono theaters-chip-desktop">
              <CalendarDays size={11} /> {dateLabel(t.releaseDate)}
            </span>
          )}
          {score && (
            <span className="theaters-chip mono mint theaters-chip-desktop">
              <Star size={11} fill="currentColor" /> {score}
            </span>
          )}
        </div>
        {onExit && (
          <button
            type="button"
            className="theaters-exit-btn glass"
            onClick={onExit}
            aria-label="Exit Now Playing in Theaters"
          >
            <X size={13} />
            <span>Exit Theaters</span>
          </button>
        )}
      </div>

      <div className="theaters-main">
        <div className="theaters-content" key={`theater-slide-${t.id}`}>
          {(t.releaseDate || score) && (
            <div className="theaters-mobile-chips">
              {t.releaseDate && (
                <span className="theaters-chip mono">
                  <CalendarDays size={11} /> {dateLabel(t.releaseDate)}
                </span>
              )}
              {score && (
                <span className="theaters-chip mono mint">
                  <Star size={11} fill="currentColor" /> {score}
                </span>
              )}
            </div>
          )}
          <h2>{t.title}</h2>
          {blurb && <p className="theaters-overview">{blurb}</p>}
          <div className="theaters-actions">
            <button type="button" className="button primary small" onClick={() => onOpen(t.id)}>
              Explore {t.mediaType === 'tv' ? 'series' : 'film'} <ArrowUpRight size={14} />
            </button>
            {onFindTheaters && (
              <button type="button" className="button glass small" onClick={onFindTheaters}>
                <MapPin size={13} className="mint" /> Find Cinemas Near You
              </button>
            )}
            {list.length > 1 && (
              <div className="theaters-nav" aria-label="Slide controls">
                <button
                  type="button"
                  className="icon glass"
                  onClick={() => setIdx((i) => (i - 1 + list.length) % list.length)}
                  aria-label="Previous theatrical release"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  className="icon glass"
                  onClick={() => setIdx((i) => (i + 1) % list.length)}
                  aria-label="Next theatrical release"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </div>
          <div className="theaters-footer">
            <span className="theaters-meta-text mono">
              {safeIdx + 1} of {list.length}
              {t.genres.length > 0 ? ` · ${t.genres.slice(0, 2).join(' · ')}` : ''}
            </span>
            {list.length > 1 && (
              <div className="theaters-dots" role="tablist" aria-label="Select theatrical slide">
                {list.map((item, i) => (
                  <button
                    key={`theater-dot-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={i === safeIdx}
                    aria-label={`Show ${item.title}`}
                    className={`theaters-dot ${i === safeIdx ? 'active' : ''}`}
                    onClick={() => setIdx(i)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {t.poster && (
          <button
            type="button"
            className="theaters-poster-card"
            onClick={() => onOpen(t.id)}
            aria-label={`Open details for ${t.title}`}
          >
            <img src={t.poster} alt={`${t.title} official poster`} />
          </button>
        )}
      </div>
    </section>
  );
}

function formatUtcTodayIso(): string {
  const now = new Date();
  return [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function formatShortReleaseDate(iso?: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 'TBA';
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return 'TBA';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function formatShortCount(val: number): string {
  if (val >= 1_000_000_000) return (val / 1_000_000_000).toFixed(1) + 'B';
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(1) + 'M';
  if (val >= 1_000) return (val / 1_000).toFixed(0) + 'K';
  return String(val);
}

interface TrailerItem {
  titleId: string;
  title?: string;
  videoId: string;
  viewCount?: number;
  currentViews?: number;
  dailyVelocity?: number;
  views7dGrowth?: number;
  likeCount?: number;
  publishedAt?: string;
  poster?: string;
}

const CANONICAL_TRAILERS_MAP: Record<string, { videoId: string; title: string; poster?: string }> = {
  'movie-1003596': {
    videoId: 'OGO4Mqvo3jI',
    title: 'Avengers: Doomsday',
    poster: 'https://i.ytimg.com/vi/OGO4Mqvo3jI/hqdefault.jpg',
  },
  'movie-1400940': {
    videoId: 'tL4McUzXfFI',
    title: 'Clayface',
    poster: 'https://i.ytimg.com/vi/tL4McUzXfFI/hqdefault.jpg',
  },
  'movie-1774065': {
    videoId: '1kVK0MZlbI4', // Official Hindi Studio Trailer (T-Series / Mythri)
    title: 'Pushpa 2: The Rule',
    poster: 'https://i.ytimg.com/vi/1kVK0MZlbI4/hqdefault.jpg',
  },
  'movie-1772971': {
    videoId: 'NcCYq3bvlJM',
    title: 'Devara: Part 1',
    poster: 'https://i.ytimg.com/vi/NcCYq3bvlJM/hqdefault.jpg',
  },
  'tv-334888': {
    videoId: 'xEQP4VVuyrY',
    title: 'Severance: Season 2',
    poster: 'https://i.ytimg.com/vi/xEQP4VVuyrY/hqdefault.jpg',
  },
  'movie-1785395': {
    videoId: 'x2J1qbndOmU',
    title: 'Chhaava',
    poster: 'https://i.ytimg.com/vi/x2J1qbndOmU/hqdefault.jpg',
  },
  'movie-693134': {
    videoId: 'Way9Dexny3w',
    title: 'Dune: Part Two',
    poster: 'https://i.ytimg.com/vi/Way9Dexny3w/hqdefault.jpg',
  },
  'movie-533535': {
    videoId: '73_1biulkYk',
    title: 'Deadpool & Wolverine',
    poster: 'https://i.ytimg.com/vi/73_1biulkYk/hqdefault.jpg',
  },
  'movie-656908': {
    videoId: 'cUL5xUlqpKE',
    title: 'Ramayana: Part 1',
    poster: 'https://i.ytimg.com/vi/cUL5xUlqpKE/hqdefault.jpg',
  },
  'tv-331641': {
    videoId: 'ogfYd705cRs',
    title: 'The Penguin',
    poster: 'https://i.ytimg.com/vi/ogfYd705cRs/hqdefault.jpg',
  },
  'movie-100': {
    videoId: 'tL4McUzXfFI',
    title: 'Lock, Stock and Two Smoking Barrels',
    poster: 'https://i.ytimg.com/vi/tL4McUzXfFI/hqdefault.jpg',
  },
};

function CinemaTrailerModal({
  video,
  trailers,
  onClose,
  onOpenTitle,
  onSelectTrailer,
}: {
  video: { videoId: string; title: string; titleId?: string };
  trailers: TrailerItem[];
  onClose: () => void;
  onOpenTitle: (id: string) => void;
  onSelectTrailer: (t: TrailerItem) => void;
}) {
  const [isClosing, setIsClosing] = useState(false);
  const [currentVideo, setCurrentVideo] = useState(video);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setCurrentVideo(video);
  }, [video]);

  const handleAnimatedClose = () => {
    if (isClosing) return;
    setIsClosing(true);
    setTimeout(() => {
      onClose();
    }, 240);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleAnimatedClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isClosing]);

  const activeTitleId = currentVideo.titleId;

  // Rendered at the top of the page (a portal): inside the home shelf it sat in that shelf's own
  // layer, so the site header and the shortcut row showed on top of the playing trailer.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={`cinema-lightbox-overlay ${isClosing ? 'closing' : 'opening'}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Official Trailer: ${currentVideo.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleAnimatedClose();
      }}
    >
      <div className={`cinema-lightbox-card ${isClosing ? 'closing' : 'opening'}`}>
        {/* Top Platform Bar */}
        <div className="cinema-top-header">
          <div className="cinema-title-group">
            <div className="cinema-brand-chip">
              <Clapperboard size={13} className="mint" />
              <span>CINEPULSE RADAR · THEATER PREVIEW</span>
            </div>
            <div className="cinema-title-wrap">
              <h2 className="cinema-film-title">{currentVideo.title}</h2>
              <div className="cinema-specs-row">
                <span className="spec-badge spec-uhd">4K UHD</span>
                <span className="spec-badge">HDR10</span>
                <span className="spec-badge">DOLBY 5.1</span>
                <span className="spec-badge spec-official">STUDIO CUT</span>
              </div>
            </div>
          </div>

          <div className="cinema-actions-group">
            {activeTitleId && (
              <button
                type="button"
                className="cinema-intel-cta"
                onClick={() => {
                  handleAnimatedClose();
                  setTimeout(() => onOpenTitle(activeTitleId), 250);
                }}
                title="View full film prediction & metrics"
              >
                <span>Explore Film Intel</span>
                <ArrowUpRight size={14} />
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              className="cinema-close-btn"
              onClick={handleAnimatedClose}
              aria-label="Close trailer theater (Esc)"
              title="Close theater player (Esc)"
            >
              <X size={18} />
              <kbd className="cinema-kbd-tag">ESC</kbd>
            </button>
          </div>
        </div>

        {/* 16:9 Video Player Stage */}
        <div className="cinema-player-stage">
          <div className="cinema-ambient-glow" />
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${currentVideo.videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
            title={currentVideo.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="cinema-iframe"
          />
        </div>

        {/* Bottom Quick-Switcher Drawer */}
        {trailers && trailers.length > 1 && (
          <div className="cinema-bottom-drawer">
            <div className="cinema-drawer-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="live-radar-ping" />
                <span className="cinema-drawer-title">TRENDING TRAILERS RADAR · QUICK SWITCHER</span>
              </div>
              <span className="mono text-xs text-muted cinema-drawer-hint" style={{ fontSize: 12 }}>
                Click any trailer to watch immediately without closing
              </span>
            </div>

            <div className="cinema-drawer-scroll">
              {trailers.map((t, idx) => {
                const isCurrent = t.videoId === currentVideo.videoId;
                const views = t.viewCount ?? t.currentViews ?? 0;
                const poster = t.poster || (t.videoId ? `https://i.ytimg.com/vi/${t.videoId}/hqdefault.jpg` : '');
                return (
                  <button
                    key={`modal-trailer-${t.videoId || t.titleId}-${idx}`}
                    type="button"
                    className={`cinema-switch-chip ${isCurrent ? 'active' : ''}`}
                    onClick={() => {
                      if (!isCurrent) {
                        setCurrentVideo({ videoId: t.videoId, title: t.title || 'Trailer', titleId: t.titleId });
                        onSelectTrailer(t);
                      }
                    }}
                    title={isCurrent ? 'Now playing' : `Switch to ${t.title}`}
                  >
                    <div className="switch-chip-thumb">
                      {poster ? (
                        <img
                          src={poster}
                          alt={t.title || ''}
                          loading="lazy"
                          onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }}
                        />
                      ) : (
                        <Film size={16} />
                      )}
                      {isCurrent ? (
                        <div className="switch-now-playing-badge">
                          <span className="cinema-eq-bars"><i/><i/><i/></span>
                          <span>PLAYING</span>
                        </div>
                      ) : (
                        <div className="switch-play-hover">
                          <Play size={14} fill="currentColor" />
                        </div>
                      )}
                    </div>
                    <div className="switch-chip-info">
                      <span className="switch-chip-title">{t.title}</span>
                      <span className="switch-chip-meta mono">
                        {formatShortCount(views)} views
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,

  );
}

// Feature 5b: Trending Trailers Strip (resolved from cached trailer_stats + TMDB metadata)
const onEnter = (fn: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } };
const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn(); };

function TrendingTrailersStrip({
  onOpen,
  onClose,
  onCountLoaded,
  open = true,
}: {
  open?: boolean;
  onOpen: (id: string) => void;
  onClose?: () => void;
  onCountLoaded?: (count: number) => void;
}) {
  const [trailers, setTrailers] = useState<Array<TrailerItem>>([]);
  const [loading, setLoading] = useState(true);
  const [activeVideo, setActiveVideo] = useState<{ videoId: string; title: string; titleId?: string } | null>(null);
  const [filterTab, setFilterTab] = useState<'all' | 'views' | 'hot'>('all');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api<{ trailers: Array<any> }>('/trailers/trending?limit=12', 'GET', undefined, controller.signal)
      .then(d => {
        if (d && Array.isArray(d.trailers) && d.trailers.length > 0) {
          const resolved = d.trailers.map((t: any) => {
            let videoId = t.videoId;
            let title = t.title;

            if (t.titleId && CANONICAL_TRAILERS_MAP[t.titleId]) {
              videoId = CANONICAL_TRAILERS_MAP[t.titleId].videoId;
              if (!title || /^(Movie|Series|Film|Title) #\d+$/.test(title) || title === 'Featured Trailer') {
                title = CANONICAL_TRAILERS_MAP[t.titleId].title;
              }
            }

            // Hard safety check: never allow miniature trains or mismatch for Pushpa 2
            if (videoId === 'EUpFkBm9jAE' || (title && title.toLowerCase().includes('pushpa'))) {
              videoId = '1kVK0MZlbI4';
              title = 'Pushpa 2: The Rule';
            }

            const poster = t.poster || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : undefined);
            return { ...t, videoId, title, poster };
          });
          setTrailers(resolved);
          if (onCountLoaded) onCountLoaded(resolved.length);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [onCountLoaded]);

  const handlePlayTrailer = (item: TrailerItem) => {
    let vid = item.videoId;
    let tit = item.title || 'Official Trailer';
    if (item.titleId && CANONICAL_TRAILERS_MAP[item.titleId]) {
      vid = CANONICAL_TRAILERS_MAP[item.titleId].videoId;
      tit = CANONICAL_TRAILERS_MAP[item.titleId].title;
    }
    if (vid === 'EUpFkBm9jAE' || tit.toLowerCase().includes('pushpa')) {
      vid = '1kVK0MZlbI4';
      tit = 'Pushpa 2: The Rule';
    }
    setActiveVideo({ videoId: vid, title: tit, titleId: item.titleId });
  };

  const velocityOf = (t: TrailerItem) => (Number.isFinite(t.dailyVelocity) && (t.dailyVelocity ?? 0) > 0
    ? Number(t.dailyVelocity)
    : (t.views7dGrowth ? Math.round(t.views7dGrowth / 7) : 0));
  const viewsOf = (t: TrailerItem) => (t.viewCount ?? t.currentViews ?? 0);

  const displayTrailers = useMemo(() => {
    if (filterTab === 'views') return [...trailers].sort((a, b) => viewsOf(b) - viewsOf(a));
    if (filterTab === 'hot') return trailers.filter(t => velocityOf(t) >= 500_000);
    return trailers;
  }, [trailers, filterTab]);

  if (!loading && trailers.length === 0) return null;
  const hotCount = trailers.filter(t => velocityOf(t) >= 500_000).length;

  return (
    <>
      {activeVideo && (
        <CinemaTrailerModal
          video={activeVideo}
          trailers={trailers}
          onClose={() => setActiveVideo(null)}
          onOpenTitle={onOpen}
          onSelectTrailer={handlePlayTrailer}
        />
      )}
      <ShelfPanel
        tone="sky"
        icon={<Clapperboard size={19} />}
        title="Trending trailers"
        subtitle="The trailers gaining views fastest right now"
        source="YouTube"
        label="Trending trailers"
        filters={[
          { key: 'all', label: 'Rising', count: trailers.length },
          { key: 'views', label: 'Most viewed' },
          { key: 'hot', label: '500K+ a day', count: hotCount },
        ]}
        filter={filterTab}
        onFilter={setFilterTab}
        onClose={onClose}
        active={open}
        loading={loading && trailers.length === 0}
        trackKey={filterTab}
        empty={displayTrailers.length === 0 ? 'No trailer is above 500K views a day right now.' : undefined}
      >
        {displayTrailers.map((t, idx) => {
          const velocity = velocityOf(t);
          const views = viewsOf(t);
          const likes = t.likeCount ?? 0;
          const title = t.title || 'Featured trailer';
          const poster = t.poster || (t.videoId ? `https://i.ytimg.com/vi/${t.videoId}/hqdefault.jpg` : '');
          const play = () => handlePlayTrailer(t);
          return (
            <article key={`trailer-${t.videoId || t.titleId}-${idx}`} className="sh-card" style={cascade(idx)} onClick={play} onKeyDown={onEnter(play)} tabIndex={0} aria-label={`Play trailer: ${title}`}>
              <div className="sh-art">
                {poster ? <img src={poster} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }} /> : <div className="sh-art-empty"><Film size={26} /></div>}
                <span className="sh-play" aria-hidden="true"><Play size={20} fill="currentColor" /></span>
                {filterTab !== 'views' && idx < 3 && <span className="sh-chip tl is-tone">#{idx + 1}</span>}
                {velocity > 0 && <span className="sh-chip bl is-hot"><Flame size={12} /> +{formatShortCount(velocity)}/day</span>}
              </div>
              <div className="sh-body">
                <h4 title={title}>{title}</h4>
                <div className="sh-meta">
                  {views > 0 && <span><Eye size={12} /> {formatShortCount(views)} views</span>}
                  {likes > 0 && <span><ThumbsUp size={12} /> {formatShortCount(likes)}</span>}
                </div>
                <div className="sh-actions">
                  <button type="button" className="sh-btn is-primary" onClick={stop(play)}><Play size={13} fill="currentColor" /> Play</button>
                  {t.titleId && <button type="button" className="sh-btn" onClick={stop(() => onOpen(t.titleId))}>Details <ArrowRight size={13} /></button>}
                </div>
              </div>
            </article>
          );
        })}
      </ShelfPanel>
    </>
  );
}

interface AnticipatedStripItem {
  titleId: string;
  rank: number;
  listCount: number;
  title: string;
  releaseDate: string | null;
  daysUntilRelease: number | null;
  poster: string | null;
  backdrop?: string | null;
  genres?: string[];
  hypeSharePct?: number;
  source?: string;
}

const countdown = (days: number | null) =>
  days === null ? 'Date TBA' : days <= 0 ? 'Out today' : days === 1 ? 'Tomorrow' : `In ${days} days`;

// Task 1: Most Anticipated Row (live Trakt global lists + TMDB upcoming release metadata)
function MostAnticipatedStrip({
  onOpen,
  onClose,
  onCountLoaded,
  open = true,
}: {
  open?: boolean;
  onOpen: (id: string) => void;
  onClose?: () => void;
  onCountLoaded?: (count: number) => void;
}) {
  const [items, setItems] = useState<AnticipatedStripItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState<'all' | 'top3' | 'quarter' | 'hype'>('all');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const todayIso = formatUtcTodayIso();
    api<{ items: AnticipatedStripItem[] }>('/trakt/anticipated?limit=12', 'GET', undefined, controller.signal)
      .then(d => {
        if (d && Array.isArray(d.items)) {
          const valid = d.items.filter(
            (x) =>
              !x.titleId.includes('test') &&
              (!x.releaseDate || x.releaseDate >= todayIso)
          );
          setItems(valid);
          if (onCountLoaded) onCountLoaded(valid.length);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [onCountLoaded]);

  const soon = (it: AnticipatedStripItem) => it.daysUntilRelease !== null && it.daysUntilRelease >= 0 && it.daysUntilRelease <= 90;
  const displayItems = useMemo(() => {
    if (filterTab === 'top3') return items.filter(it => it.rank <= 3);
    if (filterTab === 'quarter') return items.filter(soon);
    if (filterTab === 'hype') return items.filter(it => it.listCount >= 20000);
    return items;
  }, [items, filterTab]);

  if (!loading && items.length === 0) return null;

  return (
    <ShelfPanel
      tone="violet"
      icon={<Sparkles size={19} />}
      title="Most anticipated"
      subtitle="Upcoming films on the most watchlists"
      source="Trakt"
      label="Most anticipated films"
      filters={[
        { key: 'all', label: 'All', count: items.length },
        { key: 'top3', label: 'Top 3' },
        { key: 'quarter', label: 'Next 90 days', count: items.filter(soon).length },
        { key: 'hype', label: '20K+ lists', count: items.filter(it => it.listCount >= 20000).length },
      ]}
      filter={filterTab}
      onFilter={setFilterTab}
      onClose={onClose}
      active={open}
      loading={loading && items.length === 0}
      trackKey={filterTab}
      empty={displayItems.length === 0 ? 'Nothing matches this filter yet.' : undefined}
    >
      {displayItems.map((it, idx) => {
        const title = it.title || `Film #${it.titleId.replace(/^(movie|tv)-/, '')}`;
        const artwork = it.backdrop || it.poster;
        const share = Math.max(4, Math.min(100, Math.round(it.hypeSharePct ?? 0)));
        const days = typeof it.daysUntilRelease === 'number' ? it.daysUntilRelease : null;
        const open = () => onOpen(it.titleId);
        return (
          <article key={`anticipated-${it.titleId}-${idx}`} className={`sh-card${it.rank <= 3 ? ' is-top' : ''}`} style={cascade(idx)} onClick={open} onKeyDown={onEnter(open)} tabIndex={0} aria-label={`${title}, number ${it.rank} most anticipated`}>
            <div className="sh-art">
              {artwork ? <img src={artwork} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }} /> : <div className="sh-art-empty"><Film size={26} /></div>}
              <span className="sh-rank" aria-hidden="true">{it.rank}</span>
              <span className={`sh-chip tr${days !== null && days <= 30 ? ' is-tone' : ''}`}><CalendarDays size={12} /> {countdown(days)}</span>
            </div>
            <div className="sh-body">
              <h4 title={title}>{title}</h4>
              <div className="sh-meta">
                <span>{formatShortReleaseDate(it.releaseDate)}</span>
                {it.genres?.length ? <span>{it.genres.slice(0, 2).join(' · ')}</span> : null}
              </div>
              {it.listCount > 0 && (
                <div className="sh-meter" title={`${share}% of the #1 film's watchlists`}>
                  <span className="sh-meter-bar"><i style={{ width: `${share}%` }} /></span>
                  <span>{formatShortCount(it.listCount)} watchlists</span>
                </div>
              )}
              <div className="sh-actions">
                <button type="button" className="sh-btn" onClick={stop(open)}>Details <ArrowRight size={13} /></button>
              </div>
            </div>
          </article>
        );
      })}
    </ShelfPanel>
  );
}

interface LiveStreamingRadarItem {
  titleId: string;
  title: string;
  mediaType?: 'movie' | 'tv';
  service: string;
  region: string;
  date?: string;
  expiresAt: string;
  daysRemaining?: number;
  kind?: 'expiring' | 'streaming-drop';
  poster?: string | null;
  seasonNumber?: number | null;
  isOriginal?: boolean;
}

export interface StreamingRadarSummary {
  total: number;
  expiringCount: number;
  dropsCount: number;
}

const serviceClass = (service: string) => {
  const s = service.toLowerCase();
  if (s.includes('netflix')) return 'svc-netflix';
  if (s.includes('prime') || s.includes('amazon')) return 'svc-prime';
  if (s.includes('max') || s.includes('hbo')) return 'svc-max';
  if (s.includes('disney')) return 'svc-disney';
  if (s.includes('apple')) return 'svc-apple';
  if (s.includes('hulu')) return 'svc-hulu';
  return '';
};

// Task 2: Real-Time OTT Streaming Radar & Verified Expiries (never fabricated past dates)
function LeavingSoonStrip({
  onOpen,
  onClose,
  onCountLoaded,
  open = true,
}: {
  open?: boolean;
  onOpen: (id: string) => void;
  onClose?: () => void;
  onCountLoaded?: (summary: StreamingRadarSummary) => void;
}) {
  const [items, setItems] = useState<LiveStreamingRadarItem[]>([]);
  const [expiringCount, setExpiringCount] = useState(0);
  const [dropsCount, setDropsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState<'all' | 'soon' | 'netflix' | 'prime'>('all');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const todayIso = formatUtcTodayIso();
    api<{
      items: LiveStreamingRadarItem[];
      expiringCount?: number;
      dropsCount?: number;
    }>('/streaming/leaving-soon?limit=24', 'GET', undefined, controller.signal)
      .then(d => {
        if (d && Array.isArray(d.items)) {
          const valid = d.items.filter((x) => {
            if (x.titleId.includes('expiring') || x.titleId.includes('expired')) return false;
            const dateStr = (x.date || x.expiresAt || '').slice(0, 10);
            if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && dateStr < todayIso) return false;
            return true;
          });
          const expCount = valid.filter((x) => x.kind === 'expiring').length;
          const drpCount = valid.filter((x) => x.kind !== 'expiring').length;
          setItems(valid);
          setExpiringCount(expCount);
          setDropsCount(drpCount);
          if (onCountLoaded) {
            onCountLoaded({ total: valid.length, expiringCount: expCount, dropsCount: drpCount });
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [onCountLoaded]);

  const isNetflix = (it: LiveStreamingRadarItem) => it.service.toLowerCase().includes('netflix');
  const isPrime = (it: LiveStreamingRadarItem) => /prime|amazon/i.test(it.service);
  const thisWeek = (it: LiveStreamingRadarItem) => (it.daysRemaining ?? 99) <= 7;
  const displayItems = useMemo(() => {
    if (filterTab === 'soon') return items.filter(thisWeek);
    if (filterTab === 'netflix') return items.filter(isNetflix);
    if (filterTab === 'prime') return items.filter(isPrime);
    return items;
  }, [items, filterTab]);

  if (!loading && items.length === 0) return null;
  const expiryOnly = expiringCount > 0 && dropsCount === 0;
  const filters: ShelfFilter<'all' | 'soon' | 'netflix' | 'prime'>[] = [
    { key: 'all', label: 'All', count: items.length },
    { key: 'soon', label: 'This week', count: items.filter(thisWeek).length },
  ];
  if (items.some(isNetflix)) filters.push({ key: 'netflix', label: 'Netflix', count: items.filter(isNetflix).length });
  if (items.some(isPrime)) filters.push({ key: 'prime', label: 'Prime Video', count: items.filter(isPrime).length });

  return (
    <ShelfPanel
      tone="amber"
      icon={<Clock size={19} />}
      title={expiryOnly ? 'Leaving soon' : 'Streaming radar'}
      subtitle={expiryOnly ? 'Titles about to leave streaming services' : 'New films and seasons arriving on streaming'}
      source="Watchmode"
      label="Streaming titles"
      filters={filters}
      filter={filterTab}
      onFilter={setFilterTab}
      onClose={onClose}
      active={open}
      loading={loading && items.length === 0}
      trackKey={filterTab}
      empty={displayItems.length === 0 ? 'Nothing here this week.' : undefined}
    >
      {displayItems.map((it, idx) => {
        const title = it.title || `Title #${it.titleId.replace(/^(movie|tv)-/, '')}`;
        const days = it.daysRemaining ?? 0;
        const expiring = it.kind === 'expiring';
        const dateIso = (it.date || it.expiresAt || '').slice(0, 10);
        const timing = expiring
          ? (days <= 0 ? 'Last day' : days === 1 ? '1 day left' : `${days} days left`)
          : (days <= 0 ? 'Out today' : days === 1 ? 'Tomorrow' : `In ${days} days`);
        const urgent = expiring ? days <= 7 : false;
        const kind = it.seasonNumber ? `Season ${it.seasonNumber}` : it.mediaType === 'tv' ? 'Series' : 'Film';
        const open = () => onOpen(it.titleId);
        return (
          <article key={`${it.titleId}-${it.service}-${dateIso}`} className="sh-card" style={cascade(idx)} onClick={open} onKeyDown={onEnter(open)} tabIndex={0} aria-label={`${title} on ${it.service}, ${timing}`}>
            <div className="sh-art">
              {it.poster ? <img src={it.poster} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }} /> : <div className="sh-art-empty"><Film size={26} /></div>}
              <span className={`sh-chip tl sh-svc ${serviceClass(it.service)}`}>{it.service}</span>
              <span className={`sh-chip tr${urgent ? ' is-urgent' : !expiring && days <= 0 ? ' is-tone' : ''}`}>{timing}</span>
            </div>
            <div className="sh-body">
              <h4 title={title}>{title}</h4>
              <div className="sh-meta">
                <span><CalendarDays size={12} /> {formatShortReleaseDate(dateIso)}</span>
                <span>{kind}</span>
                {it.isOriginal && <span>Original</span>}
              </div>
              <div className="sh-actions">
                <button type="button" className={`sh-btn${!expiring && days <= 0 ? ' is-primary' : ''}`} onClick={stop(open)}><Tv size={13} /> Where to watch</button>
              </div>
            </div>
          </article>
        );
      })}
    </ShelfPanel>
  );
}

/** A Taste Pulse card. "Not for me" / seen / snooze: it shrinks away, then the parent drops it
 *  (neighbours glide into the gap) or swaps in the next suggestion, which rises into place. */
function PersonalRecCard({rec,index=0,onOpen,onFeedback}:{
 rec:RecommendedMovieWithReason;index?:number;onOpen:(id:string)=>void;
 onFeedback:(titleId:string,signal:string,next?:Title|null)=>void;
}){
 const pending=useRef<{signal:string;next?:Title|null}|null>(null);
 const removal=useCardRemoval<HTMLDivElement>(()=>{const p=pending.current;if(p)onFeedback(rec.title.id,p.signal,p.next);});
 return (
  <div
   ref={removal.ref}
   className={`sh-card is-poster ${removal.className}`}
   style={cascade(index)}
   onClick={() => onOpen(rec.title.id)}
   onKeyDown={onEnter(() => onOpen(rec.title.id))}
   tabIndex={0}
   aria-label={`${rec.title.title}${rec.tasteMatchScore ? `, ${rec.tasteMatchScore}% match` : ''}`}
  >
   <div className="sh-art">
    {rec.title.poster ? (
     <img src={rec.title.poster.replace('/w500/', '/w342/')} alt="" loading="lazy" />
    ) : (
     <div className="sh-art-empty"><Film size={24} /></div>
    )}
    {rec.tasteMatchScore ? (
     <span className="sh-ring" style={{ '--off': `${113 - (113 * rec.tasteMatchScore) / 100}` } as React.CSSProperties} title="How well it matches your taste">
      <svg viewBox="0 0 46 46" aria-hidden="true"><circle className="track" cx="23" cy="23" r="18" /><circle className="fill" cx="23" cy="23" r="18" /></svg>
      <b>{rec.tasteMatchScore}%</b>
     </span>
    ) : null}
   </div>
   <div className="sh-body">
    <span className="sh-reason">{rec.reason.reasonText}</span>
    <h4 title={rec.title.title}>{rec.title.title}</h4>
    <span className="sh-meta">
     <span>{rec.title.releaseDate ? rec.title.releaseDate.slice(0, 4) : 'TBA'}</span>
     {rec.title.director ? <span>{rec.title.director}</span> : null}
    </span>
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
    <FeedbackControls
     title={rec.title}
     surface="discovery"
     compact
     onFeedbackGiven={(sig, next) => {
      if (sig === 'not_interested' || sig === 'already_seen' || sig === 'snooze') {
       pending.current = {signal: sig, next};
       removal.remove();
      } else onFeedback(rec.title.id, sig, next);
     }}
    />
    </div>
   </div>
  </div>
 );
}

export function Discovery({search,calendar}:{search:string;calendar:boolean}){
 const {config,openTitle,user,library}=useApp();
 const [items,setItems]=useState<Title[]>([]);
 const [personalRecs,setPersonalRecs]=useState<RecommendedMovieWithReason[]>([]);
 const ratedCount=library.filter(e=>e.rating!==null&&e.rating>0).length;
 const [media,setMedia]=useState('all');
 const [genre,setGenre]=useState('');
 const [genreList,setGenreList]=useState<string[]>([]);
 const [genreError,setGenreError]=useState('');
 const [genreRetry,setGenreRetry]=useState(0);
 const [genreLoading,setGenreLoading]=useState(false);
 const [collection,setCollection]=useState('trending');
 const [page,setPage]=useState(1);
 const [pages,setPages]=useState(1);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [partialError,setPartialError]=useState('');
 const [retry,setRetry]=useState(0);
 const [forceNonce,setForceNonce]=useState(0);
 const [debounced,setDebounced]=useState(search);
 const [meta,setMeta]=useState<CatalogResponse|null>(null);
 const [cacheMeta,setCacheMeta]=useState<{cachedAt:number;fromCache:boolean}|null>(null);
 const [,setClockTick]=useState(0);

 // Feature 4: Advanced filters
 const [showAdvanced,setShowAdvanced]=useState(false);
 const [filterYear,setFilterYear]=useState('');
 const [filterRating,setFilterRating]=useState('');
 const [filterSort,setFilterSort]=useState('');
 const [selectedLang,setSelectedLang]=useState('');
 const [regionalTitles,setRegionalTitles]=useState<Title[]>([]);
 const [showTheatersModal, setShowTheatersModal] = useState(false);
 const [showTastePulse, setShowTastePulse] = useState<boolean>(false);
 const [showTrailers, setShowTrailers] = useState<boolean>(false);
 const [showAnticipated, setShowAnticipated] = useState<boolean>(false);
 // The trailer / anticipated / streaming strips start collapsed; mounting them hidden fired three
 // API requests (and ~15 cold provider calls) on every Home load. Mount each on first open, then keep it.
 const [opened, setOpened] = useState<{ trailers: boolean; anticipated: boolean; leaving: boolean }>({ trailers: false, anticipated: false, leaving: false });
 const [showLeavingSoon, setShowLeavingSoon] = useState<boolean>(false);
 const [trailersCount, setTrailersCount] = useState<number | null>(null);
 const [anticipatedCount, setAnticipatedCount] = useState<number | null>(null);
 const [streamingSummary, setStreamingSummary] = useState<StreamingRadarSummary | null>(null);
 useEffect(() => {
  setOpened((o) => (o.trailers === (o.trailers || showTrailers) && o.anticipated === (o.anticipated || showAnticipated) && o.leaving === (o.leaving || showLeavingSoon))
    ? o
    : { trailers: o.trailers || showTrailers, anticipated: o.anticipated || showAnticipated, leaving: o.leaving || showLeavingSoon });
 }, [showTrailers, showAnticipated, showLeavingSoon]);

 const handleToggleTastePulse = () => {
  setShowTastePulse(prev => !prev);
 };

 /** Shelves open one at a time: opening one closes the others; tapping the open one closes it. */
 const openShelf = (key: 'trailers' | 'anticipated' | 'leaving' | 'taste') => {
  const isOpen = key === 'trailers' ? showTrailers : key === 'anticipated' ? showAnticipated : key === 'leaving' ? showLeavingSoon : showTastePulse;
  setShowTrailers(!isOpen && key === 'trailers');
  setShowAnticipated(!isOpen && key === 'anticipated');
  setShowLeavingSoon(!isOpen && key === 'leaving');
  setShowTastePulse(!isOpen && key === 'taste');
 };

 const handleCloseTastePulse = () => {
  setShowTastePulse(false);
 };

 const handleToggleTrailers = () => {
  setShowTrailers(prev => !prev);
 };

 const handleCloseTrailers = () => {
  setShowTrailers(false);
 };

 const handleToggleAnticipated = () => {
  setShowAnticipated(prev => !prev);
 };

 const handleCloseAnticipated = () => {
  setShowAnticipated(false);
 };

 const handleToggleLeavingSoon = () => {
  setShowLeavingSoon(prev => !prev);
 };

 const handleCloseLeavingSoon = () => {
  setShowLeavingSoon(false);
 };

 // 1-minute ticker for live remaining-time countdown display
 // Skips ticks while the tab is hidden and catches up the moment it is visible again.
 useEffect(()=>{
  const tick=()=>{ if(!document.hidden) setClockTick(t=>t+1); };
  const ticker=setInterval(tick,60000);
  document.addEventListener('visibilitychange',tick);
  return()=>{ clearInterval(ticker); document.removeEventListener('visibilitychange',tick); };
 },[]);

 // 1-hour periodic auto-refresh timer to seamlessly refresh stale catalog data
 // (a hidden tab doesn't refetch; it refreshes when it becomes visible if an hour has passed)
 useEffect(()=>{
  let last=Date.now();
  const refresh=()=>{ if(document.hidden||Date.now()-last<60*60*1000)return; last=Date.now(); setForceNonce(n=>n+1); };
  const hourly=setInterval(refresh, 5*60*1000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{ clearInterval(hourly); document.removeEventListener('visibilitychange',refresh); };
 },[]);

 const [tasteSummaryNote, setTasteSummaryNote] = useState<string>('');

 function handleRecFeedback(titleId: string, signal: string, nextSuggestion?: Title | null) {
  if (signal === 'not_interested' || signal === 'already_seen' || signal === 'snooze') {
   setPersonalRecs(prev => {
    const idx = prev.findIndex(r => r.title.id === titleId);
    if (idx < 0) return prev;
    const copy = [...prev];
    if (nextSuggestion) {
     copy[idx] = {
      title: nextSuggestion,
      reason: {
       reasonType: 'genre_affinity',
       reasonText: 'Fresh pick based on your updated taste',
       matchScore: 78,
       sharedSignals: nextSuggestion.genres?.slice(0, 2) || []
      }
     };
    } else {
     copy.splice(idx, 1);
    }
    return copy;
   });
  }
 }

 useEffect(()=>{
  const controller=new AbortController();
  const localExcludes = getLocalExcludedIds();
  const excludeQuery = localExcludes.length > 0 ? `?exclude=${encodeURIComponent(localExcludes.join(','))}` : '';

  api<{recommendations:RecommendedMovieWithReason[]}>(`/recommendations/personalized${excludeQuery}`,'GET',undefined,controller.signal)
   .then(r=>setPersonalRecs(r.recommendations||[])).catch(()=>{});

  if (user) {
   api<{ liked: Array<{ featureValue: string }>; suppressed: Array<{ featureValue: string }> }>('/feedback/summary', 'GET', undefined, controller.signal)
    .then(s => {
     if (s?.liked && s.liked.length > 0) {
      setTasteSummaryNote(`Leaning into ${s.liked[0].featureValue} for you`);
     } else if (s?.suppressed && s.suppressed.length > 0) {
      setTasteSummaryNote(`Showing less ${s.suppressed[0].featureValue.toLowerCase()}`);
     } else {
      setTasteSummaryNote('');
     }
    })
    .catch(()=>{});
  } else {
   setTasteSummaryNote('');
  }

  return()=>controller.abort();
 },[user,ratedCount]);

 useEffect(()=>{const timer=setTimeout(()=>setDebounced(search),350);return()=>clearTimeout(timer);},[search]);
 useEffect(()=>{setPage(1);},[media,genre,collection,debounced,calendar,filterYear,filterRating,filterSort,selectedLang]);

 // Track M2: Fetch regional cinema spotlight
 useEffect(()=>{
  if(calendar||debounced)return;
  const controller=new AbortController();
  api<CatalogResponse>('/catalog?media=movie&collection=top&language=hi','GET',undefined,controller.signal)
   .then(res=>{if(res?.items)setRegionalTitles(res.items.slice(0,8));})
   .catch(()=>{});
  return()=>controller.abort();
 },[calendar,debounced]);

 // Genre list with 1-hour storage cache
 useEffect(()=>{
  const cached=getCachedGenres(media);
  if(cached && genreRetry===0){
   setGenreList(cached.genres);
   setGenreLoading(false);
   setGenreError('');
   return;
  }
  const controller=new AbortController();
  setGenreError('');setGenreList([]);setGenreLoading(true);
  api<{genres:string[]}>(`/genres?media=${media}`,'GET',undefined,controller.signal)
   .then(x=>{
    setGenreList(x.genres);
    setCachedGenres(media,x.genres);
   })
   .catch(e=>{if(e.name!=='AbortError')setGenreError(e.message||'Genres could not be loaded.');})
   .finally(()=>{if(!controller.signal.aborted)setGenreLoading(false);});
  return()=>controller.abort();
 },[media,genreRetry]);

 // Movie Catalog with 1-hour browser storage cache
 useEffect(()=>{
  const controller=new AbortController();
  const params=new URLSearchParams({media,collection:calendar?'upcoming':collection,page:String(page)});
  if(debounced.trim())params.set('query',debounced.trim());
  else if(genre)params.set('genre',genre);
  if(filterYear)params.set('year',filterYear);
  if(filterRating)params.set('minRating',filterRating);
  if(filterSort)params.set('sortBy',filterSort);
  if(selectedLang)params.set('language',selectedLang);

  const cacheKey=params.toString();
  const cached=getCachedCatalog(cacheKey);

  // If valid cache exists (< 1 hr) and no manual forced reload requested:
  const isCacheGridComplete = Boolean(
    cached && (!cached.data?.items || (page === 1 ? (cached.data.items.length >= 24 || cached.data.items.length % 6 === 0 || (cached.data.totalPages <= 1 && cached.data.items.length < 24)) : true))
  );

  if(cached && !cached.isExpired && retry===0 && forceNonce===0 && isCacheGridComplete){
   if(page===1){
    setItems(cached.data.items);
    setMeta(cached.data);
   }else{
    setItems(prev=>[...prev,...cached.data.items.filter(x=>!prev.some(p=>p.id===x.id))]);
   }
   setPages(cached.data.totalPages);
   setLoading(false);
   setError('');
   setCacheMeta({cachedAt:cached.cachedAt,fromCache:true});
   return;
  }

  // If cached data exists (even if stale/expired), render immediately while fetching fresh data in background
  if(cached && page===1 && isCacheGridComplete){
   setItems(cached.data.items);
   setMeta(cached.data);
   setPages(cached.data.totalPages);
  } else if (page === 1 && (!cached || !isCacheGridComplete)) {
   setItems([]);
  }

  setLoading(true);setError('');setPartialError('');if(page===1&&!cached)setMeta(null);
  api<CatalogResponse>(`/catalog?${params}`,'GET',undefined,controller.signal)
   .then(data=>{
    if(controller.signal.aborted)return;
    if(!Array.isArray(data.items))throw new Error('Catalog data is unavailable.');
    setItems(prev=>page===1?data.items:[...prev,...data.items.filter(x=>!prev.some(p=>p.id===x.id))]);
    setPages(data.totalPages);
    setMeta(data);
    setCachedCatalog(cacheKey,data);
    setCacheMeta({cachedAt:Date.now(),fromCache:false});

    // Ironclad 24-slot grid fill guarantee: If page 1 has fewer than 24 items and multiple pages exist, top up remaining slots from page 2
    if (page === 1 && data.items.length < 24 && data.totalPages > 1 && !debounced.trim()) {
      const topUpParams = new URLSearchParams(params);
      topUpParams.set('page', '2');
      api<CatalogResponse>(`/catalog?${topUpParams}`, 'GET', undefined, controller.signal)
        .then(p2Data => {
          if (controller.signal.aborted || !p2Data?.items) return;
          setItems(current => {
            if (current.length >= 24) return current;
            const combined = [...current];
            for (const item of p2Data.items) {
              if (combined.length >= 24) break;
              if (!combined.some(x => x.id === item.id)) combined.push(item);
            }
            setCachedCatalog(cacheKey, { ...data, items: combined });
            return combined;
          });
        })
        .catch(() => {});
    }
   })
   .catch(e=>{
    if(e.name!=='AbortError'){
     if(page===1 && (!cached || cached.isExpired)) setError(e.message);
     else setPartialError(e.message);
    }
   })
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[media,genre,collection,debounced,page,calendar,retry,forceNonce,filterYear,filterRating,filterSort,selectedLang]);

 const spotlight=!calendar&&!debounced&&!genre&&media==='all'&&collection==='trending'&&!filterYear&&!filterRating;
 const nowPlaying=!calendar&&!debounced&&collection==='now-playing';
 const searchActive=!!debounced.trim();
 const advancedActive=!!(filterYear||filterRating||filterSort);
 const currentYear=new Date().getFullYear();

 function resetAdvanced(){setFilterYear('');setFilterRating('');setFilterSort('');}
 function handleManualRefresh(){setForceNonce(n=>n+1);setRetry(r=>r+1);}
 function handleToggleNowPlaying(){
  if (collection === 'now-playing') {
   setCollection('trending');
   setMedia(m => (m === 'movie' ? 'all' : m));
  } else {
   setCollection('now-playing');
   setMedia('movie');
   if (typeof window !== 'undefined' && window.scrollY > 120) {
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
   }
  }
 }

 return <>
 {spotlight&&items.length>0&&<Hero titles={items.slice(0,5)}/>}
 {/* Keep the spotlight's place while the catalog loads, and explain it if the catalog is down,
     so the page never opens on a jumble of empty rails. */}
 {spotlight&&items.length===0&&(error
  ?<HeroFallback message={error} busy={loading} onRetry={()=>setRetry(n=>n+1)}/>
  :loading?<HeroSkeleton/>:null)}

 {/* Feature 5: In Theaters Now banner */}
 {nowPlaying && (loading && page === 1 || items.length > 0) && (
  <InTheatersBanner
   titles={items.filter(t => t.mediaType === 'movie').slice(0, 6)}
   loading={loading && page === 1 && items.length === 0}
   onOpen={openTitle}
   onFindTheaters={() => setShowTheatersModal(true)}
   onExit={handleToggleNowPlaying}
  />
 )}

  {spotlight && <WrappedTeaser />}

  {/* Shortcut row: shelves open one at a time under it; actions switch the view or open a dialog. */}
  {!calendar && !searchActive && (
    <QuickRail
      active={showTrailers ? 'trailers' : showAnticipated ? 'anticipated' : showLeavingSoon ? 'leaving' : showTastePulse ? 'taste' : null}
      onToggle={openShelf}
      counts={{ trailers: trailersCount, anticipated: anticipatedCount, streaming: streamingSummary, taste: personalRecs.length }}
      nowPlaying={collection === 'now-playing'}
      onToggleNowPlaying={handleToggleNowPlaying}
      onNearby={() => setShowTheatersModal(true)}
      onOpeningCall={() => window.dispatchEvent(new CustomEvent('cinepulse:navigate', { detail: { view: 'predictions' } }))}
    />
  )}

  {/* Signal 1: Your Pulse — Personalized Recommendations Strip (default hidden, toggled via capsule) */}
  {!calendar && !searchActive && (
    <div
      className={`trailers-section-animated ${showTastePulse ? 'is-expanded' : 'is-collapsed'}`}
      aria-hidden={!showTastePulse}
    >
      <div className="trailers-section-animated-inner">
        <ShelfPanel
          tone="mint"
          icon={<Dna size={19} />}
          title="Taste Pulse"
          subtitle={tasteSummaryNote || (user ? 'Picks shaped by your ratings, saves and feedback' : 'Rate or save a few titles to tune these picks')}
          label="Taste Pulse picks"
          onClose={handleCloseTastePulse}
          active={showTastePulse}
          empty={personalRecs.length === 0 ? 'Rate, save or react to a few titles and your picks will appear here.' : undefined}
        >
          {personalRecs.filter((r, i, all) => all.findIndex(x => x.title.id === r.title.id) === i).map((rec, i) => (
            <PersonalRecCard
              key={`rec-${rec.title.id}`}
              rec={rec}
              index={i}
              onOpen={openTitle}
              onFeedback={handleRecFeedback}
            />
          ))}
        </ShelfPanel>
      </div>
    </div>
  )}

  {/* Step 2: Trending Trailers Row (from trailer_stats velocity, default hidden, toggled via quick-action) */}
  {!calendar && !searchActive && (
    <div
      className={`trailers-section-animated ${showTrailers ? 'is-expanded' : 'is-collapsed'}`}
      aria-hidden={!showTrailers}
    >
      <div className="trailers-section-animated-inner">
        {(showTrailers || opened.trailers) && <TrendingTrailersStrip open={showTrailers} onOpen={openTitle} onClose={handleCloseTrailers} onCountLoaded={setTrailersCount} />}
      </div>
    </div>
  )}

  {/* Task 1: Most Anticipated Row (live Trakt + TMDB upcoming, default hidden, toggled via quick-action) */}
  {!calendar && !searchActive && (
    <div
      className={`trailers-section-animated ${showAnticipated ? 'is-expanded' : 'is-collapsed'}`}
      aria-hidden={!showAnticipated}
    >
      <div className="trailers-section-animated-inner">
        {(showAnticipated || opened.anticipated) && <MostAnticipatedStrip open={showAnticipated} onOpen={openTitle} onClose={handleCloseAnticipated} onCountLoaded={setAnticipatedCount} />}
      </div>
    </div>
  )}

  {/* Task 2: Live OTT Streaming Radar & Verified Expiries (default hidden, toggled via quick-action) */}
  {!calendar && !searchActive && (
    <div
      className={`trailers-section-animated ${showLeavingSoon ? 'is-expanded' : 'is-collapsed'}`}
      aria-hidden={!showLeavingSoon}
    >
      <div className="trailers-section-animated-inner">
        {(showLeavingSoon || opened.leaving) && <LeavingSoonStrip open={showLeavingSoon} onOpen={openTitle} onClose={handleCloseLeavingSoon} onCountLoaded={setStreamingSummary} />}
      </div>
    </div>
  )}

  {/* Top 10 rail (trending order) — only on the default Discover spotlight view */}
  {spotlight && <RecentlyViewedRail />}
  {spotlight && config?.mode !== 'demo' && <BuzzingRail />}
  {spotlight && items.length >= 10 && <TopTenRail titles={items} />}

  {/* Track M2: Regional Cinema Spotlight */}
  {!calendar && !searchActive && !nowPlaying && config?.mode !== 'demo' && regionalTitles.length > 0 && (
    <section className="regional-spotlight-section section">
      <div className="section-heading">
        <div>
          <span className="eyebrow">REGIONAL SPOTLIGHT</span>
          <h2>Indian Cinema & Regional Highlights</h2>
          <p className="muted">Celebrating standout Hindi, Tamil, Telugu, Malayalam & Kannada stories.</p>
        </div>
      </div>
      <ShelfScroller className="discovery-horizontal-scroll" label="Regional highlights">
        {regionalTitles.map((title, i) => (
          <div key={`regional-${title.id}`} className="pl-shelf-item">
            <Poster title={title} index={Math.min(i, 10)} />
          </div>
        ))}
      </ShelfScroller>
    </section>
  )}

 <section className={`discovery-section section ${calendar?'calendar-section':''}`}>
  <div className="section-heading">
   <div>
    <span className="eyebrow">{calendar?'MARK THE DATE':searchActive?'THE SEARCH PARTY':nowPlaying?'NOW PLAYING':'THE DISCOVERY EDIT'}</span>
    <h1 className={spotlight?'section-title':''}>{calendar?'Great stories, coming soon.':searchActive?`Results for "${debounced}"`:nowPlaying?'In cinemas right now.':spotlight?'Find your next obsession.':'A world worth getting lost in.'}</h1>
    {calendar&&<p className="muted">Loaded release pages, not an exhaustive calendar.</p>}
    {!calendar&&items.length>=4&&<div className="discovery-actions"><SurpriseMe titles={items}/></div>}
   </div>
   <span className="section-aside">
    <span className="mini-dot"/>
    {config?.mode==='demo'?'CURATED CONCEPT COLLECTION':config?.health?.status==='verified'?'TMDB · VERIFIED REACHABLE':'TMDB · STATUS UNKNOWN'}
    {cacheMeta && (
     <span className="catalog-sync-indicator" title="Movie catalog cached in browser storage to protect API keys. Auto-refreshes every 1 hour.">
      <Clock size={10} style={{verticalAlign:'middle'}}/>
      {cacheMeta.fromCache ? `Cached (${formatCacheAge(cacheMeta.cachedAt).ageText})` : 'Synced'} · Refresh in {formatCacheAge(cacheMeta.cachedAt).remainingMinutes}m
      <button 
       className="catalog-sync-btn" 
       onClick={handleManualRefresh} 
       title="Refresh movie catalog now"
       aria-label="Refresh movie catalog now"
      >
       <RotateCcw size={10}/>
      </button>
     </span>
    )}
   </span>
  </div>

  {/* Primary filter bar */}
  <div className="filter-bar">
   <div className="segmented glass">{[['all','Everything',Compass],['movie','Movies',Film],['tv','Series',Tv]].map(([id,label,Icon])=>{const I=Icon as typeof Film;return <button key={id as string} onClick={()=>{setMedia(id as string);setGenre('');}} className={media===id?'active':''}><I size={15}/>{label as string}</button>;})}</div>
   <div className="filter-selects">
    <label><SlidersHorizontal size={15}/><select aria-label="Filter by genre" value={genre} disabled={searchActive||genreLoading} onChange={e=>setGenre(e.target.value)}>
     <option value="">{genreLoading?'Loading moods…':'All moods'}</option>
     {genreList.map(g=><option key={g}>{g}</option>)}
    </select></label>
    {!calendar&&<label><select aria-label="Collection" value={collection} onChange={e=>setCollection(e.target.value)}>
     <option value="trending">{config?.mode==='demo'?'Curated picks':'Trending this week'}</option>
     <option value="now-playing">🎬 In Theaters Now</option>
     <option value="upcoming">Coming soon</option>
     <option value="top">{config?.mode==='demo'?'All concept titles':'Top rated'}</option>
    </select></label>}
    {/* Feature 4: Advanced filter toggle */}
    <button className={`button secondary small ${advancedActive?'active-filter':''}`} onClick={()=>setShowAdvanced(s=>!s)} aria-pressed={showAdvanced} title="Advanced filters">
     <SlidersHorizontal size={14}/>{advancedActive?'Filtered':'Advanced'}
    </button>
    {advancedActive&&<button className="icon" onClick={resetAdvanced} title="Clear advanced filters" aria-label="Clear filters"><RotateCcw size={14}/></button>}
   </div>
  </div>

  {/* Track M2: Language Filter Chips */}
  {!calendar && !searchActive && (
    <div className="language-filter-bar" role="group" aria-label="Filter by language">
      <span className="language-filter-label">Language</span>
      {LANGUAGES.map(lang => (
        <button
          key={lang.code}
          type="button"
          className={`language-chip ${selectedLang === lang.code ? 'active' : ''}`}
          onClick={() => setSelectedLang(lang.code)}
          aria-pressed={selectedLang === lang.code}
        >
          {lang.label}
        </button>
      ))}
    </div>
  )}

  {/* Feature 4: Advanced filter panel */}
  {showAdvanced&&(
   <div className="advanced-filters glass">
    <div className="advanced-filter-title"><SlidersHorizontal size={14}/> Advanced Filters <small className="muted">(combined with genre/collection above)</small></div>
    <div className="advanced-filter-row">
     <label>
      Year
      <select value={filterYear} onChange={e=>setFilterYear(e.target.value)} disabled={searchActive}>
       <option value="">Any year</option>
       {Array.from({length:currentYear-1979},(_,i)=>{const y=currentYear-i;return <option key={y} value={y}>{y}</option>;}).concat(
        Array.from({length:20},(_,i)=>{const y=currentYear+1+i;return <option key={y} value={y}>{y}</option>;}).reverse()
       )}
      </select>
     </label>
     <label>
      Min Rating
      <select value={filterRating} onChange={e=>setFilterRating(e.target.value)} disabled={searchActive}>
       <option value="">Any rating</option>
       {[9,8,7,6,5].map(r=><option key={r} value={r}>★ {r}+</option>)}
      </select>
     </label>
     <label>
      Sort By
      <select value={filterSort} onChange={e=>setFilterSort(e.target.value)} disabled={searchActive}>
       <option value="">Default</option>
       <option value="popularity.desc">Most Popular</option>
       <option value="vote_average.desc">Highest Rated</option>
       <option value="primary_release_date.desc">Newest First</option>
       <option value="primary_release_date.asc">Oldest First</option>
       <option value="revenue.desc">Highest Revenue</option>
      </select>
     </label>
    </div>
    {searchActive&&<p className="muted" style={{fontSize:12,marginTop:8}}>Advanced filters are unavailable while a search is active.</p>}
   </div>
  )}

  {genreError&&<ErrorBox message={`Mood filters are unavailable right now. ${genreError}`} retry={()=>setGenreRetry(n=>n+1)}/>}
  {searchActive&&<p className="filter-hint">Search covers the selected media type. Genre filtering is unavailable while searching. <button className="text-link" onClick={()=>setGenre('')}>Clear genre</button></p>}
  {!searchActive&&genre&&<p className="filter-hint">Showing the selected mood within the current collection.</p>}
  <CatalogNotice meta={meta} loaded={items.length} calendar={calendar} search={debounced}/>

  {error?<ErrorBox message={error} retry={()=>setRetry(n=>n+1)}/>:loading&&page===1?<div className="poster-grid" aria-busy="true">{Array.from({length:24},(_,i)=><div className="pl-skel-poster-card" key={i} style={{animationDelay:`${Math.min(i,12)*40}ms`}}><div className="skeleton poster-skeleton"/><div className="ex-skel ex-skel-line"/><div className="ex-skel ex-skel-line short"/></div>)}</div>:items.length===0?<Empty title="Nothing on this screen. Yet." icon={Clapperboard}>Try another title, mood, media type, or clear the advanced filters.</Empty>:calendar?<ReleaseCalendar items={items} onOpen={openTitle}/>:<div className="poster-grid">{items.map((title,i)=><Poster key={`poster-${title.id}-${i}`} title={title} index={i}/>)}</div>}
  {partialError&&<ErrorBox message={`More results could not be loaded. ${partialError}`} retry={()=>setRetry(n=>n+1)}/>}
  {page<pages&&!error&&<div className="load-more"><button className="button secondary" disabled={loading} onClick={()=>setPage(n=>n+1)}>{loading?'Loading…':'Discover more'} <ArrowDown size={16}/></button></div>}
 </section>

 {!calendar&&!searchActive&&!nowPlaying&&<section className="editorial-grid section"><div className="editorial-note"><div className="eyebrow mint"><Activity size={14}/> AHEAD OF THE CURVE</div><h2>Everyone has a take.<br/><em>Make yours count.</em></h2><p>Save your prediction before opening night. See what the community thinks—and exactly how much evidence there is.</p><button className="text-link" onClick={()=>items[0]&&openTitle(items[0].id,'pulse')}>Explore a forecast <ArrowRight size={17}/></button></div><div className="glass editorial-card"><Sparkles size={26}/><h3>Big atmosphere.<br/>Zero made-up hype.</h3><p>No imaginary trailer views. No mysterious AI percentages. Just catalog facts, real account votes, and a little cinematic intuition.</p><span className="outline-pill">BUILT FOR THE CURIOUS</span></div></section>}

 {showTheatersModal && <NearbyTheatersModal onClose={() => setShowTheatersModal(false)} />}
 </>;
}

/** Shorten text at a word boundary and mark the cut, instead of slicing mid-word. */
function clipAtWord(text: string | null | undefined, max: number): string {
 const clean = (text || '').trim();
 if (clean.length <= max) return clean;
 const cut = clean.slice(0, max);
 const lastSpace = cut.lastIndexOf(' ');
 return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.\-–—]+$/, '')}…`;
}

const SPOTLIGHT_INTERVAL = 6000;

function HeroSkeleton(){
 return <section className="hero hero-placeholder" aria-busy="true" aria-label="Loading the spotlight">
  <div className="hero-placeholder-body">
   <span className="hp-line hp-chip"/>
   <span className="hp-line hp-title"/>
   <span className="hp-line hp-title hp-short"/>
   <span className="hp-line hp-text"/>
   <span className="hp-line hp-text hp-short"/>
   <div className="hp-actions"><span className="hp-line hp-btn"/><span className="hp-line hp-btn"/></div>
   <div className="hp-pills" aria-hidden="true"><span className="hp-line"/><span className="hp-line"/><span className="hp-line"/><span className="hp-line"/><span className="hp-line"/></div>
  </div>
  <span className="hp-line hp-aside" aria-hidden="true"/>
 </section>;
}

function HeroFallback({message,busy,onRetry}:{message:string;busy:boolean;onRetry:()=>void}){
 return <section className="hero hero-placeholder is-error" role="alert">
  <div className="hero-placeholder-body">
   <span className="hero-fallback-icon"><Clapperboard size={22}/></span>
   <h2>The movie catalog didn’t load</h2>
   <p>{message||'The catalog provider did not answer in time.'} Your library and predictions are safe; this is only the film list.</p>
   <button className="button primary" onClick={onRetry} disabled={busy}>
    <RotateCcw size={15} className={busy?'spin':undefined}/> {busy?'Trying again…':'Try again'}
   </button>
  </div>
 </section>;
}

/**
 * The spotlight title: the clear-logo when there is one, else the text title. Both sit in one grid
 * cell, so swapping is a crossfade in place, never a jump. A slide waits briefly for its logo
 * (already preloaded most of the time) before falling back to text, so text doesn't flash first.
 */
function HeroTitle({ t }: { t: Title }) {
 const { logo, state, broken } = useTitleLogo(t.id, t.title);
 return (
  <div className={`hero-title-stack is-${state}`}>
   {/* Styled as the hero's h1, but announced as a level-2 heading: the page heading is the one h1. */}
   <h1 aria-level={2} className="hero-title-text">{t.title}</h1>
   {logo && (
    <span className="hero-logo-box" aria-hidden="true">
     <img src={logo} alt="" onError={broken} />
    </span>
   )}
  </div>
 );
}

// Whether the last thing the visitor did was Tab-key navigation (not a click, tap or Escape): only
// then does focus inside the spotlight pause it. A dialog closing hands focus back to its opener,
// which the browser treats as keyboard focus, and used to leave the spotlight paused.
let tabbing = false;
if (typeof window !== 'undefined') {
 window.addEventListener('keydown', (e) => { tabbing = e.key === 'Tab'; }, true);
 window.addEventListener('pointerdown', () => { tabbing = false; }, true);
}

function Hero({titles}:{titles:Title[]}){
 const [index, setIndex] = useState(0);
 const [isHovered, setIsHovered] = useState(false);
 const [isFocused, setIsFocused] = useState(false);
 const [tabHidden, setTabHidden] = useState(false);
 const [isManuallyPaused, setIsManuallyPaused] = useState(false);
 const prefersReduced = useReducedMotion();

 const count = titles.length;
 const safeIndex = count > 0 ? ((index % count) + count) % count : 0;
 const t = titles[safeIndex];
 const {save, library, openTitle, busyIds} = useApp();
 const saved = t ? library.some(e => e.title.id === t.id) : false;

 // Tint the whole page with the spotlight film's colour (registered custom properties on
 // :root transition smoothly as the carousel rotates — see .page-ambient in globals.css).
 const pageAmbient = useAmbientColor(t?.poster || t?.backdrop);
 useEffect(() => {
  if (!pageAmbient) return;
  const [r, g, b] = pageAmbient.split(' ');
  const root = document.documentElement;
  root.style.setProperty('--pa-r', r);
  root.style.setProperty('--pa-g', g);
  root.style.setProperty('--pa-b', b);
 }, [pageAmbient]);

 // Fetch every spotlight logo up front (the current one first), so slides change straight to
 // their logo instead of showing the plain title while it loads.
 useEffect(() => {
  if (!titles.length) return;
  void loadTitleLogo(titles[0].id, titles[0].title);
  const rest = () => titles.slice(1).forEach((x) => void loadTitleLogo(x.id, x.title));
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(rest, { timeout: 1500 }); else window.setTimeout(rest, 400);
 }, [titles]);

 // Pauses: the pause button, a mouse resting on the slide, keyboard focus inside it, a hidden tab.
 // Hover counts only for a real mouse (a tap on a phone fires "enter" but never "leave"), and focus
 // only when it's keyboard focus (clicking play/pause or an arrow used to leave the button focused,
 // so the slideshow stayed paused after pressing play).
 const isPaused = isManuallyPaused || isHovered || isFocused || tabHidden || prefersReduced;

 // Auto-rotation is driven by the active pill's CSS fill animation (GPU, no timers): when it
 // ends the next slide shows; pausing simply pauses the animation, so progress is kept.
 const advance = () => setIndex(i => (i + 1) % count);

 useEffect(() => {
  const handleVisibility = () => setTabHidden(document.hidden);
  document.addEventListener('visibilitychange', handleVisibility);
  return () => document.removeEventListener('visibilitychange', handleVisibility);
 }, []);
 // Opening a title covers the hero with a dialog, so "pointer leave" never fires: forget the hover.
 const openFromHero = (id: string, tab?: 'pulse') => { setIsHovered(false); setIsFocused(false); openTitle(id, tab); };

 if (!t) return null;

 const handlePrev = () => setIndex(i => (i - 1 + count) % count);
 const handleNext = () => setIndex(i => (i + 1) % count);
 const handleSelect = (idx: number) => setIndex(idx);

 return (
  <section
   className="hero"
   aria-label="Featured title"
   aria-roledescription="carousel"
   onPointerEnter={e => { if (e.pointerType === 'mouse') setIsHovered(true); }}
   onPointerLeave={() => setIsHovered(false)}
   onFocusCapture={() => { if (tabbing) setIsFocused(true); }}
   onBlurCapture={e => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsFocused(false);
   }}
  >
   <div className={`hero-art ${!isPaused && !prefersReduced ? 'hero-art-animated' : ''}`} key={`hero-art-${t.id}`} style={t.backdrop || t.poster ? { backgroundImage: `url("${t.backdrop || t.poster}")` } : undefined} />
   <div className="hero-overlay" />
   <div className="hero-top">
    <span className="glass hero-eyebrow">
     <Sparkles size={12} />
     {t.source === 'demo' ? 'THE CONCEPT SPOTLIGHT' : 'IN THE SPOTLIGHT'}
    </span>
    <span className="hero-counter">
     0{safeIndex + 1} <span>/ 0{titles.length}</span>
    </span>
   </div>
   <div className="hero-content" key={`hero-content-${t.id}`}>
    <div className="hero-tags">
     <span>{kindLabel(t)}</span>
     <i />
     {t.genres.slice(0, 2).join(' · ')}
     <i />
     {t.releaseDate?.slice(0, 4) || 'TBA'}
     {t.voteAverage && t.voteCount > 0 ? <><i /><span className="hero-rating"><Star size={12} fill="currentColor" /> {t.voteAverage.toFixed(1)}</span></> : null}
    </div>
    <HeroTitle t={t} />
    <p className="hero-tagline">{t.tagline || clipAtWord(t.overview, 170)}</p>
    <div className="hero-actions">
     <button className="button primary" onClick={() => openFromHero(t.id)}>
      Explore {t.mediaType === 'tv' ? 'series' : 'film'} <ArrowUpRight size={17} />
     </button>
     <button className="button glass" onClick={() => save(t)} disabled={busyIds.has(t.id)}>
      {saved ? <Check size={17} /> : <Bookmark size={17} />} {saved ? 'In your library' : 'Watchlist'}
     </button>
    </div>
    <div className="hero-release">
     <CalendarDays size={14} />
     {t.status === 'upcoming' ? 'Expected ' : t.status === 'released' ? 'Released ' : ''}
     {dateLabel(t.releaseDate)}
     {t.source === 'demo' && <span>· Fictional release</span>}
    </div>
   </div>
   <aside className="hero-pulse glass">
    <div className="pulse-mini-header">
     <span className="signal-icon"><Activity size={19} /></span>
     <span>THE OPENING CALL<small>Community-powered foresight</small></span>
     <ArrowUpRight size={17} />
    </div>
    <h3>The next big thing?<br /><span>You tell us.</span></h3>
    <p>A forecast is an opinion.<br />Let's make the evidence visible.</p>
    <button onClick={() => openFromHero(t.id, 'pulse')}>
     Make your call <ArrowRight size={17} />
    </button>
   </aside>
   <div className="hero-bottom">
    <div className="hero-progress-nav" role="tablist" aria-label="Spotlight slide selection">
     {titles.map((title, i) => {
      const isActive = i === safeIndex;
      const isPassed = i < safeIndex;
       return (
        <button
         key={`hero-pill-${title.id || i}-${i}`}
         type="button"
        role="tab"
        aria-selected={isActive}
        aria-label={`Slide ${i + 1} of ${titles.length}: ${title.title}`}
        title={`${title.title} (${i + 1}/${titles.length})`}
        className={`hero-progress-pill ${isActive ? 'active' : ''}`}
        onClick={() => handleSelect(i)}
       >
        {isActive ? (
         <span
          key={`bar-${safeIndex}`}
          className="hero-progress-bar is-running"
          style={{
           animationDuration: `${SPOTLIGHT_INTERVAL}ms`,
           animationPlayState: isPaused || count <= 1 ? 'paused' : 'running',
          }}
          onAnimationEnd={advance}
         />
        ) : (
         <span className="hero-progress-bar" style={{ width: isPassed ? '100%' : '0%', opacity: isPassed ? 1 : 0 }} />
        )}
       </button>
      );
     })}
    </div>
    <span className="hero-quote">Cinema, ahead of the curve.</span>
    <div className="hero-controls">
     <button
      type="button"
      className="icon glass hero-pause-btn"
      onClick={() => setIsManuallyPaused(p => !p)}
      aria-label={isManuallyPaused ? "Resume spotlight auto-rotation" : "Pause spotlight auto-rotation"}
      title={isManuallyPaused ? "Resume auto-advance" : "Pause auto-advance"}
     >
      {isManuallyPaused ? <Play size={13} fill="currentColor" /> : <Pause size={13} />}
     </button>
     <button
      type="button"
      className="icon glass"
      onClick={handlePrev}
      aria-label="Previous spotlight"
      title="Previous spotlight"
     >
      <ChevronLeft size={17} />
     </button>
     <button
      type="button"
      className="icon glass"
      onClick={handleNext}
      aria-label="Next spotlight"
      title="Next spotlight"
     >
      <ChevronRight size={17} />
     </button>
    </div>
   </div>
  </section>
 );
}

