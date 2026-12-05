'use client';
/**
 * Hype Radar: upcoming titles gaining or losing attention, from a daily popularity reading.
 * Three boards (Rising, Cooling, Hottest). The top three movers get large backdrop cards; the
 * rest are rows with a 14-day sparkline, the week's change and a heat bar. Momentum appears only
 * once a title has two daily readings; until then the board says so and Hottest leads.
 */
import { useEffect, useMemo, useState } from 'react';
import { Flame, Radar, Snowflake, TrendingDown, TrendingUp, CalendarClock } from 'lucide-react';
import type { HypeBoard, HypeItem } from '@/lib/hypeBoard';
import { api, tmdbImg } from './client';
import { useApp } from './Context';
import { ErrorBox } from './UI';
import { CountUp, GrowBar, PkHero, PkTabs, Sparkline, daysUntil, stagger, useReveal } from './PredictKit';
import './hype-radar.css';

type Board = 'rising' | 'cooling' | 'hottest';

function releaseIn(date: string | null): string {
  const d = daysUntil(date, Date.now());
  if (d === null) return 'Date to be announced';
  if (d <= 0) return 'Out now';
  if (d === 1) return 'Tomorrow';
  if (d < 60) return `In ${d} days`;
  return new Date(`${date}T12:00:00Z`).toLocaleDateString([], { month: 'short', year: 'numeric' });
}

function Momentum({ item }: { item: HypeItem }) {
  if (item.momentum === null) return <span className="hr-mo is-new">New</span>;
  const up = item.momentum >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={`hr-mo ${up ? 'is-up' : 'is-down'}`} title={`Change in TMDB popularity over ${item.momentumDays} day${item.momentumDays === 1 ? '' : 's'}`}>
      <Icon size={13} aria-hidden="true" /> {up ? '+' : ''}{item.momentum}%
      <small>{item.momentumDays}d</small>
    </span>
  );
}

function MoverCard({ item, place, onOpen }: { item: HypeItem; place: number; onOpen: () => void }) {
  const art = item.backdrop || item.poster;
  return (
    <button type="button" className={`hr-mover pk-rv is-${place}`} style={stagger(place, 90)} onClick={onOpen}>
      {art && <img src={tmdbImg(art, 780)} alt="" loading="lazy" decoding="async" />}
      <span className="hr-mover-shade" aria-hidden="true" />
      <span className="hr-mover-place" aria-hidden="true">{place + 1}</span>
      <span className="hr-mover-body">
        <Momentum item={item} />
        <b>{item.title}</b>
        <small><CalendarClock size={12} aria-hidden="true" /> {releaseIn(item.releaseDate)}</small>
      </span>
    </button>
  );
}

function Row({ item, rank, onOpen }: { item: HypeItem; rank: number; onOpen: () => void }) {
  const tone = item.momentum === null ? 'muted' : item.momentum >= 0 ? 'mint' : 'amber';
  return (
    <li className="hr-row pk-rv" style={stagger(rank, 45)}>
      <button type="button" className="hr-row-btn" onClick={onOpen} aria-label={`${item.title}, ${releaseIn(item.releaseDate)}`}>
        <span className="hr-rank">{rank + 1}</span>
        {item.poster ? <img className="hr-thumb" src={tmdbImg(item.poster, 92)} alt="" width={46} height={69} loading="lazy" decoding="async" /> : <span className="hr-thumb is-empty" />}
        <span className="hr-info">
          <b>{item.title}</b>
          <small>{releaseIn(item.releaseDate)}{item.genres[0] ? ` · ${item.genres[0]}` : ''}</small>
          <span className="hr-heat"><GrowBar value={item.heat} tone={item.heat >= 70 ? 'coral' : item.heat >= 40 ? 'amber' : 'muted'} delay={rank * 45} /><em>{item.heat}° heat</em></span>
        </span>
        <span className="hr-spark" aria-hidden="true">
          <Sparkline series={[{ values: item.spark.length > 1 ? item.spark : [50, 50], tone }]} width={120} height={38} label="" />
        </span>
        <Momentum item={item} />
      </button>
    </li>
  );
}

export function HypeRadarView() {
  const { openTitle } = useApp();
  const [board, setBoard] = useState<HypeBoard | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Board>('rising');
  const [attempt, setAttempt] = useState(0);
  const revealRef = useReveal<HTMLDivElement>(`${tab}:${board?.generatedAt ?? ''}`);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<HypeBoard>('/hype-board', 'GET', undefined, controller.signal)
      .then((b) => {
        setBoard(b);
        // Day one: no momentum yet, so open on the board that has something to show.
        if (!b.rising.length && !b.cooling.length) setTab('hottest');
      })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'The radar could not load.'); });
    return () => controller.abort();
  }, [attempt]);

  const list = useMemo(() => (board ? board[tab] : []), [board, tab]);
  const movers = list.slice(0, 3);
  const rest = list.slice(3);
  const tracked = board ? new Set([...board.hottest, ...board.rising, ...board.cooling].map((x) => x.id)).size : null;

  return (
    <div className="section hr-page">
      <PkHero
        icon={Radar}
        kicker="Hype Radar"
        title={<>What everyone is <em>waiting for.</em></>}
        sub="Upcoming films and series gaining or losing attention, from TMDB's popularity measure (page views, watchlist adds, searches), read once a day."
      >
        <div className="pk-stats">
          <span className="pk-stat"><Radar size={14} /><b>{tracked === null ? '—' : <CountUp value={tracked} />}</b> titles on the radar</span>
          <span className="pk-stat"><CalendarClock size={14} /><b>{board?.trackingSince ? new Date(`${board.trackingSince}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short' }) : 'Today'}</b> tracking since</span>
        </div>
      </PkHero>

      <div className="hr-toolbar">
        <PkTabs<Board>
          label="Hype boards"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'rising', label: 'Rising', icon: TrendingUp, count: board?.rising.length },
            { id: 'cooling', label: 'Cooling', icon: Snowflake, count: board?.cooling.length },
            { id: 'hottest', label: 'Hottest', icon: Flame, count: board?.hottest.length },
          ]}
        />
      </div>

      {error && !board ? (
        <ErrorBox message={error} retry={() => setAttempt((a) => a + 1)} />
      ) : !board ? (
        <div className="hr-skel" aria-hidden="true">{Array.from({ length: 3 }, (_, i) => <div key={i} className="ex-skel hr-skel-card" />)}{Array.from({ length: 5 }, (_, i) => <div key={i} className="ex-skel hr-skel-row" />)}</div>
      ) : list.length === 0 ? (
        <div className="hr-empty">
          <Radar size={28} aria-hidden="true" />
          <b>{tab === 'hottest' ? 'The radar is warming up.' : tab === 'cooling' ? 'Nothing is cooling off right now.' : 'Momentum shows up after a second daily reading.'}</b>
          <p>{tab === 'hottest' ? 'Upcoming titles are being read in right now. Try again in a minute.' : board.trackingSince ? 'No title has moved this way over the last week.' : 'Tracking started today. Check back tomorrow; meanwhile the Hottest board shows what leads right now.'}</p>
          {tab !== 'hottest' && <button type="button" className="button secondary small" onClick={() => setTab('hottest')}>See what’s hottest</button>}
        </div>
      ) : (
        <div ref={revealRef} key={tab} className="hr-board">
          <div className="hr-movers">
            {movers.map((item, i) => <MoverCard key={item.id} item={item} place={i} onOpen={() => openTitle(item.id)} />)}
          </div>
          {rest.length > 0 && (
            <ol className="hr-list" start={4}>
              {rest.map((item, i) => <Row key={item.id} item={item} rank={i + 3} onOpen={() => openTitle(item.id)} />)}
            </ol>
          )}
          <p className="hr-note">Heat is where a title sits among everything on the radar today. Change compares today’s reading with the one about a week earlier.</p>
        </div>
      )}
    </div>
  );
}
