/** Picks the film a chat answer is about, from its tool cards (pure; used by ChatMessage). */
import type { ChatCard } from '../hooks/useChat';
import type { ChatSubjectData } from './ChatSubject';

/**
 * The one film an answer is about (for the poster header), or null when it covers several films
 * (comparisons, lists) or none. Prefers the details card, which has the fullest facts.
 */
export function subjectOf(cards: ChatCard[] | undefined): ChatSubjectData | null {
  if (!cards?.length || cards.some((c) => c.type === 'compare')) return null;
  const ids = new Set<string>();
  for (const c of cards) {
    const d = (c.data || {}) as any;
    if (['title', 'forecast', 'pulse'].includes(c.type) && (d.id || d.titleId)) ids.add(String(d.id ?? d.titleId));
  }
  if (ids.size !== 1) return null;
  const details = cards.find((c) => c.type === 'title' && (c.data as any)?.poster);
  if (details) {
    const d = details.data as any;
    return { id: d.id, title: d.title, poster: d.poster, releaseDate: d.releaseDate, runtime: d.runtime, director: d.director, genres: d.genres, voteAverage: d.voteAverage, mediaType: d.mediaType, otherMatches: d.otherMatches };
  }
  const any = cards.find((c) => ['forecast', 'pulse'].includes(c.type) && (c.data as any)?.poster);
  if (!any) return null;
  const d = any.data as any;
  return { id: d.titleId ?? d.id, title: d.title ?? d.titleName, poster: d.poster, releaseDate: d.releaseDate, genres: d.genres };
}
