'use client';
/**
 * The console's two logs. Audit log: every sign-in and admin action as a readable line that opens
 * to who, what and the exact change. Activity: what visitors do, with the film each event is about;
 * tapping a row opens that film's own numbers.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity, BadgeCheck, Ban, Bot, ChevronDown, Clapperboard, Download, ExternalLink, EyeOff, Filter, Flag, KeyRound, LogIn, LogOut, Megaphone, MessageCircle,
  Pencil, Search, ShieldAlert, Sparkles, StickyNote, ThumbsUp, Trash2, Undo2, UserPlus, Users, X,
} from 'lucide-react';
import { api } from '@/components/client';
import type { listActivity, listAudit, activitySummary, auditSummary, titleActivity, TitleCard } from '@/lib/adminTrail';
import { Avatar, Card, ConfirmButton, LoadFailed, Seg, ago, dateOf, dayOf, downloadFile, fullDate, label, timeOf, useDebounced } from './shared';

export type AuditItem = Awaited<ReturnType<typeof listAudit>>['items'][number];
type EventItem = Awaited<ReturnType<typeof listActivity>>['items'][number];
type AuditSummary = Awaited<ReturnType<typeof auditSummary>>;
type ActivitySummary = Awaited<ReturnType<typeof activitySummary>>;
type Film = NonNullable<Awaited<ReturnType<typeof titleActivity>>>;
type Titles = Record<string, TitleCard>;
type Range = '24h' | '7d' | '30d' | 'all';
const RANGES: Array<[Range, string]> = [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All']];
/** "displayName" and "display_name" both read "Display name"; "toTitleId" reads "To film". */
const fieldName = (k: string) => label(k.replace(/TitleId$/, ' film').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
const today = () => new Date().toISOString().slice(0, 10);

// ─── Shared pieces ───────────────────────────────────────────────────────────

/** One filterable, paged log. Late answers to an older filter are dropped. */
function useLog<I, S>(path: string, qs: string, failed: string) {
  const [items, setItems] = useState<I[] | null>(null);
  const [titles, setTitles] = useState<Titles>({});
  const [summary, setSummary] = useState<S | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [paged, setPaged] = useState(false);
  const turn = useRef(0);
  const load = useCallback(async (before?: string) => {
    const mine = ++turn.current;
    setErr('');
    try {
      const r = await api<{ items: I[]; nextBefore: string | null; summary?: S; titles?: Titles }>(`${path}?${qs}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      if (mine !== turn.current) return;
      setItems((prev) => (before ? [...(prev ?? []), ...r.items] : r.items));
      setTitles((prev) => ({ ...prev, ...r.titles }));
      setNext(r.nextBefore); setPaged(!!before);
      if (r.summary) setSummary(r.summary);
    } catch (e) { if (mine === turn.current) setErr((e as Error).message || failed); }
  }, [path, qs, failed]);
  useEffect(() => { setItems(null); setPaged(false); void load(); }, [load]);
  return { items, titles, summary, next, err, paged, load };
}

function Poster({ title, size = 'sm' }: { title?: { name: string; poster: string | null } | null; size?: 'sm' | 'md' | 'lg' }) {
  return <span className={`cpa-poster is-${size}`} aria-hidden="true"><Clapperboard size={size === 'sm' ? 14 : 22} />{title?.poster && <img src={title.poster} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}</span>;
}
function Pill({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return <button type="button" className="cpa-pill" onClick={onClear}><Filter size={12} /> {children} <X size={13} aria-label="Clear this filter" /></button>;
}
function Tile({ n, text, tone, onClick, on }: { n: number; text: string; tone?: string; onClick?: () => void; on?: boolean }) {
  const inner = <><b>{n.toLocaleString()}</b> {text}</>;
  return onClick ? <button type="button" className={`cpa-tile is-link${tone ? ` is-${tone}` : ''}`} aria-pressed={!!on} onClick={onClick}>{inner}</button> : <span className="cpa-tile">{inner}</span>;
}
/** Splits a newest-first list into days, in the reader's time zone. */
function byDay<T extends { at: string }>(items: T[]): Array<[string, T[]]> {
  const out: Array<[string, T[]]> = [];
  for (const it of items) { const d = dayOf(it.at); if (out[out.length - 1]?.[0] === d) out[out.length - 1][1].push(it); else out.push([d, [it]]); }
  return out;
}
const Skeleton = () => <div className="cpa-log-skel" aria-hidden="true">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="cpa-skel" />)}</div>;

// ─── Audit log ───────────────────────────────────────────────────────────────

type Tone = 'plain' | 'ok' | 'warn' | 'danger';
/** What each action reads like after the person's name; {t} is who or what it was done to. */
const SAY: Record<string, [string, Tone, typeof KeyRound]> = {
  sign_in: ['signed in', 'plain', LogIn],
  sign_in_failed: ['was not signed in: wrong password', 'danger', ShieldAlert],
  account_created: ['created an account', 'ok', UserPlus],
  account_deleted: ['deleted their own account', 'danger', Trash2],
  data_exported: ['downloaded their own data', 'plain', Download],
  member_suspended: ['suspended {t}', 'danger', Ban],
  member_unsuspended: ['lifted the suspension on {t}', 'ok', Undo2],
  member_signed_out: ['signed {t} out everywhere', 'warn', LogOut],
  session_revoked: ['ended one session of {t}', 'warn', LogOut],
  member_profile_edited: ['edited the profile of {t}', 'warn', Pencil],
  member_exported: ['exported the data of {t}', 'warn', Download],
  member_deleted: ['deleted the account of {t}', 'danger', Trash2],
  member_verified: ['gave the blue tick to {t}', 'ok', BadgeCheck],
  member_unverified: ['removed the blue tick from {t}', 'warn', BadgeCheck],
  verification_declined: ['declined the blue-tick request of {t}', 'warn', BadgeCheck],
  member_note_added: ['wrote a private note on {t}', 'plain', StickyNote],
  member_note_removed: ['removed a private note on {t}', 'plain', StickyNote],
  members_exported: ['exported the member list', 'warn', Download],
  audit_exported: ['exported the audit log', 'warn', Download],
  activity_exported: ['exported the activity log', 'warn', Download],
  content_hidden: ['hid {t}', 'danger', EyeOff],
  content_restored: ['restored {t}', 'ok', Undo2],
  report_hide: ['hid {t} after a report', 'danger', Flag],
  report_dismiss: ['dismissed a report on {t}', 'plain', Flag],
  ai_community_paused: ['paused the AI crew', 'warn', Bot],
  ai_community_resumed: ['switched the AI crew back on', 'ok', Bot],
  crew_reviews_run: ['asked the AI crew to review {t}', 'plain', Bot],
  cache_purged: ['cleared the expired cache', 'plain', Sparkles],
  site_notice_set: ['posted a site-wide notice', 'warn', Megaphone],
  site_notice_cleared: ['took down the site-wide notice', 'plain', Megaphone],
};
const actorOf = (a: AuditItem) => (a.actorUsername ? `@${a.actorUsername}` : a.actorName || a.actor || (a.actorGone ? (a.detail.username ? `@${String(a.detail.username)}` : 'A deleted member') : 'Someone'));
function Sentence({ a }: { a: AuditItem }) {
  const say = SAY[a.action]?.[0] ?? `${a.category === 'admin' ? 'did' : 'had'} “${label(a.action)}”${a.target ? ' on {t}' : ''}`;
  const [head, tail] = say.split('{t}');
  return <><b>{actorOf(a)}</b> {head}{tail !== undefined && <b>{a.about?.label ?? a.target ?? 'someone'}</b>}{tail}{a.about?.title && a.about.kind !== 'title' ? <> on <b>{a.about.title.name}</b></> : null}</>;
}

function AuditDetail({ a, openMember, onFilter, toast, onChanged }: { a: AuditItem; openMember?: (id: string) => void; onFilter?: (f: { actor?: [string, string]; target?: [string, string] }) => void; toast?: (t: string) => void; onChanged?: () => void }) {
  const about = a.about;
  const filmId = about?.titleId ?? null;
  const facts = Object.entries(a.detail).filter(([, v]) => v !== null && v !== undefined && v !== '');
  const restore = async () => {
    try { await api('/admin/content/hide', 'POST', { type: about!.kind, id: about!.id, hidden: false }); toast?.(`${label(about!.kind)} restored`); onChanged?.(); } catch (e) { toast?.((e as Error).message); }
  };
  return (
    <div className="cpa-log-more">
      <dl>
        <div><dt>When</dt><dd>{fullDate(a.at)} <small>{ago(a.at)}</small></dd></div>
        <div><dt>By</dt><dd>{a.actorId && !a.actorGone && openMember ? <button type="button" className="cpa-link" onClick={() => openMember(a.actorId!)}>{a.actorName || actorOf(a)}</button> : actorOf(a)}{a.actor && <small>{a.actor}</small>}</dd></div>
        {about && about.kind !== 'title' && <div><dt>{about.kind === 'user' ? 'Member' : label(about.kind)}</dt><dd>{about.memberId && openMember ? <button type="button" className="cpa-link" onClick={() => openMember(about.memberId!)}>{about.label}</button> : about.label}{about.hidden && <small>Hidden now</small>}</dd></div>}
        {filmId && <div><dt>Film</dt><dd className="cpa-log-film"><Poster title={about?.title} /><a href={`/?title=${encodeURIComponent(filmId)}`} target="_blank" rel="noreferrer">{about?.title?.name ?? filmId}{about?.title?.year ? ` (${about.title.year})` : ''} <ExternalLink size={12} /></a></dd></div>}
        {facts.map(([k, v]) => {
          const change = typeof v === 'string' && v.includes(' → ') ? v.split(' → ') : null;
          return <div key={k}><dt>{fieldName(k)}</dt><dd>{change ? <span className="cpa-change"><del>{change[0] || 'empty'}</del><span aria-label="changed to">→</span><ins>{change.slice(1).join(' → ') || 'empty'}</ins></span> : typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>;
        })}
      </dl>
      {about?.excerpt && <blockquote>{about.excerpt}</blockquote>}
      <div className="cpa-log-acts">
        {onFilter && a.actorId && <button type="button" className="cpa-btn" onClick={() => onFilter({ actor: [a.actorId!, actorOf(a)] })}><Filter size={13} /> Only {actorOf(a)}</button>}
        {onFilter && a.target && <button type="button" className="cpa-btn" onClick={() => onFilter({ target: [a.target!, about?.label ?? a.target!] })}><Filter size={13} /> Everything done to {about?.label ?? a.target}</button>}
        {onChanged && about?.hidden && <ConfirmButton tone="ok" onConfirm={restore}><Undo2 size={13} /> Restore this {about.kind}</ConfirmButton>}
      </div>
      <p className="cpa-log-id">Entry {a.id}</p>
    </div>
  );
}

export function AuditRows({ items, openMember, onFilter, toast, onChanged, days }: { items: AuditItem[]; openMember?: (id: string) => void; onFilter?: Parameters<typeof AuditDetail>[0]['onFilter']; toast?: (t: string) => void; onChanged?: () => void; days?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return <p className="cpa-empty">Nothing logged yet. Sign-ins and admin actions appear here as they happen.</p>;
  const row = (a: AuditItem) => {
    const [, tone, Icon] = SAY[a.action] ?? ['', 'plain', KeyRound];
    const isOpen = open === a.id;
    return (
      <li key={a.id} className={isOpen ? 'is-open' : ''}>
        <button type="button" className="cpa-log-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : a.id)}>
          <span className={`cpa-log-ico is-${tone}`}><Icon size={15} /></span>
          <span className="cpa-log-txt"><span><Sentence a={a} /></span><small>{a.category === 'admin' ? 'Admin action' : 'Account'}{a.actor ? ` · ${a.actor}` : ''}</small></span>
          <time title={fullDate(a.at)} dateTime={a.at}>{days ? timeOf(a.at) : ago(a.at)}</time>
          <ChevronDown size={15} className="cpa-log-chev" />
        </button>
        {isOpen && <AuditDetail a={a} openMember={openMember} onFilter={onFilter} toast={toast} onChanged={onChanged} />}
      </li>
    );
  };
  if (!days) return <ul className="cpa-log">{items.map(row)}</ul>;
  return <>{byDay(items).map(([day, list]) => <section key={day + list[0].id} className="cpa-day"><h3>{day}</h3><ul className="cpa-log">{list.map(row)}</ul></section>)}</>;
}

export function AuditTab({ openMember, toast }: { openMember: (id: string) => void; toast: (t: string) => void }) {
  const [category, setCategory] = useState<'all' | 'account' | 'admin'>('all');
  const [range, setRange] = useState<Range>('30d');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState<[string, string] | null>(null);
  const [target, setTarget] = useState<[string, string] | null>(null);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState('');
  const qs = new URLSearchParams({ category, range, action, actor: actor?.[0] ?? '', target: target?.[0] ?? '', q: dq }).toString();
  const { items, summary, next, err, load } = useLog<AuditItem, AuditSummary>('/admin/audit', qs, 'Couldn’t load the audit log.');
  const exportCsv = async () => {
    setExporting(true); setNote('');
    try { await downloadFile(`/api/admin/audit/export.csv?${qs}`, `cinepulse-audit-${today()}.csv`); } catch (e) { setNote((e as Error).message); } finally { setExporting(false); }
  };
  const only = (a: string) => setAction((cur) => (cur === a ? '' : a));
  const filtered = !!(action || actor || target || dq || category !== 'all');
  return (
    <Card title="Audit log" icon={<KeyRound size={15} />} wide extra={
      <div className="cpa-filters">
        <Seg value={range} onChange={setRange} options={RANGES} />
        <label className="cpa-search"><Search size={14} /><input aria-label="Search the audit log" placeholder="Member, email or action" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <button type="button" className="cpa-btn is-ok" onClick={() => void exportCsv()} disabled={exporting}><Download size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}</button>
      </div>
    }>
      {note && <p className="cpa-empty" role="alert">{note}</p>}
      <div className="cpa-tiles">
        <Tile n={summary?.total ?? 0} text="entries" />
        <Tile n={summary?.adminActions ?? 0} text="admin actions" on={category === 'admin'} onClick={() => { setAction(''); setCategory((c) => (c === 'admin' ? 'all' : 'admin')); }} />
        <Tile n={summary?.signIns ?? 0} text="sign-ins" on={action === 'sign_in'} onClick={() => only('sign_in')} />
        <Tile n={summary?.failedSignIns ?? 0} text="failed sign-ins" tone={summary?.failedSignIns ? 'danger' : undefined} on={action === 'sign_in_failed'} onClick={() => only('sign_in_failed')} />
      </div>
      <div className="cpa-log-bar">
        <Seg value={category} onChange={(c) => { setCategory(c); setAction(''); }} options={[['all', 'Everything'], ['admin', 'Admin actions'], ['account', 'Accounts']]} />
        <select className="cpa-select" aria-label="Kind of action" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Every kind of action</option>
          {action && !summary?.actions.some((a) => a.action === action) && <option value={action}>{label(action)}</option>}
          {summary?.actions.map((a) => <option key={a.action} value={a.action}>{label(a.action)} ({a.n})</option>)}
        </select>
        {!!summary?.admins.length && (
          <select className="cpa-select" aria-label="Admin" value={actor && summary.admins.some((a) => a.id === actor[0]) ? actor[0] : ''} onChange={(e) => { const a = summary.admins.find((x) => x.id === e.target.value); setActor(a ? [a.id, a.name] : null); }}>
            <option value="">Every admin</option>
            {summary.admins.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.n})</option>)}
          </select>
        )}
        {actor && <Pill onClear={() => setActor(null)}>By {actor[1]}</Pill>}
        {target && <Pill onClear={() => setTarget(null)}>Done to {target[1]}</Pill>}
      </div>
      {err && !items ? <LoadFailed message={err} onRetry={() => void load()} /> : !items ? <Skeleton /> : !items.length && (filtered || range !== 'all')
        ? <p className="cpa-empty">No entries match these filters.</p>
        : <AuditRows items={items} days openMember={openMember} toast={toast} onChanged={() => void load()} onFilter={(f) => { if (f.actor) setActor(f.actor); if (f.target) setTarget(f.target); }} />}
      {err && items && <LoadFailed message={err} onRetry={() => void load(next ?? undefined)} />}
      {next && <button type="button" className="cpa-more" onClick={() => void load(next)}>Load older</button>}
      <p className="cpa-log-foot">Entries can’t be edited or removed from here, and are kept for 180 days. Exporting is logged too.</p>
    </Card>
  );
}

// ─── Activity ────────────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
/** The film an event is mainly about. */
const filmOf = (m: Record<string, unknown>) => str(m.titleId) ?? str(m.toTitleId) ?? str(m.likedTitleId) ?? str(m.fromTitleId);
const EVENT_ICON: Record<string, typeof Activity> = { chat_query: MessageCircle, search_submitted: Search, feedback_given: ThumbsUp, feedback_undo: Undo2, recommendation_boosted: Sparkles, recommendation_clicked: Sparkles };
const whoOf = (e: EventItem) => (e.username ? `@${e.username}` : e.name || (e.userId ? 'A deleted member' : 'A guest'));

function EventText({ e, titles }: { e: EventItem; titles: Titles }) {
  const film = (id: string | null) => <b>{(id && titles[id]?.name) || id || 'a film'}</b>;
  const main = film(filmOf(e.meta));
  switch (e.type) {
    case 'movie_opened': return <>opened {main}</>;
    case 'feedback_given': return <>marked {main} as “{label(String(e.meta.signal ?? 'seen'))}”</>;
    case 'feedback_undo': return <>took back their answer on {main}</>;
    case 'recommendation_clicked': return <>went from {film(str(e.meta.fromTitleId))} to {film(str(e.meta.toTitleId))}</>;
    case 'recommendation_boosted': return <>asked for more like {film(str(e.meta.likedTitleId))}</>;
    case 'watchlist_added': return <>saved {main}</>;
    case 'review_posted': return <>reviewed {main}</>;
    case 'prediction_submitted': return <>made a call on {main}</>;
    case 'search_submitted': return <>searched for <b>“{String(e.meta.query ?? '').slice(0, 60)}”</b></>;
    case 'chat_query': return <>asked the film assistant{filmOf(e.meta) ? <> about {main}</> : null}</>;
    default: return <>{label(e.type).toLowerCase()}{filmOf(e.meta) ? <>: {main}</> : null}</>;
  }
}
function eventNote(e: EventItem): string {
  const m = e.meta;
  const bits: string[] = [label(e.type)];
  if (str(m.tab) && m.tab !== 'overview') bits.push(`${label(String(m.tab))} tab`);
  if (str(m.reason)) bits.push(label(String(m.reason)));
  if (e.type === 'chat_query') {
    if (m.isNewThread) bits.push('new chat');
    if (typeof m.latencyMs === 'number') bits.push(`answered in ${(m.latencyMs / 1000).toFixed(1)}s`);
  }
  return bits.join(' · ');
}

type Grouped = EventItem & { times: number; first: string };
/** The same person doing the same thing to the same film again within half an hour is one line with a count. */
function grouped(items: EventItem[]): Grouped[] {
  const out: Grouped[] = [];
  for (const e of items) {
    const last = out[out.length - 1];
    if (last && last.type === e.type && last.userId === e.userId && !!filmOf(e.meta) && filmOf(last.meta) === filmOf(e.meta) && last.meta.tab === e.meta.tab && last.meta.signal === e.meta.signal
      && Date.parse(last.first) - Date.parse(e.at) < 30 * 60_000 && dayOf(last.at) === dayOf(e.at)) { last.times += 1; last.first = e.at; }
    else out.push({ ...e, times: 1, first: e.at });
  }
  return out;
}

/** One event and the film it is about: what happened, then that film's own numbers and who opened it. */
function FilmPanel({ event, filmId, titles, onClose, openMember, onFilter }: { event: Grouped | null; filmId: string | null; titles: Titles; onClose: () => void; openMember: (id: string) => void; onFilter: (f: { user?: [string, string]; title?: [string, string] }) => void }) {
  const [film, setFilm] = useState<Film | null>(null);
  const [err, setErr] = useState('');
  const close = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => { if (!filmId) return; setErr(''); api<Film>(`/admin/activity/title/${encodeURIComponent(filmId)}`).then(setFilm).catch((e) => setErr((e as Error).message)); }, [filmId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    return () => back?.focus?.({ preventScroll: true });
  }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const known = film ?? (filmId ? titles[filmId] : null);
  const name = known?.name ?? filmId ?? '';
  const facts = film ? [film.kind === 'tv' ? 'Series' : 'Film', film.releaseDate ? new Date(`${film.releaseDate}T00:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null, film.runtime ? `${film.runtime} min` : null, film.director ? `Directed by ${film.director}` : null].filter(Boolean).join(' · ') : '';
  const tab = event && str(event.meta.tab) && event.meta.tab !== 'overview' ? `&tab=${encodeURIComponent(String(event.meta.tab))}` : '';
  return (
    <div className="cpa-drawer-wrap" role="dialog" aria-modal="true" aria-label={filmId ? 'Film details' : 'Event details'} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="cpa-drawer">
        <button ref={close} type="button" className="cpa-x" onClick={onClose} aria-label="Close"><X size={18} /></button>
        {filmId && (
          <header className="cpa-film-head">
            <Poster title={known} size="lg" />
            <div>
              <h3>{name}</h3>
              <p>{facts || (err ? '' : 'Loading…')}</p>
              {!!film?.genres.length && <div className="cpa-badges">{film.genres.map((g) => <span key={g} className="cpa-tag">{g}</span>)}</div>}
              <div className="cpa-log-acts">
                <a className="cpa-btn is-ok" href={`/?title=${encodeURIComponent(filmId)}${tab}`} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open film page</a>
                <button type="button" className="cpa-btn" onClick={() => { onFilter({ title: [filmId, name] }); onClose(); }}><Filter size={13} /> All its activity</button>
              </div>
            </div>
          </header>
        )}
        {event && (
          <>
            <h4>What happened</h4>
            <div className="cpa-log-more is-flat">
              <p className="cpa-log-said"><b>{whoOf(event)}</b> <EventText e={event} titles={titles} />{event.times > 1 ? `, ${event.times} times` : ''}</p>
              <dl>
                <div><dt>When</dt><dd>{event.times > 1 ? `${dateOf(event.first)} to ${timeOf(event.at)}` : fullDate(event.at)} <small>{ago(event.at)}</small></dd></div>
                <div><dt>Who</dt><dd>{event.userId && event.name ? <button type="button" className="cpa-link" onClick={() => openMember(event.userId!)}>{event.name}</button> : event.userId ? 'A deleted member' : 'A visitor who isn’t signed in'}</dd></div>
                {Object.entries(event.meta).filter(([k, v]) => v !== null && v !== '' && k !== 'titleId' && k !== 'signal').map(([k, v]) => {
                  const other = typeof v === 'string' ? titles[v] : null;
                  return <div key={k}><dt>{fieldName(k)}</dt><dd>{other ? other.name : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : k === 'latencyMs' ? `${(Number(v) / 1000).toFixed(1)} seconds` : k === 'tab' || k === 'reason' ? label(String(v)) : typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>;
                })}
              </dl>
              {event.userId && <div className="cpa-log-acts"><button type="button" className="cpa-btn" onClick={() => { onFilter({ user: [event.userId!, whoOf(event)] }); onClose(); }}><Filter size={13} /> Everything {whoOf(event)} did</button></div>}
            </div>
          </>
        )}
        {filmId && (err ? <LoadFailed message={err} onRetry={load} /> : !film ? <div className="cpa-skel" style={{ marginTop: 18 }} /> : (
          <>
            <h4>This film on CinePulse</h4>
            <div className="cpa-stats is-plain">
              <span><b>{film.opens.day}</b> opens, 24 hours</span><span><b>{film.opens.week}</b> opens, 7 days</span><span><b>{film.opens.all}</b> opens, all time</span>
              <span><b>{film.saves}</b> saves</span><span><b>{film.reviews}</b> reviews</span><span><b>{film.hits} / {film.flops}</b> hit / flop calls</span>
            </div>
            <h4>Who opened it</h4>
            {film.people.length ? <ul className="cpa-mini">{film.people.map((p) => (
              <li key={p.id}><button type="button" className="cpa-who is-link" onClick={() => openMember(p.id)}><Avatar name={p.name} src={p.avatarUrl} /><span className="cpa-who-txt"><b>{p.name}</b><small>{p.opens === 1 ? 'Once' : `${p.opens} times`}</small></span></button><small>{ago(p.last)}</small></li>
            ))}</ul> : <p className="cpa-empty">No signed-in member has opened it yet.</p>}
            {film.opens.guests > 0 && <p className="cpa-empty">Plus {film.opens.guests} {film.opens.guests === 1 ? 'open' : 'opens'} by guests.</p>}
          </>
        ))}
      </aside>
    </div>
  );
}

export function ActivityTab({ openMember }: { openMember: (id: string) => void }) {
  const [type, setType] = useState('');
  const [range, setRange] = useState<Range>('7d');
  const [who, setWho] = useState<'' | 'members' | 'guests'>('');
  const [user, setUser] = useState<[string, string] | null>(null);
  const [title, setTitle] = useState<[string, string] | null>(null);
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 400);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState<{ event: Grouped | null; filmId: string | null } | null>(null);
  const qs = new URLSearchParams({ type, range, user: user?.[0] ?? who, title: title?.[0] ?? '', q: dq }).toString();
  const { items, titles, summary, next, err, paged, load } = useLog<EventItem, ActivitySummary>('/admin/activity', qs, 'Couldn’t load activity.');
  const rows = useMemo(() => byDay(grouped(items ?? [])), [items]);
  // Keeps itself current while it is on screen, unless older pages or a film are open.
  useEffect(() => {
    if (paged || open) return;
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30_000);
    return () => window.clearInterval(t);
  }, [paged, open, load]);
  const closePanel = useCallback(() => setOpen(null), []);
  const exportCsv = async () => {
    setExporting(true); setNote('');
    try { await downloadFile(`/api/admin/activity/export.csv?${qs}`, `cinepulse-activity-${today()}.csv`); } catch (e) { setNote((e as Error).message); } finally { setExporting(false); }
  };
  const allTitles = useMemo(() => ({ ...titles, ...Object.fromEntries((summary?.top ?? []).filter((t) => t.title).map((t) => [t.titleId, t.title!])) }), [titles, summary]);
  return (
    <>
      <Card title="Activity" icon={<Activity size={15} />} wide extra={
        <div className="cpa-filters">
          <Seg value={range} onChange={setRange} options={RANGES} />
          <label className="cpa-search"><Search size={14} /><input aria-label="Search activity" placeholder="Film or member" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <button type="button" className="cpa-btn is-ok" onClick={() => void exportCsv()} disabled={exporting}><Download size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}</button>
        </div>
      }>
        {note && <p className="cpa-empty" role="alert">{note}</p>}
        <div className="cpa-tiles">
          <Tile n={summary?.total ?? 0} text="events" />
          <Tile n={summary?.films ?? 0} text="different films" />
          <Tile n={summary?.members ?? 0} text="members active" on={who === 'members'} onClick={() => { setUser(null); setWho((w) => (w === 'members' ? '' : 'members')); }} />
          <Tile n={summary?.guestEvents ?? 0} text="events by guests" on={who === 'guests'} onClick={() => { setUser(null); setWho((w) => (w === 'guests' ? '' : 'guests')); }} />
        </div>
        {!!summary?.top.length && !title && (
          <div className="cpa-top">
            <h3>Most opened</h3>
            <ul>{summary.top.map((t) => (
              <li key={t.titleId}><button type="button" onClick={() => setOpen({ event: null, filmId: t.titleId })}><Poster title={t.title} size="md" /><b>{t.title?.name ?? t.titleId}</b><small>{t.opens} {t.opens === 1 ? 'open' : 'opens'}</small></button></li>
            ))}</ul>
          </div>
        )}
        <div className="cpa-log-bar">
          <div className="cpa-chips" role="group" aria-label="Kind of event">
            <button type="button" className={!type ? 'is-on' : ''} aria-pressed={!type} onClick={() => setType('')}>All</button>
            {summary?.types.map((c) => <button key={c.type} type="button" className={type === c.type ? 'is-on' : ''} aria-pressed={type === c.type} onClick={() => setType((t) => (t === c.type ? '' : c.type))}>{label(c.type)} <b>{c.n}</b></button>)}
          </div>
          {user && <Pill onClear={() => setUser(null)}>By {user[1]}</Pill>}
          {title && <Pill onClear={() => setTitle(null)}>{title[1]}</Pill>}
        </div>
        {err && !items ? <LoadFailed message={err} onRetry={() => void load()} /> : !items ? <Skeleton /> : !items.length ? <p className="cpa-empty">No activity matches these filters.</p> : rows.map(([day, list]) => (
          <section key={day + list[0].id} className="cpa-day">
            <h3>{day}</h3>
            <ul className="cpa-log">{list.map((e) => {
              const id = filmOf(e.meta);
              const Icon = EVENT_ICON[e.type] ?? Activity;
              return (
                <li key={e.id}>
                  <button type="button" className="cpa-log-row" aria-haspopup="dialog" onClick={() => setOpen({ event: e, filmId: id })}>
                    {id ? <Poster title={allTitles[id]} /> : <span className="cpa-log-ico"><Icon size={15} /></span>}
                    <span className="cpa-log-txt"><span><b>{whoOf(e)}</b> <EventText e={e} titles={allTitles} />{e.times > 1 && <em>{e.times}×</em>}</span><small>{eventNote(e)}</small></span>
                    <time title={fullDate(e.at)} dateTime={e.at}>{ago(e.at)}</time>
                  </button>
                </li>
              );
            })}</ul>
          </section>
        ))}
        {err && items && <LoadFailed message={err} onRetry={() => void load(next ?? undefined)} />}
        {next && <button type="button" className="cpa-more" onClick={() => void load(next)}>Load older</button>}
        <p className="cpa-log-foot"><Users size={12} /> Chat questions are counted, but what was asked is never stored.</p>
      </Card>
      {open && <FilmPanel key={(open.event?.id ?? '') + (open.filmId ?? '')} event={open.event} filmId={open.filmId} titles={allTitles} onClose={closePanel} openMember={(id) => { closePanel(); openMember(id); }} onFilter={(f) => { if (f.user) { setWho(''); setUser(f.user); } if (f.title) setTitle(f.title); }} />}
    </>
  );
}
