/**
 * Server-rendered title page (/film/[slug], /tv/[slug]): readable without JavaScript, shareable,
 * and indexable. The interactive view (forecasts, community, journal) opens in the app.
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { cache, Suspense } from 'react';
import { headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';
import { titleById } from '@/lib/catalog';
import { defaultRegion, titleExtras, type TitleExtras } from '@/lib/titleExtras';
import { idFromSlug, titlePath } from '@/lib/slug';
import type { Title } from '@/lib/types';
import { canAddToCalendar, googleCalendarUrl } from '@/lib/calendar';
import { reminderEligible } from '@/lib/releaseDates';
import { ArrowUpRight, CalendarDays, CalendarPlus, ChevronRight, Clapperboard, Clock, ExternalLink, Film, Play, Sparkles, Star, Tv } from 'lucide-react';
import './title-page.css';

// generateMetadata and the page both need the title: one TMDB lookup per request, not two.
const loadTitle = cache((id: string) => titleById(id));
const loadExtras = cache((id: string, region: string) => titleExtras(id, region));

async function load(kind: 'film' | 'tv', slug: string): Promise<Title> {
  const id = idFromSlug(kind, slug);
  if (!id) notFound();
  try {
    return await loadTitle(id);
  } catch (error) {
    // Only a real "no such title" is a 404. A brief TMDB hiccup gets one quick retry, then an error
    // page (a 5xx), so search engines and visitors aren't told a real title doesn't exist.
    if ((error as { status?: number })?.status === 404) notFound();
    try {
      return await titleById(id);
    } catch (retryError) {
      if ((retryError as { status?: number })?.status === 404) notFound();
      throw retryError;
    }
  }
}

/** The viewer's country (Vercel geo header), else the catalogue region. */
async function viewerRegion(): Promise<string> {
  const country = (await headers()).get('x-vercel-ip-country')?.toUpperCase();
  return country && /^[A-Z]{2}$/.test(country) ? country : defaultRegion();
}

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

/** Clear-logo art (Fanart.tv / TMDB) in place of the text title, keeping the name as alt text. */
async function HeroTitle({ t, region }: { t: Title; region: string }) {
  const x = await loadExtras(t.id, region);
  if (!x.logo) return <h1 className="tp-title">{t.title}</h1>;
  return <h1 className="tp-title tp-title-logo"><img src={x.logo.url} alt={t.title} /></h1>;
}

/** Certificate + IMDb / Rotten Tomatoes / Metacritic (OMDb) + Trakt watchers. */
async function RatingsRow({ t, region }: { t: Title; region: string }) {
  const x = await loadExtras(t.id, region);
  const r = x.ratings;
  const items: Array<{ key: string; label: string; value: string; href?: string; tone: string }> = [];
  if (x.certification) items.push({ key: 'cert', label: `Rated · ${x.region}`, value: x.certification, tone: 'cert' });
  if (r?.imdb != null) items.push({ key: 'imdb', label: 'IMDb', value: r.imdb.toFixed(1), href: r.imdbUrl ?? undefined, tone: 'imdb' });
  if (r?.rottenTomatoes != null) items.push({ key: 'rt', label: 'Rotten Tomatoes', value: `${r.rottenTomatoes}%`, tone: r.rottenTomatoes >= 60 ? 'fresh' : 'rotten' });
  if (r?.metacritic != null) items.push({ key: 'mc', label: 'Metacritic', value: String(r.metacritic), tone: r.metacritic >= 61 ? 'fresh' : r.metacritic >= 40 ? 'mixed' : 'rotten' });
  if (x.trakt && x.trakt.watchers > 0) items.push({ key: 'trakt', label: 'Trakt watchers', value: compact(x.trakt.watchers), href: x.trakt.url, tone: 'trakt' });
  if (!items.length) return null;
  return (
    <ul className="tp-ratings" aria-label="Ratings">
      {items.map((it) => {
        const body = <><b>{it.value}</b><small>{it.label}</small></>;
        return <li key={it.key} className={`tp-rating tp-rating-${it.tone}`}>{it.href ? <a href={it.href} target="_blank" rel="noopener noreferrer">{body}</a> : body}</li>;
      })}
    </ul>
  );
}

/** Trailer button when the title record has none but TMDB videos do. */
async function ExtrasTrailerButton({ t, region }: { t: Title; region: string }) {
  const x = await loadExtras(t.id, region);
  if (!x.trailer) return null;
  return <a className="tp-btn" href={`https://www.youtube.com/watch?v=${encodeURIComponent(x.trailer.key)}`} target="_blank" rel="noreferrer"><span className="tp-play"><Play size={11} fill="currentColor" /></span>Watch trailer</a>;
}

function ProviderRow({ label, list }: { label: string; list: NonNullable<TitleExtras['watch']>['flatrate'] }) {
  if (!list.length) return null;
  return (
    <div className="tp-watch-row">
      <small>{label}</small>
      <ul>
        {list.slice(0, 6).map((p) => (
          <li key={p.providerId} title={p.providerName}>{p.logoPath ? <img src={p.logoPath} alt={p.providerName} width={40} height={40} loading="lazy" /> : <span>{p.providerName.slice(0, 2)}</span>}</li>
        ))}
      </ul>
    </div>
  );
}

/** Where to watch in the viewer's region: TMDB (JustWatch) providers + Watchmode deep links. */
async function WhereToWatch({ t, region }: { t: Title; region: string }) {
  const w = (await loadExtras(t.id, region)).watch;
  const stream = w ? [...w.flatrate, ...w.free, ...w.ads.filter((a) => !w.free.some((f) => f.providerId === a.providerId))] : [];
  const has = Boolean(w && (stream.length || w.rent.length || w.buy.length || w.direct.length));
  return (
    <section className="tp-panel tp-section tp-watch" aria-labelledby="tp-watch-h">
      <h2 id="tp-watch-h">Where to watch <span className="tp-region">{region}</span></h2>
      {!has || !w ? (
        <p className="tp-watch-empty">Not streaming in {region} yet.</p>
      ) : (
        <>
          {w.direct.length > 0 && (
            <div className="tp-watch-direct">
              {w.direct.slice(0, 4).map((d) => (
                <a key={`${d.name}-${d.type}`} href={d.webUrl} target="_blank" rel="noopener noreferrer" className={d.type === 'sub' || d.type === 'free' ? 'is-stream' : ''}>
                  <Play size={11} fill="currentColor" />
                  <span>{d.type === 'sub' || d.type === 'free' ? 'Watch on' : d.type === 'rent' ? 'Rent on' : 'Buy on'} {d.name}</span>
                  {d.price ? <em>{d.price}</em> : null}
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
          <ProviderRow label="Stream" list={stream} />
          <ProviderRow label="Rent" list={w.rent} />
          <ProviderRow label="Buy" list={w.buy} />
        </>
      )}
      <p className="tp-watch-credit">
        {w?.link ? <a href={w.link} target="_blank" rel="noopener noreferrer">All options on JustWatch <ExternalLink size={11} aria-hidden="true" /></a> : 'Availability by JustWatch'}
        {w?.direct.length ? ' · links by Watchmode' : ''}
      </p>
    </section>
  );
}

/** TMDB recommendations, linking to their own server-rendered pages. */
async function MoreLikeThis({ t, region }: { t: Title; region: string }) {
  const items = (await loadExtras(t.id, region)).moreLikeThis.filter((m) => m.poster).slice(0, 12);
  if (items.length < 3) return null;
  return (
    <section className="tp-section">
      <h2>More like this</h2>
      <ul className="tp-more">
        {items.map((m, i) => (
          <li key={m.id} style={{ animationDelay: `${Math.min(i, 11) * 40}ms` }}>
            <Link href={titlePath(m)} prefetch={false}>
              <img src={m.poster!} alt="" loading="lazy" width={154} height={231} />
              <b>{m.title}</b>
              <small>{m.releaseDate?.slice(0, 4) || 'TBA'}{m.voteAverage ? ` · ★ ${m.voteAverage.toFixed(1)}` : ''}</small>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const origin = () => process.env.APP_ORIGIN || 'https://cinepulse.app';
const year = (t: Title) => (t.releaseDate ? t.releaseDate.slice(0, 4) : null);

export async function titleMetadata(kind: 'film' | 'tv', slug: string): Promise<Metadata> {
  const id = idFromSlug(kind, slug);
  if (!id) return { title: 'Not found — CinePulse' };
  let t: Title;
  try { t = await loadTitle(id); } catch { return { title: 'Not found — CinePulse' }; }
  const name = `${t.title}${year(t) ? ` (${year(t)})` : ''}`;
  const description = (t.overview || t.tagline || `${name} on CinePulse.`).slice(0, 200);
  const image = t.backdrop || t.poster || undefined;
  const url = `${origin()}${titlePath(t)}`;
  return {
    title: `${name} — CinePulse`,
    description,
    alternates: { canonical: url },
    openGraph: { title: name, description, url, type: t.mediaType === 'tv' ? 'video.tv_show' : 'video.movie', images: image ? [{ url: image }] : undefined },
    twitter: { card: image ? 'summary_large_image' : 'summary', title: name, description, images: image ? [image] : undefined },
  };
}

export async function TitlePage({ kind, slug }: { kind: 'film' | 'tv'; slug: string }) {
  const t = await load(kind, slug);
  const canonical = titlePath(t);
  // Wrong media type or an outdated title part → the canonical URL.
  if (`/${kind}/${decodeURIComponent(slug)}` !== canonical) permanentRedirect(canonical);
  const region = await viewerRegion();
  const live = t.source === 'tmdb';
  // Start the extras now; the sections below stream in when it resolves.
  if (live) void loadExtras(t.id, region);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': t.mediaType === 'tv' ? 'TVSeries' : 'Movie',
    name: t.title,
    description: t.overview || undefined,
    image: t.poster || undefined,
    datePublished: t.releaseDate || undefined,
    genre: t.genres,
    director: t.director ? { '@type': 'Person', name: t.director } : undefined,
    actor: t.cast.slice(0, 6).map((c) => ({ '@type': 'Person', name: c.name })),
    aggregateRating: t.voteAverage && t.voteCount ? { '@type': 'AggregateRating', ratingValue: t.voteAverage, ratingCount: t.voteCount, bestRating: 10 } : undefined,
  };
  const facts = [
    year(t),
    t.runtime ? `${t.runtime} min` : null,
    t.mediaType === 'tv' && t.seasons ? `${t.seasons} season${t.seasons === 1 ? '' : 's'}` : null,
    t.director ? `Directed by ${t.director}` : null,
  ].filter(Boolean);

  const today = new Date().toISOString().slice(0, 10);
  const upcoming = Boolean(t.releaseDate && t.releaseDate > today);
  const daysTo = upcoming && t.releaseDate ? Math.ceil((Date.parse(`${t.releaseDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : 0;
  const dateText = t.releaseDate ? new Date(`${t.releaseDate}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null;
  const runtime = t.runtime ? `${Math.floor(t.runtime / 60) ? `${Math.floor(t.runtime / 60)}h ` : ''}${t.runtime % 60}m` : null;
  const money = (n: number | null) => (n ? `$${n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : `${Math.round(n / 1e6)}M`}` : null);
  const appUrl = `/?title=${encodeURIComponent(t.id)}`;
  const trailer = t.trailerKey && /^[A-Za-z0-9_-]{6,20}$/.test(t.trailerKey) ? `https://www.youtube.com/watch?v=${encodeURIComponent(t.trailerKey)}` : null;
  const calendar = canAddToCalendar(t) && reminderEligible(t.releaseDate);
  const details: Array<[string, string | null]> = [
    ['Release', dateText],
    ['Runtime', runtime],
    ['Seasons', t.mediaType === 'tv' && t.seasons ? String(t.seasons) : null],
    ['Director', t.director],
    ['Genres', t.genres.join(', ') || null],
    ['TMDB score', t.voteAverage ? `${t.voteAverage.toFixed(1)} / 10${t.voteCount ? ` · ${t.voteCount.toLocaleString('en-IN')} votes` : ''}` : null],
    ['Budget', money(t.budget)],
    ['Box office', money(t.revenue)],
  ];

  return (
    <main id="main" className="title-page tp">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <header className="tp-hero">
        {t.backdrop && <div className="tp-backdrop" style={{ backgroundImage: `url(${t.backdrop})` }} aria-hidden="true" />}
        <div className="tp-shade" aria-hidden="true" />
        <nav className="tp-crumbs" aria-label="Breadcrumb">
          <Link href="/">CinePulse</Link> <ChevronRight size={13} aria-hidden="true" /> <Link href="/?view=explore">{t.mediaType === 'tv' ? 'Series' : 'Films'}</Link> <ChevronRight size={13} aria-hidden="true" /> <span aria-current="page">{t.title}</span>
        </nav>
        <div className="tp-head">
          {t.poster ? (
            <img className="tp-poster" src={t.poster} alt={`${t.title} poster`} width={260} height={390} />
          ) : (
            <div className="tp-poster tp-poster-empty" aria-hidden="true"><Film size={46} /></div>
          )}
          <div className="tp-info">
            <div className="tp-chips">
              <span className="tp-chip tp-chip-kind">{t.mediaType === 'tv' ? <Tv size={12} /> : <Film size={12} />}{t.mediaType === 'tv' ? 'Series' : 'Film'}</span>
              {t.genres.slice(0, 3).map((g) => <span key={g} className="tp-chip">{g}</span>)}
            </div>
            {live ? <Suspense fallback={<h1 className="tp-title">{t.title}</h1>}><HeroTitle t={t} region={region} /></Suspense> : <h1 className="tp-title">{t.title}</h1>}
            {t.tagline && <p className="tp-tagline">{t.tagline}</p>}
            <div className="tp-facts">
              {dateText && <span><CalendarDays size={14} />{dateText}</span>}
              {runtime && <span><Clock size={14} />{runtime}</span>}
              {t.mediaType === 'tv' && t.seasons ? <span><Tv size={14} />{t.seasons} season{t.seasons === 1 ? '' : 's'}</span> : null}
              {t.director && <span><Clapperboard size={14} />{t.director}</span>}
              {t.voteAverage ? <span className="tp-score"><Star size={14} fill="currentColor" />{t.voteAverage.toFixed(1)}</span> : null}
              {upcoming && <span className="tp-soon"><i aria-hidden="true" />Coming soon{daysTo > 0 ? ` · in ${daysTo} day${daysTo === 1 ? '' : 's'}` : ''}</span>}
            </div>
            {live && <Suspense fallback={null}><RatingsRow t={t} region={region} /></Suspense>}
            <div className="tp-actions">
              <Link className="tp-btn tp-btn-primary" href={appUrl}><Sparkles size={16} />{upcoming ? 'Forecast or save it' : 'Log, rate or review'}</Link>
              {trailer ? <a className="tp-btn" href={trailer} target="_blank" rel="noreferrer"><span className="tp-play"><Play size={11} fill="currentColor" /></span>Watch trailer</a> : live ? <Suspense fallback={null}><ExtrasTrailerButton t={t} region={region} /></Suspense> : null}
              {calendar && (
                <span className="tp-cal" role="group" aria-label="Add the release date to your calendar">
                  <span className="tp-cal-label"><CalendarPlus size={15} />Add to calendar</span>
                  <a href={googleCalendarUrl(t, `${origin().replace(/\/$/, '')}${titlePath(t)}`)} target="_blank" rel="noopener noreferrer">Google</a>
                  <a href={`/api/calendar/${encodeURIComponent(t.id)}`} download>Apple / Outlook</a>
                </span>
              )}
            </div>
          </div>
        </div>
      </header>

      <div className="tp-body">
        <div className="tp-main">
          {t.overview && (
            <section className="tp-section">
              <h2>Synopsis</h2>
              <p className="tp-synopsis">{t.overview}</p>
            </section>
          )}
          {t.cast.length > 0 && (
            <section className="tp-section">
              <h2>Cast</h2>
              <ul className="tp-cast">
                {t.cast.slice(0, 12).map((c, i) => (
                  <li key={`${c.name}-${c.character}`} style={{ animationDelay: `${Math.min(i, 11) * 45}ms` }}>
                    <span className="tp-cast-photo">{c.profile ? <img src={c.profile} alt="" loading="lazy" width={64} height={64} /> : <span>{c.name[0]}</span>}</span>
                    <span className="tp-cast-text"><b>{c.name}</b>{c.character && <small>{c.character}</small>}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {live && <Suspense fallback={null}><MoreLikeThis t={t} region={region} /></Suspense>}
        </div>
        <aside className="tp-side">
          {live && <Suspense fallback={<section className="tp-panel tp-section tp-watch" aria-busy="true"><h2>Where to watch <span className="tp-region">{region}</span></h2><div className="tp-watch-skel" /></section>}><WhereToWatch t={t} region={region} /></Suspense>}
          <section className="tp-panel tp-section">
            <h2>Details</h2>
            <dl>
              {details.filter(([, v]) => v).map(([k, v]) => (
                <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
              ))}
            </dl>
          </section>
          <section className="tp-panel tp-cta tp-section">
            <b>{upcoming ? 'Will it be a hit?' : 'Seen it?'}</b>
            <p>{upcoming ? 'Make your forecast, set a release-day reminder and see where it will stream.' : 'Rate it, log it to your diary, and see what the community thinks.'}</p>
            <Link className="tp-btn tp-btn-primary" href={appUrl}>Open in CinePulse <ArrowUpRight size={15} /></Link>
          </section>
        </aside>
      </div>
      {t.source === 'tmdb' && <p className="fineprint tp-fine">Film data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB. Ratings via OMDb, artwork via Fanart.tv and watcher counts via Trakt where available.</p>}
    </main>
  );
}
