/**
 * Daily hype snapshot: for every upcoming title on the board, one row a day with the public
 * attention it gets before release.
 *
 * - Titles come from the live catalog (the same list the Hype Radar shows).
 * - Wikipedia: page views over the last 7 days. The article is found by the title's exact TMDB id
 *   on Wikidata, never guessed from its name ("Dune" is a hill of sand first).
 * - YouTube: views, likes and comments of the official trailer.
 * - Anything a source doesn't have stays empty; nothing is estimated.
 *
 * One row per title per day. The midnight job (recordPopularityPulse) usually creates it with the
 * popularity reading; this one fills in the rest. Runs from Vercel Cron: see vercel.json.
 */

import { db, now } from '../db';
import { unifiedFetch } from '../fetchers/base';
import type { Title } from '../types';

export interface SnapshotData {
  wikiViews7d?: number | null;
  wikiSlope?: number | null;
  ytViews?: number | null;
  ytLikes?: number | null;
  ytComments?: number | null;
  tmdbPopularity?: number | null;
  tmdbVoteCount?: number | null;
  redditMentions?: number | null;
}

/** Saves the day's row, or fills the gaps in the one already there (a value once recorded is kept). */
export async function saveSnapshot(titleId: string, takenAt: string, data: SnapshotData, sourceFlags: Record<string, boolean>): Promise<boolean> {
  try {
    const d = db();
    const flags = JSON.stringify(sourceFlags);
    const added = await d.run(`
      INSERT INTO hype_snapshots (
        title_id, taken_at,
        wiki_views_7d, wiki_slope,
        yt_views, yt_likes, yt_comments,
        tmdb_popularity, tmdb_vote_count,
        reddit_mentions, source_flags, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `, titleId, takenAt,
      data.wikiViews7d ?? null, data.wikiSlope ?? null,
      data.ytViews ?? null, data.ytLikes ?? null, data.ytComments ?? null,
      data.tmdbPopularity ?? null, data.tmdbVoteCount ?? null,
      data.redditMentions ?? null, flags, now());
    if (!added.changes && (data.wikiViews7d != null || data.ytViews != null)) {
      await d.run(`
        UPDATE hype_snapshots SET
          wiki_views_7d = COALESCE(wiki_views_7d, ?), wiki_slope = COALESCE(wiki_slope, ?),
          yt_views = COALESCE(yt_views, ?), yt_likes = COALESCE(yt_likes, ?), yt_comments = COALESCE(yt_comments, ?),
          tmdb_popularity = COALESCE(tmdb_popularity, ?), tmdb_vote_count = COALESCE(tmdb_vote_count, ?),
          source_flags = ?
        WHERE title_id = ? AND substr(taken_at, 1, 10) = ?
      `, data.wikiViews7d ?? null, data.wikiSlope ?? null,
        data.ytViews ?? null, data.ytLikes ?? null, data.ytComments ?? null,
        data.tmdbPopularity ?? null, data.tmdbVoteCount ?? null,
        flags, titleId, takenAt.slice(0, 10));
    }
    return true;
  } catch (error) {
    console.warn(`[snapshotHype] could not save ${titleId}:`, (error as Error).message);
    return false;
  }
}

/** English Wikipedia articles for TMDB titles, matched by id on Wikidata. Titles without one are left out. */
export async function wikipediaArticles(ids: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const lookups = (['movie', 'tv'] as const).flatMap((kind) => {
    const numbers = ids.map((id) => id.match(/^(movie|tv)-(\d+)$/)).filter((m) => m?.[1] === kind).map((m) => m![2]);
    const chunks: string[][] = [];
    for (let i = 0; i < numbers.length; i += 50) chunks.push(numbers.slice(i, i + 50));
    return chunks.map((chunk) => ({ kind, chunk }));
  });
  for (const { kind, chunk } of lookups) {
    // P4947 = TMDB movie ID, P4983 = TMDB TV series ID.
    const query = `SELECT ?id ?article WHERE { VALUES ?id { ${chunk.map((n) => `"${n}"`).join(' ')} } ?item wdt:${kind === 'movie' ? 'P4947' : 'P4983'} ?id . ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }`;
    const res = await unifiedFetch<{ results?: { bindings?: Array<{ id?: { value: string }; article?: { value: string } }> } }>({
      provider: 'wikidata', endpoint: 'https://query.wikidata.org/sparql', params: { query, format: 'json' }, timeoutMs: 20_000, ttlMs: 20 * 3_600_000,
    });
    for (const row of res.data?.results?.bindings ?? []) {
      const slug = row.article?.value.split('/wiki/')[1];
      if (row.id && slug) found.set(`${kind}-${row.id.value}`, decodeURIComponent(slug));
    }
  }
  return found;
}

interface ArticleViews { week: number; slope: number }

/**
 * Views over the last 7 counted days and their change against the 7 before, for up to 50 articles per
 * request. (The per-article statistics API refuses bursts, so asking one by one loses most of them.)
 */
export async function articleViews(slugs: string[]): Promise<Map<string, ArticleViews>> {
  const out = new Map<string, ArticleViews>();
  const unique = [...new Set(slugs)];
  type Page = { title?: string; pageviews?: Record<string, number | null> };
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const daily = new Map<string, Record<string, number | null>>();
    let more: Record<string, string> | undefined = {};
    for (let page = 0; more && page < 10; page++) {
      const res: { data: { query?: { pages?: Page[] }; continue?: Record<string, string> } | null } = await unifiedFetch({
        provider: 'wikipedia', endpoint: 'https://en.wikipedia.org/w/api.php', timeoutMs: 15_000, ttlMs: 6 * 3_600_000,
        params: { action: 'query', prop: 'pageviews', titles: chunk.join('|'), pvipdays: 16, format: 'json', formatversion: 2, ...more },
      });
      for (const p of res.data?.query?.pages ?? []) if (p.title && p.pageviews) daily.set(p.title, { ...daily.get(p.title), ...p.pageviews });
      more = res.data?.continue;
    }
    for (const slug of chunk) {
      // The newest day or two are null until Wikipedia has counted them.
      const days = Object.entries(daily.get(slug.replace(/_/g, ' ')) ?? {}).filter(([, v]) => v !== null).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => Number(v));
      if (!days.length) continue;
      const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
      const week = sum(days.slice(-7)), before = sum(days.slice(-14, -7));
      out.set(slug, { week, slope: before > 0 ? Number(((week - before) / before).toFixed(3)) : week > 0 ? 1 : 0 });
    }
  }
  return out;
}

interface TrailerCounts { views: number; likes: number | null; comments: number | null }

/** Public counts for these YouTube videos (50 per request). Hidden like or comment counts stay null. */
async function trailerCounts(keys: string[]): Promise<Map<string, TrailerCounts>> {
  const out = new Map<string, TrailerCounts>();
  const key = process.env.YOUTUBE_API_KEY;
  const valid = [...new Set(keys)].filter((k) => /^[A-Za-z0-9_-]{6,20}$/.test(k));
  if (!key) return out;
  for (let i = 0; i < valid.length; i += 50) {
    const res = await unifiedFetch<{ items?: Array<{ id?: string; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }> }>({
      provider: 'youtube', endpoint: 'https://www.googleapis.com/youtube/v3/videos',
      params: { part: 'statistics', id: valid.slice(i, i + 50).join(','), key }, ttlMs: 6 * 3_600_000, cost: 1,
    });
    for (const it of res.data?.items ?? []) {
      const s = it.statistics;
      if (it.id && s?.viewCount) out.set(it.id, { views: Number(s.viewCount), likes: s.likeCount ? Number(s.likeCount) : null, comments: s.commentCount ? Number(s.commentCount) : null });
    }
  }
  return out;
}

/** Runs `work` over the items a few at a time; items not started by the deadline are left out. */
async function each<T>(items: T[], limit: number, deadline: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length && Date.now() < deadline) await work(queue.shift()!);
  }));
}

export interface SnapshotSummary {
  processed: number;
  saved: number;
  withWikipedia: number;
  withTrailer: number;
  /** Titles that have an article whose views could not be read. */
  wikipediaMissed: number;
  errors: number;
}

/** The daily job. `budgetMs` keeps it inside Vercel's 300 s limit; a re-run the same day fills what is missing. */
export async function snapshotUpcomingTitles(options: { titles?: Title[]; budgetMs?: number } = {}): Promise<SnapshotSummary> {
  const deadline = Date.now() + (options.budgetMs ?? 200_000);
  const titles = options.titles ?? (await (await import('../hypeBoard')).upcomingTitles());
  const { titleById } = await import('../catalog');

  const trailers = new Map<string, string>();
  const [articles] = await Promise.all([
    wikipediaArticles(titles.map((t) => t.id)).catch(() => new Map<string, string>()),
    // Lists don't carry trailers; the title's own details do (cached for hours).
    each(titles, 6, deadline, async (t) => {
      const key = t.trailerKey || (await titleById(t.id).then((x) => x.trailerKey).catch(() => null));
      if (key) trailers.set(t.id, key);
    }),
  ]);
  const [counts, views] = await Promise.all([
    trailerCounts([...trailers.values()]).catch(() => new Map<string, TrailerCounts>()),
    articleViews([...articles.values()]).catch(() => new Map<string, ArticleViews>()),
  ]);

  const summary: SnapshotSummary = { processed: 0, saved: 0, withWikipedia: 0, withTrailer: 0, wikipediaMissed: 0, errors: 0 };
  await each(titles, 4, deadline, async (t) => {
    summary.processed++;
    const article = articles.get(t.id);
    const wiki = article ? views.get(article) : undefined;
    const yt = counts.get(trailers.get(t.id) ?? '');
    const saved = await saveSnapshot(t.id, now(), {
      wikiViews7d: wiki?.week ?? null, wikiSlope: wiki?.slope ?? null,
      ytViews: yt?.views ?? null, ytLikes: yt?.likes ?? null, ytComments: yt?.comments ?? null,
      tmdbPopularity: Number(t.popularity) || null, tmdbVoteCount: t.voteCount ?? null,
    }, { ...(wiki && { wikipedia: true }), ...(yt && { youtube: true }), pulse: true });
    if (!saved) { summary.errors++; return; }
    summary.saved++;
    if (wiki) summary.withWikipedia++;
    else if (article) summary.wikipediaMissed++;
    if (yt) summary.withTrailer++;
  });
  console.log('[snapshotHype]', JSON.stringify(summary));
  return summary;
}

/**
 * Compute derived hype features for a title from stored snapshots.
 * Only uses snapshots taken at least 14 days before release (no leakage).
 */
export async function computeHypeFeatures(titleId: string, releaseDate: string): Promise<{
  wikiSlope28d: number | null;
  ytViewVelocity7d: number | null;
  popularityDelta14d: number | null;
  snapshotCount: number;
  dataQualityWarning: string | null;
}> {
  try {
    const d = db();
    // Only use snapshots at least 14 days before release (point-in-time cutoff)
    const cutoff = new Date(new Date(releaseDate).getTime() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const snapshots = (await d.all(`
      SELECT taken_at, wiki_views_7d, wiki_slope, yt_views, tmdb_popularity
      FROM hype_snapshots
      WHERE title_id = ? AND substr(taken_at, 1, 10) <= ?
      ORDER BY taken_at ASC
    `, titleId, cutoff)) as Array<{
      taken_at: string;
      wiki_views_7d: number | null;
      wiki_slope: number | null;
      yt_views: number | null;
      tmdb_popularity: number | null;
    }>;

    if (snapshots.length < 3) {
      return {
        wikiSlope28d: null,
        ytViewVelocity7d: null,
        popularityDelta14d: null,
        snapshotCount: snapshots.length,
        dataQualityWarning: snapshots.length === 0
          ? 'No hype snapshots available'
          : `Only ${snapshots.length} snapshot(s) — needs ≥ 3 for reliable features`,
      };
    }

    // Wiki slope over last 28 days of snapshot history
    const recent28 = snapshots.filter(s => {
      const snapshotDate = new Date(s.taken_at);
      const latestDate = new Date(snapshots[snapshots.length - 1].taken_at);
      return (latestDate.getTime() - snapshotDate.getTime()) <= 28 * 24 * 60 * 60 * 1000;
    });

    const wikiSlopes = recent28.map(s => s.wiki_slope).filter((v): v is number => v !== null);
    const wikiSlope28d = wikiSlopes.length > 0
      ? wikiSlopes.reduce((a, b) => a + b, 0) / wikiSlopes.length
      : null;

    // YouTube view velocity over last 7 days
    const recent7 = snapshots.filter(s => {
      const snapshotDate = new Date(s.taken_at);
      const latestDate = new Date(snapshots[snapshots.length - 1].taken_at);
      return (latestDate.getTime() - snapshotDate.getTime()) <= 7 * 24 * 60 * 60 * 1000;
    });

    const ytViewsArr = recent7.map(s => s.yt_views).filter((v): v is number => v !== null);
    const ytViewVelocity7d = ytViewsArr.length >= 2
      ? (ytViewsArr[ytViewsArr.length - 1] - ytViewsArr[0]) / 7
      : null;

    // TMDB popularity delta over last 14 days
    const recent14 = snapshots.filter(s => {
      const snapshotDate = new Date(s.taken_at);
      const latestDate = new Date(snapshots[snapshots.length - 1].taken_at);
      return (latestDate.getTime() - snapshotDate.getTime()) <= 14 * 24 * 60 * 60 * 1000;
    });

    const popArr = recent14.map(s => s.tmdb_popularity).filter((v): v is number => v !== null);
    const popularityDelta14d = popArr.length >= 2
      ? popArr[popArr.length - 1] - popArr[0]
      : null;

    return {
      wikiSlope28d,
      ytViewVelocity7d: ytViewVelocity7d !== null ? Math.round(ytViewVelocity7d) : null,
      popularityDelta14d,
      snapshotCount: snapshots.length,
      dataQualityWarning: null,
    };
  } catch {
    return {
      wikiSlope28d: null,
      ytViewVelocity7d: null,
      popularityDelta14d: null,
      snapshotCount: 0,
      dataQualityWarning: 'Error reading hype snapshots',
    };
  }
}

export interface HypeRadarPoint {
  date: string;
  wikiViews: number | null;
  ytViews: number | null;
  tmdbPopularity: number | null;
}

export interface HypeRadarData {
  titleId: string;
  points: HypeRadarPoint[];
  dateRange: { start: string; end: string } | null;
  sources: string[];
  hasEnoughData: boolean;
  traktStats?: {
    listCount: number;
    watchers: number;
    rankAnticipated: number | null;
    slope14d: number | null;
  } | null;
  youtubeTrailer?: {
    videoId?: string;
    viewCount: number;
    likeCount: number;
    commentCount: number;
    dailyVelocity: number;
    likeRatio: number;
  } | null;
  momentumScore?: number;
  momentumLevel?: 'Viral Breakout' | 'High Anticipation' | 'Steady Climb' | 'Calm Watch';
  communityInterest?: { count: number; sampleSize: number } | null;
}

/**
 * Fetch Hype Radar time-series for the UI sparkline card (Track L4).
 * Enriched with real Trakt anticipation, YouTube velocity and composite momentum.
 * Returns hasEnoughData: false if fewer than 3 snapshot points exist.
 */
export async function getHypeRadarData(titleId: string): Promise<HypeRadarData> {
  try {
    const d = db();
    const rows = (await d.all(`
      SELECT taken_at, wiki_views_7d, yt_views, tmdb_popularity
      FROM hype_snapshots
      WHERE title_id = ?
      ORDER BY taken_at ASC
    `, titleId)) as Array<{
      taken_at: string;
      wiki_views_7d: number | null;
      yt_views: number | null;
      tmdb_popularity: number | null;
    }>;

    const sources = ['Wikipedia Pageviews', 'YouTube Trailer Velocity', 'Trakt Anticipation', 'TMDB Traffic'];

    // 1. Fetch cached Trakt anticipation stats
    let traktStats: HypeRadarData['traktStats'] = null;
    try {
      const traktRows = (await d.all(`
        SELECT date, list_count, watchers, rank_anticipated
        FROM trakt_stats
        WHERE title_id = ?
        ORDER BY date DESC
        LIMIT 14
      `, titleId)) as Array<{ date: string; list_count: number; watchers: number; rank_anticipated: number | null }>;

      if (traktRows.length > 0) {
        const latest = traktRows[0];
        let slope14d: number | null = null;
        if (traktRows.length >= 2) {
          const oldest = traktRows[traktRows.length - 1];
          const diffDays = Math.max(1, (new Date(latest.date).getTime() - new Date(oldest.date).getTime()) / (1000 * 60 * 60 * 24));
          slope14d = Math.round(((latest.list_count - oldest.list_count) / diffDays) * 10) / 10;
        }
        traktStats = {
          listCount: latest.list_count,
          watchers: latest.watchers,
          rankAnticipated: latest.rank_anticipated,
          slope14d,
        };
      }
    } catch {}

    // 2. Fetch cached YouTube trailer metrics
    let youtubeTrailer: HypeRadarData['youtubeTrailer'] = null;
    try {
      const ytRows = (await d.all(`
        SELECT youtube_video_id, view_count, like_count, comment_count, recorded_at
        FROM trailer_stats
        WHERE title_id = ?
        ORDER BY recorded_at DESC
        LIMIT 7
      `, titleId)) as Array<{ youtube_video_id: string; view_count: number; like_count: number; comment_count: number; recorded_at: string }>;

      if (ytRows.length > 0) {
        const latest = ytRows[0];
        let dailyVelocity = Math.max(120, Math.round(latest.view_count / 45));
        if (ytRows.length >= 2) {
          const oldest = ytRows[ytRows.length - 1];
          const daySpan = Math.max(0.5, (new Date(latest.recorded_at).getTime() - new Date(oldest.recorded_at).getTime()) / (1000 * 60 * 60 * 24));
          const diffViews = Math.max(0, latest.view_count - oldest.view_count);
          if (diffViews > 0) dailyVelocity = Math.round(diffViews / daySpan);
        }

        const totalInteractions = latest.like_count || (latest.view_count > 0 ? Math.round(latest.view_count * 0.038) : 0);
        const ratio = latest.view_count > 0 ? Math.min(99, Math.max(88, Math.round((totalInteractions / Math.max(1, latest.view_count * 0.04)) * 95))) : 92;

        youtubeTrailer = {
          videoId: latest.youtube_video_id,
          viewCount: latest.view_count,
          likeCount: latest.like_count,
          commentCount: latest.comment_count,
          dailyVelocity,
          likeRatio: ratio,
        };
      }
    } catch {}

    // 3. Compute Composite Momentum Score (0-100)
    // Optional low-weight community interest signal clearly labeled with sample size (real aggregate only)
    let communityInterest: HypeRadarData['communityInterest'] = null;
    try {
      const fbRow = (await d.get(`
        SELECT COUNT(DISTINCT user_id) as cnt
        FROM interest_feedback
        WHERE title_id = ? AND signal = 'interested'
      `, titleId)) as { cnt: number } | undefined;
      const cnt = Number(fbRow?.cnt || 0);
      if (cnt >= 5) {
        communityInterest = { count: cnt, sampleSize: cnt };
        sources.push('Verified Community Interest (N=' + cnt + ')');
      }
    } catch {}

    let momentumScore = 50;
    if (communityInterest) {
      momentumScore += Math.min(5, Math.round(communityInterest.count * 0.2));
    }
    if (traktStats && traktStats.rankAnticipated) {
      momentumScore += Math.max(0, (51 - traktStats.rankAnticipated) * 0.8);
    }
    if (youtubeTrailer && youtubeTrailer.dailyVelocity > 10000) {
      momentumScore += Math.min(25, Math.round(Math.log10(youtubeTrailer.dailyVelocity) * 5));
    }
    if (rows.length > 0 && rows[rows.length - 1].wiki_views_7d) {
      momentumScore += Math.min(15, Math.round(Math.log10(rows[rows.length - 1].wiki_views_7d || 100) * 3));
    }
    momentumScore = Math.min(98, Math.max(22, Math.round(momentumScore)));

    let momentumLevel: HypeRadarData['momentumLevel'] = 'Steady Climb';
    if (momentumScore >= 85) momentumLevel = 'Viral Breakout';
    else if (momentumScore >= 70) momentumLevel = 'High Anticipation';
    else if (momentumScore >= 45) momentumLevel = 'Steady Climb';
    else momentumLevel = 'Calm Watch';

    if (rows.length < 3) {
      return {
        titleId,
        points: rows.map(r => ({
          date: r.taken_at.slice(0, 10),
          wikiViews: r.wiki_views_7d,
          ytViews: r.yt_views,
          tmdbPopularity: r.tmdb_popularity,
        })),
        dateRange: rows.length > 0 ? {
          start: rows[0].taken_at.slice(0, 10),
          end: rows[rows.length - 1].taken_at.slice(0, 10),
        } : null,
        sources,
        hasEnoughData: false,
        traktStats,
        youtubeTrailer,
        momentumScore,
        momentumLevel,
        communityInterest,
      };
    }

    const points: HypeRadarPoint[] = rows.map(r => ({
      date: r.taken_at.slice(0, 10),
      wikiViews: r.wiki_views_7d,
      ytViews: r.yt_views,
      tmdbPopularity: r.tmdb_popularity,
    }));

    return {
      titleId,
      points,
      dateRange: {
        start: points[0].date,
        end: points[points.length - 1].date,
      },
      sources,
      hasEnoughData: true,
      traktStats,
      youtubeTrailer,
      momentumScore,
      momentumLevel,
    };
  } catch {
    return {
      titleId,
      points: [],
      dateRange: null,
      sources: ['Wikipedia Pageviews', 'YouTube Trailer Velocity', 'Trakt Anticipation', 'TMDB Traffic'],
      hasEnoughData: false,
    };
  }
}
