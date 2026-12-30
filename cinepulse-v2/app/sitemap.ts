import type { MetadataRoute } from 'next';
import { db } from '../lib/db';
import { titlePath } from '../lib/slug';
import { catalog } from '../lib/catalog';
import type { Title } from '../lib/types';

/** Popular feeds (served from the API cache), time-boxed so the sitemap never hangs on TMDB. */
async function feedTitles(): Promise<Title[]> {
  const feeds = [
    { media: 'all' as const, collection: 'upcoming' as const },
    { media: 'all' as const, collection: 'trending' as const },
    { media: 'movie' as const, collection: 'now-playing' as const },
    { media: 'movie' as const, collection: 'top' as const },
    { media: 'tv' as const, collection: 'top' as const },
  ];
  const timeout = <T,>(p: Promise<T>, fallback: T) => Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), 8000))]);
  const pages = await Promise.all(feeds.flatMap((f) => [1, 2].map((page) => timeout(catalog({ ...f, page }).then((r) => r.items), [] as Title[]))));
  return pages.flat();
}

// Rebuilt at most hourly: crawlers fetch it often, and the feeds behind it change daily.
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = process.env.APP_ORIGIN || 'https://cinepulse.app';
  const now = new Date();

  const section = (view: string, changeFrequency: 'daily' | 'weekly', priority: number) => ({ url: `${baseUrl}/?view=${view}`, lastModified: now, changeFrequency, priority });
  const staticRoutes: MetadataRoute.Sitemap = [
    section('calendar', 'daily', 0.8),
    section('explore', 'daily', 0.7),
    section('receipts', 'weekly', 0.6),
    section('contrarian', 'weekly', 0.6),
    section('hype', 'daily', 0.6),
    section('duel', 'daily', 0.6),
    section('lists', 'daily', 0.6),
    section('people', 'daily', 0.5),
    {
      url: baseUrl,
      lastModified: now,
      changeFrequency: 'hourly',
      priority: 1,
    },
    {
      url: `${baseUrl}/?view=predictions`,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.9,
    },
    {
      url: `${baseUrl}/?view=leaderboard`,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.8,
    },
    {
      url: `${baseUrl}/?view=accuracy`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: `${baseUrl}/?view=community`,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.7,
    },
  ];

  const dynamicRoutes: MetadataRoute.Sitemap = [];
  const seen = new Set<string>();
  const addTitle = (t: Pick<Title, 'id' | 'title' | 'mediaType'>, priority: number, changeFrequency: 'daily' | 'weekly') => {
    const url = `${baseUrl}${titlePath(t)}`;
    if (seen.has(url)) return;
    seen.add(url);
    dynamicRoutes.push({ url, lastModified: now, changeFrequency, priority });
  };

  // Upcoming, trending and top titles: the pages people are searching for right now.
  for (const t of await feedTitles()) addTitle(t, t.status === 'upcoming' ? 0.8 : 0.7, 'daily');

  try {
    const d = db();
    // 1. Public user profiles
    const publicUsers = (await d.all(`
      SELECT username
      FROM users
      WHERE username IS NOT NULL AND profile_visibility = 'public' AND COALESCE(is_demo, 0) = 0
      LIMIT 100
    `)) as { username: string }[];

    for (const u of publicUsers) {
      dynamicRoutes.push({
        url: `${baseUrl}/u/${encodeURIComponent(u.username)}`,
        lastModified: now,
        changeFrequency: 'daily',
        priority: 0.6,
      });
    }

    // 2. Resolved & featured titles from prediction logs
    // Titles people have saved, with a snapshot to build the readable /film or /tv URL from.
    const titles = (await d.all(`
      SELECT title_id, MAX(title_json) AS title_json
      FROM library
      WHERE title_json IS NOT NULL
      GROUP BY title_id
      LIMIT 500
    `)) as { title_id: string; title_json: string }[];

    for (const row of titles) {
      let t: { title?: string; mediaType?: 'movie' | 'tv' } = {};
      try { t = JSON.parse(row.title_json); } catch { continue; }
      if (!t.title) continue;
      addTitle({ id: row.title_id, title: t.title, mediaType: t.mediaType === 'tv' ? 'tv' : 'movie' }, 0.6, 'weekly');
    }
  } catch {
    // If DB is unavailable during static bundle generation, return base static routes
  }

  return [...staticRoutes, ...dynamicRoutes];
}
