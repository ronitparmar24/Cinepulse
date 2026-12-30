'use client';
/** Shapes and small pieces shared by the lists page, the list editor and the add-to-list dialog. */
import { useEffect, useState } from 'react';
import { Globe2, ListVideo, Lock, Users } from 'lucide-react';
import type { CatalogResponse, Title, TrendingList, UserList, VisibilityLevel } from '@/lib/types';
import { api, tmdbImg } from './client';
import './lists.css';

export interface ListFilmView { titleId: string; title: string; poster: string | null; releaseDate: string | null; mediaType?: 'movie' | 'tv'; note?: string; rank?: number }
export interface ListDetailView {
  id: string; name: string; description: string | null; isRanked: boolean; visibility: VisibilityLevel;
  owner: { id: string; username: string; displayName: string; avatarUrl: string | null };
  films: ListFilmView[]; filmCount: number;
  likesCount: number; isLiked: boolean; commentsCount: number; bookmarksCount: number; isBookmarked: boolean;
  createdAt: string; updatedAt: string;
}
/** One list on a shelf, whichever endpoint it came from. */
export interface ListCardView {
  id: string; name: string; description: string | null; isRanked: boolean; visibility: VisibilityLevel;
  filmCount: number; covers: string[]; likes: number; saves: number; saved: boolean;
  owner: { username: string; displayName: string } | null;
}

const posters = (list?: Array<string | null>) => (list ?? []).filter((p): p is string => Boolean(p));
export const fromTrending = (l: TrendingList): ListCardView => ({
  id: l.listId, name: l.name, description: l.description, isRanked: Boolean(l.isRanked), visibility: 'public', filmCount: l.filmCount,
  covers: posters(l.coverPosters), likes: l.likesCount, saves: l.bookmarksCount, saved: Boolean(l.viewerBookmarked), owner: l.owner,
});
export const fromOwn = (l: UserList): ListCardView => ({
  id: l.id, name: l.name, description: l.description ?? null, isRanked: l.isRanked, visibility: l.visibility, filmCount: l.itemCount ?? 0,
  covers: posters(l.coverPosters), likes: l.likesCount ?? 0, saves: l.bookmarksCount ?? 0, saved: false, owner: null,
});

export const VISIBILITY: Record<VisibilityLevel, { label: string; hint: string; Icon: typeof Globe2 }> = {
  public: { label: 'Public', hint: 'Anyone can open it', Icon: Globe2 },
  followers_only: { label: 'Followers', hint: 'Only people who follow you', Icon: Users },
  private: { label: 'Only me', hint: 'Nobody else can open it', Icon: Lock },
};

export const filmsLabel = (n: number) => `${n} ${n === 1 ? 'title' : 'titles'}`;

/** Up to four posters fanned like prints in a hand. They spread when the card is hovered or focused. */
export function ListFan({ covers, eager = false }: { covers: string[]; eager?: boolean }) {
  const shown = covers.slice(0, 4);
  if (!shown.length) return <span className="ls-fan is-empty" aria-hidden="true"><ListVideo size={30} /></span>;
  return (
    <span className="ls-fan" data-n={shown.length} aria-hidden="true">
      {shown.map((src, i) => (
        <img key={src} src={tmdbImg(src, 185)} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async"
          style={{ '--p': i - (shown.length - 1) / 2, zIndex: shown.length - i } as React.CSSProperties}
          onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
      ))}
    </span>
  );
}

/** Catalogue search as you type; what's trending when the box is empty. `null` while the first answer loads. */
export function useTitleSearch(query: string): { results: Title[] | null; searching: boolean; failed: boolean } {
  const [results, setResults] = useState<Title[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const q = query.trim();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setFailed(false);
      api<CatalogResponse>(`/catalog?${q ? `query=${encodeURIComponent(q)}&` : ''}collection=trending&media=all`, 'GET', undefined, controller.signal)
        .then((d) => setResults(d.items.slice(0, 20)))
        .catch(() => { if (!controller.signal.aborted) { setResults([]); setFailed(true); } })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, q ? 280 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);
  return { results, searching, failed };
}
