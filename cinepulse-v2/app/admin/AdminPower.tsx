'use client';
/** Admin console, part three: what needs attention, the blue-tick queue, growth, private notes and quick find. */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import Link from 'next/link';
import { ArrowDownRight, ArrowRight, ArrowUpRight, BadgeCheck, CalendarRange, Check, CircleAlert, ExternalLink, Filter, Inbox, Minus, RefreshCw, Search, StickyNote, Trash2, TriangleAlert, X } from 'lucide-react';
import { api } from '@/components/client';
import { VerifiedMark, refreshVerified } from '@/components/VerifiedBadge';
import { Avatar, Card, ConfirmButton, LoadFailed, Seg, Who, ago, dateOf, useDebounced } from './shared';

// ─── Needs attention ─────────────────────────────────────────────────────────
export type AttentionTab = 'verification' | 'system' | 'members' | 'content';
interface Attention {
  items: Array<{ key: string; tone: 'urgent' | 'warn' | 'info'; title: string; detail: string; tab?: AttentionTab; href?: string }>;
  counts: { reports: number; verification: number };
}

/** Loaded with the page, again after every admin action, and each minute while the tab is in view. */
export function useAttention(refreshKey: number, enabled: boolean) {
  const [attention, setAttention] = useState<Attention | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    api<Attention>('/admin/attention').then((a) => { setAttention(a); setError(''); }).catch((e) => setError((e as Error).message || 'Couldn’t check right now.'));
  }, []);
  useEffect(() => {
    if (!enabled) return;
    reload();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 60_000);
    return () => window.clearInterval(t);
  }, [reload, refreshKey, enabled]);
  return { attention, error, reload };
}

export function AttentionCard({ data, error, onRetry, goTab }: { data: Attention | null; error: string; onRetry: () => void; goTab: (t: AttentionTab) => void }) {
  if (error && !data) return <section className="cpa-attn"><LoadFailed message={error} onRetry={onRetry} /></section>;
  if (!data) return <div className="cpa-skel cpa-attn-skel" />;
  if (!data.items.length) return <section className="cpa-attn is-clear"><Check size={16} /><p><b>Nothing is waiting for you.</b> No open reports or verification requests.</p></section>;
  return (
    <section className="cpa-attn" aria-label="Needs attention">
      <h2><Inbox size={15} /> Needs attention <span className="cpa-dot-count">{data.items.length}</span></h2>
      <ul>
        {data.items.map((i, n) => {
          const body = <>{i.tone === 'urgent' ? <CircleAlert size={17} /> : <TriangleAlert size={17} />}<span><b>{i.title}</b><small>{i.detail}</small></span><ArrowRight size={15} className="cpa-attn-go" /></>;
          const style = { '--i': n } as CSSProperties;
          return (
            <li key={i.key} className={`is-${i.tone}`} style={style}>
              {i.href ? <Link href={i.href}>{body}</Link> : <button type="button" onClick={() => i.tab && goTab(i.tab)}>{body}</button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─── Verification ────────────────────────────────────────────────────────────
type View = 'pending' | 'verified' | 'decided';
interface VerificationItem {
  member: { id: string; username: string | null; name: string; email: string; avatarUrl: string | null; joinedAt: string; reviews: number; calls: number; followers: number; admin: boolean };
  verifiedAt?: string | null;
  request?: { id: string; categoryLabel: string; statement: string; link: string | null; status: string; recheck: boolean; createdAt: string; decidedAt: string | null; note: string | null; decidedBy: string | null };
}
interface VerificationData { view: View; counts: { pending: number; verified: number }; items: VerificationItem[] }
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

function Request({ item, onDone, openMember, toast }: { item: VerificationItem; onDone: () => void; openMember: (id: string) => void; toast: (t: string) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const { member: m, request: r } = item;
  if (!r) return null;
  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      await api(`/admin/verification/${encodeURIComponent(r.id)}`, 'POST', { approve, note });
      toast(approve ? `${m.name} is verified` : 'Request declined');
      if (approve) refreshVerified();
      onDone();
    } catch (e) { toast((e as Error).message); setBusy(false); }
  };
  return (
    <li className="cpa-req">
      <div className="cpa-req-head">
        <Who name={m.name} username={m.username} src={m.avatarUrl} onOpen={() => openMember(m.id)} />
        <div className="cpa-badges">
          <span className="cpa-tag is-account">{r.categoryLabel}</span>
          {r.recheck && <span className="cpa-tag is-admin">Name changed</span>}
          {r.status !== 'pending' && <span className={`cpa-tag ${r.status === 'approved' ? 'is-ok' : r.status === 'declined' ? 'is-danger' : ''}`}>{r.status}</span>}
        </div>
      </div>
      <p className="cpa-req-text">{r.statement}</p>
      {r.link && <a className="cpa-req-link" href={r.link} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={13} /> {hostOf(r.link)}</a>}
      <p className="cpa-dim cpa-small">Joined {ago(m.joinedAt)} · {m.followers} followers · {m.reviews} reviews · {m.calls} calls · asked {ago(r.createdAt)}</p>
      {r.status === 'pending' ? (
        <div className="cpa-row-actions">
          <input className="cpa-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Note (they see it if you decline)" aria-label={`Note for ${m.name}`} />
          <button type="button" className="cpa-btn is-ok" disabled={busy} onClick={() => void decide(true)}><BadgeCheck size={14} /> Approve</button>
          <ConfirmButton disabled={busy} onConfirm={() => decide(false)}><X size={14} /> Decline</ConfirmButton>
        </div>
      ) : <p className="cpa-dim cpa-small">{r.decidedAt ? `Settled ${dateOf(r.decidedAt)}` : ''}{r.decidedBy ? ` by ${r.decidedBy}` : ''}{r.note ? ` · “${r.note}”` : ''}</p>}
    </li>
  );
}

export function VerificationTab({ openMember, refreshKey, toast, onChanged }: { openMember: (id: string) => void; refreshKey: number; toast: (t: string) => void; onChanged: () => void }) {
  const [view, setView] = useState<View>('pending');
  const [data, setData] = useState<VerificationData | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    setErr('');
    try { setData(await api<VerificationData>(`/admin/verification?view=${view}`)); } catch (e) { setErr((e as Error).message); }
  }, [view]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const ready = data?.view === view ? data : null;
  const remove = async (id: string) => {
    try { await api(`/admin/members/${encodeURIComponent(id)}/verify`, 'POST', { verified: false }); toast('Blue tick removed'); refreshVerified(); onChanged(); }
    catch (e) { toast((e as Error).message); }
  };
  return (
    <Card title="Verification" icon={<BadgeCheck size={15} />} wide extra={
      <Seg value={view} onChange={setView} options={[['pending', `Waiting${data?.counts.pending ? ` (${data.counts.pending})` : ''}`], ['verified', `Verified${data?.counts.verified ? ` (${data.counts.verified})` : ''}`], ['decided', 'History']]} />
    }>
      <p className="cpa-dim cpa-small cpa-lede">The tick says CinePulse checked who this is. Members ask from their profile; you can also give it from any member’s panel. It comes off by itself when they change their name.</p>
      {err ? <LoadFailed message={err} onRetry={() => void load()} /> : !ready ? <div className="cpa-skel" /> : ready.items.length === 0 ? (
        <p className="cpa-empty">{view === 'pending' ? 'No requests waiting.' : view === 'verified' ? 'No one is verified yet.' : 'Nothing decided yet.'}</p>
      ) : view === 'verified' ? (
        <ul className="cpa-list is-tall">{ready.items.map(({ member: m, verifiedAt }) => (
          <li key={m.id}>
            <Who name={m.name} username={m.username} src={m.avatarUrl} onOpen={() => openMember(m.id)} />
            <span className="cpa-verified-row"><small className="cpa-dim">{verifiedAt ? `Verified ${ago(verifiedAt)}` : 'Verified'} · {m.followers} followers</small><ConfirmButton onConfirm={() => remove(m.id)}>Remove</ConfirmButton></span>
          </li>
        ))}</ul>
      ) : <ul className="cpa-reqs">{ready.items.map((i) => <Request key={i.request!.id} item={i} openMember={openMember} toast={toast} onDone={onChanged} />)}</ul>}
    </Card>
  );
}

// ─── Growth: this period against the last, the funnel, and who comes back ────
interface Growth {
  days: number;
  compare: Array<{ key: string; label: string; now: number; before: number | null; change: number | null }>;
  funnel: Array<{ key: string; label: string; n: number }>;
  retention: Array<{ from: string; to: string; size: number; weeks: number[] }>;
  trackedSince: string | null;
}
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function GrowthSection({ days, attempt }: { days: number; attempt: number }) {
  const [g, setG] = useState<Growth | null>(null);
  const [err, setErr] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    setG(null); setErr('');
    api<Growth>(`/admin/growth?days=${days}`).then((r) => { if (alive) setG(r); }).catch((e) => { if (alive) setErr((e as Error).message); });
    return () => { alive = false; };
  }, [days, attempt, again]);
  if (err) return <LoadFailed message={err} onRetry={() => setAgain((n) => n + 1)} />;
  const top = Math.max(1, ...(g?.funnel.map((f) => f.n) ?? []));
  const weeks = Math.max(1, ...(g?.retention.map((r) => r.weeks.length) ?? []));
  return (
    <div className="cpa-grid cpa-growth">
      <Card title={`Last ${days} days against the ${days} before`} icon={<CalendarRange size={15} />} wide>
        {!g ? <div className="cpa-skel" /> : (
          <ul className="cpa-deltas">{g.compare.map((c) => {
            const Icon = c.change === null || c.change === 0 ? Minus : c.change > 0 ? ArrowUpRight : ArrowDownRight;
            return (
              <li key={c.key}>
                <span>{c.label}</span><b>{c.now.toLocaleString()}</b>
                <small className={c.change === null || c.change === 0 ? '' : c.change > 0 ? 'is-up' : 'is-down'}>
                  <Icon size={13} /> {c.change !== null ? `${c.change > 0 ? '+' : ''}${c.change}% (was ${c.before!.toLocaleString()})` : c.before === null ? 'No earlier data yet' : 'None the period before'}
                </small>
              </li>
            );
          })}</ul>
        )}
      </Card>
      <Card title="From visit to regular" icon={<Filter size={15} />}>
        {!g ? <div className="cpa-skel" /> : (
          <ol className="cpa-funnel">{g.funnel.map((f, i) => {
            const prev = i ? g.funnel[i - 1].n : 0;
            // "Came back" is counted from everyone who joined, not only from those who did something.
            const base = f.key === 'returned' ? g.funnel.find((x) => x.key === 'joined')!.n : prev;
            return (
              <li key={f.key} title={`${f.label}: ${f.n.toLocaleString()}`}>
                <span>{f.label}</span><b>{f.n.toLocaleString()}</b>
                <i style={{ '--w': `${(f.n / top) * 100}%` } as CSSProperties} />
                <small>{i === 0 ? 'Different browsers in this period' : base > 0 ? `${Math.round((f.n / base) * 100)}% of ${f.key === 'joined' ? 'visitors' : 'new members'}` : '–'}</small>
              </li>
            );
          })}</ol>
        )}
      </Card>
      <Card title="Visitors who come back" icon={<RefreshCw size={15} />}>
        {!g ? <div className="cpa-skel" /> : g.retention.length === 0 ? <p className="cpa-empty">No visits recorded in the last six weeks.</p> : (
          <div className="cpa-table-wrap">
            <table className="cpa-cohort">
              <caption className="sr-only">Share of each week’s first-time visitors who returned in later weeks</caption>
              <thead><tr><th scope="col">First came</th><th scope="col">People</th>{Array.from({ length: weeks }, (_, w) => <th key={w} scope="col">{w === 0 ? 'Week 1' : w + 1}</th>)}</tr></thead>
              <tbody>{g.retention.map((r) => (
                <tr key={r.from}>
                  <th scope="row">{shortDay(r.from)}</th><td>{r.size.toLocaleString()}</td>
                  {Array.from({ length: weeks }, (_, w) => w < r.weeks.length
                    ? <td key={w} className={`is-cell${r.weeks[w] >= 55 ? ' is-strong' : ''}`} style={{ '--v': r.weeks[w] / 100 } as CSSProperties} title={`${r.weeks[w]}% of the ${r.size} people who first came in the week of ${shortDay(r.from)} visited in week ${w + 1}`}>{r.weeks[w]}%</td>
                    : <td key={w} aria-hidden="true" />)}
                </tr>
              ))}</tbody>
            </table>
            {g.trackedSince && <p className="cpa-dim cpa-small">Counted by browser. Visits recorded since {shortDay(g.trackedSince)}.</p>}
          </div>
        )}
      </Card>
    </div>
  );
}

// ─── Private notes in the member panel ───────────────────────────────────────
interface Note { id: string; author: string; body: string; at: string }
export function MemberNotes({ id, toast }: { id: string; toast: (t: string) => void }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/admin/members/${encodeURIComponent(id)}/notes`;
  useEffect(() => {
    let alive = true;
    api<{ notes: Note[] }>(path).then((r) => { if (alive) setNotes(r.notes); }).catch(() => {});
    return () => { alive = false; };
  }, [path]);
  const run = async (work: () => Promise<{ notes: Note[] }>) => {
    setBusy(true);
    try { setNotes((await work()).notes); return true; } catch (e) { toast((e as Error).message); return false; } finally { setBusy(false); }
  };
  return (
    <>
      <h4><StickyNote size={13} /> Admin notes</h4>
      <div className="cpa-note-new">
        <textarea className="cpa-input cpa-textarea" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Only admins see this" aria-label="New admin note" />
        <button type="button" className="cpa-btn" disabled={busy || !text.trim()} onClick={() => void run(() => api(path, 'POST', { body: text })).then((ok) => ok && setText(''))}>Add note</button>
      </div>
      {!!notes?.length && <ul className="cpa-mini">{notes.map((n) => (
        <li key={n.id}>
          <div><p className="cpa-note">{n.body}</p><small>{n.author} · {dateOf(n.at)}</small></div>
          <button type="button" className="cpa-icon-btn" disabled={busy} aria-label="Delete note" onClick={() => void run(() => api(`${path}/${encodeURIComponent(n.id)}`, 'DELETE'))}><Trash2 size={14} /></button>
        </li>
      ))}</ul>}
    </>
  );
}

// ─── Quick find (Ctrl K) ─────────────────────────────────────────────────────
interface Found { id: string; name: string; username: string | null; email: string; avatarUrl: string | null; suspended: boolean; verified: boolean }
const TOOLS: Array<[string, string]> = [['/admin/reports', 'Reports'], ['/admin/announce', 'Announce'], ['/admin/demo-crowd', 'Demo crowd'], ['/admin/ai-community', 'AI community']];

export function QuickFind<T extends string>({ onClose, openMember, goTab, tabs }: { onClose: () => void; openMember: (id: string) => void; goTab: (t: T) => void; tabs: Array<[T, string]> }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 200);
  const [members, setMembers] = useState<Found[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    input.current?.focus();
    return () => { if (back.current instanceof HTMLElement && document.contains(back.current)) back.current.focus(); };
  }, []);
  useEffect(() => {
    if (dq.length < 2) { setMembers([]); return; }
    let alive = true;
    api<{ members: Found[] }>(`/admin/members?q=${encodeURIComponent(dq.replace(/^@/, ''))}&limit=6`).then((r) => { if (alive) setMembers(r.members); }).catch(() => { if (alive) setMembers([]); });
    return () => { alive = false; };
  }, [dq]);
  const needle = q.trim().toLowerCase();
  const results = useMemo(() => [
    ...tabs.filter(([, l]) => l.toLowerCase().includes(needle)).map(([id, l]) => ({ key: `t-${id}`, group: 'Go to', label: l, run: () => goTab(id) })),
    ...TOOLS.filter(([, l]) => l.toLowerCase().includes(needle)).map(([href, l]) => ({ key: href, group: 'Go to', label: l, run: () => { window.location.href = href; } })),
    ...members.map((m) => ({ key: m.id, group: 'Members', label: m.name, member: m, run: () => openMember(m.id) })),
  ] as Array<{ key: string; group: string; label: string; member?: Found; run: () => void }>, [tabs, needle, members, goTab, openMember]);
  const at = Math.min(active, Math.max(0, results.length - 1));
  const pick = (i: number) => { const r = results[i]; if (r) { onClose(); r.run(); } };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (results.length) setActive((at + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(at); }
    else if (e.key === 'Tab') e.preventDefault(); // one field: focus stays in the dialog
  };
  return (
    <div className="cpa-find-wrap" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="cpa-find" role="dialog" aria-modal="true" aria-label="Quick find" onKeyDown={onKey}>
        <label><Search size={17} />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} placeholder="A member, or a section" role="combobox" aria-expanded="true" aria-controls="cpa-find-list" aria-activedescendant={results[at] ? `cpa-find-${at}` : undefined} aria-label="Find a member or a section" autoComplete="off" spellCheck={false} />
          <kbd className="cpa-kbd">Esc</kbd>
        </label>
        <ul id="cpa-find-list" role="listbox" aria-label="Results">
          {results.map((r, i) => (
            <li key={r.key} id={`cpa-find-${i}`} role="option" aria-selected={i === at} className={i === at ? 'is-on' : ''} onPointerMove={() => setActive(i)} onClick={() => pick(i)}>
              {r.member ? <Avatar name={r.member.name} src={r.member.avatarUrl} /> : <ArrowRight size={15} />}
              <span><b>{r.label}{r.member?.verified && <VerifiedMark size={13} />}</b>{r.member && <small>{r.member.username ? `@${r.member.username} · ` : ''}{r.member.email}</small>}</span>
              {r.member?.suspended ? <em className="cpa-tag is-danger">Suspended</em> : <em className="cpa-dim">{r.group}</em>}
            </li>
          ))}
        </ul>
        {!results.length && <p className="cpa-empty" role="status">Nothing matches “{q.trim()}”.</p>}
      </div>
    </div>
  );
}
