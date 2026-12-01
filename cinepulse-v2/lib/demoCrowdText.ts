/**
 * Text for the demo crowd (lib/demoCrowd.ts): reviews, comments, replies and call reasons.
 *
 * Two paths:
 *   - AI (reviews and first impressions only): the shared completion engine (lib/ai/complete.ts:
 *     Gemini → Groq → Cloudflare, cached by prompt hash) with a strict per-persona prompt, a small
 *     call budget, a token cap and a time box. Output that breaks the rules is thrown away.
 *   - Templates: always available (tests, no keys, budget or time spent, provider down). Sentences
 *     are built from the title's own facts (cast, director, genres, runtime, rating) in the
 *     persona's voice, and tagged so they only appear where they make sense (no "go see it in
 *     theatres" for a 2003 film or a TV show, no "it runs long" for a 90-minute one).
 * Neither path describes the story: the model only ever gets the catalog premise, and the
 * templates never mention plot at all (no spoilers by construction).
 */
import type { DemoPersona, DemoVoice } from './demoCrowd';

export interface TitleFacts {
  id: string;
  title: string;
  year: string | null;
  mediaType: 'movie' | 'tv';
  genres: string[];
  director: string | null;
  cast: string[];
  runtime: number | null;
  voteAverage: number | null;
  overview: string;
  releaseDate: string | null;
  popularity: number | null;
}

export type Sentiment = 'pos' | 'mixed' | 'neg';
export type Rng = () => number;

/** Deterministic PRNG (mulberry32) seeded from any string. */
export function rngFrom(seed: string): Rng {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T,>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length) % list.length]!;

export function sentimentFor(rating: number | null): Sentiment {
  if (rating === null) return 'mixed';
  if (rating >= 4) return 'pos';
  if (rating >= 3) return 'mixed';
  return 'neg';
}

type GenreKey = 'horror' | 'comedy' | 'action' | 'drama' | 'scifi' | 'animation' | 'romance' | 'thriller' | 'documentary' | 'family' | 'fantasy' | 'history' | 'music';

const GENRE_KEYS: Record<string, GenreKey> = {
  Horror: 'horror', Comedy: 'comedy', Action: 'action', Adventure: 'action', 'Action & Adventure': 'action',
  Drama: 'drama', 'Science Fiction': 'scifi', 'Sci-Fi & Fantasy': 'scifi', 'Sci-Fi': 'scifi', Animation: 'animation', Romance: 'romance',
  Thriller: 'thriller', Crime: 'thriller', Mystery: 'thriller', Documentary: 'documentary', Family: 'family', Kids: 'family',
  Fantasy: 'fantasy', History: 'history', War: 'history', 'War & Politics': 'history', Music: 'music', Western: 'action',
  Reality: 'documentary', Soap: 'drama', Talk: 'documentary', News: 'documentary', 'TV Movie': 'drama',
};

function genreKeys(facts: TitleFacts): GenreKey[] {
  const keys = facts.genres.map((g) => GENRE_KEYS[g]).filter(Boolean) as GenreKey[];
  return keys.length ? keys : ['drama'];
}
const genreKey = (facts: TitleFacts): GenreKey => genreKeys(facts)[0]!;

/** One short word for the genre ("horror", "thriller") used inside sentences. */
function genreWord(facts: TitleFacts): string {
  const g = facts.genres[0];
  if (!g) return 'drama';
  if (g === 'Science Fiction' || g === 'Sci-Fi & Fantasy') return 'sci-fi';
  if (g === 'Action & Adventure') return 'action';
  if (g === 'War & Politics') return 'political';
  if (g === 'TV Movie') return 'TV';
  return g.toLowerCase();
}

const ASPECTS: Record<GenreKey, { pos: string[]; neg: string[]; noun: string[] }> = {
  horror: {
    pos: ['the dread builds slowly and properly', 'the sound design does half the work', 'it earns its scares instead of just being loud', 'it knows when to hold the shot and let you squirm'],
    neg: ['it leans on jump scares the moment it runs out of ideas', 'the dread never really builds', 'the scares are telegraphed from a mile away', 'it is more loud than frightening'],
    noun: ['scares', 'atmosphere', 'sound design'],
  },
  comedy: {
    pos: ['the jokes land more often than not', 'the ensemble timing is genuinely sharp', 'it is funny without trying too hard', 'the banter feels improvised in a good way'],
    neg: ['half the jokes are just people shouting', 'the humour runs out of steam fast', 'it confuses random with funny', 'the best jokes were all in the trailer'],
    noun: ['jokes', 'comic timing', 'banter'],
  },
  action: {
    pos: ['the set pieces are staged so you can actually follow them', 'the stunt work feels physical', 'the background score lifts every big moment', 'the action has real geography'],
    neg: ['the action is cut so fast you cannot tell who is hitting whom', 'the set pieces blur together', 'the CGI gets weightless in the big fights', 'every fight goes on two minutes too long'],
    noun: ['set pieces', 'action', 'stunt work'],
  },
  drama: {
    pos: ['the quieter scenes are where it really lands', 'the performances carry real weight', 'the writing trusts the audience', 'it lets moments breathe'],
    neg: ['it underlines every emotion twice', 'the drama feels manufactured', 'it mistakes slow for deep', 'the big emotional beats never quite connect'],
    noun: ['writing', 'performances', 'pacing'],
  },
  scifi: {
    pos: ['the world-building is rich without info-dumping', 'the ideas are bigger than the budget', 'the VFX serve the story instead of drowning it', 'the internal logic actually holds up'],
    neg: ['the world-building raises questions it never answers', 'it is a great concept with thin execution', 'the rules of its world keep changing', 'the effects are doing all the heavy lifting'],
    noun: ['world-building', 'ideas', 'VFX'],
  },
  animation: {
    pos: ['the animation is gorgeous frame to frame', 'the colour palette alone is worth it', 'the voice cast is lovely', 'the background art is full of tiny details'],
    neg: ['the animation looks oddly flat for the budget', 'it feels designed for merchandise first', 'the story is thinner than the visuals deserve'],
    noun: ['animation', 'art direction', 'voice work'],
  },
  romance: {
    pos: ['the chemistry is real', 'the soundtrack does a lot of heavy lifting in the best way', 'it is a proper comfort watch', 'the leads make every small moment count'],
    neg: ['the leads have zero chemistry', 'every beat is predictable', 'the misunderstandings feel forced', 'it is all montage and no relationship'],
    noun: ['chemistry', 'soundtrack', 'romance'],
  },
  thriller: {
    pos: ['the tension rarely lets up', 'it keeps you guessing without cheating', 'the pacing is tight', 'every scene tightens the screws a little more'],
    neg: ['you can see where it is going early', 'the tension leaks out in the middle', 'it relies on characters making silly choices', 'it is twisty for the sake of being twisty'],
    noun: ['tension', 'pacing', 'plotting'],
  },
  documentary: {
    pos: ['the access is remarkable', 'the editing builds a real argument', 'it respects its subject', 'it lets the people speak for themselves'],
    neg: ['it feels like a long TV special', 'it picks a side and stops asking questions', 'the talking heads repeat each other'],
    noun: ['research', 'editing', 'access'],
  },
  family: {
    pos: ['both kids and adults get something out of it', 'it has real heart', 'the humour works on two levels', 'it never talks down to its audience'],
    neg: ['the kids were restless by the halfway mark', 'it talks down to its audience', 'the jokes are aimed squarely at toddlers'],
    noun: ['heart', 'humour', 'story'],
  },
  fantasy: {
    pos: ['the production design is gorgeous', 'it commits to its own mythology', 'the world feels lived in', 'the costumes and sets are a feast'],
    neg: ['the lore is heavy and the characters are thin', 'it is all exposition early on', 'the world looks expensive but feels empty'],
    noun: ['world', 'lore', 'production design'],
  },
  history: {
    pos: ['the period detail is meticulous', 'it handles the history with care', 'it makes the stakes feel personal', 'it avoids the usual textbook tone'],
    neg: ['it simplifies the history into a lecture', 'the period detail is there but the people are not', 'it feels like a museum tour'],
    noun: ['period detail', 'history', 'scale'],
  },
  music: {
    pos: ['the music is the whole point and it delivers', 'the performances on stage are electric', 'the soundtrack is already on repeat'],
    neg: ['the songs are forgettable', 'the music scenes stop the story dead'],
    noun: ['music', 'songs', 'soundtrack'],
  },
};

// ─── Slots and condition tags ────────────────────────────────────────────────
// A template may start with tags that must all hold for the title, e.g. "[movie][new]Go see it.":
//   [movie] / [tv]  the title's medium        [new]  released within the last year
//   [long]          a film of 140+ minutes     [short] a film of 105 minutes or less

type Slots = Record<string, string>;
interface Flags { movie: boolean; tv: boolean; new: boolean; long: boolean; short: boolean }

function flagsFor(facts: TitleFacts, nowMs = Date.now()): Flags {
  const released = facts.releaseDate ? Date.parse(facts.releaseDate) : NaN;
  const ageDays = Number.isFinite(released) ? (nowMs - released) / 86_400_000 : 0;
  const tv = facts.mediaType === 'tv';
  return { movie: !tv, tv, new: ageDays < 365, long: !tv && (facts.runtime ?? 0) >= 140, short: !tv && !!facts.runtime && facts.runtime <= 105 };
}

function slotsFor(facts: TitleFacts): Slots {
  return {
    title: facts.title,
    lead: facts.cast[0] || '',
    second: facts.cast[1] || '',
    director: facts.director || '',
    kind: facts.mediaType === 'tv' ? 'show' : 'film',
    genre: genreWord(facts),
    year: facts.year || '',
    runtime: facts.runtime ? String(facts.runtime) : '',
    vote: facts.voteAverage ? facts.voteAverage.toFixed(1) : '',
  };
}

function tagsHold(template: string, flags: Flags): boolean {
  const head = template.match(/^(?:\[\w+\])+/)?.[0];
  if (!head) return true;
  return head.slice(1, -1).split('][').every((tag) => !(tag in flags) || flags[tag as keyof Flags]);
}
const stripTags = (t: string) => t.replace(/^(\[\w+\])+/, '');

function fill(template: string, s: Slots): string | null {
  let missing = false;
  const out = stripTags(template).replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = s[key];
    if (!v) missing = true;
    return v || '';
  });
  return missing ? null : out;
}

/**
 * Picks a template whose tags hold and whose slots can all be filled. With `used`, it avoids
 * sentences already used for the same title (or thread) in this run, so two reviews of one film,
 * or two comments on one review, don't share a line.
 */
function fillPick(rng: Rng, list: readonly string[], s: Slots, flags: Flags, used?: Set<string>, scope = s.title): string | null {
  const ok = list.filter((t) => tagsHold(t, flags));
  if (!ok.length) return null;
  const key = (x: string) => `${scope}|${x}`;
  let fallback: string | null = null;
  for (let i = 0; i < 10; i++) {
    const out = fill(pick(rng, ok), s);
    if (!out) continue;
    fallback ??= out;
    if (!used || !used.has(key(out))) { used?.add(key(out)); return out; }
  }
  if (fallback) return fallback;
  for (const t of ok) {
    const out = fill(t, s);
    if (out) return out;
  }
  return null;
}

const STOP = new Set(['this', 'that', 'with', 'they', 'them', 'their', 'from', 'have', 'every', 'there', 'about', 'which', 'would', 'could', 'really', 'still', 'more', 'than', 'what', 'when', 'even', 'just', 'film', 'show', 'series', 'here']);
function keywords(x: string, title: string): Set<string> {
  const skip = new Set(title.toLowerCase().split(/[^a-z]+/));
  return new Set(x.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !STOP.has(w) && !skip.has(w)));
}
/** True when two sentences lean on the same idea (share a meaningful word). */
function echoes(a: string, b: string, title: string): boolean {
  const ka = keywords(a, title);
  for (const w of keywords(b, title)) if (ka.has(w)) return true;
  return false;
}

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

// ─── Review templates ───────────────────────────────────────────────────────

const OPENERS: Record<DemoVoice, Record<Sentiment, string[]>> = {
  critic: {
    pos: ['{title} is the rare {genre} {kind} that knows exactly what it wants to say.', 'A confident, controlled piece of work.', '[new]{title} is better than its marketing suggests.', 'This is how you do a {genre} {kind} with some intelligence.', '{title} holds up beautifully.'],
    mixed: ['{title} is half of a very good {kind}.', 'There is a sharper {kind} buried somewhere inside {title}.', 'Admirable ambition, uneven result.', 'I respect {title} more than I enjoyed it.'],
    neg: ['{title} never figures out what it is about.', 'A lot of craft in service of very little.', 'Tonally, {title} is all over the place.', 'Competent on paper, inert on screen.'],
  },
  casual: {
    pos: ['ngl {title} was so much fun', 'had a great time with {title}', 'okay {title} actually delivered', 'did not expect to like {title} this much'],
    mixed: ['{title} was fine i guess', 'kinda mid but watchable', '{title} had moments but idk', 'not bad, not amazing'],
    neg: ['{title} was a lot of hype for nothing', 'fell asleep halfway through {title} tbh', 'really wanted to like {title}', 'yeah no, {title} wasnt it'],
  },
  bollywood: {
    pos: ['{title} is proper big-screen entertainment.', '[new]Watched {title} first day, full house, and it delivered.', 'Paisa vasool, yaar. {title} works.', 'Ekdum solid {genre} {kind}.'],
    mixed: ['{title} is good in parts, yaar.', 'First half of {title} flies, second half not so much.', 'Decent one-time watch, {title}.', '{title} has the moments but not the full package.'],
    neg: ['{title} is a disappointment, honestly.', '[new]Not worth the multiplex ticket. Wait for OTT.', 'All hype, no soul in {title}.', 'Expected so much more from {title}.'],
  },
  horror: {
    pos: ['{title} actually got under my skin, which almost never happens anymore.', 'Finally, a {genre} {kind} that trusts silence.', 'Watched {title} alone at midnight. Mistake. Great mistake.', '{title} is the real deal.'],
    mixed: ['{title} has a great opening and then blinks.', 'Some genuinely creepy ideas in {title}, executed about half the time.', 'Fun, but not scary.', 'Atmosphere: yes. Payoff: eh.'],
    neg: ['{title} is all jump scares and no dread.', 'Not scary. Not even a little.', '{title} mistakes loud for frightening.', 'Horror fans deserve better than {title}.'],
  },
  stats: {
    pos: ['{title} over-delivers on expectations.', 'Strong {kind}. High rewatch value.', 'Rating {title} on rewatch value: very high.', '[new]One of the better {genre} titles this year by my count.'],
    mixed: ['{title} sits right at average for the genre.', 'Fine, but regresses to the mean as it goes.', 'Decent, not a rewatch.', '{title} is a 50/50 recommendation.'],
    neg: ['{title} under-delivers relative to its hype.', 'Low rewatch value, unfortunately.', 'Below the genre average for me.', '[new]Numbers will be kinder than the {kind} deserves.'],
  },
  anime: {
    pos: ['{title} has that energy I usually only get from a great anime season.', 'Loved {title}. Every character gets a moment.', 'Okay {title} is a vibe.', '{title} goes hard.'],
    mixed: ['{title} has a cool look but the story is thin.', 'Liked parts of {title}, the pacing lost me.', '{title} is fun but forgettable.', 'Visually great, emotionally a bit flat.'],
    neg: ['{title} did nothing for me.', 'Style over substance, sadly.', '{title} feels like a trailer stretched out.', 'Could not connect with anyone in {title}.'],
  },
  festival: {
    pos: ['{title} asks for patience and repays it generously.', 'There is a quiet confidence to {title} that stayed with me.', 'A beautifully restrained {kind}.', '{title} lets its images do the talking.'],
    mixed: ['{title} is lovely to look at and frustrating to sit through.', 'I admired the restraint in {title} even when it lost me.', '{title} has three or four unforgettable moments in a {kind} that drifts.', 'Gentle, sincere, a little too safe.'],
    neg: ['{title} is so busy explaining itself that nothing is left to feel.', '{title} never trusts a single quiet moment.', 'Loud, busy and strangely hollow.', 'Too much noise, not enough cinema.'],
  },
  family: {
    pos: ['Family movie night win with {title}!', 'The whole family enjoyed {title}.', '{title} was a hit at home.', 'Easy recommendation for a family evening.'],
    mixed: ['{title} was okay for a family night.', 'The kids liked {title} more than we did.', 'Sweet but a bit long for little ones.', 'Mixed reviews from our couch on this one.'],
    neg: ['{title} did not work for our family.', 'The kids lost interest in {title} pretty fast.', 'Would not pick {title} for a family night again.', 'Not as family-friendly as it looks.'],
  },
  action: {
    pos: ['{title} is a blast.', 'Pure adrenaline from start to finish.', '[movie]{title} is built for the biggest screen you can find.', 'This is what I want from a {genre} {kind}.'],
    mixed: ['{title} has two great sequences and a lot of filler.', 'Fun in the moment, gone by the next morning.', 'Big, loud and only sometimes exciting.', '{title} is fine popcorn.'],
    neg: ['{title} is all noise.', 'Boring action is the worst kind of boring.', '{title} has no stakes at all.', 'Skip {title}.'],
  },
  romance: {
    pos: ['{title} made me feel all the things.', 'Absolutely adored {title}.', '{title} is my new comfort watch.', 'Cried twice watching {title}, no regrets.'],
    mixed: ['{title} was sweet but forgettable.', 'Liked {title}, did not love it.', '{title} has its heart in the right place.', 'Cute, but I wanted more.'],
    neg: ['{title} left me cold.', 'Wanted to swoon, ended up checking my phone.', '{title} has no spark.', 'Not for me, sadly.'],
  },
  tv: {
    pos: ['{title} is absolutely worth the binge.', 'Finished {title} in two nights.', '{title} gets better with every episode.', 'One of the most bingeable things I have watched in a while.'],
    mixed: ['{title} starts strong and sags in the middle.', '{title} is good, but it could have been shorter.', 'Solid episodes, uneven overall.', 'Worth a try, maybe not a full binge.'],
    neg: ['{title} lost me a few episodes in.', 'Gave {title} a fair chance, it never clicked.', '{title} is a lot of setup with little payoff.', 'Dropped {title} halfway through, then finished it out of stubbornness.'],
  },
  south: {
    pos: ['[new]{title} is a full theatre experience.', '[new]The crowd went wild for {title}, and it deserved it.', '{title} is class and mass in one.', 'Proper big-screen {genre}.'],
    mixed: ['{title} works in parts.', 'Great first half, the second half needed a tighter edit.', '{title} is good but not the blockbuster it wants to be.', 'One-time watch, mostly for the big moments.'],
    neg: ['{title} is a letdown.', 'All build-up, no punch in {title}.', '[new]The hype around {title} did it no favours.', 'Expected way more from this team.'],
  },
  docs: {
    pos: ['{title} is thoughtful and well researched.', 'I learned a lot from {title}.', '{title} handles its subject with real care.', 'Went down a rabbit hole reading about this after {title}.'],
    mixed: ['{title} is interesting but surface-level.', '{title} has a great subject and a safe approach.', 'Informative, if a little dry.', 'Worth a watch, but I wanted more depth.'],
    neg: ['{title} feels shallow for such a big subject.', '{title} plays loose with the facts.', 'More spectacle than substance.', '{title} misses what made this story interesting.'],
  },
  scifi: {
    pos: ['{title} is smart sci-fi with real ideas.', 'Loved the world of {title}.', '{title} is the kind of {kind} I hope gets a sequel.', 'This is how you build a world on screen.'],
    mixed: ['{title} has great ideas and a weaker story.', 'Interesting concept, uneven delivery.', '{title} is visually impressive, emotionally distant.', 'Good, but it could have been great.'],
    neg: ['{title} has a cool premise and does nothing with it.', 'The logic of {title} falls apart if you think for five seconds.', 'Pretty, empty.', 'Not the sci-fi I was hoping for.'],
  },
};

/** Genre-specialist voices only speak in their own lane; elsewhere they sound like a critic or a casual fan. */
function voiceFits(voice: DemoVoice, facts: TitleFacts): boolean {
  const keys = genreKeys(facts);
  const has = (...k: GenreKey[]) => k.some((x) => keys.includes(x));
  switch (voice) {
    case 'horror': return has('horror');
    case 'anime': return has('animation');
    case 'scifi': return has('scifi', 'fantasy');
    case 'docs': return has('documentary', 'history');
    case 'family': return has('family', 'animation', 'comedy');
    case 'romance': return has('romance', 'comedy', 'drama', 'music');
    case 'action': return has('action', 'thriller', 'scifi', 'history');
    case 'tv': return facts.mediaType === 'tv';
    case 'bollywood': case 'south': return facts.mediaType === 'movie';
    default: return true;
  }
}

function voiceFor(persona: DemoPersona, facts: TitleFacts, rng: Rng): DemoVoice {
  if (facts.mediaType === 'tv' && (persona.voice === 'casual' || persona.voice === 'stats' || persona.voice === 'bollywood' || persona.voice === 'south') && rng() < 0.6) return 'tv';
  if (voiceFits(persona.voice, facts)) return persona.voice;
  return persona.lowercase || persona.length === 'short' ? 'casual' : 'critic';
}

const LEAD_LINES: Record<Sentiment, string[]> = {
  pos: ['{lead} is excellent here and completely commits.', '{lead} holds it together even when the script wobbles.', '{lead} has rarely been better.', '{lead} and {second} are great together.', '{lead} gives it real warmth.'],
  mixed: ['{lead} is good, but the writing gives them little to do.', '{lead} tries hard and mostly gets there.', '{second} quietly steals a couple of scenes.', '{lead} is the main reason to watch.'],
  neg: ['Even {lead} cannot save the writing.', '{lead} looks lost for most of it.', 'Shame to waste {lead} like this.', '{lead} deserves a better script.'],
};

const DIRECTOR_LINES: Record<Sentiment, string[]> = {
  pos: ['{director} knows exactly where to put the camera.', 'You can feel {director} in control of every scene.', '{director} keeps the tone steady throughout.'],
  mixed: ['{director} has some great instincts that the edit undoes.', '{director} seems torn between two different {kind}s.'],
  neg: ['{director} seems unsure what kind of {kind} this is.', '{director} lets scenes run long and flat.'],
};

const VOICE_EXTRAS: Record<DemoVoice, Record<Sentiment, string[]>> = {
  critic: { pos: ['The screenplay is doing more than it lets on.', 'Every scene earns its place.'], mixed: ['[movie]The last act tidies up questions it should have left open.', 'The script keeps explaining what the images already said.'], neg: ['The screenplay mistakes plot for story.', 'Nothing here is felt, it is just stated.'] },
  casual: { pos: ['would watch again with friends', 'the vibes were immaculate', 'lowkey want to see it again'], mixed: ['good enough for a weekend', 'watch it if theres nothing else on'], neg: ['[new][movie]not worth the ticket price', 'skip unless youre bored'] },
  bollywood: { pos: ['[movie][new]The interval block had the whole hall clapping.', 'The songs are on loop already.', '[movie]Some proper seeti-maar moments.'], mixed: ['Songs are fine, nothing on loop.', '[movie]The interval block is great, the climax rushes.'], neg: ['The songs feel forced in.', '[movie]Even the songs could not save the second half.'] },
  horror: { pos: ['Had to turn a light on afterwards.', 'The sound design alone deserves a watch with headphones.'], mixed: ['Watch it with friends, not alone, and you will have fun.', 'Good for a midnight watch.'], neg: ['I have seen scarier phone notifications.', 'The cheap scares are a real shame.'] },
  stats: { pos: ['TMDB has it at {vote}, and that feels about right, maybe a touch low.', 'Would happily rewatch it, which is my main metric.'], mixed: ['TMDB has it at {vote}, which feels generous to me.', 'Rewatch value: low to medium.'], neg: ['TMDB has it at {vote}, which feels generous.', 'Zero rewatch value for me.'] },
  anime: { pos: ['Big main-character energy throughout.', 'Some shots look straight out of a manga panel.'], mixed: ['[movie]Felt like it needed twelve episodes, not one sitting.', 'Cool designs, rushed arcs.'], neg: ['The character arcs never land.', 'Even the cool shots could not carry it.'] },
  festival: { pos: ['There is a long take early on I am still thinking about.', 'The ending trusts you, which I loved.'], mixed: ['Some of the framing is genuinely beautiful.', 'It is patient to a fault.'], neg: ['The music tells you what to feel every single minute.', 'Not one frame is allowed to breathe.'] },
  family: { pos: ['Kids (8 and 11) were glued the whole way.', 'Already asked to watch it again this weekend.'], mixed: ['A little scary for our youngest, fine for the older one.', '[long]A bit long for a school night.'], neg: ['Our 8-year-old asked to switch to cartoons.', 'Some scenes were not right for younger kids.'] },
  action: { pos: ['[movie][new]Watch it on the biggest screen you can find.', 'The background score gave me goosebumps.'], mixed: ['[movie][new]IMAX makes it better than it is.', 'The finale is fun even if the build-up is not.'], neg: ['[movie][new]Not even IMAX could save it.', 'Forgot the action scenes before the credits ended.'] },
  romance: { pos: ['The soundtrack is now my entire playlist.', 'I need a rewatch already.'], mixed: ['A nice watch for a rainy evening.', 'The soundtrack is lovely at least.'], neg: ['I wanted to feel something and did not.', 'Even the soundtrack is forgettable.'] },
  tv: { pos: ['Worth clearing a weekend for.', 'Every episode ends right where you need the next one.'], mixed: ['The middle episodes drag.', 'Would have been better with fewer episodes.'], neg: ['Too many filler episodes.', 'The binge became a chore.'] },
  south: { pos: ['[movie]The interval block is pure mass.', 'The music director deserves half the credit.'], mixed: ['The music works overtime to keep it afloat.', '[movie][new]The theatre vibe carried it for me.'], neg: ['Not even the background score could lift it.', 'The mass moments feel forced.'] },
  docs: { pos: ['It made me want to read everything about the subject.', 'Rare to see something this careful.'], mixed: ['A good starting point, not the final word.', 'I wish it had dug deeper.'], neg: ['It leaves out too much context.', 'Felt more like a highlight reel than the real story.'] },
  scifi: { pos: ['The internal logic actually holds up, which is rare.', 'I want a whole series set in this world.'], mixed: ['The world-building outruns the characters.', 'Fascinating ideas, I just wish they went further.'], neg: ['The world has no rules worth caring about.', 'Plot holes everywhere once you start looking.'] },
};

const CLOSERS: Record<Sentiment, string[]> = {
  pos: ['Easy recommend.', '[movie][new]Go see it.', 'Highly recommended.', 'Already planning a rewatch.', '[new]One of my favourites this year.', '[tv]Start it this weekend.', 'Still a favourite.'],
  mixed: ['Worth a watch on a slow evening.', '[new]Stream it, no rush.', 'Glad I saw it, will not revisit.', 'Lower your expectations and it works.'],
  neg: ['Skip it unless you are a completist.', 'Hard pass.', '[movie][new]Wait for streaming, if at all.', 'Disappointing.'],
};

const RUNTIME_LINES = {
  long: ['[long]At {runtime} minutes it really needed a trim.', '[long]{runtime} minutes is a lot, and you feel every one of them.'],
  longPos: ['[long]{runtime} minutes and I did not check my watch once.', '[long]It is {runtime} minutes long and never drags.'],
  short: ['[short]Tight {runtime} minutes, no fat.', '[short]In and out in {runtime} minutes, which I appreciate.'],
};

const EMOJI: Record<Sentiment, string[]> = { pos: ['🍿', '🔥', '✨', '💯'], mixed: ['🤷', '🙂'], neg: ['😴', '😬'] };

function finish(persona: DemoPersona, text: string, sentiment: Sentiment | null, rng: Rng): string {
  let out = text.replace(/\s+/g, ' ').trim();
  if (persona.lowercase) out = out.toLowerCase().replace(/[.]$/, '');
  if (persona.emoji && sentiment && rng() < 0.4) out += ` ${pick(rng, EMOJI[sentiment])}`;
  return out;
}

function aspectLine(facts: TitleFacts, sentiment: Sentiment, rng: Rng, flags: Flags, used?: Set<string>): string {
  const a = ASPECTS[genreKey(facts)];
  const s = slotsFor(facts);
  if (sentiment === 'pos') return cap(fillPick(rng, a.pos, s, flags, used)!) + '.';
  if (sentiment === 'neg') return cap(fillPick(rng, a.neg, s, flags, used)!) + '.';
  const good = fillPick(rng, a.pos, s, flags, used)!;
  // A mixed line must not contradict itself ("the chemistry is real, but zero chemistry").
  let bad = fillPick(rng, a.neg, s, flags, used)!;
  for (let i = 0; i < 6 && echoes(good, bad, facts.title); i++) bad = pick(rng, a.neg);
  if (echoes(good, bad, facts.title)) return cap(good) + '.';
  return `${cap(good)}, but ${bad}.`;
}

/** A template review (or first impression for an unreleased title) in the persona's voice. */
export function templateReview(persona: DemoPersona, facts: TitleFacts, rating: number | null, rng: Rng, kind: 'review' | 'first-impression' = 'review', used?: Set<string>): string {
  if (kind === 'first-impression') return templateFirstImpression(persona, facts, rng, used);
  const s = slotsFor(facts);
  const flags = flagsFor(facts);
  const sentiment = sentimentFor(rating);
  const voice = voiceFor(persona, facts, rng);
  // Openers, asides and closers are de-duplicated per persona (so one member doesn't repeat a
  // catchphrase across films); actor/aspect lines per title (so two reviews of a film differ).
  const mine = persona.id;
  const parts: string[] = [fillPick(rng, OPENERS[voice][sentiment], s, flags, used, mine) || `${facts.title}.`];
  const details: string[] = [];
  const lead = fillPick(rng, LEAD_LINES[sentiment], s, flags, used);
  if (lead) details.push(lead);
  details.push(aspectLine(facts, sentiment, rng, flags, used));
  if (facts.director && facts.mediaType === 'movie' && rng() < 0.45) {
    const d = fillPick(rng, DIRECTOR_LINES[sentiment], s, flags, used);
    if (d) details.push(d);
  }
  if (rng() < 0.6) {
    const r = fillPick(rng, sentiment === 'pos' ? [...RUNTIME_LINES.longPos, ...RUNTIME_LINES.short] : sentiment === 'mixed' ? [...RUNTIME_LINES.long, ...RUNTIME_LINES.short] : RUNTIME_LINES.long, s, flags, used);
    if (r) details.push(r);
  }
  const extra = fillPick(rng, VOICE_EXTRAS[voice][sentiment], s, flags, used, mine);
  if (extra) details.push(extra);
  // Drop details that repeat an idea already said (e.g. two lines about it being long).
  for (let i = details.length - 1; i >= 0; i--) {
    if ([parts[0]!, ...details.slice(0, i)].some((x) => echoes(x, details[i]!, facts.title))) details.splice(i, 1);
  }
  // Shuffle the detail sentences so reviews don't all follow the same order.
  for (let i = details.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [details[i], details[j]] = [details[j]!, details[i]!];
  }
  const want = persona.length === 'short' ? 1 + Math.floor(rng() * 2) : persona.length === 'medium' ? 2 + Math.floor(rng() * 2) : 3 + Math.floor(rng() * 2);
  parts.push(...details.slice(0, want));
  if (persona.length !== 'short' || rng() < 0.4) {
    const closer = fillPick(rng, CLOSERS[sentiment], s, flags, used, mine);
    if (closer) parts.push(closer);
  }
  const joiner = persona.lowercase ? '. ' : ' ';
  return finish(persona, parts.map((x) => (persona.lowercase ? x.replace(/[.]$/, '') : x)).join(joiner), sentiment, rng);
}

const FIRST_LOOK = {
  keen: [
    'The trailer for {title} looks great. {lead} in a {genre} {kind}? I am in.',
    'Counting down to {title}. The trailer has me hooked.',
    '{title} is one of my most anticipated releases. {director} rarely misses.',
    '[movie]Booking first-day tickets for {title} the second they open.',
    'Everything about {title} so far says it will be special. Hoping the full {kind} lives up to the trailer.',
    '[tv]Clearing my weekend for {title}. That trailer!',
  ],
  wary: [
    'The {title} trailer shows a bit too much for my liking. Hoping they saved the best parts.',
    'Cautiously curious about {title}. {lead} is a big plus, the marketing is not.',
    'Not sold on {title} yet. The trailer feels like every other {genre} {kind}.',
    'Want to like {title}, but the trailer did not do much for me.',
  ],
};

function templateFirstImpression(persona: DemoPersona, facts: TitleFacts, rng: Rng, used?: Set<string>): string {
  const s = slotsFor(facts);
  const keen = rng() < 0.35 + persona.optimism * 0.5;
  const text = fillPick(rng, keen ? FIRST_LOOK.keen : FIRST_LOOK.wary, s, flagsFor(facts), used) || `Curious about ${facts.title}.`;
  return finish(persona, text, keen ? 'pos' : null, rng);
}

// ─── Comments and replies ───────────────────────────────────────────────────

/** How a commenter relates to the review: same/higher/lower rating, not seen it, or (first impressions) both waiting for release. */
export type CommentRelation = 'agree' | 'higher' | 'lower' | 'unseen' | 'hype';

const COMMENTS: Record<CommentRelation, string[]> = {
  agree: ['Exactly this. {lead} was the best part for me too.', 'Agree with all of it. {asp}.', 'Same here, could not have put it better.', 'Yes! {asp}, and nobody is talking about it.', 'Pretty much where I landed on {title} too.', 'This is the review I wanted to write.'],
  higher: ['I liked it a lot more than you did. {lead} won me over.', 'Have to push back a little, it worked for me. {asp}.', 'Fair points, but I had a much better time with {title}.', 'Interesting, I would go a full star higher.', 'Hmm, I think it plays better than this. {asp}.'],
  lower: ['Respectfully, I found it a slog. The {noun} never clicked for me.', 'You are kinder than me on this one.', 'I wanted to love {title} too, but it lost me halfway.', 'Glad it worked for you! For me {asp2}.', 'Could not get past the {noun}, sadly.'],
  unseen: ['Okay, this just moved {title} up my watchlist.', '[movie][new]Is it worth catching in theatres or should I wait for streaming?', '[long]How is the pacing? Heard it runs long.', 'Was on the fence about {title}, this helps.', 'Great write-up. Is it okay to go in blind?', '[tv]How many episodes before it gets going?', 'Adding it to the list for this weekend.'],
  hype: ['Same, counting the days.', 'The trailer sold me too.', 'Hope it lives up to the hype!', 'Not convinced yet, but {lead} is a good sign.', 'Adding it to my watchlist on your word.', 'Cautiously optimistic here too.'],
};

const REPLIES: Record<CommentRelation, string[]> = {
  agree: ['Right? Glad it is not just me.', 'Thank you! Felt like I was the only one.', 'Ha, great minds.'],
  higher: ['Fair! Maybe I will give it another shot.', 'We will have to agree to disagree on this one.', 'I can see that. It might play better on a second watch.'],
  lower: ['Totally get that, it is not for everyone.', 'Yeah, it tested my patience in places too.', 'Fair, I think I was in a generous mood.'],
  unseen: ['[movie][new]Theatre if you can, the sound alone is worth it.', 'Go in blind, the less you know the better.', '[long]It is long but it moves. You will be fine.', 'Worth it, let me know what you think!', '[tv]Give it two episodes, it finds its feet.', 'Definitely, it is a good one for a weekend.'],
  hype: ['Fingers crossed!', '[movie]First-day show, see you there.', 'Right? Cannot wait.', 'We will know soon enough.'],
};

/** A comment on someone's review of `facts`, by `commenter`. `used` keeps two comments on one review from matching. */
export function templateComment(commenter: DemoPersona, facts: TitleFacts, relation: CommentRelation, rng: Rng, used?: Set<string>, scope?: string): string {
  const a = ASPECTS[genreKey(facts)];
  const s: Slots = { ...slotsFor(facts), asp: cap(pick(rng, a.pos)), asp2: pick(rng, a.neg), noun: pick(rng, a.noun) };
  const text = fillPick(rng, COMMENTS[relation], s, flagsFor(facts), used, scope) || 'Great write-up.';
  return finish(commenter, text, relation === 'agree' || relation === 'higher' ? 'pos' : null, rng);
}

/** The review author's reply to a comment. */
export function templateReply(author: DemoPersona, facts: TitleFacts, relation: CommentRelation, rng: Rng): string {
  return finish(author, fillPick(rng, REPLIES[relation], slotsFor(facts), flagsFor(facts)) || 'Thanks!', null, rng);
}

// ─── Call reasons ───────────────────────────────────────────────────────────

const CALL_REASONS = {
  hit: [
    '{lead} has a loyal audience and the trailer is doing numbers.',
    'The release window is wide open.',
    'Word of mouth will carry it after a decent opening.',
    'The {genre} crowd is underserved right now and this fills the gap.',
    '{director} has a strong track record with audiences.',
    'Strong pre-release chatter in my circles.',
    'It looks like a proper big-screen event.',
    'The trailer is everywhere in my feed.',
    'Families and repeat viewers both have a reason to show up.',
    'Feels like the {genre} {kind} people have been waiting for.',
  ],
  flop: [
    'Crowded release weekend and a muted trailer response.',
    'Feels like franchise fatigue.',
    'A niche {genre} {kind} on a big budget is a tough combination.',
    'Marketing has been very quiet. Usually a bad sign.',
    'Great cast, but the premise looks like a hard sell.',
    'It is too close to a bigger release and will get squeezed.',
    'Streaming audiences, maybe. Theatres, I doubt it.',
    'Nobody around me is talking about it yet.',
    'The trailer did not land with anyone I know.',
    'Hard to see who this is for on opening weekend.',
  ],
};
const CALL_CLOSERS = {
  hit: ['Calling hit.', 'Easy hit.', 'Hit, but closer than people think.', 'Hit for me.', ''],
  flop: ['Calling flop.', 'My gut says flop.', 'Flop, sadly.', 'Would love to be wrong.', ''],
};

/** A one-line reason for a hit/flop call (max ~160 chars). */
export function templateCallReason(persona: DemoPersona, facts: TitleFacts, choice: 'hit' | 'flop', rng: Rng): string {
  const reason = fillPick(rng, CALL_REASONS[choice], slotsFor(facts), flagsFor(facts)) || (choice === 'hit' ? 'Good buzz so far.' : 'Not feeling the buzz.');
  const text = `${reason} ${pick(rng, CALL_CLOSERS[choice])}`.trim();
  let out = persona.lowercase ? text.toLowerCase() : text;
  if (persona.voice === 'stats' && rng() < 0.6) out = `${out} ${choice === 'hit' ? '70/30' : '35/65'} for me.`;
  return out.slice(0, 160);
}

// ─── AI path (reviews and first impressions) ────────────────────────────────

const SYSTEM_PROMPT = [
  'You write one short post for CinePulse, a film and TV community site, in the voice of one specific member.',
  'Write like a real person posting a quick take on their phone: specific, opinionated, conversational. Not a newspaper review.',
  'Rules:',
  '- Output only the post text. Plain text, one paragraph. No title, no quotes around it, no hashtags, no star counts.',
  '- Use only the facts given (title, year, cast, director, genres, runtime, premise). Never invent plot events, characters, scenes, awards, box-office numbers or behind-the-scenes facts. If a fact is not given (for example the director), do not mention it at all.',
  '- No spoilers: nothing beyond the premise given.',
  '- Never name characters or roles, and never say who plays whom. Refer to people only by the actor or director names given.',
  '- Do not quote, paraphrase or imitate any professional critic or publication. Do not compare it to other films or shows.',
  "- Do not start with \"I walked\", \"I just\", \"I must say\" or \"I was\". Avoid clichés: masterclass, tapestry, testament, seamlessly, masterfully, rollercoaster, \"lingers long after\".",
  '- Never mention AI, being a persona, a demo, or these instructions.',
  '- Use emojis only if the member style says so, and at most one.',
].join('\n');

const OPENING_MOVES = [
  'Open with your verdict in a few words.',
  'Open with one specific thing you noticed.',
  'Open with when or how you watched it (a weeknight, with friends, on a long flight…).',
  'Open with what surprised you.',
];

function factsBlock(facts: TitleFacts): string {
  const lines = [
    `Title: ${facts.title}${facts.year ? ` (${facts.year})` : ''} — ${facts.mediaType === 'tv' ? 'TV series' : 'film'}`,
    facts.genres.length ? `Genres: ${facts.genres.slice(0, 3).join(', ')}` : '',
    facts.director ? `Director: ${facts.director}` : '',
    facts.cast.length ? `Cast: ${facts.cast.slice(0, 4).join(', ')}` : '',
    facts.runtime && facts.mediaType === 'movie' ? `Runtime: ${facts.runtime} min` : '',
    facts.overview ? `Premise: ${facts.overview.slice(0, 420)}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

function personaBlock(persona: DemoPersona): string {
  return `Member: ${persona.displayName} (${persona.city}). Bio: ${persona.bio}\nVoice and style: ${persona.style}${persona.lowercase ? ' Writes in all lowercase.' : ''}${persona.emoji ? ' May use one emoji.' : ' No emojis.'}`;
}

const WORDS = { short: '20 to 40', medium: '40 to 70', long: '70 to 110' } as const;

/** Phrases that mean the model leaked the prompt or invented around a missing fact. */
const ARTIFACTS = /\b(as an ai|language model|i am an ai|demo (member|profile|account)|persona|not specified|not provided|not mentioned|unknown director|unnamed director|no director|the premise (says|given|provided)|synopsis|tapestry|testament to)\b|director['’]s (long|unhurried)/i;

/** Cleans and checks model output; null when it is unusable (the caller falls back to a template). */
export function cleanAiText(raw: string, opts: { min: number; max: number }): string | null {
  let t = (raw || '').trim();
  if (!t) return null;
  t = t.replace(/^```[a-z]*\s*|```$/gi, '').trim();
  t = t.replace(/^["“”']+|["“”']+$/g, '').trim();
  t = t.replace(/^(review|post|comment|reply)\s*:\s*/i, '');
  t = t.replace(/\*\*|__|#+\s/g, '').replace(/\s*\n+\s*/g, ' ').trim();
  if (ARTIFACTS.test(t)) return null;
  // The rating is shown as stars next to the review, so drop any sentence that restates a score.
  const score = /\b(\d(\.\d)?|one|two|three|four|five|half)( and a half)?\s*(\/\s*(5|10)\b|stars?\b|out of (5|five|10|ten)\b)/i;
  if (score.test(t)) t = (t.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [t]).filter((x) => !score.test(x)).join('').trim();
  t = t.replace(/\ba masterclass in\b/gi, 'a lesson in').replace(/\bmasterclass\b/gi, 'showcase').replace(/\bmasterfully\b/gi, 'skilfully').replace(/\bseamlessly\b/gi, 'smoothly');
  // A truncated answer: keep whole sentences only.
  if (!/[.!?…)"'\p{Extended_Pictographic}]$/u.test(t)) {
    const end = Math.max(t.lastIndexOf('. '), t.lastIndexOf('! '), t.lastIndexOf('? '));
    if (end > opts.min) t = t.slice(0, end + 1);
    else return null;
  }
  if (t.length < opts.min || t.length > opts.max) return null;
  return t;
}

export interface AiBudget { remaining: number; used: number; provider?: string; /** epoch ms after which no new calls start */ deadline?: number }

export function aiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));
}

/** One LLM call (cached by the engine on a hash of the prompt, so identical requests never call out twice). */
async function callModel(prompt: string, maxTokens: number, budget: AiBudget): Promise<string | null> {
  if (budget.remaining <= 0 || (budget.deadline && Date.now() > budget.deadline)) return null;
  budget.remaining--;
  budget.used++;
  try {
    const { complete } = await import('./ai/complete');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 20_000); });
    const res = await Promise.race([complete(prompt, { systemPrompt: SYSTEM_PROMPT, maxTokens, temperature: 0.7 }), timeout]);
    clearTimeout(timer);
    if (!res || !res.text) return null;
    if (res.provider !== 'cache') budget.provider = res.provider;
    return res.text;
  } catch {
    return null;
  }
}

export async function aiReview(persona: DemoPersona, facts: TitleFacts, rating: number | null, kind: 'review' | 'first-impression', budget: AiBudget, rng: Rng): Promise<string | null> {
  const sentiment = sentimentFor(rating);
  const flags = flagsFor(facts);
  const mood = kind === 'first-impression'
    ? 'They have NOT seen it yet (it is not released). Write a first impression from the trailer and premise: anticipation or doubts. Do not claim to have seen it.'
    : `They watched it and rated it ${rating}/5 (${sentiment === 'pos' ? 'liked it' : sentiment === 'neg' ? 'disliked it' : 'mixed feelings'}). Mention at least one concrete thing (an actor, the direction, a craft element or the genre) and stay consistent with that rating.${flags.new ? '' : ` It is an older title (${facts.year}) they watched or rewatched recently; do not treat it as a new release.`}`;
  const prompt = `${personaBlock(persona)}\n\n${factsBlock(facts)}\n\n${mood}\n${pick(rng, OPENING_MOVES)}\nLength: ${WORDS[persona.length]} words.`;
  const raw = await callModel(prompt, 260, budget);
  const text = raw ? cleanAiText(raw, { min: 40, max: persona.length === 'long' ? 900 : 600 }) : null;
  if (!text) return null;
  return persona.lowercase ? text.toLowerCase() : text;
}
