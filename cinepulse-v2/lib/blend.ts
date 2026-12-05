/**
 * Taste Blend: two members' tastes side by side, with what to watch together.
 *
 * The score is the existing co-rating taste match when you've rated at least 5 of the same films;
 * otherwise it falls back to how similar your genre mixes are, and says so. Each side's library is
 * used only as far as that member's privacy allows: ratings (score, agree/clash, loved) need their
 * ratings to be visible to you, watchlist picks need their watchlist to be.
 */
import { catalog } from './catalog';
import { db } from './db';
import { bad, notFound } from './errors';
import { getUserByUsername } from './social/profile';
import { getTasteMatch } from './social/differentiators';
import { resolveVisibility } from './social/visibility';
import type { Title } from './types';

interface LibRow { title_id: string; status: string; rating: number | null; title_json: string }
interface Entry { id: string; status: string; rating: number | null; title: Title }
export interface BlendTitle { id: string; title: string; poster: string | null; year: string | null }
export interface BlendPerson { name: string; username: string | null; avatarUrl: string | null }
export interface Blend {
  me: BlendPerson; them: BlendPerson;
  score: number | null;
  basis: 'ratings' | 'genres' | 'none';
  coRated: number;
  genres: Array<{ name: string; mine: number; theirs: number }>;
  agree: Array<BlendTitle & { mine: number; theirs: number }>;
  clash: Array<BlendTitle & { mine: number; theirs: number }>;
  together: Array<BlendTitle & { reason: string }>;
  private: { ratings: boolean; watchlist: boolean };
}

const brief = (t: Title): BlendTitle => ({ id: t.id, title: t.title, poster: t.poster, year: t.releaseDate ? t.releaseDate.slice(0, 4) : null });

async function library(userId: string): Promise<Entry[]> {
  const rows = (await db().all('SELECT title_id, status, rating, title_json FROM library WHERE user_id = ?', userId)) as LibRow[];
  const out: Entry[] = [];
  for (const r of rows) {
    try { out.push({ id: r.title_id, status: r.status, rating: r.rating == null ? null : Number(r.rating), title: JSON.parse(r.title_json) as Title }); } catch { /* skip a broken row */ }
  }
  return out;
}

/** Share (0–100) of each genre across a member's watched, rated and watchlisted titles. */
export function genreShares(entries: Entry[]): Map<string, number> {
  const counts = new Map<string, number>();
  let total = 0;
  for (const e of entries) {
    const weight = e.rating != null ? 1 + e.rating / 5 : e.status === 'watched' ? 1 : 0.6;
    for (const g of e.title.genres ?? []) { counts.set(g, (counts.get(g) ?? 0) + weight); total += weight; }
  }
  return new Map([...counts].map(([g, n]) => [g, total ? Math.round((n / total) * 1000) / 10 : 0]));
}

/** Cosine similarity of two genre mixes as 0–100 (exported for tests). */
export function genreSimilarity(a: Map<string, number>, b: Map<string, number>): number | null {
  if (!a.size || !b.size) return null;
  let dot = 0, na = 0, nb = 0;
  for (const g of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(g) ?? 0, y = b.get(g) ?? 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  return na && nb ? Math.round((dot / Math.sqrt(na * nb)) * 100) : null;
}

const person = (u: { name?: string; display_name?: string | null; username?: string | null; avatar_url?: string | null; avatarUrl?: string | null }): BlendPerson => ({
  name: u.display_name || u.name || u.username || 'Member', username: u.username ?? null, avatarUrl: u.avatar_url ?? u.avatarUrl ?? null,
});

export async function getBlend(viewerId: string, otherUsername: string): Promise<Blend> {
  const other = await getUserByUsername(otherUsername);
  if (!other) throw notFound('User not found');
  if (other.id === viewerId) throw bad('Pick someone else to blend with.');
  const meRow = await db().get<{ name: string; display_name: string | null; username: string | null; avatar_url: string | null }>('SELECT name, display_name, username, avatar_url FROM users WHERE id = ?', viewerId);

  const [ratingsOk, watchlistOk] = await Promise.all([
    resolveVisibility(viewerId, other.id, 'ratings').then((d) => d.allowed),
    resolveVisibility(viewerId, other.id, 'watchlist').then((d) => d.allowed),
  ]);
  const [mine, theirsAll] = await Promise.all([library(viewerId), library(other.id)]);
  // Only what their privacy settings let you see.
  const theirs = theirsAll
    .filter((e) => (e.status === 'watchlist' ? watchlistOk : ratingsOk))
    .map((e) => (ratingsOk ? e : { ...e, rating: null }));

  const myShares = genreShares(mine);
  const theirShares = genreShares(theirs);
  const match = ratingsOk ? await getTasteMatch(viewerId, other.username || otherUsername) : null;
  const byGenre = genreSimilarity(myShares, theirShares);
  const score = match?.score != null ? match.score : byGenre;
  const basis: Blend['basis'] = match?.score != null ? 'ratings' : byGenre != null ? 'genres' : 'none';

  const genres = [...new Set([...myShares.keys(), ...theirShares.keys()])]
    .map((name) => ({ name, mine: myShares.get(name) ?? 0, theirs: theirShares.get(name) ?? 0 }))
    .sort((a, b) => (b.mine + b.theirs) - (a.mine + a.theirs))
    .slice(0, 6);

  const theirById = new Map(theirs.map((e) => [e.id, e]));
  const bothRated = mine.filter((e) => e.rating != null && theirById.get(e.id)?.rating != null).map((e) => ({ e, t: theirById.get(e.id)! }));
  const agree = bothRated.filter(({ e, t }) => e.rating! >= 4 && t.rating! >= 4)
    .sort((x, y) => (y.e.rating! + y.t.rating!) - (x.e.rating! + x.t.rating!)).slice(0, 6)
    .map(({ e, t }) => ({ ...brief(e.title), mine: e.rating!, theirs: t.rating! }));
  const clash = bothRated.filter(({ e, t }) => Math.abs(e.rating! - t.rating!) >= 2)
    .sort((x, y) => Math.abs(y.e.rating! - y.t.rating!) - Math.abs(x.e.rating! - x.t.rating!)).slice(0, 4)
    .map(({ e, t }) => ({ ...brief(e.title), mine: e.rating!, theirs: t.rating! }));

  // Watch together: both want it, then one loved it and the other wants it, then fresh picks.
  const theirName = person(other).name.split(' ')[0];
  const seenByEither = new Set([...mine, ...theirs].filter((e) => e.status === 'watched' || e.rating != null).map((e) => e.id));
  const together: Blend['together'] = [];
  const add = (t: Title, reason: string) => { if (!together.some((x) => x.id === t.id) && together.length < 8) together.push({ ...brief(t), reason }); };
  const myWant = new Set(mine.filter((e) => e.status === 'watchlist').map((e) => e.id));
  for (const e of theirs) if (e.status === 'watchlist' && myWant.has(e.id)) add(e.title, 'On both your watchlists');
  for (const e of theirs) if ((e.rating ?? 0) >= 4 && myWant.has(e.id)) add(e.title, `${theirName} loved it · on your watchlist`);
  const theirWant = new Set(theirs.filter((e) => e.status === 'watchlist').map((e) => e.id));
  for (const e of mine) if ((e.rating ?? 0) >= 4 && theirWant.has(e.id)) add(e.title, `You loved it · on ${theirName}’s watchlist`);
  const sharedGenre = genres.find((g) => g.mine > 0 && g.theirs > 0)?.name;
  if (together.length < 6 && sharedGenre) {
    const fresh = await catalog({ media: 'all', collection: 'trending', genre: sharedGenre, page: 1 }).then((r) => r.items).catch(() => [] as Title[]);
    for (const t of fresh) if (!seenByEither.has(t.id)) add(t, `Trending ${sharedGenre.toLowerCase()} · a genre you both like`);
  }

  return {
    me: person(meRow ?? {}), them: person(other), score, basis, coRated: match?.coWatchedCount ?? bothRated.length,
    genres, agree, clash, together, private: { ratings: !ratingsOk, watchlist: !watchlistOk },
  };
}
