/** Cinema Status for Wrapped. No database imports: the story component imports this in the browser. */
import type { WrappedSummary } from './wrapped';

// ─── Cinema Status: a one-line identity for the year, from real numbers only ───

export type StatusObject = 'reel' | 'ticket' | 'glasses' | 'popcorn' | 'crystal' | 'hourglass' | 'tv' | 'clapper' | 'trophy';
export interface CinemaStatus {
  key: string;
  /** The identity, shown big: "Explorer". */
  title: string;
  /** First-person line around one bold number: before, value, after. */
  line: [string, string, string];
  object: StatusObject;
}

/**
 * Picks the status that fits the year best, most distinctive first. Every line quotes a number
 * from the summary; nothing is invented.
 */
export function cinemaStatus(w: WrappedSummary): CinemaStatus {
  const top = w.topGenres[0];
  const decadeYear = w.favoriteDecade ? Number(w.favoriteDecade.slice(0, 4)) : null;
  const p = w.predictions;
  if (p.resolved >= 3 && p.accuracy !== null && p.accuracy >= 70) {
    return { key: 'fortune', title: 'Fortune Teller', object: 'crystal', line: ['I called it before the credits. ', `${p.accuracy}%`, ' of my resolved hit-or-flop calls landed.'] };
  }
  if (w.seriesWatched >= 4 && w.seriesWatched >= w.filmsWatched * 0.6) {
    return { key: 'binger', title: 'Binge Mode', object: 'tv', line: ['“One more episode” was never one. ', String(w.seriesWatched), ' series kept me up this year.'] };
  }
  if (w.ratings.style === 'tough') {
    return { key: 'critic', title: 'Tough Critic', object: 'clapper', line: ['Stars are earned, never given. My average was ', `${w.ratings.average?.toFixed(1)}★`, ` across ${w.ratings.count} ratings.`] };
  }
  if (decadeYear !== null && decadeYear <= 1990 && w.filmsWatched >= 4) {
    return { key: 'traveller', title: 'Time Traveller', object: 'hourglass', line: ['Old is gold. Most of my year came from the ', w.favoriteDecade!, '.'] };
  }
  if (top && w.filmsWatched >= 5 && top.count / w.filmsWatched >= 0.45) {
    return { key: 'loyalist', title: `${top.name} Loyalist`, object: 'popcorn', line: ['I know what I like. ', String(top.count), ` of my titles were ${top.name.toLowerCase()}.`] };
  }
  if (w.genreCount >= 8) {
    return { key: 'explorer', title: 'Explorer', object: 'ticket', line: ['I like to play the field. ', String(w.genreCount), ' genres made it onto my screen this year.'] };
  }
  if (w.ratings.style === 'generous') {
    return { key: 'softie', title: 'Big Softie', object: 'glasses', line: ['I go in hoping to love it, and usually do. ', String(w.ratings.fiveStars), w.ratings.fiveStars === 1 ? ' film got five stars from me.' : ' films got five stars from me.'] };
  }
  if (w.filmsWatched >= 50) {
    return { key: 'marathon', title: 'Marathoner', object: 'trophy', line: ['Sleep is for the end credits. ', String(w.filmsWatched), ' titles watched this year.'] };
  }
  return { key: 'rising', title: 'Rising Star', object: 'reel', line: ['Every film lover starts somewhere. ', String(w.filmsWatched), w.filmsWatched === 1 ? ' title so far, and counting.' : ' titles so far, and counting.'] };
}
