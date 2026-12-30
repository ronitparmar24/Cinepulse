import type { Metadata } from 'next';
import Cinepulse from '@/components/Cinepulse';
import { titleById } from '@/lib/catalog';
import { titlePath } from '@/lib/slug';
import { getListById } from '@/lib/social/bookmarks';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const origin = () => (process.env.APP_ORIGIN || 'https://cinepulse.app').replace(/\/$/, '');
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';

/** Titles and descriptions for the app's sections, so shared /?view= links read well. */
const VIEWS: Record<string, { title: string; description: string; index?: boolean }> = {
  explore: { title: 'Explore films and series', description: 'Browse films and series by genre, mood, decade and where they stream.', index: true },
  calendar: { title: 'Release calendar', description: 'Upcoming films and series by date, with forecasts and release-day reminders.', index: true },
  predictions: { title: 'Open calls: will it be a hit?', description: 'Call upcoming releases hit or flop against the CinePulse Forecast. Every call is scored after release.', index: true },
  receipts: { title: 'Receipts', description: 'Every forecast, frozen on release day and checked against what happened.', index: true },
  leaderboard: { title: 'Forecasting leaderboard', description: 'Who calls the box office best? Brier-scored rankings of community forecasters and the model.', index: true },
  accuracy: { title: 'How accurate is the forecast?', description: 'Calibration and accuracy of CinePulse box-office forecasts, published in the open.', index: true },
  duel: { title: 'Daily Box-Office Duel', description: 'Five rounds a day: which film earned more? Keep your streak, beat your friends.', index: true },
  hype: { title: 'Hype Radar: what everyone is watching for', description: 'Upcoming films and series gaining or losing attention this week, tracked daily.', index: true },
  lists: { title: 'Film lists by members', description: 'Ranked and themed film lists made by CinePulse members. Make your own, add notes and share it.', index: true },
  people: { title: 'Follow cast and crew', description: 'Follow actors, directors, writers and composers and see every film and series they have coming.', index: true },
  contrarian: { title: 'Contrarian desk', description: 'Releases where the model, the crowd and the critics disagree most.', index: true },
  community: { title: 'Community reviews', description: 'Reviews and first impressions from the CinePulse community.', index: true },
};

/**
 * Per-URL metadata for the app shell. A shared /?title= link previews as that title and points
 * search engines at its readable /film or /tv page; section links get their own title.
 */
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = await searchParams;
  const titleId = one(params.title);
  if (/^(movie|tv)-[1-9]\d{0,9}$|^demo-[a-z0-9-]{1,80}$/.test(titleId)) {
    try {
      const t = await titleById(titleId);
      const name = `${t.title}${t.releaseDate ? ` (${t.releaseDate.slice(0, 4)})` : ''}`;
      const description = (t.overview || t.tagline || `${name} on CinePulse: forecast, reviews and where to watch.`).slice(0, 200);
      const image = t.backdrop || t.poster || undefined;
      const canonical = `${origin()}${titlePath(t)}`;
      return {
        title: `${name} — CinePulse`,
        description,
        alternates: { canonical },
        openGraph: { title: name, description, url: canonical, type: t.mediaType === 'tv' ? 'video.tv_show' : 'video.movie', images: image ? [{ url: image }] : undefined },
        twitter: { card: image ? 'summary_large_image' : 'summary', title: name, description, images: image ? [image] : undefined },
      };
    } catch {
      // Unknown or unavailable title: fall through to the section / home metadata.
    }
  }
  const listId = one(params.list);
  if (one(params.view) === 'lists' && /^[A-Za-z0-9_-]{1,80}$/.test(listId)) {
    try {
      // Read as a signed-out visitor: a private or followers-only list never shows up in a preview.
      const { allowed, list } = await getListById(listId, null);
      if (allowed && list.visibility === 'public') {
        const title = `${list.name}, a list by ${list.owner.displayName || list.owner.username}`;
        const names = list.films.slice(0, 5).map((f: { title: string }) => f.title).join(', ');
        const description = (list.description || (names ? `${list.filmCount} titles, including ${names}.` : 'A film list on CinePulse.')).slice(0, 200);
        const image = list.films.find((f: { poster: string | null }) => f.poster)?.poster;
        const url = `${origin()}/?view=lists&list=${encodeURIComponent(listId)}`;
        return {
          title: `${title} — CinePulse`,
          description,
          alternates: { canonical: url },
          openGraph: { title, description, url, images: image ? [{ url: image }] : undefined },
          twitter: { card: 'summary', title, description, images: image ? [image] : undefined },
        };
      }
    } catch {
      // Database unavailable: the section's own title below still reads well.
    }
    return { title: 'Film list — CinePulse', robots: { index: false } };
  }
  const view = VIEWS[one(params.view)];
  if (view) {
    const url = `${origin()}/?view=${one(params.view)}`;
    return {
      title: `${view.title} — CinePulse`,
      description: view.description,
      alternates: { canonical: url },
      openGraph: { title: view.title, description: view.description, url },
      twitter: { title: view.title, description: view.description },
      robots: view.index ? undefined : { index: false },
    };
  }
  // Personal views (library, account, circles…) and any other query string: one canonical home.
  return { alternates: { canonical: `${origin()}/` } };
}

/** Site-wide structured data: the site and who publishes it. */
function SiteJsonLd() {
  const url = `${origin()}/`;
  const data = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'CinePulse',
      url,
      description: 'Film and series tracker with transparent box-office forecasts and community calls.',
    },
    { '@context': 'https://schema.org', '@type': 'Organization', name: 'CinePulse', url, logo: `${origin()}/icons/icon-512.png` },
  ];
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, '\\u003c') }} />;
}

export default function Home() {
  return <><SiteJsonLd /><Cinepulse /></>;
}
