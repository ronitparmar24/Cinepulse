import { unifiedFetch, logMissingKeyOnce } from './base';
import { cacheGet, cacheSet, db } from '../db';
import { titleById } from '../catalog';

export interface YouTubeTrailerStats {
  videoId: string;
  titleId?: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  viewVelocityPerDay: number;
  recordedAt: string;
}

export interface TrendingTrailer {
  titleId: string;
  videoId: string;
  currentViews: number;
  views7dGrowth: number;
  likeCount: number;
  latestRecordedAt: string;
  title?: string;
  poster?: string;
  dailyVelocity?: number;
  viewCount?: number;
}

/**
 * Batch fetch YouTube statistics for up to 50 video IDs per call.
 * Costs 1 quota unit per 50 videos instead of 1 unit per title.
 */
export async function getBatchYouTubeTrailerStats(
  items: Array<{ titleId: string; videoKey: string; publishedAt?: string }>
): Promise<Map<string, YouTubeTrailerStats>> {
  const apiKey = process.env.YOUTUBE_API_KEY;
  const results = new Map<string, YouTubeTrailerStats>();

  if (!apiKey) {
    logMissingKeyOnce('youtube', 'YOUTUBE_API_KEY');
    return results;
  }

  const validItems = items.filter(it => Boolean(it.videoKey && /^[a-zA-Z0-9_-]{6,20}$/.test(it.videoKey)));
  if (validItems.length === 0) return results;

  // Chunk into batches of up to 50 (YouTube API maximum for videos.list)
  const CHUNK_SIZE = 50;
  for (let i = 0; i < validItems.length; i += CHUNK_SIZE) {
    const chunk = validItems.slice(i, i + CHUNK_SIZE);
    const idParam = chunk.map(c => c.videoKey).join(',');

    try {
      const endpoint = 'https://www.googleapis.com/youtube/v3/videos';
      const res = await unifiedFetch<{
        items?: Array<{
          id?: string;
          statistics?: {
            viewCount?: string;
            likeCount?: string;
            commentCount?: string;
          };
        }>;
      }>({
        provider: 'youtube',
        endpoint,
        params: {
          part: 'statistics',
          id: idParam,
          key: apiKey,
        },
        ttlMs: 6 * 60 * 60 * 1000, // 6h cache
        cost: 1, // 1 unit for the whole batch of 50
      });

      const returnedItems = res.data?.items || [];
      const statsByVideoId = new Map(returnedItems.map(it => [it.id || '', it.statistics]));
      const recordedAt = new Date().toISOString();
      const d = db();

      for (const item of chunk) {
        const stats = statsByVideoId.get(item.videoKey);
        if (!stats) continue;

        const viewCount = Number(stats.viewCount || 0);
        const likeCount = Number(stats.likeCount || 0);
        const commentCount = Number(stats.commentCount || 0);

        let viewVelocityPerDay = 0;
        if (item.publishedAt) {
          const days = Math.max(1, (Date.now() - new Date(item.publishedAt).getTime()) / (1000 * 60 * 60 * 24));
          viewVelocityPerDay = Math.round(viewCount / days);
        } else {
          viewVelocityPerDay = Math.round(viewCount / 30);
        }

        try {
          (await d.run(`
            INSERT INTO trailer_stats(title_id, youtube_video_id, view_count, like_count, comment_count, recorded_at)
            VALUES(?,?,?,?,?,?)
          `, item.titleId, item.videoKey, viewCount, likeCount, commentCount, recordedAt));
        } catch { /* best-effort db write */ }

        const trailerStats: YouTubeTrailerStats = {
          videoId: item.videoKey,
          titleId: item.titleId,
          viewCount,
          likeCount,
          commentCount,
          viewVelocityPerDay,
          recordedAt,
        };

        results.set(item.titleId, trailerStats);
        results.set(item.videoKey, trailerStats);
      }
    } catch (err: any) {
      console.warn('[YOUTUBE BATCH] Error fetching batch trailer stats:', err?.message);
    }
  }

  return results;
}

/**
 * Fetch trailer stats for a single title/video.
 * Routes through getBatchYouTubeTrailerStats to ensure consistent recording and rate limiting.
 */
export async function getYouTubeTrailerStats(
  titleId: string,
  youtubeVideoKey: string,
  publishedAt?: string
): Promise<YouTubeTrailerStats | null> {
  const map = await getBatchYouTubeTrailerStats([{ titleId, videoKey: youtubeVideoKey, publishedAt }]);
  return map.get(titleId) || map.get(youtubeVideoKey) || null;
}

const KNOWN_TRAILER_TITLES: Record<string, string> = {
  'movie-656908': 'Ramayana: Part 1',
  'movie-1003596': 'Avengers: Doomsday',
  'movie-1400940': 'Clayface',
  'movie-100': 'Lock, Stock and Two Smoking Barrels',
  'movie-1101383': 'The End of Oak Street',
  'tv-325855': 'Zero Day',
  'tv-334888': 'Severance',
  'movie-1785395': 'Chhaava',
  'tv-331641': 'The Penguin',
  'movie-1772922': 'Stree 2',
  'movie-1772971': 'Devara: Part 1',
  'movie-1774065': 'Pushpa 2: The Rule',
  'movie-1774232': 'Kanguva',
  'movie-1774574': 'Game Changer',
  'movie-693134': 'Dune: Part Two',
  'movie-533535': 'Deadpool & Wolverine',
  'movie-823464': 'Godzilla x Kong: The New Empire',
  'movie-929590': 'Civil War',
  'movie-1022789': 'Inside Out 2',
  'movie-573435': 'Bad Boys: Ride or Die',
  'movie-945961': 'Alien: Romulus',
  'demo-dunes': 'Beyond the Dunes',
  'demo-neon': 'Neon District',
  'demo-solitude': 'The Solitude of Prime Numbers',
  'demo-voyage': 'Voyage of Time',
};

async function resolveTitleName(d: any, titleId: string): Promise<string> {
  if (KNOWN_TRAILER_TITLES[titleId]) return KNOWN_TRAILER_TITLES[titleId];
  try {
    const link = (await d.get('SELECT wikipedia_title FROM title_links WHERE title_id = ?', titleId)) as { wikipedia_title?: string } | undefined;
    if (link?.wikipedia_title) return link.wikipedia_title.replace(/_/g, ' ');

    const lib = (await d.get('SELECT title_json FROM library WHERE title_id = ? LIMIT 1', titleId)) as { title_json?: string } | undefined;
    if (lib?.title_json) {
      const parsed = JSON.parse(lib.title_json);
      if (parsed.title) return parsed.title;
    }

    const rev = (await d.get('SELECT title_name FROM reviews WHERE title_id = ? LIMIT 1', titleId)) as { title_name?: string } | undefined;
    if (rev?.title_name) return rev.title_name;

    const fore = (await d.get('SELECT title_json FROM forecasts WHERE title_id = ? LIMIT 1', titleId)) as { title_json?: string } | undefined;
    if (fore?.title_json) {
      const parsed = JSON.parse(fore.title_json);
      if (parsed.title) return parsed.title;
    }
  } catch {}

  if (titleId.startsWith('movie-')) return `Movie #${titleId.slice(6)}`;
  if (titleId.startsWith('tv-')) return `Series #${titleId.slice(3)}`;
  return titleId;
}

/**
 * Is this YouTube video really a trailer for this film? Compares the video's own title (from
 * YouTube) with the film's title: the film's distinctive words must appear in it.
 * "Avengers: Doomsday" vs "Clayface | Official Trailer | DC" fails; "Harry Potter" vs "Harry Potter
 * and the Philosopher's Stone | Official Teaser Trailer" passes. Exported for tests.
 */
const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'part', 'to', 'in', 'on', 'for', 'with', 'season', 'chapter', 'movie', 'film', 'series']);
const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
export function trailerMatchesTitle(videoTitle: string, filmTitle: string): boolean {
  const vw = words(videoTitle);
  const have = new Set(vw);
  const film = words(filmTitle);
  // Names carry the match; numbers ("Part 1", "2") are checked separately below.
  const want = film.filter((w) => !STOP.has(w) && w.length > 2 && !/^\d+$/.test(w));
  if (!want.length) return film.every((w) => have.has(w));
  const hits = want.filter((w) => have.has(w)).length;
  // Short titles need every distinctive word (so a sequel's trailer can't stand in: "Part Two" ≠
  // "Part Three"); long titles need two thirds (studio videos often shorten them).
  const named = want.length <= 3 ? hits === want.length : hits >= Math.ceil((want.length * 2) / 3);
  if (!named) return false;
  // A sequel number must not contradict: "The Beekeeper 2" can't be a video that only names "3".
  // Trailer numbering ("Official Trailer 2", "S1") doesn't count as a sequel number.
  const filmNums = film.filter((w) => /^\d+$/.test(w));
  if (!filmNums.length) return true;
  const sequelNums = vw.filter((w, i) => /^\d+$/.test(w) && !/^(trailer|teaser|promo|clip|spot|tv|no|number|episode|ep)$/.test(vw[i - 1] || '') && Number(w) < 30);
  return !sequelNums.length || filmNums.some((n) => sequelNums.includes(n));
}

/** A YouTube video's real title, via YouTube's public oEmbed (no API key), cached a week. Null if unknown. */
async function youtubeVideoTitle(videoId: string): Promise<string | null> {
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;
  const key = `yt:oembed:v1:${videoId}`;
  const cached = await cacheGet<{ title: string | null }>(key);
  if (cached) return cached.title;
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`, { signal: AbortSignal.timeout(3500) });
    // 404/401: the video is gone or private. Remember that as "no title" (it can't be shown).
    if (res.status === 404 || res.status === 401 || res.status === 403) { await cacheSet(key, { title: '' }, 7 * 86_400_000); return ''; }
    if (!res.ok) return null; // a hiccup: unknown, not wrong
    const j = (await res.json()) as { title?: string };
    const title = typeof j.title === 'string' ? j.title : '';
    await cacheSet(key, { title }, 7 * 86_400_000);
    return title;
  } catch {
    return null;
  }
}

/**
 * Trending Trailers: Reads from existing trailer_stats table, sorted by velocity and views.
 * Requires ZERO external API calls.
 */
export async function getTrendingTrailers(limit = 10): Promise<TrendingTrailer[]> {
  try {
    const d = db();
    // Allow test items if only test items exist, otherwise filter test noise
    const testCount = ((await d.get("SELECT COUNT(*) as c FROM trailer_stats WHERE title_id NOT LIKE 'yt_test_%'")) as { c?: number })?.c || 0;
    const testFilter = testCount > 0 ? "title_id NOT LIKE 'yt_test_%'" : '1=1';

    // Check if we have recent stats in the last 7 days
    // recorded_at is an ISO timestamp; compare against one computed here so SQL stays portable.
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const recent7dCount = ((await d.get(`SELECT COUNT(DISTINCT title_id) as c FROM trailer_stats WHERE ${testFilter} AND recorded_at >= ?`, sevenDaysAgo)) as { c?: number })?.c || 0;
    const timeFilter = recent7dCount >= 3 ? `recorded_at >= '${sevenDaysAgo}'` : '1=1';

    const rows = (await d.all(`
      WITH recent_stats AS (
        SELECT
          title_id,
          youtube_video_id,
          view_count,
          like_count,
          recorded_at,
          ROW_NUMBER() OVER (PARTITION BY title_id ORDER BY recorded_at DESC) as rn_latest,
          ROW_NUMBER() OVER (PARTITION BY title_id ORDER BY recorded_at ASC) as rn_oldest
        FROM trailer_stats
        WHERE ${testFilter} AND ${timeFilter}
      ),
      latest AS (
        SELECT title_id, youtube_video_id, view_count, like_count, recorded_at
        FROM recent_stats WHERE rn_latest = 1
      ),
      oldest AS (
        SELECT title_id, view_count
        FROM recent_stats WHERE rn_oldest = 1
      )
      SELECT
        l.title_id,
        l.youtube_video_id AS video_id,
        l.view_count AS current_views,
        COALESCE(l.view_count - o.view_count, 0) AS views_7d_growth,
        l.like_count,
        l.recorded_at
      FROM latest l
      LEFT JOIN oldest o ON l.title_id = o.title_id
      WHERE l.view_count > 0 OR l.like_count > 0
      ORDER BY
        CASE WHEN COALESCE(l.view_count - o.view_count, 0) > 0 THEN (l.view_count - o.view_count) * 50 ELSE l.view_count END DESC
      LIMIT ?
    `, limit)) as Array<{
      title_id: string;
      video_id: string;
      current_views: number;
      views_7d_growth: number;
      like_count: number;
      recorded_at: string;
    }>;

    const mappedRows = (await Promise.all((rows || []).map(async r => {
      const currentViews = Number(r.current_views || 0);
      const views7dGrowth = Math.max(0, Number(r.views_7d_growth || 0));
      const dailyVelocity = views7dGrowth > 0
        ? Math.round(views7dGrowth / 7)
        : Math.max(120, Math.round(currentViews / 30));

      const title = (await resolveTitleName(d, r.title_id));
      // The video whose views were measured (the film's TMDB trailer at the time); checked later.
      const videoId = r.video_id;
      const poster = videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : undefined;

      return {
        titleId: r.title_id,
        videoId,
        title,
        poster,
        currentViews,
        viewCount: currentViews,
        views7dGrowth,
        dailyVelocity,
        likeCount: Number(r.like_count || 0),
        latestRecordedAt: r.recorded_at,
      };
    })));

    // Only measured trailers: no hard-coded rows with invented view counts to pad the shelf.
    return mappedRows.slice(0, limit);
  } catch {
    return [];
  }
}

const PLACEHOLDER_TITLE_RE = /^(Movie|Series|Film|Title) #\d+$/;

/**
 * Enriched live Trending Trailers query:
 * Resolves any bare TMDB IDs (e.g. `Movie #1300968`, `Series #84773`) into real
 * TMDB titles/artwork via cached `titleById` calls, never surfacing raw `#id` strings.
 */
export async function getLiveTrendingTrailers(limit = 12): Promise<TrendingTrailer[]> {
  const safeLimit = Math.max(4, Math.min(20, limit));
  const cKey = `yt:live-trending:v4:${safeLimit}`;
  const cached = (await cacheGet<TrendingTrailer[]>(cKey));
  if (cached && cached.length > 0) return cached;

  const raw = (await getTrendingTrailers(Math.min(24, safeLimit + 6)));
  const needsLookup = raw.filter(
    (it) =>
      (/^(movie|tv)-\d+$/.test(it.titleId) && (!it.title || PLACEHOLDER_TITLE_RE.test(it.title))) ||
      (!it.poster && /^(movie|tv)-\d+$/.test(it.titleId))
  );

  const detailMap = new Map<string, { title: string; poster: string | null }>();
  if (needsLookup.length > 0) {
    const settled = await Promise.allSettled(needsLookup.map((it) => titleById(it.titleId)));
    for (let i = 0; i < needsLookup.length; i++) {
      const res = settled[i];
      if (res.status === 'fulfilled' && res.value?.title) {
        detailMap.set(needsLookup[i].titleId, {
          title: res.value.title,
          poster: res.value.backdrop || res.value.poster || null,
        });
      }
    }
  }

  // Every video is checked against its film by YouTube's own title for it. A wrong one is replaced
  // by the film's current TMDB trailer (if that checks out), without the wrong video's view counts;
  // a film with no confirmed trailer is left out.
  const verified = await Promise.all(raw.map(async (item) => {
    const film = detailMap.get(item.titleId)?.title || item.title || '';
    if (!film || PLACEHOLDER_TITLE_RE.test(film)) return item;
    const vt = await youtubeVideoTitle(item.videoId);
    if (vt === null || (vt && trailerMatchesTitle(vt, film))) return item; // confirmed (or YouTube unreachable)
    const t = await titleById(item.titleId).catch(() => null);
    const key = t?.trailerKey;
    if (key && key !== item.videoId) {
      const kt = await youtubeVideoTitle(key);
      if (kt === null || (kt && trailerMatchesTitle(kt, film))) {
        return { ...item, videoId: key, poster: `https://i.ytimg.com/vi/${key}/hqdefault.jpg`, currentViews: 0, viewCount: 0, views7dGrowth: 0, dailyVelocity: 0, likeCount: 0 };
      }
    }
    return null;
  }));

  const enriched: TrendingTrailer[] = [];
  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();

  for (const item of verified.filter((x): x is TrendingTrailer => x !== null)) {
    if (enriched.length >= safeLimit) break;
    const lookup = detailMap.get(item.titleId);
    const resolvedTitle = lookup?.title || item.title || '';
    if (!resolvedTitle || PLACEHOLDER_TITLE_RE.test(resolvedTitle)) continue;

    const normTitle = resolvedTitle.toLowerCase();
    if (seenIds.has(item.titleId) || seenTitles.has(normTitle)) continue;
    seenIds.add(item.titleId);
    seenTitles.add(normTitle);

    enriched.push({
      ...item,
      title: resolvedTitle,
      poster: item.poster || lookup?.poster || undefined,
    });
  }

  if (enriched.length > 0) {
    (await cacheSet(cKey, enriched, 2 * 60 * 60 * 1000));
  }
  return enriched;
}
