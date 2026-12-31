'use client';
/**
 * Cast & crew: follow the people you watch films for. Shows everything they have coming in date
 * order, and finds more people by name. New projects arrive as notifications (lib/people.ts).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { CalendarClock, Clapperboard, LoaderCircle, Search, UserRound, UsersRound } from 'lucide-react';
import type { FollowedPerson, UpcomingProject } from '@/lib/people';
import type { PersonSummary } from '@/lib/catalog';
import { api, tmdbImg } from './client';
import { useApp } from './Context';
import { ErrorBox } from './UI';
import { PkHero, daysUntil, stagger } from './PredictKit';
import { FollowPersonButton, PERSON_FOLLOW_EVENT } from './FollowPerson';
import './people.css';

const PersonDetail = dynamic(() => import('./PersonDetail').then((m) => m.PersonDetail), { ssr: false });
const FIRST = 24;

function Portrait({ src, name, eager }: { src: string | null; name: string; eager?: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="pv-photo">
      {src && !broken ? <img src={tmdbImg(src, 185)} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setBroken(true)} /> : <UserRound size={30} aria-label={name} />}
    </span>
  );
}

const month = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const away = (date: string) => {
  const d = daysUntil(date, Date.now());
  return d === null ? '' : d <= 0 ? 'Out today' : d === 1 ? 'Tomorrow' : d < 60 ? `In ${d} days` : '';
};

export function PeopleView() {
  const { user, openTitle } = useApp();
  const [mine, setMine] = useState<{ people: FollowedPerson[]; projects: UpcomingProject[] } | null>(null);
  const [error, setError] = useState('');
  const [openPerson, setOpenPerson] = useState<number | null>(null);
  const [only, setOnly] = useState<number | null>(null);
  const [shown, setShown] = useState(FIRST);

  const load = useCallback((signal?: AbortSignal) => {
    if (!user) { setMine(null); return; }
    setError('');
    api<{ people: FollowedPerson[]; projects: UpcomingProject[] }>('/people', 'GET', undefined, signal)
      .then(setMine)
      .catch((e) => { if (!signal?.aborted) setError((e as Error).message || 'The people you follow could not load.'); });
  }, [user]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    const changed = () => load();
    window.addEventListener(PERSON_FOLLOW_EVENT, changed);
    return () => { controller.abort(); window.removeEventListener(PERSON_FOLLOW_EVENT, changed); };
  }, [load]);

  const followed = useMemo(() => new Set((mine?.people ?? []).map((p) => p.id)), [mine]);
  const filter = only !== null && followed.has(only) ? only : null;
  const projects = useMemo(() => (mine?.projects ?? []).filter((p) => filter === null || p.people.some((x) => x.id === filter)), [mine, filter]);
  const months = useMemo(() => {
    const groups: Array<{ label: string; items: UpcomingProject[] }> = [];
    for (const p of projects.slice(0, shown)) {
      const label = month(p.releaseDate!);
      if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
      groups.at(-1)!.items.push(p);
    }
    return groups;
  }, [projects, shown]);
  const waiting = Boolean(user) && !mine && !error;
  const filterName = mine?.people.find((p) => p.id === filter)?.name;

  return (
    <div className="section pv-page">
      <PkHero icon={UsersRound} kicker="Cast & crew" tone="amber" title={<>Follow the <em>people,</em> not just the films.</>}
        sub="Pick actors, directors, writers or composers. See everything they have coming, and hear about it when something new is announced." />

      {error && !mine && <ErrorBox message={error} retry={() => load()} />}
      {waiting && <div className="pv-rail" aria-busy="true" role="status" aria-label="Loading the people you follow">{Array.from({ length: 6 }, (_, i) => <span key={i} className="ex-skel pv-skel" />)}</div>}

      {mine && mine.people.length > 0 && (
        <>
          <section aria-label="People you follow">
            <div className="pv-head"><h2>You follow</h2><small>{mine.people.length}</small></div>
            <div className="pv-rail">
              {mine.people.map((p, i) => (
                <button key={p.id} type="button" className={`pv-face ex-in ${filter === p.id ? 'is-on' : ''}`} style={stagger(i)} onClick={() => setOnly(filter === p.id ? null : p.id)} aria-pressed={filter === p.id}
                  aria-label={`${p.name}, ${p.upcoming} coming up. Show only their projects`}>
                  <span className="pv-ring"><Portrait src={p.profilePath} name={p.name} eager={i < 8} />{p.upcoming > 0 && <em>{p.upcoming}</em>}</span>
                  <b>{p.name}</b>
                  <small>{p.department}</small>
                </button>
              ))}
            </div>
          </section>

          <section className="pv-line" aria-label="Coming up">
            <div className="pv-head">
              <h2>{filterName ? `Coming up from ${filterName}` : 'Coming up'}</h2>
              {filter !== null && <><button type="button" className="text-link" onClick={() => setOpenPerson(filter)}>Open profile</button><button type="button" className="text-link" onClick={() => setOnly(null)}>Show everyone</button></>}
            </div>
            {projects.length === 0 ? (
              <p className="pv-none"><CalendarClock size={18} aria-hidden="true" /> Nothing with a release date yet. You’ll get a notification when that changes.</p>
            ) : (
              <>
                {months.map((g) => (
                  <div key={g.label} className="pv-month">
                    <h3>{g.label}</h3>
                    <ul>
                      {g.items.map((p) => (
                        <li key={p.id}>
                          <button type="button" className="pv-item" onClick={() => openTitle(p.id)}>
                            <span className="pv-day"><b>{Number(p.releaseDate!.slice(8, 10))}</b><small>{new Date(`${p.releaseDate}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</small></span>
                            {p.poster ? <img src={tmdbImg(p.poster, 154)} alt="" loading="lazy" decoding="async" /> : <span className="pv-noposter"><Clapperboard size={18} /></span>}
                            <span className="pv-info">
                              <b>{p.title}</b>
                              <small>{p.people.map((x) => `${x.name} (${x.role})`).join(', ')}</small>
                            </span>
                            <span className="pv-away">{away(p.releaseDate!)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {projects.length > shown && <button type="button" className="button secondary" onClick={() => setShown((n) => n + FIRST)}>Show {Math.min(FIRST, projects.length - shown)} more</button>}
              </>
            )}
          </section>
        </>
      )}

      <FindPeople followed={user ? (mine ? followed : null) : new Set()} onOpen={setOpenPerson} first={!mine?.people.length} />
      {openPerson !== null && <PersonDetail personId={openPerson} onClose={() => setOpenPerson(null)} />}
    </div>
  );
}

/** Search by name; the people being looked up most this week until something is typed. */
function FindPeople({ followed, onOpen, first }: { followed: Set<number> | null; onOpen: (id: number) => void; first: boolean }) {
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<PersonSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const q = query.trim();
  const asking = q.length >= 2;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setBusy(true);
      setFailed(false);
      api<{ people: PersonSummary[] }>(asking ? `/people/search?q=${encodeURIComponent(q)}` : '/people/trending', 'GET', undefined, controller.signal)
        .then((r) => setPeople(r.people))
        .catch(() => { if (!controller.signal.aborted) { setPeople([]); setFailed(true); } })
        .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    }, asking ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [q, asking, attempt]);

  return (
    <section aria-label="Find people">
      <div className="pv-head is-find">
        <h2>{asking ? 'Results' : first ? 'Start with someone people are searching for' : 'Find more people'}</h2>
        <label className="pv-search">
          {busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name" aria-label="Search cast and crew by name" />
        </label>
      </div>
      {people === null ? (
        <div className="pv-grid" aria-busy="true" role="status" aria-label="Loading people">{Array.from({ length: 10 }, (_, i) => <span key={i} className="ex-skel pv-skel-card" />)}</div>
      ) : failed ? (
        <ErrorBox message="People could not load." retry={() => setAttempt((a) => a + 1)} />
      ) : people.length === 0 ? (
        <p className="pv-none">{asking ? `Nobody called “${q}” found. Check the spelling?` : 'No one to show right now. Try searching by name.'}</p>
      ) : (
        <ul className="pv-grid">
          {people.map((p, i) => (
            <li key={p.id} className="pv-card ex-in" style={stagger(i, 30)}>
              <button type="button" onClick={() => onOpen(p.id)} aria-label={`Open ${p.name}`}>
                <Portrait src={p.profilePath} name={p.name} />
                <b>{p.name}</b>
                <small>{p.knownFor[0] || p.department}</small>
              </button>
              <FollowPersonButton personId={p.id} name={p.name} following={followed ? followed.has(p.id) : false} small />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
