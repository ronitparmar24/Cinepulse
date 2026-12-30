/**
 * Member lists (List Studio): create, edit, reorder, add notes, add or remove one film.
 * Reading a list's films and figures is in ./listFilms.ts; opening one list is in ./bookmarks.ts.
 */
import { db, now } from '../db';
import { titleIdAvailable } from '../catalog';
import { resolveVisibility } from './visibility';
import { getUserByUsername } from './profile';
import { logActivityEvent } from './activity';
import { listFigures, parseListItems, snapshotsFor } from './listFilms';
import type { UserList, VisibilityLevel } from '../types';

export const LIST_NAME_MAX = 100;
export const LIST_DESCRIPTION_MAX = 600;
export const LIST_NOTE_MAX = 280;
export const LIST_FILMS_MAX = 250;
export const LISTS_PER_MEMBER = 200;
const VISIBILITIES = new Set<VisibilityLevel>(['public', 'followers_only', 'private']);

export interface ListInput {
  name?: string;
  description?: string;
  isRanked?: boolean;
  visibility?: VisibilityLevel;
  titleIds?: string[];
  /** Films with notes, in order. Takes the place of titleIds when both are sent. */
  items?: Array<{ titleId: string; note?: string | null }>;
}

type Item = { titleId: string; note?: string };
type Checked = { ok: true; name?: string; description?: string; isRanked?: boolean; visibility?: VisibilityLevel; items?: Item[] } | { ok: false; error: string };

const tidy = (s: unknown) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Checks what a member sent. Only fields that were sent come back. */
export function checkListInput(input: ListInput, creating: boolean): Checked {
  const out: Extract<Checked, { ok: true }> = { ok: true };
  if (creating || input.name !== undefined) {
    const name = tidy(input.name).replace(/\s+/g, ' ');
    if (!name) return { ok: false, error: 'List name is required' };
    if (name.length > LIST_NAME_MAX) return { ok: false, error: `List name cannot exceed ${LIST_NAME_MAX} characters` };
    out.name = name;
  }
  if (input.description !== undefined) {
    const description = tidy(input.description);
    if (description.length > LIST_DESCRIPTION_MAX) return { ok: false, error: `The description can be up to ${LIST_DESCRIPTION_MAX} characters` };
    out.description = description;
  }
  if (input.isRanked !== undefined) out.isRanked = Boolean(input.isRanked);
  if (input.visibility !== undefined) {
    if (!VISIBILITIES.has(input.visibility)) return { ok: false, error: 'Choose who can see this list' };
    out.visibility = input.visibility;
  }
  const raw = input.items ?? input.titleIds;
  if (raw !== undefined) {
    if (!Array.isArray(raw)) return { ok: false, error: 'Films must be a list' };
    const seen = new Set<string>();
    const items: Item[] = [];
    for (const it of raw as unknown[]) {
      const titleId = typeof it === 'string' ? it : (it as any)?.titleId;
      if (typeof titleId !== 'string' || !titleIdAvailable(titleId)) return { ok: false, error: 'One of the films is not in the catalogue' };
      if (seen.has(titleId)) continue;
      seen.add(titleId);
      const note = typeof it === 'object' ? tidy((it as any)?.note) : '';
      if (note.length > LIST_NOTE_MAX) return { ok: false, error: `Notes can be up to ${LIST_NOTE_MAX} characters` };
      items.push(note ? { titleId, note } : { titleId });
    }
    if (items.length > LIST_FILMS_MAX) return { ok: false, error: `A list can hold up to ${LIST_FILMS_MAX} films` };
    out.items = items;
  }
  return out;
}

/** The two stored columns for a set of films, keeping snapshots already saved with the list. */
async function encodeItems(items: Item[], existing: ReturnType<typeof parseListItems> = []): Promise<{ titleIds: string; itemsJson: string }> {
  const known = new Map(existing.filter((f) => f.title).map((f) => [f.titleId, f]));
  const found = await snapshotsFor(items.filter((i) => !known.has(i.titleId)).map((i) => i.titleId));
  const full = items.map((i) => {
    const { note: _old, ...snap } = (known.get(i.titleId) ?? found.get(i.titleId) ?? { titleId: i.titleId }) as any;
    return i.note ? { ...snap, note: i.note } : snap;
  });
  return { titleIds: JSON.stringify(items.map((i) => i.titleId)), itemsJson: JSON.stringify(full) };
}

export async function createList(userId: string, input: ListInput): Promise<{ success: boolean; list?: UserList; error?: string }> {
  const checked = checkListInput(input, true);
  if (!checked.ok) return { success: false, error: checked.error };

  const d = db();
  const owned = Number(((await d.get('SELECT COUNT(*) AS n FROM user_lists WHERE user_id = ?', userId)) as any)?.n || 0);
  if (owned >= LISTS_PER_MEMBER) return { success: false, error: `You can keep up to ${LISTS_PER_MEMBER} lists` };

  const stamp = now();
  const listId = `list-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const name = checked.name!;
  const description = checked.description || null;
  const visibility = checked.visibility || 'public';
  const items = checked.items ?? [];
  const { titleIds, itemsJson } = await encodeItems(items);

  await d.run(
    `INSERT INTO user_lists (id, user_id, title, name, description, is_ranked, visibility, items_json, title_ids, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    listId, userId, name, name, description, checked.isRanked ? 1 : 0, visibility, itemsJson, titleIds, stamp, stamp,
  );
  // The activity feed names the list, so a private or followers-only list never goes in it.
  if (visibility === 'public') await logActivityEvent(userId, 'created_list', 'list', listId, { listName: name, count: items.length });

  return {
    success: true,
    list: {
      id: listId, userId, name, description, isRanked: Boolean(checked.isRanked), visibility,
      titleIds: items.map((i) => i.titleId), createdAt: stamp, updatedAt: stamp, likesCount: 0, isLiked: false, itemCount: items.length,
    },
  };
}

type OwnedRow = { user_id: string; title_ids: string | null; items_json: string | null };
async function ownedList(userId: string, listId: string): Promise<{ row?: OwnedRow; error?: string }> {
  const row = (await db().get('SELECT user_id, title_ids, items_json FROM user_lists WHERE id = ?', listId)) as OwnedRow | undefined;
  if (!row) return { error: 'List not found' };
  if (row.user_id !== userId) return { error: 'Not authorized' };
  return { row };
}

export async function updateList(userId: string, listId: string, updates: ListInput): Promise<{ success: boolean; error?: string }> {
  const checked = checkListInput(updates, false);
  if (!checked.ok) return { success: false, error: checked.error };
  const { row, error } = await ownedList(userId, listId);
  if (!row) return { success: false, error };

  const films = checked.items ? await encodeItems(checked.items, parseListItems(row)) : null;
  await db().run(
    `UPDATE user_lists SET
      title = COALESCE(?, title),
      name = COALESCE(?, name),
      description = COALESCE(?, description),
      is_ranked = COALESCE(?, is_ranked),
      visibility = COALESCE(?, visibility),
      items_json = COALESCE(?, items_json),
      title_ids = COALESCE(?, title_ids),
      updated_at = ?
     WHERE id = ?`,
    checked.name ?? null, checked.name ?? null, checked.description ?? null,
    checked.isRanked === undefined ? null : checked.isRanked ? 1 : 0,
    checked.visibility ?? null, films?.itemsJson ?? null, films?.titleIds ?? null, now(), listId,
  );
  if (checked.visibility && checked.visibility !== 'public') {
    // No longer public: its name leaves the activity feed, and strangers' saves stop showing it.
    await db().run(`DELETE FROM activity_events WHERE user_id = ? AND type = 'created_list' AND target_id = ?`, userId, listId);
  }
  return { success: true };
}

/** Puts one film on a list, or takes it off. Doing it twice changes nothing. */
export async function setListFilm(userId: string, listId: string, titleId: string, on: boolean): Promise<{ success: boolean; inList?: boolean; itemCount?: number; error?: string }> {
  if (!titleIdAvailable(titleId)) return { success: false, error: 'That film is not in the catalogue' };
  // Two taps at once (or two tabs) must not drop each other's film: save only if nothing changed
  // since the read, else read again.
  for (let attempt = 0; attempt < 5; attempt++) {
    const { row, error } = await ownedList(userId, listId);
    if (!row) return { success: false, error };
    const current = parseListItems(row);
    const has = current.some((f) => f.titleId === titleId);
    if (has === on) return { success: true, inList: on, itemCount: current.length };
    if (on && current.length >= LIST_FILMS_MAX) return { success: false, error: `A list can hold up to ${LIST_FILMS_MAX} films` };
    const next = on ? [...current, { titleId }] : current.filter((f) => f.titleId !== titleId);
    const { titleIds, itemsJson } = await encodeItems(next.map((f) => ({ titleId: f.titleId, note: (f as { note?: string }).note })), current);
    const saved = await db().run(
      `UPDATE user_lists SET title_ids = ?, items_json = ?, updated_at = ? WHERE id = ? AND COALESCE(title_ids, '') = ?`,
      titleIds, itemsJson, now(), listId, row.title_ids ?? '',
    );
    if (saved.changes) return { success: true, inList: on, itemCount: next.length };
  }
  return { success: false, error: 'The list is busy. Try again.' };
}

export async function deleteList(userId: string, listId: string): Promise<{ success: boolean; error?: string }> {
  const { row, error } = await ownedList(userId, listId);
  if (!row) return { success: false, error };
  const d = db();
  await d.run('DELETE FROM user_lists WHERE id = ?', listId);
  await d.run(`DELETE FROM likes WHERE target_type = 'list' AND target_id = ?`, listId);
  await d.run(`DELETE FROM comments WHERE target_type = 'list' AND target_id = ?`, listId);
  await d.run(`DELETE FROM activity_events WHERE type = 'created_list' AND target_id = ?`, listId);
  return { success: true };
}

async function toUserLists(rows: any[], viewerId: string | null, containing?: string): Promise<UserList[]> {
  const figures = await listFigures(rows, viewerId);
  return rows.map((r) => {
    const f = figures.get(r.id)!;
    const titleIds = parseListItems(r).map((i) => i.titleId);
    return {
      id: r.id,
      userId: r.user_id,
      name: r.name || r.title || '',
      description: r.description,
      isRanked: Boolean(Number(r.is_ranked)),
      visibility: (r.visibility as VisibilityLevel) || 'public',
      titleIds,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      likesCount: f.likesCount,
      bookmarksCount: f.bookmarksCount,
      isLiked: f.isLiked,
      itemCount: titleIds.length,
      coverPosters: f.coverPosters,
      ...(containing ? { contains: titleIds.includes(containing) } : {}),
    };
  });
}

/** The signed-in member's own lists, newest edit first. `titleId` also says which ones hold it. */
export async function getMyLists(userId: string, titleId?: string): Promise<UserList[]> {
  const rows = (await db().all('SELECT * FROM user_lists WHERE user_id = ? ORDER BY updated_at DESC', userId)) as any[];
  return toUserLists(rows, userId, titleId);
}

export async function getUserLists(targetUsername: string, viewerId: string | null): Promise<Array<UserList>> {
  const target = await getUserByUsername(targetUsername);
  if (!target) return [];
  const rows = (await db().all('SELECT * FROM user_lists WHERE user_id = ? ORDER BY created_at DESC', target.id)) as any[];
  // One decision per visibility level, not one per list.
  const levels = [...new Set(rows.map((r) => (r.visibility as VisibilityLevel) || 'public'))];
  const allowed = new Map(await Promise.all(levels.map(async (v) => [v, (await resolveVisibility(viewerId, target.id, 'list', v)).allowed] as const)));
  return toUserLists(rows.filter((r) => allowed.get((r.visibility as VisibilityLevel) || 'public')), viewerId);
}
