/**
 * The films inside member lists.
 *
 * `user_lists.title_ids` holds the order (an array of title ids). `items_json` holds one object per
 * film with the member's note and a small snapshot (title, poster, date), so a list opens with one
 * read. Older rows only have ids; those films are filled in from library snapshots, then the
 * catalogue. Every list surface (Explore, profiles, saved lists, search, List Studio) reads here.
 */
import { db } from '../db';
import { titleById, titleIdAvailable } from '../catalog';

export interface ListFilm {
  titleId: string;
  title: string;
  poster: string | null;
  releaseDate: string | null;
  mediaType: 'movie' | 'tv';
  note?: string;
}

type PartialFilm = { titleId: string } & Partial<Omit<ListFilm, 'titleId'>>;
export interface ListRowJson { title_ids?: string | null; items_json?: string | null }

/** Catalogue lookups one read may make for films nobody has a snapshot of. */
const MAX_LOOKUPS = 60;
const LOOKUPS_AT_ONCE = 6;

function parseArray(json: string | null | undefined): unknown[] {
  try {
    const value = JSON.parse(json || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** A list row's films in order, with whatever is stored about each. Unavailable ids are dropped. */
export function parseListItems(row: ListRowJson): PartialFilm[] {
  const stored = new Map<string, PartialFilm>();
  for (const it of parseArray(row.items_json)) {
    if (it && typeof it === 'object' && typeof (it as any).titleId === 'string') stored.set((it as any).titleId, it as PartialFilm);
  }
  const ids = parseArray(row.title_ids ?? row.items_json).map((it) => (typeof it === 'string' ? it : (it as any)?.titleId));
  const seen = new Set<string>();
  const films: PartialFilm[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id) || !titleIdAvailable(id)) continue;
    seen.add(id);
    films.push(stored.get(id) ?? { titleId: id });
  }
  return films;
}

const snapshot = (t: any, id: string): Omit<ListFilm, 'note'> => ({
  titleId: id,
  title: String(t.title),
  poster: typeof t.poster === 'string' ? t.poster : null,
  releaseDate: typeof t.releaseDate === 'string' ? t.releaseDate : null,
  mediaType: t.mediaType === 'tv' || id.startsWith('tv-') ? 'tv' : 'movie',
});

/** Title snapshots for these ids: one library read, then the catalogue for the rest. */
export async function snapshotsFor(ids: string[]): Promise<Map<string, Omit<ListFilm, 'note'>>> {
  const out = new Map<string, Omit<ListFilm, 'note'>>();
  const wanted = [...new Set(ids)];
  for (let i = 0; i < wanted.length; i += 200) {
    const part = wanted.slice(i, i + 200);
    const rows = (await db().all(
      `SELECT title_id, MAX(title_json) AS title_json FROM library WHERE title_json IS NOT NULL AND title_id IN (${part.map(() => '?').join(',')}) GROUP BY title_id`,
      ...part,
    )) as { title_id: string; title_json: string }[];
    for (const r of rows) {
      try {
        const t = JSON.parse(r.title_json);
        if (t?.title) out.set(r.title_id, snapshot(t, r.title_id));
      } catch { /* a broken snapshot: ask the catalogue */ }
    }
  }
  const missing = wanted.filter((id) => !out.has(id)).slice(0, MAX_LOOKUPS);
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const id = missing[next++]!;
      try { out.set(id, snapshot(await titleById(id), id)); } catch { /* gone or unreachable: left out */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, missing.length) }, worker));
  return out;
}

/** Fills in films that have no stored snapshot. Films that cannot be resolved are left out. */
export async function resolveListFilms(items: PartialFilm[]): Promise<ListFilm[]> {
  const found = await snapshotsFor(items.filter((f) => !f.title).map((f) => f.titleId));
  return items.flatMap((f) => {
    const base = f.title ? snapshot(f, f.titleId) : found.get(f.titleId);
    if (!base) return [];
    return [{ ...base, ...(f.note ? { note: String(f.note) } : {}) }];
  });
}

export interface ListFigures { filmCount: number; coverPosters: Array<string | null>; likesCount: number; bookmarksCount: number; isLiked: boolean; isBookmarked: boolean }

/** Covers, film counts, likes and saves for many list rows at once (a handful of queries in all). */
export async function listFigures(rows: Array<ListRowJson & { id: string }>, viewerId: string | null, covers = 4): Promise<Map<string, ListFigures>> {
  const out = new Map<string, ListFigures>();
  if (!rows.length) return out;
  const d = db();
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(',');
  const items = new Map(rows.map((r) => [r.id, parseListItems(r)]));
  const [found, likes, saves, liked, saved] = await Promise.all([
    snapshotsFor([...items.values()].flatMap((films) => films.slice(0, covers).filter((f) => !f.title).map((f) => f.titleId))),
    d.all(`SELECT target_id AS id, COUNT(*) AS n FROM likes WHERE target_type = 'list' AND target_id IN (${marks}) GROUP BY target_id`, ...ids),
    d.all(`SELECT list_id AS id, COUNT(*) AS n FROM list_bookmarks WHERE list_id IN (${marks}) GROUP BY list_id`, ...ids),
    viewerId ? d.all(`SELECT target_id AS id FROM likes WHERE target_type = 'list' AND user_id = ? AND target_id IN (${marks})`, viewerId, ...ids) : [],
    viewerId ? d.all(`SELECT list_id AS id FROM list_bookmarks WHERE user_id = ? AND list_id IN (${marks})`, viewerId, ...ids) : [],
  ]);
  const count = (list: any[]) => new Map(list.map((r) => [String(r.id), Number(r.n)]));
  const likeCounts = count(likes as any[]), saveCounts = count(saves as any[]);
  const likedIds = new Set((liked as any[]).map((r) => String(r.id))), savedIds = new Set((saved as any[]).map((r) => String(r.id)));
  for (const r of rows) {
    const films = items.get(r.id)!;
    out.set(r.id, {
      filmCount: films.length,
      coverPosters: films.slice(0, covers).map((f) => (f.title ? f.poster ?? null : found.get(f.titleId)?.poster ?? null)),
      likesCount: likeCounts.get(r.id) ?? 0,
      bookmarksCount: saveCounts.get(r.id) ?? 0,
      isLiked: likedIds.has(r.id),
      isBookmarked: savedIds.has(r.id),
    });
  }
  return out;
}
