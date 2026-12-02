'use client';
/**
 * Cinemas near you. Asks for your location as soon as it opens (falling back to your network
 * location, then the region's main city), shows the last results instantly while refreshing,
 * plots the cinemas on a small radar around you, features the nearest one, and suggests what's
 * playing. Data: OpenStreetMap (venues), OSRM (road distances), our catalog (now playing).
 * Styles: cinemas.css.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Clock, ExternalLink, LocateFixed, MapPin, Navigation, Popcorn, RotateCcw, Search } from 'lucide-react';
import { api } from './client';
import { Modal } from './UI';
import { useApp } from './Context';
import type { Title } from '@/lib/types';
import './cinemas.css';

export interface NearbyTheater {
  id: string;
  name: string;
  chain?: string;
  distanceKm: number;
  driveMinutes?: number;
  distanceType?: 'road' | 'air';
  address: string;
  website?: string | null;
  lat: number;
  lon: number;
  openingHours?: string | null;
  screens?: number | null;
}

type Method = 'gps' | 'ip' | 'city';
interface Place { label: string; method: Method; coords: { lat: number; lon: number } | null; accuracy: number | null }
interface ApiResponse {
  source: 'osm' | 'curated';
  cityLabel: string;
  theaters: NearbyTheater[];
  countryCode?: string;
  locationMethod?: Method;
  coordinates?: { lat: number; lon: number };
}

const QUICK_CITIES: Record<'IN' | 'US', string[]> = {
  IN: ['Mumbai', 'New Delhi', 'Bengaluru', 'Ahmedabad', 'Hyderabad', 'Pune'],
  US: ['New York', 'Los Angeles', 'Chicago', 'San Francisco', 'London'],
};
const LAST_KEY = 'cinepulse_cinemas_last';
const LAST_TTL = 6 * 60 * 60 * 1000;

const km = (d: number) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d < 10 ? d.toFixed(1) : Math.round(d)} km`);

export function NearbyTheatersModal({ onClose }: { onClose: () => void }) {
  const { region, openTitle } = useApp();
  const activeRegion: 'IN' | 'US' = region === 'US' ? 'US' : 'IN';

  const [phase, setPhase] = useState<'locating' | 'loading' | 'ready'>('locating');
  const [place, setPlace] = useState<Place>({ label: 'your area', method: 'city', coords: null, accuracy: null });
  const [theaters, setTheaters] = useState<NearbyTheater[]>([]);
  const [source, setSource] = useState<'osm' | 'curated'>('osm');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<'all' | 'chains' | 'indie'>('all');
  const [hovered, setHovered] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [cityInput, setCityInput] = useState('');
  const [nowPlaying, setNowPlaying] = useState<Title[]>([]);
  const seq = useRef(0);

  function fetchTheaters(opts: { lat?: number; lon?: number; city?: string; autoLocate?: boolean; accuracy?: number | null }, then?: (r: ApiResponse) => void) {
    const id = ++seq.current;
    setPhase('loading');
    const params = new URLSearchParams({ region: activeRegion });
    if (typeof opts.lat === 'number' && typeof opts.lon === 'number') { params.set('lat', String(opts.lat)); params.set('lon', String(opts.lon)); }
    if (opts.city) params.set('city', opts.city);
    if (opts.autoLocate) params.set('autoLocate', '1');
    api<ApiResponse>(`/theaters/nearby?${params}`)
      .then((res) => {
        if (id !== seq.current) return;
        const method: Method = res.locationMethod || (opts.lat !== undefined ? 'gps' : 'city');
        // The server calls an unnamed GPS fix "Current Location"; here that reads as "you".
        const label = !res.cityLabel || res.cityLabel === 'Current Location' ? (method === 'gps' ? 'you' : opts.city || 'your area') : res.cityLabel;
        const next: Place = { label, method, coords: res.coordinates ?? (opts.lat !== undefined ? { lat: opts.lat, lon: opts.lon! } : null), accuracy: opts.accuracy ?? null };
        setTheaters(res.theaters || []);
        setSource(res.source || 'curated');
        setPlace(next);
        setFilter('all');
        if (method === 'gps') {
          try { localStorage.setItem(LAST_KEY, JSON.stringify({ at: Date.now(), place: next, theaters: res.theaters })); } catch { /* storage off */ }
        }
        then?.(res);
      })
      .catch(() => { if (id === seq.current) { setTheaters([]); setSource('curated'); } })
      .finally(() => { if (id === seq.current) setPhase('ready'); });
  }

  /** Device location first; if it's off or slow, the network location; the server falls back to the region's city. */
  function locate() {
    setNotice('');
    setPhase('locating');
    const network = (why: string) => {
      setNotice(why);
      fetchTheaters({ autoLocate: true });
    };
    if (typeof navigator === 'undefined' || !navigator.geolocation) { network('This browser can’t share your location, so this uses your network’s location.'); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => fetchTheaters({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null }),
      (err) => network(err.code === err.PERMISSION_DENIED
        ? 'Location is off for this site, so these are near your network’s location. Allow location in your browser for exact distances.'
        : 'Couldn’t get a GPS fix in time, so this uses your network’s location.'),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 120_000 },
    );
  }

  useEffect(() => {
    // Last GPS results show at once (if recent) while a fresh location is taken.
    try {
      const last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null');
      if (last && Date.now() - last.at < LAST_TTL && Array.isArray(last.theaters) && last.theaters.length) {
        setTheaters(last.theaters);
        setPlace(last.place);
      }
    } catch { /* storage off */ }
    locate();
    api<{ items: Title[] }>('/catalog?collection=now-playing&media=movie&page=1')
      .then((r) => setNowPlaying((r.items || []).filter((t) => t.poster).slice(0, 10)))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchCity = (city: string) => {
    const c = city.trim();
    if (!c) return;
    setNotice('');
    setSearchOpen(false);
    setCityInput('');
    fetchTheaters({ city: c });
  };

  const shown = useMemo(() => {
    const list = [...theaters].sort((a, b) => a.distanceKm - b.distanceKm);
    if (filter === 'chains') return list.filter((t) => t.chain);
    if (filter === 'indie') return list.filter((t) => !t.chain);
    return list;
  }, [theaters, filter]);
  const chainCount = theaters.filter((t) => t.chain).length;
  const nearest = shown[0];
  const busy = phase !== 'ready';
  const fromYou = place.method === 'gps';

  const directions = (t: NearbyTheater) => place.coords && place.method !== 'city'
    ? `https://www.google.com/maps/dir/?api=1&origin=${place.coords.lat},${place.coords.lon}&destination=${t.lat},${t.lon}`
    : `https://www.google.com/maps/search/?api=1&query=${t.lat},${t.lon}`;
  const mapsSearch = place.coords && place.method !== 'city'
    ? `https://www.google.com/maps/search/cinemas/@${place.coords.lat},${place.coords.lon},13z`
    : `https://www.google.com/maps/search/cinemas+near+${encodeURIComponent(place.label)}`;

  // Radar: each cinema by bearing and distance from where you are (or the city centre). Distance
  // uses a square-root scale so close cinemas don't all pile into the centre.
  const origin = place.coords ?? (nearest ? { lat: nearest.lat, lon: nearest.lon } : null);
  const plotted = shown.slice(0, 16);
  const maxKm = Math.max(2, ...plotted.map((t) => t.distanceKm));
  const SWEEP_S = 4;
  const blips = origin ? plotted.map((t, i) => {
    const dx = (t.lon - origin.lon) * Math.cos((origin.lat * Math.PI) / 180) * 111.32;
    const dy = (t.lat - origin.lat) * 110.57;
    const d = Math.hypot(dx, dy) || 0.001;
    const r = Math.min(1, Math.sqrt(t.distanceKm / maxKm)) * 45;
    // Clockwise from north, so each dot flashes as the sweep passes it.
    const angle = (Math.atan2(dx, dy) * 180) / Math.PI;
    const turn = ((angle + 360) % 360) / 360;
    return { t, i, x: 50 + (dx / d) * r, y: 50 - (dy / d) * r, delay: turn * SWEEP_S };
  }) : [];
  const ringKm = [1 / 3, 2 / 3, 1].map((f) => maxKm * f * f);

  const focus = (id: string) => {
    setHovered(id);
    cardRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const methodLabel = place.method === 'gps'
    ? `GPS${place.accuracy ? ` · ±${place.accuracy < 1000 ? Math.round(place.accuracy) + ' m' : km(place.accuracy / 1000)}` : ''}`
    : place.method === 'ip' ? 'Approximate (network)' : 'City centre';
  const heading = phase === 'locating' && !theaters.length ? 'you' : place.label;
  const listed = filter === 'all' ? shown.slice(1) : shown;

  return (
    <Modal label="Cinemas near you" onClose={onClose} wide>
      <div className="cn">
        <header className="cn-head">
          <span className="cn-kicker"><Popcorn size={13} /> {busy ? (phase === 'locating' ? 'Finding you…' : 'Scanning cinemas…') : `${shown.length} cinema${shown.length === 1 ? '' : 's'} nearby`}</span>
          <h2 key={heading}>Cinemas near <em>{heading}</em></h2>
          <div className="cn-toolbar">
            <span className={`cn-method is-${place.method}`}><LocateFixed size={12} /> {phase === 'locating' ? 'Asking for your location' : methodLabel}</span>
            {place.method !== 'gps' && !busy && (
              <button type="button" className="cn-chip-btn is-gps" onClick={locate} title={notice || 'Use your device location for exact distances'}><Navigation size={12} /> Use GPS</button>
            )}
            {place.method === 'gps' && <button type="button" className="cn-chip-btn" onClick={locate} disabled={busy}><RotateCcw size={12} /> Refresh</button>}
            <button type="button" className={`cn-chip-btn${searchOpen ? ' is-on' : ''}`} onClick={() => setSearchOpen((v) => !v)} aria-expanded={searchOpen}><Search size={12} /> Change city</button>
          </div>
          {notice && !busy && <p className="cn-notice">{notice}</p>}
        </header>

        <div className={`cn-search${searchOpen ? ' is-open' : ''}`}>
          <div className="cn-search-inner">
            <form onSubmit={(e) => { e.preventDefault(); searchCity(cityInput); }} className="cn-search-row">
              <Search size={15} aria-hidden="true" />
              <input type="text" placeholder="Search a city or area" aria-label="City or area" value={cityInput} onChange={(e) => setCityInput(e.target.value)} />
              <button type="submit" className="cn-btn is-primary">Search</button>
            </form>
            <div className="cn-cities">
              {QUICK_CITIES[activeRegion].map((c) => <button key={c} type="button" onClick={() => searchCity(c)}>{c}</button>)}
            </div>
          </div>
        </div>

        <div className="cn-grid">
          {/* Left: the radar and the closest cinema */}
          <aside className="cn-side">
            <div className="cn-radar-card">
              <div className={`cn-radar${busy ? ' is-busy' : ''}`} style={{ '--sweep': `${SWEEP_S}s` } as CSSProperties}>
                <span className="cn-ring r1" /><span className="cn-ring r2" /><span className="cn-ring r3" />
                <span className="cn-axis h" /><span className="cn-axis v" />
                <span className="cn-sweep" aria-hidden="true" />
                {!busy && ringKm.map((d, i) => <span key={i} className={`cn-ring-label l${i + 1}`}>{km(d)}</span>)}
                <span className="cn-north" aria-hidden="true">N</span>
                {blips.map((b) => (
                  <button
                    key={b.t.id}
                    type="button"
                    className={`cn-blip${hovered === b.t.id ? ' is-hot' : ''}${b.i === 0 ? ' is-near' : ''}`}
                    style={{ left: `${b.x}%`, top: `${b.y}%`, '--i': b.i, '--d': `${b.delay}s` } as CSSProperties}
                    onMouseEnter={() => setHovered(b.t.id)}
                    onMouseLeave={() => setHovered(null)}
                    onFocus={() => setHovered(b.t.id)}
                    onClick={() => focus(b.t.id)}
                    aria-label={`${b.t.name}, ${km(b.t.distanceKm)}`}
                  >
                    <span className="cn-blip-tip">{b.t.name}<small>{km(b.t.distanceKm)}</small></span>
                  </button>
                ))}
                <span className="cn-you" aria-hidden="true" />
              </div>
              <p className="cn-radar-cap"><i className="you" /> {place.method === 'gps' ? 'You' : place.label} <i className="near" /> Closest <i className="dot" /> Cinema</p>
            </div>

            {nearest && (
              <a key={`near-${nearest.id}`} className={`cn-feature${hovered === nearest.id ? ' is-hot' : ''}`} href={directions(nearest)} target="_blank" rel="noopener noreferrer" onMouseEnter={() => setHovered(nearest.id)} onMouseLeave={() => setHovered(null)}>
                <span className="cn-feature-tag">{fromYou ? 'Closest to you' : `Closest to ${place.label}`}</span>
                <b className="cn-feature-name">{nearest.name}{nearest.chain && <i>{nearest.chain}</i>}</b>
                <small className="cn-feature-addr">{nearest.address}</small>
                <span className="cn-feature-row">
                  <span className="cn-feature-dist"><b>{km(nearest.distanceKm)}</b><small>{nearest.driveMinutes ? `~${nearest.driveMinutes} min by car` : fromYou ? 'away' : 'from centre'}</small></span>
                  <span className="cn-feature-go"><Navigation size={15} /> Directions</span>
                </span>
              </a>
            )}
          </aside>

          {/* Right: filters and the list */}
          <section className="cn-main" aria-label="Cinemas">
            <div className="cn-filters" role="group" aria-label="Filter cinemas">
              {([['all', 'All', theaters.length], ['chains', 'Chains', chainCount], ['indie', 'Independent', theaters.length - chainCount]] as const).map(([k, l, n]) => (
                (k === 'all' || n > 0) && (
                  <button key={k} type="button" className={filter === k ? 'is-on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}<i>{n}</i></button>
                )
              ))}
              {busy && theaters.length > 0 && <span className="cn-refresh"><RotateCcw size={12} /> Updating…</span>}
            </div>

            {busy && !theaters.length ? (
              <div className="cn-list" aria-busy="true">
                {Array.from({ length: 5 }, (_, i) => <div key={i} className="cn-skel" style={{ '--i': i } as CSSProperties} />)}
              </div>
            ) : !shown.length ? (
              <div className="cn-empty">
                <p>No mapped cinemas within 25 km of {place.label}.</p>
                <div className="cn-empty-actions">
                  <button type="button" className="cn-btn" onClick={() => setSearchOpen(true)}><Search size={13} /> Try another city</button>
                  <a className="cn-btn is-primary" href={mapsSearch} target="_blank" rel="noopener noreferrer">Search Google Maps <ExternalLink size={12} /></a>
                </div>
              </div>
            ) : (
              <ol key={`${filter}-${place.label}`} className="cn-list">
                {listed.map((t, i) => (
                  <li
                    key={t.id}
                    ref={(el) => { cardRefs.current[t.id] = el; }}
                    className={`cn-card${hovered === t.id ? ' is-hot' : ''}`}
                    style={{ '--i': Math.min(i, 12) } as CSSProperties}
                    onMouseEnter={() => setHovered(t.id)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <span className="cn-dist"><b>{km(t.distanceKm)}</b>{t.driveMinutes ? <small>{t.driveMinutes} min</small> : null}</span>
                    <span className="cn-info">
                      <span className="cn-name"><span>{t.name}</span>{t.chain && <i>{t.chain}</i>}</span>
                      <span className="cn-addr">{t.address}</span>
                      {(t.openingHours || t.screens) && (
                        <span className="cn-facts">
                          {t.screens ? <span>{t.screens} screen{t.screens === 1 ? '' : 's'}</span> : null}
                          {t.openingHours ? <span><Clock size={11} /> {t.openingHours}</span> : null}
                        </span>
                      )}
                    </span>
                    <span className="cn-actions">
                      {t.website && <a className="cn-btn is-ghost" href={t.website} target="_blank" rel="noopener noreferrer">{/bookmyshow|fandango|showtime/i.test(t.website) ? 'Showtimes' : 'Website'} <ExternalLink size={11} /></a>}
                      <a className="cn-btn is-icon" href={directions(t)} target="_blank" rel="noopener noreferrer" aria-label={`Directions to ${t.name}`} title="Directions"><Navigation size={14} /></a>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        {nowPlaying.length > 0 && (
          <section className="cn-playing" aria-label="Playing in cinemas now">
            <h3><Popcorn size={14} /> Playing in cinemas now</h3>
            <div className="cn-posters">
              {nowPlaying.map((t, i) => (
                <button key={t.id} type="button" className="cn-poster" style={{ '--i': i } as CSSProperties} onClick={() => { onClose(); openTitle(t.id); }} title={t.title}>
                  <img src={t.poster!.replace('/w500/', '/w185/')} alt={t.title} loading="lazy" />
                  <span>{t.title}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <footer className="cn-foot">
          <span>{source === 'osm' ? 'Venues from OpenStreetMap' : 'Venues from our local directory'}{place.method !== 'city' ? ', sorted by distance' : ''}. Drive times assume no traffic; check the cinema for showtimes.</span>
          <a href={mapsSearch} target="_blank" rel="noopener noreferrer">Open in Google Maps <ExternalLink size={11} /></a>
        </footer>
      </div>
    </Modal>
  );
}
