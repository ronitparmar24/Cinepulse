/**
 * Ask the Crew, generated from real data for any title.
 *
 * Three clearly-labelled AI critic personas, chosen to suit the title (a box-office tracker, a
 * genre specialist and a wildcard who pushes back on hype), answer three questions:
 *  - Hit or flop?           from the CinePulse Forecast (trailer views, Trakt, press, cast, season),
 *                           or real reception once it is out, run through each persona's skill,
 *                           optimism, genre taste and contrarian streak;
 *  - Big screen / binge?    from genre scale, runtime, reception and the persona's craft focus;
 *  - Comparable to?         real titles from TMDB's recommendations.
 *
 * The verdicts are computed here; the words are written from the same facts, by an LLM when one
 * is configured (in the daily jobs, or in the background after a first visit) and otherwise from
 * templates. A panel is fresh for 12h and re-warmed by the daily jobs, like predictions.
 */
import { loadAllAiPersonas } from './personas';
import { computePersonaForecast, sigmoid } from './forecasting';
import { rngFrom, pick, type Rng } from '../demoCrowdText';
import { cacheGet, cacheGetStale, cacheSet } from '../db';
import type { Prediction, Title } from '../types';
import { CREW_QUESTIONS, type AskTheCrewResponse, type CrewQuestionPanel, type CrewTake } from './types';

export const CREW_VERSION = 2;
const FRESH_MS = 12 * 60 * 60 * 1000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // stale panels stay readable while a new one is built
const ON_DEMAND_AI_PER_HOUR = 24;

/** Full panel as cached: every question at once, so switching tabs is instant. */
export interface CrewPanel {
  version: number;
  titleId: string;
  mediaType: 'movie' | 'tv';
  released: boolean;
  computedAt: string;
  freshUntil: number;
  writtenBy: 'ai' | 'template';
  basis: string;
  questions: CrewQuestionPanel[];
}

// ─── Personas ──────────────────────────────────────────────────────────────────

type Lens = 'tracker' | 'specialist' | 'wildcard';
interface Profile { focus: string; likes: string[]; dislikes?: string[] }

/** What each persona watches for and the genres they lean towards (from their bios). */
const PROFILES: Record<string, Profile> = {
  arjun_lens: { focus: 'the camera work', likes: ['Science Fiction', 'Drama', 'Thriller', 'War'] },
  priya_boxoffice: { focus: 'bookings and screen counts', likes: [] },
  kabir_indie: { focus: 'honest, unshowy filmmaking', likes: ['Drama', 'Documentary'], dislikes: ['Action', 'Fantasy', 'Science Fiction', 'Adventure'] },
  ananya_mass: { focus: 'big crowd-pleasing moments', likes: ['Action', 'Adventure', 'Thriller'], dislikes: ['Documentary'] },
  marcus_london: { focus: 'tight pacing', likes: ['Crime', 'Thriller', 'Mystery'] },
  yuki_tokyo: { focus: 'the world-building', likes: ['Animation', 'Fantasy', 'Family'] },
  rohan_gujarat: { focus: 'rooted storytelling', likes: ['Drama', 'Family', 'Comedy'] },
  claire_ny: { focus: 'the screenplay', likes: ['Drama', 'Mystery'] },
  dev_skeptic: { focus: 'whether the hype holds up', likes: [], dislikes: ['Action', 'Adventure', 'Fantasy', 'Science Fiction'] },
  siddharth_scifi: { focus: 'scale and big ideas', likes: ['Science Fiction', 'Adventure'] },
  zoya_noir: { focus: 'moral grey areas', likes: ['Crime', 'Mystery', 'Thriller'] },
  vikram_vintage: { focus: 'old-school melodrama', likes: ['Music', 'Romance', 'History', 'Western'] },
  elena_doc: { focus: 'honesty on screen', likes: ['Documentary', 'History'], dislikes: ['Fantasy'] },
  tariq_horror: { focus: 'slow-burn dread', likes: ['Horror', 'Thriller'] },
  nina_romcom: { focus: 'chemistry between the leads', likes: ['Romance', 'Comedy'] },
  carlos_action: { focus: 'practical stunt work', likes: ['Action', 'Adventure'] },
  maya_sound: { focus: 'the sound design', likes: ['Science Fiction', 'Horror', 'Music'] },
  aditya_musical: { focus: 'the songs and choreography', likes: ['Music', 'Romance', 'Family'] },
  sunhee_kcinema: { focus: 'sharp shifts in tone', likes: ['Thriller', 'Crime', 'Comedy'] },
  farhan_dialogue: { focus: 'the dialogue', likes: ['Drama', 'Crime'] },
  chloe_arthouse: { focus: 'what is left unsaid', likes: ['Drama'], dislikes: ['Action', 'Family', 'Adventure'] },
  deepa_malayalam: { focus: 'ensemble performances', likes: ['Drama', 'Family'] },
  sameer_franchise: { focus: 'franchise lore', likes: ['Action', 'Adventure', 'Fantasy', 'Science Fiction'] },
  beatrice_costume: { focus: 'costume and period detail', likes: ['History', 'Fantasy', 'Romance', 'War'] },
  karthik_tamil: { focus: 'the politics underneath', likes: ['Crime', 'Drama', 'Thriller'] },
  liam_folkhorror: { focus: 'atmosphere and folklore', likes: ['Horror', 'Fantasy'] },
  fatima_midbudget: { focus: 'character work', likes: ['Drama', 'Thriller', 'Romance'] },
  haruto_jhorror: { focus: 'quiet, creeping fear', likes: ['Horror', 'Mystery'] },
  shruti_bengali: { focus: 'literary roots', likes: ['Drama', 'History'] },
  oliver_satire: { focus: 'how sharp the satire is', likes: ['Comedy'] },
  meera_marathi: { focus: 'restrained performances', likes: ['Drama'] },
  lucas_latinamerica: { focus: 'a touch of magical realism', likes: ['Fantasy', 'Drama'] },
  tara_vfx: { focus: 'the visual effects', likes: ['Science Fiction', 'Fantasy', 'Animation', 'Action'] },
  jason_midnight: { focus: 'midnight-movie energy', likes: ['Horror', 'Comedy', 'Action'] },
  nandini_pacing: { focus: 'the edit and pacing', likes: ['Thriller', 'Action', 'Mystery'] },
};

const ARCHETYPE: Record<Lens, string> = { tracker: 'Box-office tracker', specialist: 'Genre specialist', wildcard: 'Contrarian' };

/** TMDB series genres folded into film genres. */
export function normaliseGenres(genres: string[]): string[] {
  const out: string[] = [];
  for (const g of genres) {
    if (g === 'Action & Adventure') out.push('Action', 'Adventure');
    else if (g === 'Sci-Fi & Fantasy') out.push('Science Fiction', 'Fantasy');
    else if (g === 'War & Politics') out.push('War', 'History');
    else if (g === 'Kids') out.push('Family');
    else out.push(g);
  }
  return [...new Set(out)];
}

function affinity(profile: Profile, genres: string[]): number {
  const likes = profile.likes.filter((g) => genres.includes(g)).length;
  const dislikes = (profile.dislikes ?? []).filter((g) => genres.includes(g)).length;
  return Math.max(-1, Math.min(1, likes * 0.6 - dislikes * 0.6));
}

interface CrewMember { persona: any; profile: Profile; lens: Lens; affinity: number }

/** Tracker + best genre fit + a wildcard, varied per title but stable for it. */
export function pickCrew(title: Pick<Title, 'id' | 'genres'>, rng: Rng = rngFrom(`crew:${title.id}`)): CrewMember[] {
  const all = loadAllAiPersonas().filter((p) => PROFILES[p.identity?.handle]);
  if (all.length < 3) return [];
  const genres = normaliseGenres(title.genres || []);
  const byHandle = (h: string) => all.find((p) => p.identity.handle === h);
  const member = (persona: any, lens: Lens): CrewMember => {
    const profile = PROFILES[persona.identity.handle]!;
    return { persona, profile, lens, affinity: affinity(profile, genres) };
  };

  const tracker = byHandle('priya_boxoffice') ?? all[0];
  const used = new Set([tracker.identity.handle]);

  const scored = all
    .filter((p) => !used.has(p.identity.handle) && p.identity.handle !== 'dev_skeptic')
    // The lead genre counts most: an animated family comedy wants the animation specialist.
    .map((p) => ({ p, s: affinity(PROFILES[p.identity.handle]!, genres) + (PROFILES[p.identity.handle]!.likes.includes(genres[0] ?? '') ? 0.5 : 0) + rng() * 0.4 }))
    .sort((a, b) => b.s - a.s);
  const specialist = scored[0]!.p;
  used.add(specialist.identity.handle);

  // The wildcard is a contrarian, ideally one who is cool on this kind of film.
  const contrarians = all.filter((p) => !used.has(p.identity.handle) && (p.forecasting?.contrarian || p.identity.handle === 'dev_skeptic'));
  const cool = contrarians.filter((p) => affinity(PROFILES[p.identity.handle]!, genres) < 0);
  const wildcard = pick(rng, cool.length ? cool : contrarians.length ? contrarians : all.filter((p) => !used.has(p.identity.handle)));

  return [member(tracker, 'tracker'), member(specialist, 'specialist'), member(wildcard, 'wildcard')];
}

// ─── Facts ─────────────────────────────────────────────────────────────────────

export interface CrewComparable { id: string; title: string; year: string | null; poster: string | null }

export interface CrewInputs {
  title: Title;
  prediction: Prediction | null;
  comparables: CrewComparable[];
  nowMs?: number;
}

interface Facts {
  title: string;
  year: string | null;
  mediaType: 'movie' | 'tv';
  released: boolean;
  genres: string[];
  genreWord: string;
  director: string | null;
  lead: string | null;
  range: string | null;
  pos: string | null;
  neg: string | null;
  modelProb: number;
  hitPct: number;
  vote: number | null;
  votes: number;
  runtime: number | null;
  seasons: number | null;
  ended: boolean;
  revenue: string | null;
  budget: string | null;
  buzz: 'rising' | 'steady' | 'quiet' | null;
}

const GENRE_WORD: Record<string, string> = {
  'Science Fiction': 'sci-fi', Action: 'action', Adventure: 'adventure', Animation: 'animated', Comedy: 'comedy',
  Crime: 'crime', Documentary: 'documentary', Drama: 'drama', Family: 'family', Fantasy: 'fantasy', History: 'period',
  Horror: 'horror', Music: 'music', Mystery: 'mystery', Romance: 'romance', Thriller: 'thriller', War: 'war', Western: 'western',
  Reality: 'reality', Soap: 'soap', Talk: 'talk', News: 'news', 'TV Movie': 'TV',
};

function money(amount: number, currency: 'INR' | 'USD'): string {
  if (currency === 'INR') {
    const cr = amount / 10_000_000;
    return cr >= 100 ? `₹${Math.round(cr)} crore` : `₹${cr >= 10 ? Math.round(cr) : cr.toFixed(1)} crore`;
  }
  if (amount >= 1e9) return `$${(amount / 1e9).toFixed(1)}B`;
  return `$${Math.max(1, Math.round(amount / 1e6))}M`;
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function isOut(releaseDate: string | null, nowMs = Date.now()): boolean {
  if (!releaseDate) return false;
  const t = Date.parse(releaseDate);
  return Number.isFinite(t) && t <= nowMs;
}

function factsFor({ title, prediction, nowMs = Date.now() }: CrewInputs): Facts {
  const genres = normaliseGenres(title.genres || []);
  const released = isOut(title.releaseDate, nowMs);
  const drivers = [...(prediction?.drivers ?? []), ...(prediction?.buzz?.drivers ?? [])];
  const pos = drivers.find((d) => d.impact === 'positive')?.label ?? null;
  const neg = drivers.find((d) => d.impact === 'negative')?.label ?? null;
  const r = prediction?.range;
  const range = r && r.low > 0 && r.high > 0 ? `${money(r.low, r.currency)}–${money(r.high, r.currency)}` : null;
  const vote = title.voteCount >= 30 && title.voteAverage ? Number(title.voteAverage.toFixed(1)) : null;

  // Probability this lands well: the model's call before release, real reception after it.
  let modelProb = 0.5;
  if (prediction?.kind === 'buzz' && prediction.buzz) modelProb = prediction.buzz.score / 100;
  else if (prediction && prediction.kind !== 'abstain' && Number.isFinite(prediction.hitProbability)) modelProb = prediction.hitProbability / 100;
  if (released && title.budget && title.revenue && title.budget > 0) {
    modelProb = Math.max(0.05, Math.min(0.95, sigmoid((title.revenue / title.budget - 2) * 1.6)));
  } else if (released && vote !== null) {
    modelProb = 0.4 * modelProb + 0.6 * sigmoid((vote - 6.6) * 1.2);
  }
  modelProb = Math.max(0.06, Math.min(0.94, modelProb));

  return {
    title: title.title,
    year: title.releaseDate?.slice(0, 4) ?? null,
    mediaType: title.mediaType === 'tv' ? 'tv' : 'movie',
    released,
    genres,
    genreWord: GENRE_WORD[genres[0] ?? ''] ?? 'genre',
    director: title.director || null,
    lead: title.cast?.[0]?.name || null,
    range,
    pos: pos ? lowerFirst(pos) : null,
    neg: neg ? lowerFirst(neg) : null,
    modelProb,
    hitPct: Math.round(modelProb * 100),
    vote,
    votes: title.voteCount || 0,
    runtime: title.runtime || null,
    seasons: title.seasons || null,
    ended: title.seriesStatus === 'ended' || title.seriesStatus === 'canceled',
    revenue: title.revenue ? money(title.revenue, 'USD') : null,
    budget: title.budget ? money(title.budget, 'USD') : null,
    buzz: prediction?.buzz?.level ?? null,
  };
}

// ─── Verdicts ──────────────────────────────────────────────────────────────────

const BIG_SCREEN = ['Action', 'Adventure', 'Science Fiction', 'Fantasy', 'Animation', 'Horror', 'War'];
const SMALL_SCREEN = ['Documentary', 'Romance', 'Comedy', 'Drama', 'Family', 'TV Movie'];
const SPECTACLE_FOCUS = new Set(['arjun_lens', 'maya_sound', 'tara_vfx', 'carlos_action', 'siddharth_scifi', 'ananya_mass']);

const confidenceOf = (p: number) => Math.round(50 + Math.abs(p - 0.5) * 90);

interface Verdict { yes: boolean; confidence: number }

function hitVerdict(m: CrewMember, f: Facts, rng: Rng): Verdict {
  const p = m.persona;
  // Contrarians are fed the model's call as "the crowd", so they lean against strong consensus.
  const crowd = m.lens === 'wildcard' || p.forecasting?.contrarian ? f.modelProb : 0.5;
  const noise = (rng() - 0.5) * 0.6;
  const r = computePersonaForecast(p, f.modelProb, crowd, m.affinity, noise);
  return { yes: r.choice === 'hit', confidence: r.confidence };
}

function screenVerdict(m: CrewMember, f: Facts, rng: Rng): Verdict {
  let z = (rng() - 0.5) * 0.7 + m.affinity * 0.5 + (m.persona.forecasting?.optimism ?? 0);
  if (f.mediaType === 'tv') {
    if (f.vote !== null) z += (f.vote - 7.2) * 0.7;
    else z += (f.modelProb - 0.5) * 2;
    if (f.seasons && f.seasons >= 2) z += 0.25;
    if (f.ended && f.vote !== null && f.vote >= 7.5) z += 0.2;
    if (f.buzz === 'rising') z += 0.3;
  } else {
    const big = f.genres.some((g) => BIG_SCREEN.includes(g));
    const small = !big && f.genres.some((g) => SMALL_SCREEN.includes(g));
    z += big ? 0.8 : small ? -0.7 : 0;
    if (big && SPECTACLE_FOCUS.has(m.persona.identity.handle)) z += 0.5;
    if (f.runtime && f.runtime >= 140) z += 0.2;
    z += (f.modelProb - 0.5) * 1.2;
    if (f.vote !== null) z += (f.vote - 6.8) * 0.35;
  }
  const prob = Math.max(0.06, Math.min(0.94, sigmoid(z)));
  return { yes: prob >= 0.5, confidence: confidenceOf(prob) };
}

// ─── Words (template fallback) ─────────────────────────────────────────────────

type Line = (f: Facts, m: CrewMember) => string | null;
const need = (...v: unknown[]) => v.every((x) => x !== null && x !== undefined && x !== '');

/** "an action film", "a sci-fi film". */
const aWord = (w: string) => `${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w}`;
/** A line only one kind of critic would say. */
const only = (lens: Lens, line: Line): Line => (f, m) => (m.lens === lens ? line(f, m) : null);
const spectacle = (m: CrewMember) => SPECTACLE_FOCUS.has(m.persona.identity.handle);

const HIT_LINES: Record<Lens, { yes: Line[]; no: Line[] }> = {
  tracker: {
    yes: [
      (f) => need(f.range, f.pos) ? `Tracking has it around ${f.range} worldwide, and ${f.pos} backs that up. I'd call it a hit.` : null,
      (f) => need(f.pos) ? `${upperFirst(f.pos!)} is the number I'd watch. On current signals this opens well.` : null,
      (f) => need(f.range) ? `Current tracking puts it at ${f.range} worldwide. That's a comfortable hit for ${aWord(f.genreWord)} release.` : null,
      (f) => `The early numbers point up for ${aWord(f.genreWord)} release. Pencil in a solid first week.`,
    ],
    no: [
      (f) => need(f.range, f.neg) ? `Tracking only has it at ${f.range}, and ${f.neg}. Hard to see a big run from here.` : null,
      (f) => need(f.neg) ? `${upperFirst(f.neg!)} worries me most. Expect a soft opening unless word of mouth kicks in.` : null,
      (f) => need(f.range) ? `${f.range} on current tracking won't be enough to call this a hit.` : null,
      (f) => `Pre-release numbers are thin for ${aWord(f.genreWord)} release. I'd expect it to under-deliver.`,
    ],
  },
  specialist: {
    yes: [
      (f, m) => need(f.pos) ? `I watch for ${m.profile.focus}, and this looks like it delivers. ${upperFirst(f.pos!)} says audiences agree.` : null,
      (f) => need(f.director, f.pos) ? `${f.director} doing ${f.genreWord} is reason enough to be curious, and ${f.pos} suggests plenty of people are.` : null,
      (f) => need(f.lead) ? `${f.lead} in ${aWord(f.genreWord)} film is an easy sell. My bet is on it.` : null,
      (f, m) => `As ${aWord(f.genreWord)} film it has what I look for, especially ${m.profile.focus}. Should do well.`,
    ],
    no: [
      (f) => need(f.neg) ? `I want to like it, but ${f.neg}. ${upperFirst(f.genreWord)} fans may wait for streaming.` : null,
      (f, m) => `${upperFirst(m.profile.focus)} is what sells this kind of film, and I'm not seeing enough of it yet. Could struggle.`,
      (f) => need(f.director) ? `${f.director} has a following, but this ${f.genreWord} pitch feels niche. I'd keep expectations modest.` : null,
    ],
  },
  wildcard: {
    yes: [
      (f) => need(f.pos) ? `I usually push back on hype, but ${f.pos} is hard to argue with. Fine, it's a hit.` : null,
      () => `I went looking for a reason to doubt it and couldn't find a good one. It'll work.`,
    ],
    no: [
      (f) => need(f.neg) && f.hitPct >= 50 ? `Everyone is leaning hit at ${f.hitPct}%. I'm not: ${f.neg}.` : null,
      (f) => need(f.pos) ? `${upperFirst(f.pos!)} looks great on paper, but buzz doesn't sell tickets. I'm calling it soft.` : null,
      (f) => f.hitPct >= 55 ? `The model says ${f.hitPct}% hit. I've seen this pattern before; interest fades fast after the first weekend.` : null,
      () => `Nothing here tells me people will turn up beyond the first weekend. I'm calling it soft.`,
    ],
  },
};

const RELEASED_HIT_LINES: { yes: Line[]; no: Line[] } = {
  yes: [
    only('tracker', (f) => need(f.revenue, f.budget) ? `It made ${f.revenue} on a ${f.budget} budget. That's a hit by any measure.` : null),
    only('tracker', (f) => need(f.vote) ? `${f.vote}/10 from ${f.votes.toLocaleString('en-US')} votes and it kept selling tickets. A clear hit.` : null),
    only('specialist', (f, m) => need(f.vote) ? `Audiences have it at ${f.vote}/10, and I can see why: ${m.profile.focus} holds up.` : null),
    only('specialist', (f, m) => `It found its audience. ${upperFirst(m.profile.focus)} is a big part of why.`),
    only('wildcard', (f) => need(f.revenue) ? `I was ready to be cynical, but ${f.revenue} worldwide settles it. It worked.` : null),
    only('wildcard', () => `I expected it to fizzle. It didn't, and I'll take the loss on this one.`),
  ],
  no: [
    only('tracker', (f) => need(f.revenue, f.budget) ? `${f.revenue} against a ${f.budget} budget is not a win once marketing is counted.` : null),
    only('tracker', (f) => need(f.vote) ? `${f.vote}/10 from audiences is lukewarm. It got by on its opening rather than word of mouth.` : null),
    only('specialist', (f, m) => `It never really caught on. ${upperFirst(m.profile.focus)} wasn't enough to carry it.`),
    only('wildcard', (f) => need(f.vote) ? `People call it a success, but ${f.vote}/10 says the goodwill ran out fast.` : null),
    only('wildcard', () => `The opening hid how quickly interest dropped. Not the hit it's sold as.`),
    () => `It never really caught on beyond the first weekend.`,
  ],
};

const TV_HIT_LINES: { yes: Line[]; no: Line[] } = {
  yes: [
    only('tracker', (f) => need(f.pos) ? `The numbers look good: ${f.pos}. People will be talking about this one.` : null),
    only('tracker', (f) => need(f.vote) && f.vote! >= 7.5 ? `${f.vote}/10 from ${f.votes.toLocaleString('en-US')} viewers is strong for a series. It has an audience that sticks around.` : null),
    only('specialist', (f, m) => `As ${aWord(f.genreWord)} series it has what I look for, especially ${m.profile.focus}. It'll find its audience.`),
    only('specialist', (f) => need(f.pos) ? `Buzz is ${f.buzz ?? 'healthy'} and ${f.pos}. Easy one to recommend.` : null),
    only('wildcard', () => `I wanted to call this overhyped, but the audience keeps coming back. It's working.`),
  ],
  no: [
    only('tracker', (f) => need(f.neg) ? `Buzz is ${f.buzz ?? 'thin'}: ${f.neg}. It risks getting lost in a crowded month.` : null),
    only('tracker', () => `I don't see much buzz yet. This could quietly slip past most people.`),
    only('specialist', (f, m) => `${upperFirst(m.profile.focus)} is what this kind of show needs, and it's not quite there.`),
    only('wildcard', (f) => need(f.vote) && f.vote! < 7.8 ? `${f.vote}/10 is middling for a series this visible. Expect people to drop off mid-season.` : null),
    only('wildcard', () => `Everyone's talking about it this week. I give it a month before they move on.`),
  ],
};

const SCREEN_LINES: { yes: Line[]; no: Line[] } = {
  yes: [
    (f, m) => m.lens === 'specialist' && spectacle(m) ? `${upperFirst(m.profile.focus)} alone makes this a big-screen watch.` : null,
    (f) => `This is built for a cinema. ${upperFirst(f.genreWord)} at this scale loses a lot on a TV.`,
    (f) => need(f.runtime) && f.runtime! >= 120 ? `${Math.floor(f.runtime! / 60)}h ${f.runtime! % 60}m of ${f.genreWord}: I'd rather sit through that in a theatre with proper sound.` : null,
    only('tracker', () => `Films like this make their money in the first two weeks on big screens. Go early.`),
    only('wildcard', () => `For once I'll say it: pay for the big screen. The home version will feel smaller.`),
  ],
  no: [
    () => `Nothing here needs a giant screen. It'll play just as well at home.`,
    (f) => `Worth seeing, but ${aWord(f.genreWord)} film like this works fine on streaming.`,
    only('specialist', (f, m) => `I'd wait for streaming; ${m.profile.focus} doesn't need a cinema screen.`),
    only('tracker', () => `This will find most of its audience on streaming anyway. No rush.`),
  ],
};

const BINGE_LINES: { yes: Line[]; no: Line[] } = {
  yes: [
    (f) => need(f.seasons) && f.seasons! >= 2 ? `${f.seasons} seasons in and still going strong. Easy to binge over a long weekend.` : null,
    (f) => need(f.vote) ? `${f.vote}/10 from viewers. Clear an evening; one episode turns into four.` : null,
    only('specialist', (f, m) => `If ${m.profile.focus} is your thing, this rewards watching in one go.`),
  ],
  no: [
    () => `Try an episode or two first. It takes a while to find its feet.`,
    (f) => need(f.vote) ? `At ${f.vote}/10 it's a dip-in show, not a binge.` : null,
    only('specialist', (f, m) => `Fine in small doses, but ${m.profile.focus} isn't strong enough to carry a binge.`),
  ],
};

const COMPARE_LINES: Array<(f: Facts, c: CrewComparable) => string | null> = [
  (f, c) => `Closest thing I can think of is ${c.title}${c.year ? ` (${c.year})` : ''}: similar audience, similar pull.`,
  (f, c) => `If you liked ${c.title}, this is in the same lane.`,
  (f, c) => c.year && f.year && c.year < f.year ? `It reminds me most of ${c.title}. Same ${f.genreWord} appeal, newer packaging.` : null,
  (f, c) => `I'd put it next to ${c.title} on the shelf. Fans of one will want the other.`,
  (f, c) => `${c.title} is the obvious reference point, for better and worse.`,
];

const COMPARE_FALLBACK: Line[] = [
  (f) => need(f.director) ? `Think of it as ${f.director} doing ${f.genreWord} the way fans of the earlier work would expect.` : null,
  (f, m) => `It sits with the ${f.genreWord} films that live or die on ${m.profile.focus}.`,
];

function pickCompareLine(f: Facts, c: CrewComparable, rng: Rng, used: Set<string>): string {
  const options = COMPARE_LINES.map((l) => l(f, c)).filter((x): x is string => Boolean(x));
  const fresh = options.filter((x) => !used.has(x.replace(c.title, '')));
  const line = pick(rng, fresh.length ? fresh : options);
  used.add(line.replace(c.title, ''));
  return line;
}

function pickLine(lines: Line[], f: Facts, m: CrewMember, rng: Rng, used: Set<string>): string {
  const options = lines.map((l) => l(f, m)).filter((s): s is string => Boolean(s) && !used.has(s!));
  const line = options.length ? pick(rng, options) : `${upperFirst(m.profile.focus)} decides it for me.`;
  used.add(line);
  return line;
}

// ─── Panel ─────────────────────────────────────────────────────────────────────

function verdictLabels(key: string, mediaType: 'movie' | 'tv'): [string, string] {
  if (key === 'hit_or_flop') return mediaType === 'tv' ? ['Hit', 'Miss'] : ['Hit', 'Flop'];
  if (key === 'theatre_worth') return mediaType === 'tv' ? ['Binge it', 'Sample it'] : ['Big screen', 'Stream it'];
  return ['Closest to', 'Closest to'];
}

export function questionsFor(mediaType: 'movie' | 'tv') {
  return CREW_QUESTIONS.map((q) => ({
    ...q,
    label: mediaType === 'tv' && q.key === 'theatre_worth' ? 'Worth the binge?' : q.label,
  }));
}

/** Builds the full panel with template words. Pure apart from persona data; used by tests. */
export function buildCrewPanel(inputs: CrewInputs): CrewPanel {
  const { title, prediction, comparables } = inputs;
  const f = factsFor(inputs);
  const crew = pickCrew(title);
  const nowMs = inputs.nowMs ?? Date.now();
  const rng = rngFrom(`crew:${title.id}:${new Date(nowMs).toISOString().slice(0, 10)}`);
  const used = new Set<string>();
  const comps = comparables.filter((c) => c.id !== title.id && c.title).slice(0, 6);

  const questions: CrewQuestionPanel[] = questionsFor(f.mediaType).map((q) => {
    const [yesLabel, noLabel] = verdictLabels(q.key, f.mediaType);
    const takes: CrewTake[] = crew.map((m, i) => {
      let yes = true, confidence = 70, text = '';
      let compare: CrewComparable | null = null;
      if (q.key === 'hit_or_flop') {
        ({ yes, confidence } = hitVerdict(m, f, rng));
        const set = f.released && f.mediaType === 'movie' ? RELEASED_HIT_LINES : f.mediaType === 'tv' ? TV_HIT_LINES : HIT_LINES[m.lens];
        text = pickLine(yes ? set.yes : set.no, f, m, rng, used);
      } else if (q.key === 'theatre_worth') {
        ({ yes, confidence } = screenVerdict(m, f, rng));
        const set = f.mediaType === 'tv' ? BINGE_LINES : SCREEN_LINES;
        text = pickLine(yes ? set.yes : set.no, f, m, rng, used);
      } else {
        compare = comps[i] ?? null;
        confidence = compare ? Math.max(55, Math.min(92, 88 - i * 8 + Math.round((rng() - 0.5) * 8))) : 60;
        text = compare ? pickCompareLine(f, compare, rng, used) : pickLine(COMPARE_FALLBACK, f, m, rng, used);
      }
      return {
        personaId: m.persona.id,
        handle: m.persona.identity.handle,
        displayName: m.persona.identity.displayName,
        avatarUrl: m.persona.identity.avatarUrl,
        archetype: m.lens === 'specialist' ? `${upperFirst(f.genreWord)} specialist` : m.lens === 'tracker' && f.mediaType === 'tv' ? 'Audience tracker' : ARCHETYPE[m.lens],
        choice: yes ? 'hit' : 'flop',
        confidence,
        verdictLabel: q.key === 'best_comparison' ? (compare ? 'Closest to' : 'Feels like') : yes ? yesLabel : noLabel,
        compare,
        tasteMatchPercent: null,
        take: text,
      };
    });
    return { key: q.key, label: q.label, takes, ...summary(q.key, takes, yesLabel, noLabel, f) };
  });

  const signals = prediction?.sources?.filter((s) => s !== 'catalog' && s !== 'tmdb') ?? [];
  const basis = f.released && f.mediaType === 'movie'
    ? `Based on reception${f.vote !== null ? ` (${f.vote}/10)` : ''}${f.revenue ? ' and box office' : ''}`
    : prediction && prediction.kind !== 'abstain'
      ? `Based on the CinePulse Forecast${signals.length ? ` · ${signals.map(sourceName).join(', ')}` : ''}`
      : 'Based on genre, cast and early interest';

  return {
    version: CREW_VERSION,
    titleId: title.id,
    mediaType: f.mediaType,
    released: f.released,
    computedAt: new Date(nowMs).toISOString(),
    freshUntil: nowMs + FRESH_MS,
    writtenBy: 'template',
    basis,
    questions,
  };
}

function sourceName(s: string): string {
  return ({ youtube: 'trailer views', trakt: 'Trakt', gnews: 'press', omdb: 'ratings' } as Record<string, string>)[s] ?? s;
}

function summary(key: string, takes: CrewTake[], yesLabel: string, noLabel: string, f: Facts): Pick<CrewQuestionPanel, 'verdict'> {
  if (key === 'best_comparison') {
    const named = takes.map((t) => t.compare?.title).filter(Boolean) as string[];
    return { verdict: named.length ? { label: 'Sits closest to', text: named[0]!, tone: 'neutral', yes: 0, total: takes.length, lean: 0 } : null };
  }
  const yes = takes.filter((t) => t.choice === 'hit').length;
  const lean = Math.round(takes.reduce((s, t) => s + (t.choice === 'hit' ? t.confidence : 100 - t.confidence), 0) / takes.length);
  const leansYes = lean >= 50;
  const text = key === 'hit_or_flop'
    ? (f.mediaType === 'tv' ? (leansYes ? 'Leans hit' : 'Leans miss') : leansYes ? (f.released ? 'Landed' : 'Leans hit') : (f.released ? 'Fell short' : 'Leans flop'))
    : leansYes ? (f.mediaType === 'tv' ? 'Binge-worthy' : 'Big-screen pick') : (f.mediaType === 'tv' ? 'Dip in' : 'Fine at home');
  return { verdict: { label: 'Panel verdict', text, tone: leansYes ? 'hit' : 'flop', yes, total: takes.length, lean, yesLabel, noLabel } };
}

// ─── LLM words ─────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = 'You write short film-forum takes for clearly labelled AI critic personas on CinePulse. Plain, natural English, like a knowledgeable person posting. No hashtags, no emoji, no character or role names, no invented numbers, dates or facts.';

export function crewPrompt(panel: CrewPanel, inputs: CrewInputs): string {
  const f = factsFor(inputs);
  const t = inputs.title;
  const facts = [
    `Title: ${t.title} (${f.mediaType === 'tv' ? 'series' : 'film'}${t.releaseDate ? `, ${f.released ? 'released' : 'releases'} ${t.releaseDate}` : ''})`,
    f.genres.length ? `Genres: ${f.genres.join(', ')}` : null,
    f.director ? `Director: ${f.director}` : null,
    t.cast?.length ? `Cast: ${t.cast.slice(0, 3).map((c) => c.name).join(', ')}` : null,
    t.overview ? `Premise: ${t.overview.slice(0, 400)}` : null,
    f.range && !f.released ? `CinePulse Forecast worldwide range: ${f.range}` : null,
    `Model hit probability: ${f.hitPct}%`,
    f.pos ? `Positive signal: ${f.pos}` : null,
    f.neg ? `Negative signal: ${f.neg}` : null,
    f.vote !== null ? `Audience rating: ${f.vote}/10 (${f.votes} votes)` : null,
    f.revenue && f.budget ? `Box office: ${f.revenue} on a ${f.budget} budget` : null,
    f.released ? 'It is already out: talk about how it was received and how it did, in the past tense. The budget is the production budget, not marketing.' : 'It is NOT released yet: nobody has seen it, so react to the trailer, premise and signals only.',
  ].filter(Boolean).join('\n');
  const crew = panel.questions[0]!.takes.map((k, i) => {
    const p = loadAllAiPersonas().find((x) => x.id === k.personaId);
    return `${i + 1}. ${k.displayName} (${k.archetype}): ${p?.identity?.bio ?? ''} Watches for ${PROFILES[k.handle]?.focus ?? 'craft'}.`;
  }).join('\n');
  const asks = panel.questions.map((q) => {
    const lines = q.takes.map((k, i) => `   ${i + 1}. ${k.displayName}: ${q.key === 'best_comparison' ? (k.compare ? `compares it to ${k.compare.title}${k.compare.year ? ` (${k.compare.year})` : ''}` : 'compares it to the kind of film it resembles') : `${k.verdictLabel} (${sureness(k.confidence)})`}`).join('\n');
    return `"${q.key}" — ${q.label}\n${lines}`;
  }).join('\n');
  return `${facts}\n\nCritics:\n${crew}\n\nEach critic answers each question with the verdict given. Write each answer as 1-2 sentences, 15-40 words, in that critic's voice, consistent with the verdict, mentioning one concrete thing from the facts (a signal, the genre, the director or cast, or the comparison title). Do not open with the verdict word itself. Do not state percentages or how sure they are. Never name characters, even if the premise does. Use only numbers that appear in the facts.\n\n${asks}\n\nReturn only JSON: {"hit_or_flop": ["", "", ""], "theatre_worth": ["", "", ""], "best_comparison": ["", "", ""]}`;
}

/** "Binge it; the action..." → "The action...": the chip already shows the verdict. */
function stripVerdict(raw: unknown, label?: string): unknown {
  if (typeof raw !== 'string' || !label) return raw;
  const m = raw.trim().match(new RegExp(`^${escapeRe(label)}\\s*[;:,.!—–-]\\s*(.+)$`, 'i'));
  return m ? upperFirst(m[1]!) : raw;
}

const sureness = (c: number) => (c >= 80 ? 'very sure' : c >= 65 ? 'fairly sure' : 'leaning');

/** Character names from the cast list ("Joy (voice)" → "Joy"), which takes must never use. */
export function characterNames(title: Pick<Title, 'cast'>): string[] {
  const stop = new Set(['The', 'Himself', 'Herself', 'Self', 'Voice', 'Young', 'Old', 'Man', 'Woman', 'Girl', 'Boy', 'Doctor', 'Officer', 'Mother', 'Father', 'Additional', 'Uncredited']);
  const names = new Set<string>();
  for (const c of title.cast ?? []) {
    for (const w of (c.character || '').replace(/\(.*?\)/g, ' ').split(/[^\p{L}'-]+/u)) {
      if (w.length >= 3 && /^\p{Lu}/u.test(w) && !stop.has(w)) names.add(w);
    }
  }
  return [...names];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Checks one LLM-written take: length, a finished sentence, and no percentages, character names or invented money figures. */
export function cleanTake(raw: unknown, ctx: { facts: string; characters: string[] }): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/\s+/g, ' ').replace(/^["“']+|["”']+$/g, '').trim();
  if (t.length < 40 || t.length > 300) return null;
  if (/\bas an ai\b|language model|\[|\{|#\w/i.test(t)) return null;
  if (/\d\s*%|confiden|certaint|\bsure\b/i.test(t)) return null;
  if (!/[.!?…]$/.test(t)) return null;
  if (ctx.characters.some((n) => new RegExp(`\\b${escapeRe(n)}\\b`).test(t))) return null;
  for (const m of t.match(/[$₹]\s?[\d.,]*\d(?:\s?(?:[MBK]\b|crore|million|billion))?/gi) ?? []) {
    if (!ctx.facts.includes(m.replace(/\s+/g, ' ').trim())) return null;
  }
  return t;
}

/** Rewrites the template words with an LLM. Returns null if no model is configured or it fails. */
export async function writeWithAi(panel: CrewPanel, inputs: CrewInputs): Promise<CrewPanel | null> {
  const { aiConfigured } = await import('../demoCrowdText');
  if (!aiConfigured()) return null;
  try {
    const { completeJson } = await import('./complete');
    const prompt = crewPrompt(panel, inputs);
    const ctx = { facts: prompt, characters: characterNames(inputs.title) };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 40_000); });
    const res = await Promise.race([
      // Generous: reasoning models spend part of the allowance before they write.
      completeJson<Record<string, unknown>>(prompt, { systemPrompt: SYSTEM_PROMPT, maxTokens: 2400, temperature: 0.7 }),
      timeout,
    ]);
    clearTimeout(timer);
    const data = res?.data;
    if (!data) return null;
    let rewritten = 0;
    const questions = panel.questions.map((q) => {
      const list = Array.isArray(data[q.key]) ? (data[q.key] as unknown[]) : [];
      return {
        ...q,
        takes: q.takes.map((k, i) => {
          const text = cleanTake(stripVerdict(list[i], k.verdictLabel), ctx);
          if (!text) return k;
          rewritten++;
          return { ...k, take: text };
        }),
      };
    });
    // Mostly rewritten or not at all: a panel mixing voices reads oddly.
    if (rewritten < 6) return null;
    return { ...panel, questions, writtenBy: 'ai' };
  } catch {
    return null;
  }
}

// ─── Cache, background refresh, entry point ────────────────────────────────────

const cacheKey = (titleId: string) => `crew:v${CREW_VERSION}:${titleId}`;
const building = new Map<string, Promise<CrewPanel>>();

async function loadInputs(titleId: string, title?: Title): Promise<CrewInputs> {
  const t = title ?? (await (await import('../catalog')).titleById(titleId));
  const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p.catch(() => fallback), new Promise<T>((r) => { timer = setTimeout(() => r(fallback), ms); })]).finally(() => clearTimeout(timer));
  };
  const [prediction, comparables] = await Promise.all([
    withTimeout(import('../prediction').then((m) => m.getPrediction(titleId, t)), 12_000, null as Prediction | null)
      .then(async (p) => p ?? (await import('../prediction')).predict(t)),
    withTimeout(
      import('../titleExtras').then((m) => m.titleExtras(titleId)).then((x) => x.moreLikeThis.map((c) => ({ id: c.id, title: c.title, year: c.releaseDate?.slice(0, 4) ?? null, poster: c.poster }))),
      6_000,
      [] as CrewComparable[],
    ),
  ]);
  return { title: t, prediction, comparables };
}

async function build(titleId: string, opts: { title?: Title; useAi: boolean }): Promise<CrewPanel> {
  const inputs = await loadInputs(titleId, opts.title);
  let panel = buildCrewPanel(inputs);
  if (opts.useAi) panel = (await writeWithAi(panel, inputs)) ?? panel;
  if (panel.writtenBy === 'template') {
    const prev = await cacheGetStale<CrewPanel>(cacheKey(titleId)).catch(() => null);
    if (prev?.value?.version === CREW_VERSION && prev.value.writtenBy === 'ai') panel = carryOverWords(prev.value, panel);
  }
  await cacheSet(cacheKey(titleId), panel, KEEP_MS).catch(() => {});
  return panel;
}

/**
 * Keeps the earlier LLM-written words for every take whose verdict did not change, so a refresh
 * without an LLM call never downgrades the panel to template words.
 */
export function carryOverWords(prev: CrewPanel, next: CrewPanel): CrewPanel {
  let kept = 0, total = 0;
  const questions = next.questions.map((q) => {
    const old = prev.questions.find((x) => x.key === q.key);
    return {
      ...q,
      takes: q.takes.map((k) => {
        total++;
        const o = old?.takes.find((x) => x.personaId === k.personaId);
        if (!o || o.choice !== k.choice || (o.compare?.id ?? null) !== (k.compare?.id ?? null)) return k;
        kept++;
        return { ...k, take: o.take };
      }),
    };
  });
  return { ...next, questions, writtenBy: kept === total ? 'ai' : next.writtenBy };
}

function buildOnce(titleId: string, opts: { title?: Title; useAi: boolean }): Promise<CrewPanel> {
  const running = building.get(titleId);
  if (running) return running;
  const job = build(titleId, opts).finally(() => building.delete(titleId));
  building.set(titleId, job);
  return job;
}

/** A small hourly allowance for LLM rewrites triggered by visitors (the daily jobs do the rest). */
async function takeOnDemandAiSlot(): Promise<boolean> {
  const key = `crew-ai:${new Date().toISOString().slice(0, 13)}`;
  const used = (await cacheGet<number>(key).catch(() => null)) ?? 0;
  if (used >= ON_DEMAND_AI_PER_HOUR) return false;
  await cacheSet(key, used + 1, 2 * 60 * 60 * 1000).catch(() => {});
  return true;
}

function inBackground(fn: () => Promise<unknown>): void {
  const run = () => fn().catch(() => {});
  import('next/server')
    .then(({ after }) => { try { after(run); } catch { void run(); } })
    .catch(() => { void run(); });
}

/**
 * The crew panel for a title. Served from cache when possible; an expired panel is shown at once
 * while a new one is built. A first visit gets template words straight away and an LLM rewrite
 * in the background, so the next visitor sees it.
 */
export async function getCrewPanel(titleId: string, opts: { refresh?: boolean; useAi?: boolean; title?: Title } = {}): Promise<CrewPanel> {
  if (opts.refresh) return buildOnce(titleId, { title: opts.title, useAi: opts.useAi ?? true });

  const hit = await cacheGetStale<CrewPanel>(cacheKey(titleId)).catch(() => null);
  const panel = hit?.value?.version === CREW_VERSION ? hit.value : null;
  if (panel && panel.freshUntil > Date.now()) return panel;
  if (panel) {
    inBackground(async () => buildOnce(titleId, { title: opts.title, useAi: await takeOnDemandAiSlot() }));
    return panel;
  }
  const first = await buildOnce(titleId, { title: opts.title, useAi: false });
  if (first.writtenBy === 'template') {
    inBackground(async () => { if (await takeOnDemandAiSlot()) await buildOnce(titleId, { title: opts.title, useAi: true }); });
  }
  return first;
}

/** The API response: the requested question at the top level (older clients) plus all of them. */
export function toResponse(panel: CrewPanel, questionKey = 'hit_or_flop'): AskTheCrewResponse {
  const q = panel.questions.find((x) => x.key === questionKey) ?? panel.questions[0]!;
  return {
    titleId: panel.titleId,
    questionKey: q.key,
    questionText: q.label,
    takes: q.takes,
    cached: true,
    questions: panel.questions,
    basis: panel.basis,
    computedAt: panel.computedAt,
    writtenBy: panel.writtenBy,
    mediaType: panel.mediaType,
  };
}
