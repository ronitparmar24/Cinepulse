/**
 * The Wrapped share card, rendered on the server in one design adapted to each platform's shape
 * (the way template sets ship one look in several sizes):
 *   story  1080×1920  9:16  Instagram / WhatsApp Status / Snapchat / TikTok
 *   post   1080×1350  4:5   Instagram feed
 *   square 1080×1080  1:1   Facebook, WhatsApp chats
 *   wide   1200×675   16:9  X, LinkedIn, Discord, link previews
 * Dark aurora background, "Cinema Status" label, the status in big type, an iridescent reel, the
 * status line with its bold number, then posters and headline numbers where the shape has room.
 * Posters are fetched only from TMDB's image host, with a short timeout, and embedded as data
 * URLs so one slow or missing image can never break the card.
 */
import { ImageResponse } from 'next/og';
import type { WrappedSummary } from './wrapped';
import { cinemaStatus } from './wrappedStatus';
import { loadFonts, posterData } from './ogAssets';

export type CardFormat = 'story' | 'post' | 'square' | 'wide';
export const CARD_SIZES: Record<CardFormat, { width: number; height: number }> = {
  story: { width: 1080, height: 1920 },
  post: { width: 1080, height: 1350 },
  square: { width: 1080, height: 1080 },
  wide: { width: 1200, height: 675 },
};
export function parseCardFormat(v: unknown): CardFormat {
  return v === 'post' || v === 'square' || v === 'wide' ? v : 'story';
}

const IRI = 'linear-gradient(135deg, #ff5fc8 0%, #ffb36b 28%, #d9ff7a 50%, #5fe3ff 72%, #9b7bff 100%)';
const BG = 'radial-gradient(120% 60% at 50% 108%, rgba(192,38,211,0.75), rgba(0,0,0,0) 62%), radial-gradient(90% 50% at 0% -5%, rgba(109,40,217,0.6), rgba(0,0,0,0) 60%), linear-gradient(180deg, #0b0a1a 0%, #07060f 100%)';

function Reel({ size }: { size: number }) {
  const k = size / 360;
  const holes = [0, 72, 144, 216, 288].map((a) => {
    const r = (a * Math.PI) / 180;
    return { left: (180 + Math.cos(r) * 88 - 38) * k, top: (180 + Math.sin(r) * 88 - 38) * k };
  });
  return (
    <div style={{ display: 'flex', position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: size, height: size, borderRadius: size / 2, background: IRI, border: `${Math.max(4, 10 * k)}px solid rgba(255,220,250,0.6)`, boxShadow: '0 30px 80px rgba(80,20,160,0.6)' }} />
      {holes.map((h, i) => (
        <div key={i} style={{ position: 'absolute', left: h.left, top: h.top, width: 76 * k, height: 76 * k, borderRadius: 38 * k, background: 'radial-gradient(circle at 35% 30%, #3b1f7a, #0d0620)', border: `${Math.max(2, 4 * k)}px solid rgba(255,255,255,0.55)` }} />
      ))}
      <div style={{ position: 'absolute', left: 160 * k, top: 160 * k, width: 40 * k, height: 40 * k, borderRadius: 20 * k, background: '#0d0620', border: `${Math.max(2, 4 * k)}px solid rgba(255,255,255,0.7)` }} />
      <div style={{ position: 'absolute', left: 70 * k, top: 62 * k, width: 120 * k, height: 44 * k, borderRadius: 60 * k, background: 'rgba(255,255,255,0.5)', transform: 'rotate(-24deg)' }} />
    </div>
  );
}

function Brand({ scale }: { scale: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 * scale }}>
      <div style={{ width: 10 * scale, height: 26 * scale, borderRadius: 5 * scale, background: '#b3f3d5' }} />
      <div style={{ width: 10 * scale, height: 38 * scale, borderRadius: 5 * scale, background: '#b3f3d5' }} />
      <div style={{ width: 10 * scale, height: 31 * scale, borderRadius: 5 * scale, background: '#b3f3d5' }} />
      <span style={{ fontSize: 42 * scale, fontWeight: 800, marginLeft: 10 * scale, letterSpacing: -1 }}>cinepulse</span>
    </div>
  );
}

export async function renderWrappedCard(w: WrappedSummary, name: string, format: CardFormat = 'story'): Promise<Response> {
  const fonts = await loadFonts();
  const size = CARD_SIZES[format];
  const posterCount = format === 'story' ? 3 : format === 'post' ? 3 : 0;
  const posters = posterCount ? (await Promise.all(w.topFilms.slice(0, posterCount).map((f) => posterData(f.poster)))).map((src, i) => ({ src, title: w.topFilms[i]?.title || '' })) : [];
  const status = w.hasData ? cinemaStatus(w) : null;
  const title = status?.title ?? 'Wrapped';
  const label = `${name ? `${name}'s` : 'My'} Cinema Status · ${w.year}`;
  const stats: Array<[string, string]> = [
    ['titles', String(w.filmsWatched)],
    w.hoursWatched > 0 ? ['hours', String(w.hoursWatched)] : ['rated', String(w.ratings.count)],
    ['top genre', w.topGenres[0]?.name || '—'],
    w.predictions.accuracy !== null ? ['calls landed', `${w.predictions.accuracy}%`] : ['calls', String(w.predictions.calls)],
  ];

  // Per-shape scale for type and spacing.
  const s = format === 'story' ? 1 : format === 'post' ? 0.86 : format === 'square' ? 0.78 : 0.62;
  const statRow = (justify: 'space-between' | 'flex-start', gap: number) => (
    <div style={{ display: 'flex', justifyContent: justify, gap, width: '100%' }}>
      {stats.map(([l, v]) => (
        <div key={l} style={{ display: 'flex', flexDirection: 'column', alignItems: justify === 'flex-start' ? 'flex-start' : 'center', minWidth: 150 * s }}>
          <span style={{ fontSize: (v.length > 9 ? 40 : 56) * s, fontWeight: 800, color: '#fff', lineHeight: 1.05 }}>{v}</span>
          <span style={{ fontSize: 24 * s, color: 'rgba(255,255,255,0.7)', marginTop: 6 * s }}>{l}</span>
        </div>
      ))}
    </div>
  );
  const line = status ? (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: format === 'wide' ? 'flex-start' : 'center', fontSize: 40 * s, lineHeight: 1.45, textAlign: format === 'wide' ? 'left' : 'center', color: 'rgba(255,255,255,0.9)' }}>
      <span>{status.line[0]}</span>
      <span style={{ fontWeight: 800, color: '#fff', margin: `0 ${10 * s}px` }}>{status.line[1]}</span>
      <span>{status.line[2]}</span>
    </div>
  ) : null;
  const posterRow = (pw: number) => posters.length > 0 && (
    <div style={{ display: 'flex', gap: 24 * s }}>
      {posters.map((p, i) => (
        <div key={i} style={{ display: 'flex', width: pw, height: pw * 1.5, borderRadius: 22 * s, overflow: 'hidden', background: '#1a1530', border: `${4 * s}px solid rgba(255,255,255,0.85)`, transform: `rotate(${(i - 1) * 5}deg)`, alignItems: 'flex-end' }}>
          {p.src ? <img src={p.src} width={pw} height={pw * 1.5} style={{ objectFit: 'cover' }} alt="" /> : <span style={{ fontSize: 26 * s, padding: 18 * s, fontWeight: 800, lineHeight: 1.15 }}>{p.title.slice(0, 40)}</span>}
        </div>
      ))}
    </div>
  );
  const footer = (
    <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto' }}>
      <Brand scale={s} />
      <span style={{ fontSize: 32 * s, fontWeight: 800, color: 'rgba(255,255,255,0.9)' }}>#CinePulseWrapped</span>
    </div>
  );
  const base = { width: '100%', height: '100%', display: 'flex', color: '#fff', background: BG, fontFamily: fonts.length ? 'Manrope' : 'sans-serif' } as const;

  const body = format === 'wide' ? (
    <div style={{ ...base, flexDirection: 'column', padding: '48px 64px 40px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 56, flex: 1 }}>
        <Reel size={280} />
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, gap: 14 }}>
          <span style={{ fontSize: 28, fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>{label}</span>
          <span style={{ fontSize: title.length > 14 ? 72 : 92, fontWeight: 800, letterSpacing: -3, lineHeight: 1 }}>{title}</span>
          {line}
          <div style={{ display: 'flex', marginTop: 10 }}>{statRow('flex-start', 40)}</div>
        </div>
      </div>
      {footer}
    </div>
  ) : (
    <div style={{ ...base, flexDirection: 'column', alignItems: 'center', padding: format === 'story' ? '96px 80px 70px' : format === 'post' ? '72px 72px 56px' : '56px 64px 48px' }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, width: '100%' }}>
        <span style={{ fontSize: 40 * s, fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>{label}</span>
        <span style={{ fontSize: (title.length > 14 ? 96 : 128) * s, fontWeight: 800, letterSpacing: -4 * s, marginTop: 16 * s, textAlign: 'center', lineHeight: 1 }}>{title}</span>
        <div style={{ display: 'flex', marginTop: (format === 'story' ? 70 : 40) * s }}><Reel size={format === 'story' ? 360 : format === 'post' ? 250 : 260} /></div>
        <div style={{ display: 'flex', maxWidth: 880 * s + 60, marginTop: (format === 'story' ? 70 : 40) * s }}>{line}</div>
        {posters.length > 0 && <div style={{ display: 'flex', marginTop: (format === 'story' ? 64 : 34) * s }}>{posterRow(format === 'story' ? 230 : 170)}</div>}
        <div style={{ display: 'flex', width: '100%', marginTop: (format === 'story' ? 64 : 44) * s }}>{statRow('space-between', 0)}</div>
      </div>
      {footer}
    </div>
  );

  return new ImageResponse(body, { ...size, ...(fonts.length ? { fonts } : {}), headers: { 'Cache-Control': 'private, no-store' } });
}
