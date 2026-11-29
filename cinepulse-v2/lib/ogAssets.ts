/**
 * Shared assets for server-rendered share images (Wrapped, review, "watched" and profile cards):
 * TMDB posters embedded as data URLs, Manrope fonts for the image renderer, card colours from art and tinted photos.
 */

/** A TMDB poster as a data URL (bounded size and time), or null. Only image.tmdb.org is fetched. */
export async function posterData(url: string | null, size = 'w342'): Promise<string | null> {
  if (!url) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'image.tmdb.org') return null;
  const small = url.replace(/\/t\/p\/(w\d+|original)\//, `/t/p/${size}/`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(small, { signal: controller.signal });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || 'image/jpeg';
    if (!type.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 1_500_000) return null;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Hosts avatar images may be fetched from for share cards (Google sign-in profile pictures). */
export const AVATAR_HOSTS: ReadonlySet<string> = new Set([
  'lh3.googleusercontent.com', 'lh4.googleusercontent.com', 'lh5.googleusercontent.com', 'lh6.googleusercontent.com',
]);

/** True when `url` is an https avatar on a known host (anything else is drawn as an initial). */
export function isFetchableAvatar(url: string | null | undefined): url is string {
  if (!url || url.length > 600) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && AVATAR_HOSTS.has(u.hostname) && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

/** An avatar as a data URL (bounded size and time), or null. Only AVATAR_HOSTS are fetched. */
export async function avatarData(url: string | null | undefined): Promise<string | null> {
  if (!isFetchableAvatar(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'error' });
    if (!res.ok) return null;
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!/^image\/(png|jpeg|jpg|gif)$/.test(type)) return null; // formats the card renderer decodes
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 800_000) return null;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export type CardFont ={ name: string; data: ArrayBuffer; weight: 500 | 800; style: 'normal' };
let fontCache: Promise<CardFont[]> | null = null;

/** Manrope (the site's font) as TrueType from Google Fonts, cached per server instance; [] if unreachable. */
export function loadFonts(): Promise<CardFont[]> {
  if (!fontCache) {
    fontCache = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        // Without a modern browser user agent, Google Fonts serves TrueType, which the renderer needs.
        const css = await (await fetch('https://fonts.googleapis.com/css2?family=Manrope:wght@500;800&display=swap', { signal: controller.signal })).text();
        const faces = [...css.matchAll(/font-weight:\s*(\d+);[^}]*?src:\s*url\((https:[^)]+)\)/g)];
        const fonts = await Promise.all(faces.map(async ([, weight, url]) => ({
          name: 'Manrope',
          data: await (await fetch(url, { signal: controller.signal })).arrayBuffer(),
          weight: (Number(weight) >= 700 ? 800 : 500) as 500 | 800,
          style: 'normal' as const,
        })));
        return fonts.filter((f) => f.data.byteLength > 1000);
      } catch {
        fontCache = null; // try again next time
        return [];
      } finally {
        clearTimeout(timer);
      }
    })();
  }
  return fontCache;
}


// ─── Card palette: a colour pulled from the member's own art ───────────────────────

/** Colours for a share card, taken from its art (or the fallback colour when the art gives none). */
export interface CardPalette {
  /** Vibrant and readable on near-black (contrast ≥ 5.5 against #0b0b0f). */
  accent: string;
  /** A lighter, softer tint of the accent, for gradients and glows. */
  accentSoft: string;
  /** A mid-dark tone, for colour fields behind white type. */
  mid: string;
  /** A very dark tone, for backgrounds. */
  deep: string;
  /** A second hue (from the art when it has one), mid-dark. */
  secondaryMid: string;
  /** '#0b0b0f' or '#ffffff', whichever reads better on the accent. */
  onAccent: string;
  /** "r,g,b" of the accent, for rgba(). */
  rgb: string;
  source: 'art' | 'fallback';
}

type RGB = [number, number, number];
const NEAR_BLACK: RGB = [11, 11, 15];

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}
function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((h % 360) + 360) % 360;
  const S = Math.max(0, Math.min(1, s)), L = Math.max(0, Math.min(1, l));
  const k = (n: number) => (n + hue / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}
const toHex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const fromHex = (h: string): RGB => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  const v = m ? m[1] : 'f4b233';
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
};
function luminance([r, g, b]: RGB): number {
  const c = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
/** WCAG contrast ratio between two colours (hex strings or RGB triples). */
export function contrastRatio(a: string | RGB, b: string | RGB): number {
  const la = luminance(typeof a === 'string' ? fromHex(a) : a), lb = luminance(typeof b === 'string' ? fromHex(b) : b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The vivid dominant hue of raw RGB pixels, or null when the art is essentially grey. Near-black,
 * near-white and grey pixels are skipped; the rest vote for a hue bucket, weighted towards vivid mid-tones.
 */
export function dominantHue(px: Uint8Array): { hue: number; s: number; l: number; secondHue: number | null } | null {
  const BINS = 36;
  const weight = new Float64Array(BINS);
  const pixels: Array<{ bin: number; h: number; s: number; l: number; w: number }> = [];
  for (let i = 0; i + 2 < px.length; i += 3) {
    const rgb: RGB = [px[i], px[i + 1], px[i + 2]];
    const chroma = (Math.max(...rgb) - Math.min(...rgb)) / 255;
    const [h, s, l] = rgbToHsl(rgb);
    if (l < 0.1 || l > 0.92 || s < 0.2 || chroma < 0.1) continue;
    const w = s * chroma * Math.max(0.15, 1 - Math.abs(l - 0.5) * 1.5);
    const bin = Math.floor(h / (360 / BINS)) % BINS;
    weight[bin] += w;
    pixels.push({ bin, h, s, l, w });
  }
  if (weight.reduce((a, b) => a + b, 0) < 6) return null; // too few coloured pixels: grey art
  const score = Array.from(weight, (w, i) => w + 0.5 * (weight[(i + BINS - 1) % BINS] + weight[(i + 1) % BINS]));
  const best = score.indexOf(Math.max(...score));
  const near = (bin: number, c: number, span: number) => Math.min(Math.abs(bin - c), BINS - Math.abs(bin - c)) <= span;
  let x = 0, y = 0, sw = 0, ss = 0, sl = 0;
  for (const p of pixels) {
    if (!near(p.bin, best, 1)) continue;
    x += Math.cos((p.h * Math.PI) / 180) * p.w;
    y += Math.sin((p.h * Math.PI) / 180) * p.w;
    ss += p.s * p.w; sl += p.l * p.w; sw += p.w;
  }
  let second: number | null = null;
  let secondScore = 0;
  score.forEach((v, i) => { if (!near(i, best, 4) && v > secondScore && v >= score[best] * 0.22) { second = i; secondScore = v; } });
  return {
    hue: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360,
    s: ss / sw, l: sl / sw,
    secondHue: second === null ? null : (second + 0.5) * (360 / BINS),
  };
}

/** A palette around a hue, clamped so the accent holds contrast on near-black. */
export function buildCardPalette(hue: number, sat: number, light: number, secondHue: number | null, source: CardPalette['source']): CardPalette {
  const s = Math.max(0.62, Math.min(0.92, sat));
  let L = Math.max(0.52, Math.min(0.7, light));
  let accent = hslToRgb(hue, s, L);
  while (contrastRatio(accent, NEAR_BLACK) < 5.5 && L < 0.86) { L += 0.02; accent = hslToRgb(hue, s, L); }
  // A second hue for two-colour fields; dark yellows turn olive, so swing the other way instead.
  let h2 = secondHue ?? hue + 38;
  const olive = (h: number) => { const v = ((h % 360) + 360) % 360; return v >= 45 && v <= 85; };
  if (olive(h2) && !olive(hue)) h2 = hue - 40;
  return {
    accent: toHex(accent),
    accentSoft: toHex(hslToRgb(hue, s * 0.9, Math.min(0.86, L + 0.16))),
    mid: toHex(hslToRgb(hue, Math.min(s, 0.8), 0.36)),
    deep: toHex(hslToRgb(hue, Math.min(s, 0.55), 0.09)),
    secondaryMid: toHex(hslToRgb(h2, Math.min(s, 0.8), 0.34)),
    onAccent: contrastRatio(accent, NEAR_BLACK) >= contrastRatio(accent, [255, 255, 255]) ? '#0b0b0f' : '#ffffff',
    rgb: accent.join(','),
    source,
  };
}

function fallbackPalette(hex: string): CardPalette {
  const [h, s, l] = rgbToHsl(fromHex(hex));
  return buildCardPalette(h, s, l, null, 'fallback');
}

const PALETTE_CACHE_MAX = 200;
/** Palettes by image URL, least recently used first; null means "no colour in that art". */
const paletteCache = new Map<string, CardPalette | null>();
function rememberPalette(key: string, value: CardPalette | null) {
  paletteCache.delete(key);
  paletteCache.set(key, value);
  if (paletteCache.size > PALETTE_CACHE_MAX) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
}

async function decodePalette(bytes: Uint8Array): Promise<CardPalette | null> {
  const sharp = (await import('sharp')).default;
  const px = await sharp(bytes).resize(32, 32, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  const pick = dominantHue(px);
  return pick ? buildCardPalette(pick.hue, pick.s, pick.l, pick.secondHue, 'art') : null;
}

/**
 * The card palette from image bytes the card already has (no second download). Decoding uses sharp
 * (loaded lazily) and is time-boxed; grey art, a missing sharp, a broken image or a slow decode all
 * give the fallback colour (the rarity colour). Results are remembered per image URL (`cacheKey`).
 * Never throws.
 */
export async function cardPalette(bytes: Uint8Array | null, fallbackHex: string, cacheKey?: string | null, timeoutMs = 1500): Promise<CardPalette> {
  const fallback = fallbackPalette(fallbackHex);
  if (!bytes || bytes.length === 0 || timeoutMs <= 0) return fallback; // nothing to read, or no time to read it
  if (cacheKey && paletteCache.has(cacheKey)) {
    const hit = paletteCache.get(cacheKey) ?? null;
    rememberPalette(cacheKey, hit); // refresh its place in the LRU
    return hit ?? fallback;
  }
  const work = decodePalette(bytes).then(
    (p) => { if (cacheKey) rememberPalette(cacheKey, p); return p; },
    () => { if (cacheKey) rememberPalette(cacheKey, null); return null; },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    return (await Promise.race([work, timeout])) ?? fallback;
  } finally {
    clearTimeout(timer);
  }
}

/** The bytes of a data: URL (as returned by posterData / avatarData), or null. */
export function dataUrlBytes(url: string | null | undefined): Uint8Array | null {
  if (!url || !url.startsWith('data:')) return null;
  const comma = url.indexOf(',');
  return comma < 0 ? null : new Uint8Array(Buffer.from(url.slice(comma + 1), 'base64'));
}

// ─── Tinted photos: greyscale art mapped onto two colours (for the newsprint "daily" card) ───

const PHOTO_CACHE_MAX = 48; // rendered JPEGs are ~100 KB each, so keep fewer than palettes
/** Tinted photos by image URL + size + colours, least recently used first; null means "could not be made". */
const photoCache = new Map<string, string | null>();
function rememberPhoto(key: string, value: string | null) {
  photoCache.delete(key);
  photoCache.set(key, value);
  if (photoCache.size > PHOTO_CACHE_MAX) {
    const oldest = photoCache.keys().next().value;
    if (oldest !== undefined) photoCache.delete(oldest);
  }
}

async function renderTint(bytes: Uint8Array, width: number, height: number, dark: string, light: string): Promise<string | null> {
  const sharp = (await import('sharp')).default;
  const { data, info } = await sharp(bytes).resize(width, height, { fit: 'cover' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  // Stretch the tones (2nd to 98th percentile) so flat images still print with contrast.
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += ch) hist[data[i]]++;
  const total = data.length / ch;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
  const [dr, dg, db] = fromHex(dark), [lr, lg, lb] = fromHex(light);
  const out = Buffer.alloc(info.width * info.height * 3);
  for (let i = 0, o = 0; i < data.length; i += ch, o += 3) {
    let t = Math.max(0, Math.min(1, (data[i] - lo) / Math.max(1, hi - lo)));
    t = t * t * (3 - 2 * t);
    out[o] = dr + (lr - dr) * t; out[o + 1] = dg + (lg - dg) * t; out[o + 2] = db + (lb - db) * t;
  }
  const jpg = await sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 82 }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

/**
 * A greyscale version of image bytes the card already has, with shadows mapped to `dark` and
 * highlights to `light`, cropped to `width`×`height`, as a JPEG data URL. Uses sharp (loaded lazily),
 * is time-boxed and remembered per image URL. Null when it cannot be made in time (the caller then
 * shows the plain image under an overlay). Never throws.
 */
export async function tintedPhoto(bytes: Uint8Array | null, width: number, height: number, dark: string, light: string, cacheKey?: string | null, timeoutMs = 1500): Promise<string | null> {
  if (!bytes || bytes.length === 0 || timeoutMs <= 0) return null;
  const key = cacheKey ? `${cacheKey}|${width}x${height}|${dark}|${light}` : null;
  if (key && photoCache.has(key)) {
    const hit = photoCache.get(key) ?? null;
    rememberPhoto(key, hit);
    return hit;
  }
  const work = renderTint(bytes, width, height, dark, light).then(
    (p) => { if (key) rememberPhoto(key, p); return p; },
    () => { if (key) rememberPhoto(key, null); return null; },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
