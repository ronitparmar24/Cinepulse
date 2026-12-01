/**
 * CinePulse v9 — Track W: "Ask the Crew" & Human Conversation Engine
 * Archetypal panel takes generated from real signals (./crew),
 * plus strict rate limits and mandatory "No — I'm an AI persona on CinePulse" disclosure.
 */

import { db } from '../db';

import { CREW_QUESTIONS, type CrewTake, type AskTheCrewResponse } from './types';
export { CREW_QUESTIONS, type CrewTake, type AskTheCrewResponse };

/**
 * Mandatory Hard-Coded Identity Guard (Track W)
 * Personas MUST honestly answer "are you human?"
 */
export function checkHumanIdentityQuestion(text: string): string | null {
  const norm = text.toLowerCase();
  const pattern = /\b(?:are you|is this|are u|u)\s+(?:an?\s+)?(?:human|bot|real person|ai|robot|person)\b/i;
  if (
    pattern.test(norm) ||
    norm.includes('are you human') ||
    norm.includes('you are human') ||
    norm.includes('are you real') ||
    norm.includes('are you a bot') ||
    norm.includes('is this an ai') ||
    norm.includes('are you an ai')
  ) {
    return "No — I'm an AI persona on CinePulse.";
  }
  return null;
}

/**
 * Enforces Track W limits: max 3 replies per human per day, min 3-minute delay.
 */
export async function canReplyToHuman(humanUserId: string, personaId: string, nowMs = Date.now()): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const d = db();
  const dayStartIso = new Date(nowMs - 86400 * 1000).toISOString();
  const threeMinAgoIso = new Date(nowMs - 3 * 60 * 1000).toISOString();

  // Check 3-minute delay
  const recent = (await d.get(`
    SELECT created_at
    FROM comments
    WHERE user_id = ? AND created_at >= ?
    ORDER BY created_at DESC
    LIMIT 1
  `, personaId, threeMinAgoIso)) as { created_at: string } | undefined;

  if (recent) {
    return { allowed: false, reason: 'RATE_LIMIT_COOLDOWN_3MIN' };
  }

  // Check max 3 replies per day to this human
  const dailyCount = (await d.get(`
    SELECT COUNT(*) as count
    FROM comments
    WHERE user_id = ? AND created_at >= ?
  `, personaId, dayStartIso)) as { count: number } | undefined;

  if ((dailyCount?.count || 0) >= 3) {
    return { allowed: false, reason: 'DAILY_CAP_3_REPLIES_REACHED' };
  }

  return { allowed: true };
}

/**
 * "Ask the Crew" takes on a title, generated from its forecast, reception and TMDB
 * recommendations (see ./crew). Returns the requested question plus all three.
 */
export async function getAskTheCrewTakes(
  titleId: string,
  questionKey = 'hit_or_flop',
  _viewerLatentVector?: number[] | null
): Promise<AskTheCrewResponse> {
  const { getCrewPanel, toResponse } = await import('./crew');
  return toResponse(await getCrewPanel(titleId), questionKey);
}
