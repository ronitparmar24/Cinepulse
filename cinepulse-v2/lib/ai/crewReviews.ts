/**
 * AI Pulse Crew reviews for real titles.
 *
 * The crew's scheduled job only wrote about the built-in demo catalogue, so real films never had a
 * crew take. This writes them per title, from the three critics `pickCrew` matches to it:
 *  - on demand, the first time someone opens a title's Community tab and the crew hasn't reviewed it;
 *  - from the daily AI tick, for a few trending / in-cinemas / upcoming titles.
 *
 * Realism without inventing anything:
 *  - each critic's score comes from the title's real audience score, their own rating bias and
 *    spread, how much they like its genres, favourite directors, and a stable per-title wobble,
 *    so the three usually disagree a little and a contrarian can be cool on a crowd-pleaser;
 *  - the words come from an LLM given only verified facts (premise, genres, director, cast, year,
 *    runtime, scores) and each critic's voice, focus and pet hates; takes that cite a number or a
 *    character name that isn't in the facts, read like a bot, or repeat each other are dropped;
 *  - before release a take is a first impression (no stars, and it says it's based on the premise
 *    and talent), after release it's a review with a half-star rating.
 * Every take is posted from the persona's labelled AI account (is_ai = 1) and shows the AI badge.
 * Nothing is written when no LLM is configured: no template filler.
 */
import { db } from '../db';
import type { Title } from '../types';
import { pickCrew } from './crew';
import { ensureAiPersonaUser } from './personas';
import { rngFrom } from '../demoCrowdText';
import { getThreeWordShingles, shingleJaccard } from './qualityGates';

const CLAIM_PREFIX = 'crew_reviews:v1:';
const RETRY_AFTER_MS = 30 * 60_000;       // a failed title (e.g. the AI provider was down) is tried again after this
const HOURLY_CAP = 30;                     // on-demand generations per hour, site-wide
const SYSTEM_PROMPT = 'You write film-forum reviews for clearly labelled AI critic personas on CinePulse. Each critic has a distinct voice. Plain, natural English, like a knowledgeable person posting. No hashtags, no emoji, no character or role names, no invented numbers, quotes, awards, box-office figures, dates or plot details beyond the facts given. Never mention being an AI or CinePulse.';

export type CrewReviewStatus = 'exists' | 'created' | 'busy' | 'skipped' | 'unavailable' | 'failed';

interface Critic {
  personaId: string;
  handle: string;
  name: string;
  lens: string;
  focus: string;
  rating: number | null;
  stance: string;
  voice: string;
}

function released(t: Title): boolean {
  return t.status === 'released' || (!!t.releaseDate && t.releaseDate <= new Date().toISOString().slice(0, 10));
}

/** A critic's score: the audience score shifted by their taste, bias and a stable per-title wobble. */
export function crewRating(t: Pick<Title, 'id' | 'voteAverage' | 'voteCount' | 'director'>, persona: any, affinity: number, lens: string): number {
  const rng = rngFrom(`crew-review:${persona.identity?.handle}:${t.id}`);
  const base = t.voteAverage && t.voteCount >= 15 ? t.voteAverage / 2 : 3.2;
  const bias = Number(persona.taste?.ratingBias ?? 0) * 0.55;
  const spread = Number(persona.taste?.ratingSpread ?? 1);
  const fav = (persona.taste?.favoriteDirectors ?? []).some((d: string) => t.director && d.toLowerCase() === t.director.toLowerCase()) ? 0.45 : 0;
  const contrarian = lens === 'wildcard' ? (base >= 3.6 ? -0.5 : base <= 2.6 ? 0.4 : 0) : 0;
  const wobble = (rng() + rng() + rng() - 1.5) * 0.55 * spread; // roughly normal
  const raw = base + bias + affinity * 0.6 + fav + contrarian + wobble;
  return Math.max(0.5, Math.min(5, Math.round(raw * 2) / 2));
}

function stanceFor(rating: number | null, affinity: number, lens: string): string {
  if (rating === null) {
    if (lens === 'wildcard') return 'sceptical: name what could go wrong';
    if (affinity > 0.3) return 'genuinely curious and hopeful, with one reservation';
    if (affinity < -0.2) return 'unconvinced so far, but fair about what might work';
    return 'cautiously interested, weighing the premise against the talent';
  }
  if (rating >= 4.5) return 'loved it, with one small caveat';
  if (rating >= 3.5) return 'liked it, with a clear reservation';
  if (rating >= 2.5) return 'mixed: real strengths and real problems';
  if (rating >= 1.5) return 'disappointed, but credits one thing that works';
  return 'did not work for them at all';
}

function voiceOf(persona: any): string {
  const v = persona.voice ?? {};
  const bits = [
    persona.identity?.bio ? `personality: ${String(persona.identity.bio).slice(0, 140)}` : null,
    v.reviewLength ? `${v.reviewLength} reviews` : null,
    Array.isArray(v.sentenceLengthRange) ? `sentences of about ${v.sentenceLengthRange[0]}-${v.sentenceLengthRange[1]} words` : null,
    v.disagreementStyle ? `${v.disagreementStyle} when they disagree` : null,
    Array.isArray(v.bannedWords) && v.bannedWords.length ? `never says "${v.bannedWords.slice(0, 3).join('", "')}"` : null,
    Array.isArray(persona.taste?.petHateTropes) && persona.taste.petHateTropes.length ? `dislikes ${persona.taste.petHateTropes.slice(0, 2).join(' and ')}` : null,
  ].filter(Boolean);
  return bits.join('; ');
}

/** Franchise words are only allowed when the title is plainly part of a series. */
function isSeriesEntry(t: Pick<Title, 'title'>): boolean {
  return /\b(2|3|4|5|6|II|III|IV|V|Part|Chapter|Returns|Reloaded)\b/.test(t.title) || /:\s/.test(t.title);
}

function factsFor(t: Title, isOut: boolean): string {
  const year = t.releaseDate?.slice(0, 4);
  return [
    `Title: ${t.title}${year ? ` (${year})` : ''}, ${t.mediaType === 'tv' ? 'series' : 'film'}, ${isOut ? 'already released' : `not released yet${t.releaseDate ? `, due ${t.releaseDate}` : ''}`}`,
    t.genres?.length ? `Genres: ${t.genres.join(', ')}` : null,
    t.director ? `Director: ${t.director}` : null,
    t.cast?.length ? `Lead actors: ${t.cast.slice(0, 4).map((c) => c.name).join(', ')}` : null,
    t.runtime ? `Runtime: ${t.runtime} minutes` : null,
    t.seasons ? `Seasons: ${t.seasons}` : null,
    t.tagline ? `Tagline: ${t.tagline}` : null,
    t.overview ? `Premise: ${t.overview.slice(0, 600)}` : null,
    isSeriesEntry(t) ? 'Part of a series: yes' : null,
    isOut && t.voteAverage && t.voteCount >= 15 ? `Audience score: ${t.voteAverage.toFixed(1)}/10 from ${t.voteCount.toLocaleString()} votes` : null,
  ].filter(Boolean).join('\n');
}

function buildPrompt(t: Title, critics: Critic[], isOut: boolean): string {
  const kind = isOut ? 'a short review of the title they have watched' : 'a first impression before release, based only on the premise, genre and the people involved (they have not seen it, and must not pretend to)';
  const rules = [
    'Each must sound like that person: their focus, personality and stance. Make the three clearly different in angle and wording. Vary the openings: at most one may start with "I", and no two may start with the same word.',
    '2 to 4 sentences, 150 to 450 characters each, first person, natural and specific, no spoilers.',
    'The words must match the stance: a 4 or 5 reads clearly positive, a 3 mixed, a 2 or lower clearly negative.',
    'Never mention a rating, stars, a score or "out of five/ten".',
    'Only use the facts above. Do not claim anything about box office, ticket sales, bookings, audience or critic reactions, awards, production history, or scenes and plot beyond the premise. Do not call it a sequel or part of a franchise unless the facts say so. No character names.',
    'Plain words, no jargon or buzzwords, no hashtags or emoji.',
  ];
  return `Verified facts (use nothing else):\n${factsFor(t, isOut)}\n\nWrite ${kind}, one per critic below.\n- ${rules.join('\n- ')}\n\n${critics.map((c, i) => `Critic ${i + 1}: ${c.name} (@${c.handle}), ${c.lens}. Focus: ${c.focus}. Voice: ${c.voice}. Stance: ${c.stance}${c.rating !== null ? ` (rates it ${c.rating}/5)` : ''}.`).join('\n')}\n\nReturn JSON only: {"reviews":[{"handle":"...","body":"..."}]} with one entry per critic, in this order.`;
}

/** Drops takes that read like a bot, cite numbers or names that aren't in the facts, or are malformed. */
export function cleanReview(raw: unknown, facts: string, characterNames: string[]): string | null {
  if (typeof raw !== 'string') return null;
  // Models like non-breaking hyphens and curly dashes; normalise them so the checks below see them.
  const t = raw.replace(/[‐-–]/g, '-').replace(/ /g, ' ').replace(/\s+/g, ' ').replace(/^["“']+|["”']+$/g, '').trim();
  if (t.length < 90 || t.length > 620) return null;
  if (/\bas an ai\b|language model|cinepulse|\[|\{|#\w|https?:/i.test(t)) return null;
  if (!/[.!?…]$/.test(t)) return null;
  // The score is shown separately; a take must not state it.
  if (/\b\d(\.\d)?\s*\/\s*(5|10)\b|\b\d(\.\d)?\s*stars?\b|out[\s-]of[\s-](five|ten|5|10)\b|\b(one|two|three|four|five|half)[\s-]stars?\b/i.test(t)) return null;
  // Claims we can't back up: box-office or sales data, or a franchise the facts don't mention.
  if (/\b(box[\s-]office|footfalls?|advance[\s-]?(sales|bookings?)|opening[\s-](weekend|day)|collections?|grossed|ticket[\s-]sales|screen[\s-]counts?|holdover|word[\s-]of[\s-]mouth)\b/i.test(t)) return null;
  if (!facts.includes('Part of a series: yes') && /\b(sequel|prequel|franchise|earlier (entries|films?|instalments?|installments?)|previous (film|instalment|installment|entry)|the original film)\b/i.test(t)) return null;
  // Case-sensitive: a character called Will or Grace shouldn't block the words "will" or "grace".
  if (characterNames.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))) return null;
  for (const m of t.match(/[$₹€£]\s?[\d.,]*\d(?:\s?(?:[MBK]\b|crore|million|billion))?/gi) ?? []) if (!facts.includes(m.trim())) return null;
  for (const m of t.match(/\b(19|20)\d{2}\b/g) ?? []) if (!facts.includes(m)) return null;
  return t;
}

const NOT_A_NAME = new Set(['Self', 'Himself', 'Herself', 'Themselves', 'Narrator', 'Voice', 'Voices', 'Young', 'Little', 'Doctor', 'King', 'Queen', 'Mister', 'Lady', 'Lord', 'Captain', 'Agent', 'Officer', 'Detective', 'Father', 'Mother', 'Uncle', 'Aunt', 'Sister', 'Brother', 'The', 'And', 'Man', 'Woman', 'Girl', 'Boy', 'Uncredited', 'Additional']);

/** Character names from the cast list: full names, plus name parts that aren't common words or titles. */
export function characterNamesOf(t: Pick<Title, 'cast'>): string[] {
  const out = new Set<string>();
  for (const c of t.cast ?? []) {
    const full = String(c.character || '').replace(/\(.*?\)/g, '').trim();
    for (const name of full.split(/\s*\/\s*/)) {
      if (name.length > 2 && !NOT_A_NAME.has(name)) out.add(name);
      for (const part of name.split(/\s+/)) if (part.length >= 4 && /^[A-Z]/.test(part) && !NOT_A_NAME.has(part)) out.add(part);
    }
  }
  return [...out];
}

async function existingCrewCount(titleId: string): Promise<number> {
  const row = await db().get<{ n: number | string }>(
    'SELECT COUNT(*) AS n FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.title_id = ? AND COALESCE(u.is_ai, 0) = 1',
    titleId,
  );
  return Number(row?.n || 0);
}

/** One writer per title at a time, and a failed attempt waits RETRY_AFTER_MS before the next. */
async function claim(titleId: string): Promise<boolean> {
  const t = Date.now();
  const res = await db().run(
    `INSERT INTO api_cache(cache_key, value, expires_at) VALUES (?, '1', ?)
     ON CONFLICT(cache_key) DO UPDATE SET value = '1', expires_at = excluded.expires_at WHERE api_cache.expires_at < ?`,
    CLAIM_PREFIX + titleId, t + RETRY_AFTER_MS, t,
  );
  return res.changes > 0;
}

async function underHourlyCap(): Promise<boolean> {
  const hour = Math.floor(Date.now() / 3600_000);
  const key = `crew_reviews_rate:${hour}`;
  const row = await db().get<{ value: string }>(
    `INSERT INTO api_cache(cache_key, value, expires_at) VALUES (?, '1', ?)
     ON CONFLICT(cache_key) DO UPDATE SET value = CAST(CAST(api_cache.value AS INTEGER) + 1 AS TEXT)
     RETURNING value`,
    key, (hour + 2) * 3600_000,
  );
  return Number(row?.value || 0) <= HOURLY_CAP;
}

/**
 * Makes sure the crew has reviewed this title. Returns quickly when they already have, someone else
 * is writing, or the hourly budget is spent; otherwise writes up to three takes (one LLM call).
 */
export async function ensureCrewReviews(title: Title, opts: { force?: boolean; useCap?: boolean; debug?: boolean } = {}): Promise<{ status: CrewReviewStatus; created: number }> {
  if (!title || title.source === 'demo') return { status: 'skipped', created: 0 };
  const { isAiCommunityEnabled } = await import('./config');
  const { aiConfigured } = await import('../demoCrowdText');
  if (!(await isAiCommunityEnabled()) || !aiConfigured()) return { status: 'unavailable', created: 0 };
  if (!opts.force && (await existingCrewCount(title.id)) > 0) return { status: 'exists', created: 0 };
  if (!opts.force && !(await claim(title.id))) return { status: 'busy', created: 0 };
  if (opts.useCap !== false && !(await underHourlyCap())) return { status: 'busy', created: 0 };

  const crew = pickCrew(title);
  if (crew.length < 3) return { status: 'failed', created: 0 };
  const isOut = released(title);
  const critics: Critic[] = crew.map((m) => {
    const rating = isOut ? crewRating(title, m.persona, m.affinity, m.lens) : null;
    return {
      personaId: m.persona.id,
      handle: m.persona.identity.handle,
      name: m.persona.identity.displayName,
      lens: m.lens === 'tracker' ? 'mainstream-audience watcher' : m.lens === 'specialist' ? 'genre specialist' : 'contrarian',
      // The tracker's usual focus is bookings data, which a review can't honestly cite.
      focus: m.lens === 'tracker' ? 'who it is made for, and whether it delivers for that crowd' : m.profile.focus,
      rating,
      stance: stanceFor(rating, m.affinity, m.lens),
      voice: voiceOf(m.persona),
    };
  });

  const prompt = buildPrompt(title, critics, isOut);
  const facts = factsFor(title, isOut);
  const { completeJson } = await import('./complete');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const res = await Promise.race([
    completeJson<{ reviews?: Array<{ handle?: string; body?: string }> }>(prompt, { systemPrompt: SYSTEM_PROMPT, maxTokens: 1800, temperature: 0.85 }),
    new Promise<null>((r) => { timer = setTimeout(() => r(null), 25_000); }),
  ]).catch(() => null);
  clearTimeout(timer);
  const list = Array.isArray(res?.data?.reviews) ? res!.data!.reviews! : [];
  if (opts.debug) console.log('[crew-review] provider:', (res as any)?.provider, 'cached:', (res as any)?.fromCache, 'keys:', res?.data ? Object.keys(res.data).join(',') : 'none');
  const characterNames = characterNamesOf(title);

  const kept: Array<{ critic: Critic; body: string }> = [];
  for (const critic of critics) {
    const entry = list.find((e) => e?.handle === critic.handle) ?? list[critics.indexOf(critic)];
    const body = cleanReview(entry?.body, facts, characterNames);
    if (opts.debug) console.log(`[crew-review] ${critic.handle}: ${body ? 'kept' : 'rejected'}: ${String(entry?.body ?? '(missing)').slice(0, 400)}`);
    if (!body) continue;
    const sh = getThreeWordShingles(body);
    if (kept.some((k) => shingleJaccard(sh, getThreeWordShingles(k.body)) > 0.3)) continue;
    kept.push({ critic, body });
  }
  if (!kept.length) return { status: 'failed', created: 0 };

  const { putReview } = await import('../reviews');
  let created = 0;
  for (const { critic, body } of kept) {
    try {
      const u = await ensureAiPersonaUser(critic.personaId);
      await putReview({ id: critic.personaId, name: u.name } as any, title.id, { body, rating: critic.rating, spoiler: false });
      created++;
    } catch { /* one bad write doesn't stop the others */ }
  }
  // Done for good: keep the claim long so nothing re-writes this title.
  if (created) await db().run('UPDATE api_cache SET expires_at = ? WHERE cache_key = ?', Date.now() + 365 * 86_400_000, CLAIM_PREFIX + title.id).catch(() => {});
  return { status: created ? 'created' : 'failed', created };
}

/** Daily tick: crew takes for a few real titles that people are likely to open. */
export async function crewReviewTick(limit = 4): Promise<{ titles: string[]; created: number }> {
  const { catalog } = await import('../catalog');
  const pools = await Promise.all([
    catalog({ media: 'all', collection: 'trending', page: 1 }).catch(() => ({ items: [] as Title[] })),
    catalog({ media: 'movie', collection: 'now-playing', page: 1 }).catch(() => ({ items: [] as Title[] })),
    catalog({ media: 'movie', collection: 'upcoming', page: 1 }).catch(() => ({ items: [] as Title[] })),
  ]);
  const seen = new Set<string>();
  const candidates = pools.flatMap((p) => p.items).filter((t) => t && t.source !== 'demo' && t.overview && !seen.has(t.id) && seen.add(t.id));
  const titles: string[] = [];
  let created = 0;
  for (const t of candidates) {
    if (titles.length >= limit) break;
    if ((await existingCrewCount(t.id)) > 0) continue;
    const r = await ensureCrewReviews(t, { useCap: false });
    if (r.status === 'created') { titles.push(t.id); created += r.created; }
  }
  return { titles, created };
}
