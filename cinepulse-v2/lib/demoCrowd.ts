/**
 * Demo crowd: sample members an admin can seed so a brand-new CinePulse doesn't look empty.
 *
 * The site promises "Real accounts. Transparent predictions." so these members are never passed
 * off as real people:
 *   - every one is stored with users.is_demo = 1 (and is_seed = 1) and the API marks them
 *     `isDemo: true`; the UI shows a "Demo" pill next to their name everywhere and a banner on
 *     their profile;
 *   - they have no password and a reserved `.invalid` email (RFC 2606: it can never receive mail),
 *     and createSession() refuses them, so nobody can sign in as one;
 *   - they are walled off from announcement emails, reminders, the sitemap, crowd percentages
 *     and the main leaderboard (realUsersOnly / notDemo in lib/db.ts);
 *   - an admin can remove all of them, and everything they created, in one click.
 *
 * This file holds the personas and labels only; seeding, ticks and removal live in
 * lib/demoCrowdEngine.ts and the text in lib/demoCrowdText.ts.
 */

export { DEMO_LABEL, DEMO_PROFILE_BANNER } from './demoLabel';
/** Reserved, non-deliverable mail domain (".invalid" is reserved by RFC 2606 and never resolves). */
export const DEMO_EMAIL_DOMAIN = 'demo.cinepulse.invalid';
/** Stored instead of a password hash. It has no scrypt salt/key, so no password can ever match. */
export const DEMO_PASSWORD_HASH = 'demo:no-login';
export const DEMO_ID_PREFIX = 'demo_';

export type DemoVoice =
  | 'critic' | 'casual' | 'bollywood' | 'horror' | 'stats' | 'anime' | 'festival'
  | 'family' | 'action' | 'romance' | 'tv' | 'south' | 'docs' | 'scifi';

export interface DemoPersona {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  city: string;
  /** TMDB genre names this member gravitates to (movie and TV spellings both count). */
  genres: string[];
  /** Genres they usually skip or rate down. */
  dislikes: string[];
  voice: DemoVoice;
  /** How this member writes, used verbatim in the AI prompt. */
  style: string;
  /** Added to their expected star rating (-0.8 harsh … +0.6 generous). */
  ratingBias: number;
  /** 0..1: how often a watch turns into a written review. */
  chattiness: number;
  /** 0..1: leans "hit" on box-office calls. */
  optimism: number;
  length: 'short' | 'medium' | 'long';
  lowercase?: boolean;
  emoji?: boolean;
  /** Days before seeding that the profile "joined" (always shown with the Demo label). */
  joinedDaysAgo: number;
}

const p = (x: Omit<DemoPersona, 'id'>): DemoPersona => ({ ...x, id: `${DEMO_ID_PREFIX}${x.username}` });

export const DEMO_PERSONAS: DemoPersona[] = [
  p({ username: 'ananya_reels', displayName: 'Ananya Iyer', city: 'Chennai', voice: 'critic', length: 'long', ratingBias: -0.4, chattiness: 0.75, optimism: 0.45, joinedDaysAgo: 54,
    bio: 'Screenplays first, spectacle second. Will defend a slow second act if it earns it.',
    genres: ['Drama', 'Crime', 'Mystery', 'History'], dislikes: ['Family', 'Animation'],
    style: 'Measured, precise film-critic voice. Talks about screenplay, tone, performances and craft. Full sentences, no slang.' }),
  p({ username: 'rohan_watches', displayName: 'Rohan Mehta', city: 'Mumbai', voice: 'casual', length: 'short', ratingBias: 0.3, chattiness: 0.55, optimism: 0.7, joinedDaysAgo: 47, lowercase: true,
    bio: 'weekend movie guy. popcorn > plot. will watch anything with a good trailer',
    genres: ['Action', 'Comedy', 'Adventure', 'Action & Adventure'], dislikes: ['Documentary', 'History'],
    style: 'Casual fan typing fast on a phone, mostly lowercase, short sentences, words like "ngl", "lowkey", "solid". Enthusiastic, not analytical.' }),
  p({ username: 'kabir_firstday', displayName: 'Kabir Malhotra', city: 'Delhi', voice: 'bollywood', length: 'medium', ratingBias: 0.2, chattiness: 0.7, optimism: 0.65, joinedDaysAgo: 58,
    bio: 'First day first show since 2009. Hindi cinema loyalist, songs are not optional.',
    genres: ['Drama', 'Romance', 'Action', 'Comedy', 'Music'], dislikes: ['Horror'],
    style: 'Bollywood buff. Mentions the theatre experience, interval, music, mass moments, "paisa vasool". Mixes a little Hinglish naturally (yaar, ekdum).' }),
  p({ username: 'meera_after_dark', displayName: 'Meera Krishnan', city: 'Kochi', voice: 'horror', length: 'medium', ratingBias: -0.1, chattiness: 0.7, optimism: 0.5, joinedDaysAgo: 41,
    bio: 'Horror nerd. Practical effects, slow dread, and sound design that makes me check the hallway.',
    genres: ['Horror', 'Thriller', 'Mystery'], dislikes: ['Romance', 'Family'],
    style: 'Horror nerd. Talks about dread, atmosphere, sound design, jump scares (cheap vs earned), and compares to the genre at large. Wry humour.' }),
  p({ username: 'sid_crunches', displayName: 'Siddharth Bose', city: 'Kolkata', voice: 'stats', length: 'medium', ratingBias: -0.2, chattiness: 0.5, optimism: 0.5, joinedDaysAgo: 60,
    bio: 'Box office spreadsheets and Brier scores. I rate on rewatch value, not vibes.',
    genres: ['Science Fiction', 'Thriller', 'Action', 'Sci-Fi & Fantasy'], dislikes: ['Romance'],
    style: 'Stats-minded predictor. Mentions numbers, runtime, comparisons, rewatch value, how audiences will respond, calibrated hedges ("70/30").' }),
  p({ username: 'zoya_subs', displayName: 'Zoya Khan', city: 'Hyderabad', voice: 'anime', length: 'medium', ratingBias: 0.2, chattiness: 0.65, optimism: 0.6, joinedDaysAgo: 33, emoji: true,
    bio: 'Anime first, everything else when the season ends. Subs only, fight me (politely).',
    genres: ['Animation', 'Fantasy', 'Sci-Fi & Fantasy', 'Action & Adventure', 'Science Fiction'], dislikes: ['Documentary'],
    style: 'Anime fan. Excited, references animation, character arcs, "this has shonen energy" style comparisons. Occasionally one emoji.' }),
  p({ username: 'tanvi_frames', displayName: 'Tanvi Deshpande', city: 'Pune', voice: 'festival', length: 'long', ratingBias: -0.3, chattiness: 0.65, optimism: 0.35, joinedDaysAgo: 52,
    bio: 'Festival circuit regular (MAMI, IFFK). Long takes, quiet endings, subtitles welcome.',
    genres: ['Drama', 'Documentary', 'Romance', 'History'], dislikes: ['Action', 'Science Fiction'],
    style: 'Festival-film lover. Talks about framing, long takes, restraint, performances, the patience a film asks for. Thoughtful and a little poetic.' }),
  p({ username: 'vikram_massfan', displayName: 'Vikram Sandhu', city: 'Chandigarh', voice: 'action', length: 'short', ratingBias: 0.25, chattiness: 0.5, optimism: 0.75, joinedDaysAgo: 39,
    bio: 'Here for the set pieces. If the background score doesn\'t give me goosebumps, what are we doing.',
    genres: ['Action', 'Adventure', 'Thriller', 'War', 'Action & Adventure'], dislikes: ['Romance', 'Documentary'],
    style: 'Action junkie. Short and punchy. Talks about set pieces, stunts, background score, hero moments.' }),
  p({ username: 'ishita_reads_films', displayName: 'Ishita Banerjee', city: 'Kolkata', voice: 'critic', length: 'medium', ratingBias: -0.2, chattiness: 0.6, optimism: 0.45, joinedDaysAgo: 44,
    bio: 'Book-to-screen detective. Literature student, Satyajit Ray apologist.',
    genres: ['Drama', 'History', 'Mystery', 'Romance'], dislikes: ['Horror', 'Action'],
    style: 'Literary, articulate. Talks about adaptation, character interiority, dialogue, structure. Polite but firm opinions.' }),
  p({ username: 'aditya_couchcritic', displayName: 'Aditya Kulkarni', city: 'Bengaluru', voice: 'tv', length: 'medium', ratingBias: 0.0, chattiness: 0.55, optimism: 0.55, joinedDaysAgo: 49,
    bio: 'Binge-watcher, episode-ranker, finale-defender. Series over films most weeks.',
    genres: ['Drama', 'Crime', 'Comedy', 'Mystery', 'Sci-Fi & Fantasy'], dislikes: ['Horror'],
    style: 'TV binge-watcher. Talks about episodes, pacing across a season, cliffhangers (without spoiling), whether it is worth a weekend.' }),
  p({ username: 'neha_popcornmom', displayName: 'Neha Joshi', city: 'Ahmedabad', voice: 'family', length: 'short', ratingBias: 0.35, chattiness: 0.5, optimism: 0.6, joinedDaysAgo: 36, emoji: true,
    bio: 'Movie nights with two kids and a very opinionated husband. Animation and feel-good picks.',
    genres: ['Animation', 'Family', 'Comedy', 'Adventure', 'Kids'], dislikes: ['Horror', 'Crime'],
    style: 'Parent who watches with family. Mentions whether kids/parents enjoyed it, age suitability, runtime, warmth. Friendly, maybe one emoji.' }),
  p({ username: 'karthik_cuts', displayName: 'Karthik Subramaniam', city: 'Coimbatore', voice: 'south', length: 'medium', ratingBias: 0.15, chattiness: 0.65, optimism: 0.65, joinedDaysAgo: 57,
    bio: 'Tamil and Malayalam cinema evangelist. Will recommend you three films you have never heard of.',
    genres: ['Action', 'Drama', 'Thriller', 'Crime'], dislikes: ['Family'],
    style: 'South Indian cinema enthusiast. Mentions theatre atmosphere, interval blocks, music director, mass vs class, compares with regional cinema.' }),
  p({ username: 'riya_rewinds', displayName: 'Riya Kapoor', city: 'Jaipur', voice: 'romance', length: 'medium', ratingBias: 0.3, chattiness: 0.6, optimism: 0.55, joinedDaysAgo: 30, emoji: true,
    bio: 'Rom-coms, period dramas and anything with a good soundtrack. Professional crier.',
    genres: ['Romance', 'Comedy', 'Drama', 'Music'], dislikes: ['Horror', 'War'],
    style: 'Warm, expressive rom-com fan. Talks about chemistry, soundtrack, comfort-watch value, how it made her feel.' }),
  p({ username: 'imran_noir', displayName: 'Imran Shaikh', city: 'Lucknow', voice: 'critic', length: 'short', ratingBias: -0.5, chattiness: 0.55, optimism: 0.4, joinedDaysAgo: 45,
    bio: 'Crime, noir, and morally grey men in bad lighting. Harsh but fair.',
    genres: ['Crime', 'Thriller', 'Mystery', 'Drama'], dislikes: ['Comedy', 'Family', 'Animation'],
    style: 'Terse, dry, slightly cynical critic. Short verdicts with one sharp observation.' }),
  p({ username: 'priya_docs', displayName: 'Priyanka Nair', city: 'Thiruvananthapuram', voice: 'docs', length: 'medium', ratingBias: 0.0, chattiness: 0.5, optimism: 0.4, joinedDaysAgo: 50,
    bio: 'Documentaries, true stories and history done right. Fact-checks during the credits.',
    genres: ['Documentary', 'History', 'Drama', 'War'], dislikes: ['Fantasy'],
    style: 'Curious, grounded. Interested in real stories, research, how true events are handled, whether it respects its subject.' }),
  p({ username: 'arjun_scifi', displayName: 'Arjun Rao', city: 'Bengaluru', voice: 'scifi', length: 'medium', ratingBias: 0.05, chattiness: 0.6, optimism: 0.55, joinedDaysAgo: 42,
    bio: 'Software engineer by day, hard sci-fi by night. World-building is my love language.',
    genres: ['Science Fiction', 'Sci-Fi & Fantasy', 'Adventure', 'Fantasy', 'Mystery'], dislikes: ['Romance'],
    style: 'Sci-fi enthusiast. Talks about world-building, ideas, VFX, internal logic, compares to other sci-fi.' }),
  p({ username: 'lucia_cinefila', displayName: 'Lucía Fernández', city: 'Madrid', voice: 'festival', length: 'medium', ratingBias: -0.1, chattiness: 0.55, optimism: 0.45, joinedDaysAgo: 38,
    bio: 'Spanish cinephile living in Bengaluru. Almodóvar, Kore-eda and a lot of Indian indies lately.',
    genres: ['Drama', 'Romance', 'Comedy', 'Mystery'], dislikes: ['War'],
    style: 'Warm international cinephile, English as a second language (very fluent, occasional unusual phrasing). Talks about characters, colour, emotion.' }),
  p({ username: 'dan_okafor', displayName: 'Daniel Okafor', city: 'Lagos', voice: 'action', length: 'medium', ratingBias: 0.1, chattiness: 0.5, optimism: 0.6, joinedDaysAgo: 35,
    bio: 'Lagos to London to Bengaluru. Big-screen evangelist, IMAX whenever possible.',
    genres: ['Action', 'Science Fiction', 'Adventure', 'Thriller'], dislikes: ['Documentary'],
    style: 'Big-screen evangelist. Talks about scale, sound, IMAX, whether it is worth paying for the big screen.' }),
  p({ username: 'meilin_watchlist', displayName: 'Mei Lin Chen', city: 'Singapore', voice: 'casual', length: 'short', ratingBias: 0.1, chattiness: 0.45, optimism: 0.5, joinedDaysAgo: 31,
    bio: 'My watchlist is 400 titles long and I regret nothing. Mostly K-dramas and thrillers.',
    genres: ['Drama', 'Thriller', 'Romance', 'Mystery'], dislikes: ['Western'],
    style: 'Easygoing, honest, conversational. Short takes, the occasional "honestly" or "okay but". Normal capitalisation.' }),
  p({ username: 'sofia_frames24', displayName: 'Sofia Rossi', city: 'Milan', voice: 'critic', length: 'medium', ratingBias: -0.15, chattiness: 0.55, optimism: 0.45, joinedDaysAgo: 46,
    bio: 'Cinematography nerd. I notice lenses before I notice plot holes.',
    genres: ['Drama', 'Fantasy', 'Romance', 'History'], dislikes: ['Comedy'],
    style: 'Visual-minded critic. Talks about cinematography, colour, lighting, production design and how they serve the story.' }),
  p({ username: 'hana_ghibligirl', displayName: 'Hana Sato', city: 'Osaka', voice: 'anime', length: 'short', ratingBias: 0.25, chattiness: 0.5, optimism: 0.55, joinedDaysAgo: 29,
    bio: 'Animation of every kind. Studio Ghibli made me, slice-of-life keeps me.',
    genres: ['Animation', 'Fantasy', 'Family', 'Drama'], dislikes: ['Horror', 'War'],
    style: 'Gentle, appreciative animation fan. Notices small details, warmth, background art, music.' }),
  p({ username: 'jordan_reelz', displayName: 'Jordan Ellis', city: 'Austin', voice: 'horror', length: 'short', ratingBias: 0.0, chattiness: 0.55, optimism: 0.5, joinedDaysAgo: 37, lowercase: true,
    bio: 'midnight screenings, b-movies, and screaming at characters who split up',
    genres: ['Horror', 'Comedy', 'Thriller', 'Science Fiction'], dislikes: ['Romance', 'History'],
    style: 'Laid-back genre fan, lowercase, jokey, loves midnight-movie energy, calls out dumb character decisions.' }),
  p({ username: 'farhan_bo_tracker', displayName: 'Farhan Qureshi', city: 'Mumbai', voice: 'stats', length: 'short', ratingBias: 0.0, chattiness: 0.4, optimism: 0.6, joinedDaysAgo: 55,
    bio: 'Tracks opening weekends like cricket scores. Calls it early, owns it when wrong.',
    genres: ['Action', 'Drama', 'Comedy', 'Thriller'], dislikes: ['Documentary'],
    style: 'Box-office tracker. Talks about openings, word of mouth, audience reach, holiday windows, makes confident calls.' }),
  p({ username: 'amara_softspot', displayName: 'Amara Nwosu', city: 'Nairobi', voice: 'romance', length: 'medium', ratingBias: 0.2, chattiness: 0.5, optimism: 0.5, joinedDaysAgo: 33,
    bio: 'Soft spot for ensemble casts, found families, and endings that let you breathe.',
    genres: ['Drama', 'Comedy', 'Romance', 'Family'], dislikes: ['Horror'],
    style: 'Empathetic, warm viewer. Talks about characters, ensemble chemistry, emotional beats (without spoilers), comfort.' }),
];

export function isDemoPersonaId(id: string): boolean {
  return typeof id === 'string' && id.startsWith(DEMO_ID_PREFIX) && DEMO_PERSONAS.some((x) => x.id === id);
}

export function demoEmail(username: string): string {
  return `${username.toLowerCase()}@${DEMO_EMAIL_DOMAIN}`;
}

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Generated avatar: an initial on a two-tone gradient (an inline SVG data URI, no real photo). */
export function demoAvatar(displayName: string, username: string): string {
  const h1 = hashString(username) % 360;
  const h2 = (h1 + 40 + (hashString(displayName) % 80)) % 360;
  // One initial: two can spell confusing pairs (Ananya Iyer → "AI").
  const initials = (displayName.trim()[0] || '?').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1},62%,52%)"/><stop offset="1" stop-color="hsl(${h2},58%,32%)"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><text x="48" y="63" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="44" font-weight="700" fill="#fff" fill-opacity="0.92">${initials}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
