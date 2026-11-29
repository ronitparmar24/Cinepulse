/**
 * Profile share card styles: the magazine cover (default) and the member pass. Covers the colour
 * pulled from the member's art, rarity, personality titles and taglines, what the cover prints,
 * the ?style= parameter and the rendered sizes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { register } from '../lib/auth';
import { db } from '../lib/db';
import { cardPalette, contrastRatio, dataUrlBytes } from '../lib/ogAssets';
import {
  cardSerial, coverFirstName, dailyCopy, dailyHeadline, parseProfileStyle, personalityTagline, personalityTitle, profileCoverText,
  profileSubject, rarityFor, RARITY_COLOURS, renderProfileCard, type ProfileShareSubject,
} from '../lib/shareCards';

// Offline: no fonts (the renderer's own), a small PNG for every artwork and avatar request.
const PNG = readFileSync(join(process.cwd(), 'public/icons/icon-192.png'));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  const host = new URL(url).hostname;
  if (host === 'image.tmdb.org' || host === 'lh3.googleusercontent.com') return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  throw new Error(`offline: ${url}`);
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const pngSize = (buf: Buffer) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
const hueOf = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h * 60;
};

/** A 64×64 image of one colour with a dark band and a white patch, like real art. */
async function art(r: number, g: number, b: number): Promise<Uint8Array> {
  const sharp = (await import('sharp')).default;
  const dark = await sharp({ create: { width: 64, height: 22, channels: 3, background: { r: 8, g: 8, b: 10 } } }).png().toBuffer();
  const light = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 250, g: 250, b: 250 } } }).png().toBuffer();
  return sharp({ create: { width: 64, height: 64, channels: 3, background: { r, g, b } } })
    .composite([{ input: dark, top: 42, left: 0 }, { input: light, top: 4, left: 44 }]).png().toBuffer();
}

test('the cover colour comes from the art; grey, broken, missing or slow art falls back to the rarity colour', async () => {
  const gold = RARITY_COLOURS.legendary;
  const teal = await cardPalette(await art(31, 143, 140), gold);
  const orange = await cardPalette(await art(224, 118, 28), gold);
  const grey = await cardPalette(await art(128, 128, 128), gold);
  assert.equal(teal.source, 'art');
  assert.ok(hueOf(teal.accent) >= 165 && hueOf(teal.accent) <= 195, `teal art → teal accent (${teal.accent})`);
  assert.equal(orange.source, 'art');
  assert.ok(hueOf(orange.accent) >= 18 && hueOf(orange.accent) <= 40, `orange art → orange accent (${orange.accent})`);
  assert.equal(grey.source, 'fallback', 'grey art has no colour of its own');
  assert.ok(Math.abs(hueOf(grey.accent) - hueOf(gold)) < 6, 'and uses the rarity colour');
  assert.equal((await cardPalette(new TextEncoder().encode('not an image'), gold)).source, 'fallback', 'a broken image');
  assert.equal((await cardPalette(null, gold)).source, 'fallback', 'no image');
  assert.equal((await cardPalette(await art(31, 143, 140), gold, null, 0)).source, 'fallback', 'a decode that runs out of time');
  for (const p of [teal, orange, grey]) {
    assert.ok(contrastRatio(p.accent, '#0b0b0f') >= 5.5, `${p.accent} reads on near-black`);
    assert.ok(contrastRatio(p.accent, p.onAccent) >= 4.5, `${p.onAccent} reads on ${p.accent}`);
  }
  // Remembered per image URL: the second call is served from the cache, even with no bytes to decode.
  const key = `https://image.tmdb.org/t/p/w1280/${randomUUID()}.jpg`;
  const first = await cardPalette(await art(224, 118, 28), gold, key);
  assert.deepEqual(await cardPalette(new Uint8Array([1]), gold, key), first);
  // data: URLs (what posterData returns) decode back to their bytes.
  assert.deepEqual(Array.from(dataUrlBytes(`data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`)!), [1, 2, 3]);
  assert.equal(dataUrlBytes(null), null);
  assert.equal(dataUrlBytes('https://example.com/a.png'), null);
});

test('rarity tiers follow films logged', () => {
  for (const [films, tier] of [[0, 'common'], [9, 'common'], [10, 'rare'], [49, 'rare'], [50, 'epic'], [149, 'epic'], [150, 'legendary'], [5000, 'legendary'], [Number.NaN, 'common']] as const) {
    assert.equal(rarityFor(films), tier, `${films} films`);
  }
});

test('every top genre has its personality title and its own tagline; anything else is The Cinephile', () => {
  const expected: Record<string, string> = {
    Drama: 'The Heart Collector', Thriller: 'The Edge-Sitter', Horror: 'The Night Owl', 'Science Fiction': 'The Future Seeker',
    'Sci-Fi & Fantasy': 'The Future Seeker', Action: 'The Adrenaline Chaser', 'Action & Adventure': 'The Adrenaline Chaser',
    Comedy: 'The Laugh Track', Romance: 'The Hopeless Romantic', Crime: 'The Case Cracker', Animation: 'The Daydreamer',
    Fantasy: 'The World Walker', Documentary: 'The Truth Seeker', Mystery: 'The Plot Detective', Adventure: 'The Wanderer',
  };
  for (const [genre, title] of Object.entries(expected)) assert.equal(personalityTitle(genre), title, genre);
  assert.equal(personalityTitle('  drama '), 'The Heart Collector', 'case and spaces do not matter');
  for (const other of [null, undefined, '', 'Western', 'TV Movie']) assert.equal(personalityTitle(other), 'The Cinephile');

  const titles = [...new Set([...Object.values(expected), 'The Cinephile'])];
  const lines = titles.map((t) => personalityTagline(t, 'Rey'));
  assert.equal(new Set(lines).size, titles.length, 'each type has its own line');
  for (const l of lines) { assert.ok(l.startsWith('Rey on '), l); assert.ok(l.length <= 60, l); }
  assert.equal(personalityTagline('The Heart Collector', 'Rey'), 'Rey on the films that stay with you');
  assert.equal(personalityTagline('Something New', 'Rey'), 'Rey on a life lived at the movies');
});

test('?style=: cover by default, card as an alias of cover, daily, pass, anything else rejected', () => {
  for (const v of [null, undefined, '', 'cover', 'card']) assert.equal(parseProfileStyle(v), 'cover', String(v));
  assert.equal(parseProfileStyle('daily'), 'daily');
  assert.equal(parseProfileStyle('pass'), 'pass');
  for (const v of ['PASS', 'Daily', 'holo', 'cover ', '<script>']) assert.equal(parseProfileStyle(v), null, v);
});

const base: ProfileShareSubject = {
  id: 'user-1', username: 'reel.rey', name: 'Rey Cinephile', avatarUrl: null, bannerUrl: null, favourites: [],
  films: 1284, reviews: 96, followers: 12500, topGenres: ['Drama'], hitRate: 81, joined: '2024-03-02T10:00:00Z', isPublic: true,
};
const favs = [
  { title: 'Beyond the Dunes', poster: 'https://image.tmdb.org/t/p/w500/a.jpg', backdrop: 'https://image.tmdb.org/t/p/w1280/a.jpg' },
  { title: 'Night Harbour', poster: null },
  { title: 'Paper Moons', poster: 'https://image.tmdb.org/t/p/w500/c.jpg' },
  { title: 'Glass Rivers', poster: 'https://image.tmdb.org/t/p/w500/d.jpg' },
];

test('what the cover prints: hit rate only when allowed, no empty numbers, names that fit', () => {
  const full = profileCoverText({ ...base, favourites: favs }, 'https://cinepulse.app');
  assert.equal(full.filmsNumber, '1,284');
  assert.equal(full.filmsLabel, 'FILMS LOGGED');
  assert.equal(full.statsLine, '96 reviews · 81% hit rate');
  assert.equal(full.issueLine, `LEGENDARY ISSUE · No. ${cardSerial('user-1')}`);
  assert.deepEqual(full.titleLines, ['THE HEART', 'COLLECTOR']);
  assert.equal(full.tagline, 'Rey Cinephile on the films that stay with you');
  assert.equal(full.plusLine, "PLUS: REY'S FAVOURITE FOUR");
  assert.equal(full.handle, 'u/reel.rey');
  assert.equal(full.host, 'cinepulse.app', 'the request host, not a hard-coded one');

  const hidden = profileCoverText({ ...base, hitRate: null }, 'https://cinepulse.app');
  assert.equal(hidden.statsLine, '96 reviews', 'no hit rate when the owner hides it');
  assert.equal(profileCoverText({ ...base, reviews: 0, hitRate: null }, 'https://x.test').statsLine, null);
  assert.equal(profileCoverText({ ...base, reviews: 1, hitRate: null }, 'https://x.test').statsLine, '1 review');

  const fresh = profileCoverText({ ...base, films: 0, reviews: 0, hitRate: null }, 'https://x.test');
  assert.equal(fresh.filmsNumber, null, 'never a big 0');
  assert.equal(fresh.filmsLabel, 'Just getting started');
  assert.equal(fresh.issueLine.startsWith('COMMON ISSUE'), true);
  assert.equal(profileCoverText({ ...base, films: 1 }, 'https://x.test').filmsLabel, 'FILM LOGGED');

  assert.equal(profileCoverText(base, 'https://x.test').plusLine, null, 'no favourites, no PLUS line');
  assert.equal(profileCoverText({ ...base, favourites: favs.slice(0, 2) }, 'https://x.test').plusLine, "PLUS: REY'S FAVOURITE FILMS");

  const long = profileCoverText({ ...base, name: 'Alexandria Montgomery-Smith', username: 'alexandria.montgomery-smith_the.second', topGenres: ['Thriller'], favourites: favs }, 'https://x.test');
  assert.equal(long.tagline, 'Alexandria on why nobody breathes in the third act', 'a long name gives way to the first name');
  assert.equal(long.plusLine, "PLUS: ALEXANDRIA'S FAVOURITE FOUR");
  assert.equal(coverFirstName('Prince', 'prince'), 'Prince', 'one-word names are used whole');
  assert.equal(coverFirstName('  ', 'fallback.user'), 'fallback.user', 'no name: the username');
  assert.equal(profileCoverText({ ...base, name: '', favourites: favs }, 'https://x.test').plusLine, "PLUS: REEL.REY'S FAVOURITE FOUR");
});

test('the cover leaves the hit rate off when the owner turns the prediction summary off', async () => {
  const { user } = await register({ name: `Cover Owner ${Date.now()}`, email: `cover.${Date.now()}@example.com`, password: 'cover-password-1' });
  await db().run(
    `INSERT INTO forecast_events (id, user_id, title_id, choice, confidence, reason, created_at, first_submission, release_date)
     VALUES (?, ?, 'demo-dunes', 'flop', 70, 'Too slow for crowds', ?, 1, '2020-01-10')`,
    randomUUID(), user.id, new Date('2020-01-01').toISOString(),
  );
  const handle = String((await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', user.id))!.username);
  assert.match(profileCoverText(await profileSubject(handle, null), 'https://x.test').statsLine ?? '', /hit rate/);
  await db().run('UPDATE users SET show_prediction_summary = 0 WHERE id = ?', user.id);
  const subject = await profileSubject(handle, null);
  assert.equal(subject.hitRate, null);
  assert.doesNotMatch(profileCoverText(subject, 'https://x.test').statsLine ?? '', /hit rate/);
});

test('cover and pass render PNGs of the right size in every format, with and without art and favourites', async () => {
  const subjects: ProfileShareSubject[] = [
    base,
    { ...base, bannerUrl: 'https://image.tmdb.org/t/p/w1280/banner.jpg', favourites: favs },
    { ...base, name: 'Alexandria Montgomery-Smith', username: 'alexandria.montgomery-smith_the.second', favourites: favs.slice(0, 2), films: 0, reviews: 0, hitRate: null, topGenres: [] },
  ];
  for (const style of ['cover', 'daily', 'pass'] as const) {
    for (const subject of subjects) {
      for (const [format, w, h] of [['story', 1080, 1920], ['square', 1080, 1350], ['og', 1200, 630]] as const) {
        const res = await renderProfileCard(subject, format, 'https://cinepulse.app', style);
        assert.equal(res.headers.get('content-type'), 'image/png');
        assert.deepEqual(pngSize(Buffer.from(await res.arrayBuffer())), [w, h], `${style} ${format}`);
      }
    }
  }
  const pub = await renderProfileCard(base, 'og', 'https://cinepulse.app');
  assert.match(pub.headers.get('cache-control') ?? '', /public, max-age=3600, s-maxage=86400/);
  const priv = await renderProfileCard({ ...base, isPublic: false }, 'story', 'https://cinepulse.app', 'cover');
  assert.equal(priv.headers.get('cache-control'), 'private, max-age=300');
});

test('share API: ?style=cover|card|daily|pass render, anything else is a 400', async () => {
  const route = await import('../app/api/[...path]/route');
  const { NextRequest } = await import('next/server');
  const call = (path: string) => {
    const [p, q] = path.split('?');
    return route.GET(new NextRequest(`http://127.0.0.1:3000/api/${p}${q ? `?${q}` : ''}`, { headers: { host: '127.0.0.1:3000' } }), { params: Promise.resolve({ path: p.split('/') }) });
  };
  const { user } = await register({ name: `Style Tester ${Date.now()}`, email: `style.${Date.now()}@example.com`, password: 'style-password-1' });
  const handle = String((await db().get<{ username: string }>('SELECT username FROM users WHERE id = ?', user.id))!.username);
  for (const q of ['format=og', 'format=og&style=cover', 'format=og&style=card', 'format=og&style=daily', 'format=og&style=pass']) {
    const res = await call(`share/profile/${handle}?${q}`);
    assert.equal(res.status, 200, q);
    assert.equal(res.headers.get('content-type'), 'image/png', q);
  }
  const bad = await call(`share/profile/${handle}?format=og&style=holo`);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /cover, daily or pass/);
});

// ── The daily front page ──
test('daily headlines: joining, a first film, first films, and a big number', () => {
  assert.equal(dailyHeadline(0), 'LOCAL CINEPHILE JOINS CINEPULSE');
  assert.equal(dailyHeadline(1), 'LOCAL CINEPHILE LOGS FIRST FILM');
  assert.equal(dailyHeadline(5), 'LOCAL CINEPHILE LOGS FIRST 5 FILMS');
  assert.equal(dailyHeadline(20), 'LOCAL CINEPHILE LOGS FIRST 20 FILMS');
  assert.equal(dailyHeadline(21), 'LOCAL CINEPHILE LOGS 21 FILMS');
  assert.equal(dailyHeadline(1284), 'LOCAL CINEPHILE LOGS 1,284 FILMS');
  assert.equal(dailyCopy({ ...base, films: 5 }, 'https://x.test').headline, 'LOCAL CINEPHILE LOGS FIRST 5 FILMS');
});

test('daily copy: numbers agree, hidden numbers stay hidden, missing things are left out', () => {
  const full = dailyCopy({ ...base, favourites: favs, bannerUrl: 'https://image.tmdb.org/t/p/w1280/b.jpg' }, 'https://cinepulse.app');
  assert.equal(full.issueRight, 'LEGENDARY EDITION');
  assert.equal(full.subheadLead, 'Neighbours have a name for Rey Cinephile:');
  assert.equal(full.subheadTitle, '“The Heart Collector”');
  assert.match(full.columns[0], /Sources confirm 96 reviews and counting\. The 1,284 films logged so far lean towards Drama, according to/);
  assert.match(full.columns[1], /Asked for a favourite, Rey reportedly said “Beyond the Dunes”/);
  assert.match(full.columns[1], /Box-office calls land 81% of the time\./);
  assert.match(full.columns[1], /Full story at cinepulse\.app\/u\/reel\.rey\.$/);
  assert.equal(full.caption, 'ABOVE: The banner on Rey Cinephile’s profile, as seen on CinePulse.');
  assert.deepEqual(full.sidebar, { kind: 'favourites', items: favs.map((f) => ({ title: f.title, year: null })) });
  assert.equal(full.folio, 'CONTINUED AT CINEPULSE.APP/U/REEL.REY');

  const one = dailyCopy({ ...base, films: 1, reviews: 1, topGenres: ['Comedy'], hitRate: null }, 'https://x.test');
  assert.match(one.columns[0], /Sources confirm 1 review and counting\. The one film logged so far leans towards Comedy/);
  assert.doesNotMatch(one.columns[1], /hit rate|Box-office/i, 'no hit rate unless the owner shows it');
  assert.equal(dailyCopy({ ...base, reviews: 0 }, 'https://x.test').columns[0].startsWith('CINEPULSE — Sources confirm no reviews yet.'), true);
  assert.doesNotMatch(dailyCopy({ ...base, topGenres: [] }, 'https://x.test').columns[0], /lean/, 'no genres, no "lean towards"');
  assert.match(dailyCopy({ ...base, films: 0, topGenres: [] }, 'https://x.test').columns[0], /The watchlist, by all accounts, is long\./);

  const fresh = dailyCopy({ ...base, films: 0, reviews: 0, hitRate: null, topGenres: [], favourites: [], bannerUrl: null }, 'https://x.test');
  assert.deepEqual(fresh.columns, [
    'CINEPULSE — Sources confirm no reviews yet. The watchlist, by all accounts, is long.',
    'Early reports suggest the first review is imminent. Readers can follow along at x.test/u/reel.rey.',
  ], 'a brand-new member gets the early-reports column, and the address appears once');
  assert.equal(dailyCopy({ ...base, reviews: 0, favourites: favs }, 'https://x.test').columns.length, 3);

  const bare = dailyCopy({ ...base, favourites: [], bannerUrl: null, followers: 12500 }, 'https://x.test');
  assert.doesNotMatch(bare.columns[1], /favourite/i, 'no favourites, no favourite paragraph');
  assert.deepEqual(bare.sidebar, { kind: 'numbers', items: [['FILMS', '1,284'], ['REVIEWS', '96'], ['FOLLOWERS', '13K']] });
  assert.equal(bare.caption, null, 'no art: a pull-quote instead of a captioned photo');
  const fromFavourite = dailyCopy({ ...base, favourites: favs, bannerUrl: null }, 'https://x.test');
  assert.equal(fromFavourite.caption, 'ABOVE: A still from Beyond the Dunes, one of Rey’s favourites.');

  const long = dailyCopy({ ...base, name: 'Alexandria Montgomery-Smith', username: 'alexandria.montgomery-smith_the.second', favourites: favs }, 'https://x.test');
  assert.ok(long.subheadLead.length <= 60, long.subheadLead);
  assert.match(long.columns[1], /Full story at x\.test\/u\/alexandria\.montgomery-smith_the\.second\.$/);
  assert.doesNotMatch(long.columns.join(' '), /[\u200B-\u200D]/, 'no invisible characters (the renderer would fetch a font for them)');
});

test('daily copy never uses gendered pronouns', () => {
  const subjects: ProfileShareSubject[] = [
    base, { ...base, favourites: favs, hitRate: null }, { ...base, films: 0, reviews: 0, topGenres: [], favourites: [] },
    { ...base, films: 1, reviews: 1, name: 'Prince', topGenres: ['Romance'] }, { ...base, name: '', favourites: favs.slice(0, 1) },
  ];
  for (const s of subjects) {
    const c = dailyCopy(s, 'https://cinepulse.app');
    const text = [c.issueLeft, c.issueRight, c.headline, c.subheadLead, c.subheadTitle, ...c.columns, c.caption ?? '', c.folio].join(' ');
    assert.doesNotMatch(text, /\b(he|she|his|her|hers|him|himself|herself)\b/i, text);
  }
});
