/**
 * CinePulse v9 — Client-Safe AI Types & Constants
 */

export const CREW_QUESTIONS = [
  { key: 'hit_or_flop', label: 'Hit or Flop outlook?' },
  { key: 'theatre_worth', label: 'Worth seeing on the big screen?' },
  { key: 'best_comparison', label: 'What is this most comparable to?' }
];

export interface CrewTake {
  personaId: string;
  handle: string;
  displayName: string;
  avatarUrl: string;
  archetype: string;
  choice: 'hit' | 'flop';
  confidence: number;
  tasteMatchPercent?: number | null;
  take: string;
  /** Word shown on the verdict chip ("Hit", "Big screen", "Binge it", "Closest to"…). */
  verdictLabel?: string;
  /** For the comparison question: the real title (from TMDB recommendations) being compared to. */
  compare?: { id: string; title: string; year: string | null; poster: string | null } | null;
}

export interface CrewQuestionPanel {
  key: string;
  label: string;
  takes: CrewTake[];
  /** Panel summary; null when there is nothing to summarise. */
  verdict: {
    label: string;
    text: string;
    tone: 'hit' | 'flop' | 'neutral';
    yes: number;
    total: number;
    /** 0-100: how far the panel leans to "yes", weighted by confidence. */
    lean: number;
    yesLabel?: string;
    noLabel?: string;
  } | null;
}

export interface AskTheCrewResponse {
  titleId: string;
  questionKey: string;
  questionText: string;
  takes: CrewTake[];
  cached: boolean;
  /** Every question at once, so the client can switch without another request. */
  questions?: CrewQuestionPanel[];
  /** What the verdicts are based on, e.g. "Based on the CinePulse Forecast · trailer views, Trakt". */
  basis?: string;
  computedAt?: string;
  writtenBy?: 'ai' | 'template';
  mediaType?: 'movie' | 'tv';
}
