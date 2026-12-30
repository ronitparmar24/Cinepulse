import { db, now } from '../db';
import type { TrendingList } from '../types';
import { listFigures, parseListItems, resolveListFilms } from './listFilms';
import { resolveVisibility } from './visibility';

export async function bookmarkList(
  userId: string,
  listId: string
): Promise<{ success: boolean; bookmarked: boolean; bookmarksCount: number; error?: string; httpStatus?: number }> {
  const d = db();

  const list = (await d.get(`SELECT id, user_id, visibility FROM user_lists WHERE id = ?`, listId)) as any;
  if (!list) return { success: false, bookmarked: false, bookmarksCount: 0, error: 'List not found', httpStatus: 404 };
  if (list.visibility !== 'public') {
    return { success: false, bookmarked: false, bookmarksCount: 0, error: 'Cannot bookmark a private list', httpStatus: 403 };
  }

  const stamp = now();
  (await d.run(`INSERT INTO list_bookmarks (user_id, list_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, userId, listId, stamp));

  const count = ((await d.get(`SELECT COUNT(*) as count FROM list_bookmarks WHERE list_id = ?`, listId)) as any)?.count || 0;
  return { success: true, bookmarked: true, bookmarksCount: Number(count) };
}

export async function unbookmarkList(
  userId: string,
  listId: string
): Promise<{ success: boolean; bookmarked: boolean; bookmarksCount: number; error?: string; httpStatus?: number }> {
  const d = db();
  (await d.run(`DELETE FROM list_bookmarks WHERE user_id = ? AND list_id = ?`, userId, listId));
  const count = ((await d.get(`SELECT COUNT(*) as count FROM list_bookmarks WHERE list_id = ?`, listId)) as any)?.count || 0;
  return { success: true, bookmarked: false, bookmarksCount: Number(count) };
}

export async function getBookmarkedLists(userId: string): Promise<TrendingList[]> {
  const d = db();

  const rows = (await d.all(`
    SELECT
      ul.id, ul.title as list_name, ul.description, ul.updated_at, ul.title_ids, ul.items_json, ul.visibility, ul.is_ranked,
      u.id as owner_id, u.username, u.display_name, u.name, u.avatar_url
    FROM list_bookmarks lb
    JOIN user_lists ul ON ul.id = lb.list_id
    JOIN users u ON u.id = ul.user_id
    WHERE lb.user_id = ?
      AND ul.visibility = 'public'
    ORDER BY lb.created_at DESC
  `, userId)) as any[];

  return toTrendingLists(rows, userId);
}

/** List rows (joined with their owner) as list cards. */
export async function toTrendingLists(rows: any[], viewerId: string | null): Promise<TrendingList[]> {
  const figures = await listFigures(rows, viewerId);
  return rows.map((r) => {
    const f = figures.get(r.id)!;
    return {
      listId: r.id,
      name: r.list_name,
      description: r.description,
      isRanked: Boolean(Number(r.is_ranked || 0)),
      owner: { id: r.owner_id, username: r.username, displayName: r.display_name || r.name, avatarUrl: r.avatar_url },
      filmCount: f.filmCount,
      coverPosters: f.coverPosters,
      likesCount: f.likesCount,
      bookmarksCount: f.bookmarksCount,
      updatedAt: r.updated_at,
      viewerBookmarked: f.isBookmarked,
    };
  });
}

export async function getListById(
  listId: string,
  viewerId: string | null
): Promise<{
  allowed: boolean;
  error?: string;
  httpStatus?: number;
  list?: any;
}> {
  const d = db();

  const row = (await d.get(`
    SELECT ul.*, u.username, u.display_name, u.name, u.avatar_url, u.bio
    FROM user_lists ul
    JOIN users u ON u.id = ul.user_id
    WHERE ul.id = ?
  `, listId)) as any;

  if (!row) return { allowed: false, error: 'List not found', httpStatus: 404 };

  // Visibility check
  const isOwner = viewerId === row.user_id;
  // The one shared rule: private lists, followers-only lists, private accounts and blocks.
  const decision = await resolveVisibility(viewerId, row.user_id, 'list', row.visibility || 'public');
  if (!decision.allowed) {
    const why = row.visibility === 'private' ? 'This list is private' : row.visibility === 'followers_only' ? 'Only followers can see this list' : 'This list is not available';
    return { allowed: false, error: why, httpStatus: 403 };
  }

  const [resolved, figures, comments] = await Promise.all([
    resolveListFilms(parseListItems(row)),
    listFigures([row], viewerId),
    d.get(`SELECT COUNT(*) AS n FROM comments WHERE target_type = 'list' AND target_id = ? AND deleted_at IS NULL AND hidden_at IS NULL`, listId),
  ]);
  const films = resolved.map((f, index) => ({ ...f, rank: index + 1 }));
  const { likesCount, isLiked, bookmarksCount, isBookmarked } = figures.get(listId)!;

  return {
    allowed: true,
    list: {
      id: row.id,
      name: row.title || row.name,
      description: row.description,
      isRanked: Boolean(Number(row.is_ranked)),
      visibility: row.visibility,
      owner: {
        id: row.user_id,
        username: row.username,
        displayName: row.display_name || row.name,
        avatarUrl: row.avatar_url,
        bio: row.bio,
      },
      films,
      filmCount: films.length,
      likesCount,
      isLiked,
      commentsCount: Number((comments as any)?.n || 0),
      bookmarksCount,
      isBookmarked,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      isOwner,
    },
  };
}

export async function isListBookmarked(userId: string, listId: string): Promise<boolean> {
  const d = db();
  return Boolean((await d.get(`SELECT 1 FROM list_bookmarks WHERE user_id = ? AND list_id = ?`, userId, listId)));
}
