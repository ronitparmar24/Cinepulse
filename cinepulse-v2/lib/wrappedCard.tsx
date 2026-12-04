/**
 * The Wrapped share card: a 1080×1920 PNG (phone story size) rendered on the server, in the same
 * look as the story: dark aurora background, "My Cinema Status" label, the status in big type, an
 * iridescent film-reel emblem, a first-person line around one bold number, then the top posters
 * and four headline numbers. Posters are fetched only from TMDB's image host, with a short
 * timeout, and embedded as data URLs so one slow or missing image can never break the card.
 */
import { ImageResponse } from 'next/og';
import { cinemaStatus, type WrappedSummary } from './wrapped';
import { loadFonts, posterData } from './ogAssets';

const IRI = 'linear-gradient(135deg, #ff5fc8 0%, #ffb36b 28%, #d9ff7a 50%, #5fe3ff 72%, #9b7bff 100%)';

export async function renderWrappedCard(w: WrappedSummary, name: string): Promise<Response> {
  const fonts = await loadFonts();
  const posters = (await Promise.all(w.topFilms.slice(0, 3).map((f) => posterData(f.poster)))).map((src, i) => ({ src, title: w.topFilms[i]?.title || '' }));
  const status = w.hasData ? cinemaStatus(w) : null;
  const holes = [0, 72, 144, 216, 288].map((a) => {
    const r = (a * Math.PI) / 180;
    return { left: 180 + Math.cos(r) * 88 - 38, top: 180 + Math.sin(r) * 88 - 38 };
  });
  const stat = (label: string, value: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 220 }}>
      <span style={{ fontSize: value.length > 9 ? 40 : 56, fontWeight: 800, color: '#fff', lineHeight: 1.05 }}>{value}</span>
      <span style={{ fontSize: 24, color: 'rgba(255,255,255,0.7)', marginTop: 8 }}>{label}</span>
    </div>
  );

  return new ImageResponse(
    (
      <div style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '96px 80px 70px', color: '#fff',
        background: 'radial-gradient(120% 60% at 50% 108%, rgba(192,38,211,0.75), rgba(0,0,0,0) 62%), radial-gradient(90% 50% at 0% -5%, rgba(109,40,217,0.6), rgba(0,0,0,0) 60%), linear-gradient(180deg, #0b0a1a 0%, #07060f 100%)',
        fontFamily: fonts.length ? 'Manrope' : 'sans-serif',
      }}>
        <span style={{ fontSize: 40, fontWeight: 700, color: 'rgba(255,255,255,0.85)' }}>{`${name ? `${name}'s` : 'My'} Cinema Status · ${w.year}`}</span>
        <span style={{ fontSize: (status?.title.length ?? 0) > 14 ? 96 : 128, fontWeight: 800, letterSpacing: -4, marginTop: 18, textAlign: 'center', lineHeight: 1 }}>{status?.title ?? 'Wrapped'}</span>

        {/* Iridescent reel emblem */}
        <div style={{ display: 'flex', position: 'relative', width: 360, height: 360, marginTop: 70 }}>
          <div style={{ position: 'absolute', left: 0, top: 0, width: 360, height: 360, borderRadius: 180, background: IRI, border: '10px solid rgba(255,220,250,0.6)', boxShadow: '0 40px 90px rgba(80,20,160,0.6)' }} />
          {holes.map((h, i) => (
            <div key={i} style={{ position: 'absolute', left: h.left, top: h.top, width: 76, height: 76, borderRadius: 38, background: 'radial-gradient(circle at 35% 30%, #3b1f7a, #0d0620)', border: '4px solid rgba(255,255,255,0.55)' }} />
          ))}
          <div style={{ position: 'absolute', left: 160, top: 160, width: 40, height: 40, borderRadius: 20, background: '#0d0620', border: '4px solid rgba(255,255,255,0.7)' }} />
          <div style={{ position: 'absolute', left: 70, top: 62, width: 120, height: 44, borderRadius: 60, background: 'rgba(255,255,255,0.55)', transform: 'rotate(-24deg)' }} />
        </div>

        {status && (
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', maxWidth: 860, marginTop: 70, fontSize: 40, lineHeight: 1.45, textAlign: 'center', color: 'rgba(255,255,255,0.9)' }}>
            <span>{status.line[0]}</span>
            <span style={{ fontWeight: 800, color: '#fff', margin: '0 10px' }}>{status.line[1]}</span>
            <span>{status.line[2]}</span>
          </div>
        )}

        {posters.length > 0 && (
          <div style={{ display: 'flex', gap: 26, marginTop: 64 }}>
            {posters.map((p, i) => (
              <div key={i} style={{ display: 'flex', width: 230, height: 345, borderRadius: 24, overflow: 'hidden', background: '#1a1530', border: '4px solid rgba(255,255,255,0.85)', transform: `rotate(${(i - 1) * 5}deg)`, alignItems: 'flex-end' }}>
                {p.src
                  ? <img src={p.src} width={230} height={345} style={{ objectFit: 'cover' }} alt="" />
                  : <span style={{ fontSize: 28, padding: 20, fontWeight: 800, lineHeight: 1.15 }}>{p.title.slice(0, 40)}</span>}
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', marginTop: 64 }}>
          {stat('titles', String(w.filmsWatched))}
          {w.hoursWatched > 0 ? stat('hours', String(w.hoursWatched)) : stat('rated', String(w.ratings.count))}
          {stat('top genre', w.topGenres[0]?.name || '—')}
          {stat(w.predictions.accuracy !== null ? 'calls landed' : 'calls', w.predictions.accuracy !== null ? `${w.predictions.accuracy}%` : String(w.predictions.calls))}
        </div>

        <div style={{ display: 'flex', width: '100%', marginTop: 'auto', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
            <div style={{ width: 10, height: 26, borderRadius: 5, background: '#b3f3d5' }} />
            <div style={{ width: 10, height: 38, borderRadius: 5, background: '#b3f3d5' }} />
            <div style={{ width: 10, height: 31, borderRadius: 5, background: '#b3f3d5' }} />
            <span style={{ fontSize: 42, fontWeight: 800, marginLeft: 10, letterSpacing: -1 }}>cinepulse</span>
          </div>
          <span style={{ fontSize: 32, fontWeight: 800, color: 'rgba(255,255,255,0.9)' }}>#CinePulseWrapped</span>
        </div>
      </div>
    ),
    { width: 1080, height: 1920, ...(fonts.length ? { fonts } : {}), headers: { 'Cache-Control': 'private, no-store' } },
  );
}
