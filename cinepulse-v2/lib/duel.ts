/**
 * Daily Box-Office Duel: five rounds a day, the same for everyone. Each round shows two real films;
 * the player picks the one that earned more worldwide. Grosses are TMDB's reported worldwide box
 * office (USD) and are revealed only after a pick.
 *
 * The day's films are drawn deterministically from TMDB's top-rated films (well known, with
 * reported grosses), so every visitor gets the same duel, and cached for the day. Pairs whose
 * grosses are within 10% of each other are skipped so no round is a coin flip.
 *
 * Signed-in players' answers are stored (one row per day), which gives streaks and a friends board.
 * A streak survives one missed day per week (a "freeze"), like the habit apps it borrows from.
 */
import { catalog, titleById } from './catalog';
import { cacheGet, cacheSet, db, now } from './db';
import { bad } from './errors';
import type { Title } from './types';

export const ROUNDS = 5;
const LAUNCH_DAY = '2026-12-05';
const DAY = 86_400_000;

export interface DuelFilm { id: string; title: string; poster: string | null; year: string | null }
export interface DuelRoundPublic { a: DuelFilm; b: DuelFilm }
interface DuelRoundFull extends DuelRoundPublic { grossA: number; grossB: number }
export type Pick = 'a' | 'b';
export interface RoundResult { pick: Pick; correct: boolean; winner: Pick; grossA: number; grossB: number }

export const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
export const duelNumber = (day: string) => Math.max(1, Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${LAUNCH_DAY}T00:00:00Z`)) / DAY) + 1);

/** Small deterministic PRNG (mulberry32) seeded from the day, so every visitor gets the same duel. */
function rng(seedText: string) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) { h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const film = (t: Title): DuelFilm => ({ id: t.id, title: t.title, poster: t.poster, year: t.releaseDate ? t.releaseDate.slice(0, 4) : null });

/** Pure: pairs from candidates with grosses, skipping near-ties (exported for tests). */
export function buildRounds(candidates: Array<{ title: Title; gross: number }>, day: string, rounds = ROUNDS): DuelRoundFull[] {
  const rand = rng(`duel:${day}`);
  const pool = candidates.filter((c) => c.gross >= 1_000_000).map((c) => ({ c, k: rand() })).sort((x, y) => x.k - y.k).map((x) => x.c);
  const out: DuelRoundFull[] = [];
  const used = new Set<string>();
  for (let i = 0; i < pool.length && out.length < rounds; i++) {
    const first = pool[i];
    if (used.has(first.title.id)) continue;
    const partner = pool.slice(i + 1).find((p) => !used.has(p.title.id) && Math.abs(p.gross - first.gross) / Math.max(p.gross, first.gross) >= 0.1);
    if (!partner) continue;
    used.add(first.title.id); used.add(partner.title.id);
    // Which side the bigger earner sits on is random too.
    const flip = rand() < 0.5;
    const [A, B] = flip ? [partner, first] : [first, partner];
    out.push({ a: film(A.title), b: film(B.title), grossA: A.gross, grossB: B.gross });
  }
  return out;
}

async function loadRounds(day: string): Promise<DuelRoundFull[]> {
  const key = `duel:rounds:v1:${day}`;
  const cached = await cacheGet<DuelRoundFull[]>(key);
  if (cached && cached.length) return cached;
  // Top-rated films: widely known, almost all with a reported gross. Pages rotate with the day.
  const n = duelNumber(day);
  const pages = [1 + (n % 5), 1 + ((n + 2) % 5), 6 + (n % 4)];
  const lists = await Promise.all(pages.map((page) => catalog({ media: 'movie', collection: 'top', page }).then((r) => r.items).catch(() => [] as Title[])));
  const seen = new Set<string>();
  const picks = lists.flat().filter((t) => t.mediaType === 'movie' && !seen.has(t.id) && seen.add(t.id));
  const rand = rng(`duel-pool:${day}`);
  const shortlist = picks.map((t) => ({ t, k: rand() })).sort((x, y) => x.k - y.k).slice(0, 24).map((x) => x.t);
  // List results carry no gross; the detail call does (cached by the catalog for an hour).
  const detailed = await Promise.all(shortlist.map((t) => titleById(t.id).then((d) => ({ title: d, gross: Number(d.revenue) || 0 })).catch(() => null)));
  const rounds = buildRounds(detailed.filter((x): x is { title: Title; gross: number } => !!x), day);
  if (rounds.length < ROUNDS) throw bad('Today’s duel could not be put together. Please try again in a minute.');
  await cacheSet(key, rounds, 36 * 3_600_000);
  return rounds;
}

interface PlayRow { answers_json: string; score: number; completed_at: string | null }
const parseAnswers = (s: string | null | undefined): Record<string, Pick> => { try { return JSON.parse(s || '{}') ?? {}; } catch { return {}; } };

function resultFor(round: DuelRoundFull, pick: Pick): RoundResult {
  const winner: Pick = round.grossA >= round.grossB ? 'a' : 'b';
  return { pick, correct: pick === winner, winner, grossA: round.grossA, grossB: round.grossB };
}

/** Pure: current streak from the days played (YYYY-MM-DD), allowing one missed day per 7 (exported for tests). */
export function streakFrom(daysPlayed: string[], today = dayKey()): { current: number; best: number; freezeUsed: boolean } {
  const played = new Set(daysPlayed);
  const sorted = [...played].sort();
  const step = (d: string, n: number) => dayKey(Date.parse(`${d}T00:00:00Z`) + n * DAY);
  // Best: longest run anywhere, same freeze rule.
  const runFrom = (end: string) => {
    let len = 0, cursor = end, lastFreeze = -Infinity, i = 0, usedFreeze = false;
    while (true) {
      if (played.has(cursor)) { len++; }
      else if (i - lastFreeze >= 7 && played.has(step(cursor, -1))) { lastFreeze = i; usedFreeze = true; }
      else break;
      cursor = step(cursor, -1); i++;
    }
    return { len, usedFreeze };
  };
  let best = 0;
  for (const d of sorted) if (!played.has(step(d, 1))) best = Math.max(best, runFrom(d).len);
  const yesterday = step(today, -1);
  const end = played.has(today) ? today : played.has(yesterday) ? yesterday : null;
  const cur = end ? runFrom(end) : { len: 0, usedFreeze: false };
  return { current: cur.len, best: Math.max(best, cur.len), freezeUsed: cur.usedFreeze };
}

export async function getDuel(userId: string | null) {
  const day = dayKey();
  const rounds = await loadRounds(day);
  const out: {
    day: string; number: number; rounds: DuelRoundPublic[];
    results: Array<RoundResult | null>; score: number; done: boolean;
    streak: { current: number; best: number; freezeUsed: boolean } | null;
    friends: Array<{ username: string | null; name: string; avatarUrl: string | null; score: number; done: boolean }>;
    nextAt: string;
  } = {
    day, number: duelNumber(day), rounds: rounds.map(({ a, b }) => ({ a, b })),
    results: rounds.map(() => null), score: 0, done: false, streak: null, friends: [],
    nextAt: new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString(),
  };
  if (!userId) return out;
  const d = db();
  const row = await d.get<PlayRow>('SELECT answers_json, score, completed_at FROM duel_plays WHERE user_id = ? AND day = ?', userId, day);
  const answers = parseAnswers(row?.answers_json);
  out.results = rounds.map((r, i) => (answers[i] ? resultFor(r, answers[i]) : null));
  out.score = out.results.filter((x) => x?.correct).length;
  out.done = Boolean(row?.completed_at);
  const days = (await d.all<{ day: string }>("SELECT day FROM duel_plays WHERE user_id = ? AND completed_at IS NOT NULL AND day >= ? ORDER BY day DESC", userId, dayKey(Date.now() - 400 * DAY))).map((r) => r.day);
  out.streak = streakFrom(days, day);
  out.friends = ((await d.all(
    `SELECT u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.avatar_url, p.score, p.completed_at
     FROM follows f JOIN duel_plays p ON p.user_id = f.followee_id AND p.day = ? JOIN users u ON u.id = f.followee_id
     WHERE f.follower_id = ? AND f.status = 'accepted' ORDER BY p.score DESC, p.completed_at ASC LIMIT 20`,
    day, userId,
  )) as Array<{ username: string | null; name: string; avatar_url: string | null; score: number; completed_at: string | null }>)
    .map((f) => ({ username: f.username, name: f.name, avatarUrl: f.avatar_url, score: Number(f.score) || 0, done: Boolean(f.completed_at) }));
  return out;
}

/** Reveals one round. Signed-in answers are stored once and can't be changed. */
export async function guess(userId: string | null, round: number, pick: Pick): Promise<RoundResult & { score: number; done: boolean }> {
  if (!Number.isInteger(round) || round < 0 || round >= ROUNDS) throw bad('round must be 0–4');
  if (pick !== 'a' && pick !== 'b') throw bad("pick must be 'a' or 'b'");
  const day = dayKey();
  const rounds = await loadRounds(day);
  if (!userId) {
    const r = resultFor(rounds[round], pick);
    return { ...r, score: r.correct ? 1 : 0, done: false };
  }
  const d = db();
  const row = await d.get<PlayRow>('SELECT answers_json, score, completed_at FROM duel_plays WHERE user_id = ? AND day = ?', userId, day);
  const answers = parseAnswers(row?.answers_json);
  if (answers[round]) {
    // Already answered: return the stored result (a second tap or another tab can't change it).
    const r = resultFor(rounds[round], answers[round]);
    const score = rounds.reduce((n, rr, i) => n + (answers[i] && resultFor(rr, answers[i]).correct ? 1 : 0), 0);
    return { ...r, score, done: Boolean(row?.completed_at) };
  }
  answers[round] = pick;
  const score = rounds.reduce((n, rr, i) => n + (answers[i] && resultFor(rr, answers[i]).correct ? 1 : 0), 0);
  const done = Object.keys(answers).length >= ROUNDS;
  const stamp = now();
  await d.run(
    `INSERT INTO duel_plays (user_id, day, answers_json, score, completed_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET answers_json = excluded.answers_json, score = excluded.score, completed_at = excluded.completed_at`,
    userId, day, JSON.stringify(answers), score, done ? stamp : null, stamp,
  );
  return { ...resultFor(rounds[round], pick), score, done };
}
