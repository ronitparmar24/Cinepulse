'use client';
/**
 * Admin console (admins only): Overview, Members, Content, Audit log, Activity.
 * Class names use the `cpa-` prefix: names starting with `ad-` are hidden by ad blockers and
 * Edge's tracking prevention, which is why the first version showed only its number cards.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity, ArrowLeft, BadgeCheck, Ban, Bot, Download, Eye, EyeOff, FileText, Flag, KeyRound, Laptop, LogOut, Mail, MessageSquare,
  Pause, Play, RefreshCw, Search, Shield, ShieldCheck, Smartphone, Tablet, TrendingUp, UserCheck, UserPlus, Users, X, Zap,
} from 'lucide-react';
import { api } from '@/components/client';
import './admin-console.css';
import { DataTab, InsightsTab, MemberMore, SystemTab } from './AdminMore';
import { AttentionCard, MemberNotes, QuickFind, VerificationTab, useAttention, type AttentionTab } from './AdminPower';
import { Avatar, Card, ConfirmButton, DeviceIcon, LoadFailed, Seg, Who, ago, dateOf, downloadFile, label, span, useDebounced } from './shared';
import { VerifiedMark, refreshVerified } from '@/components/VerifiedBadge';

// ─── Types ───────────────────────────────────────────────────────────────────
interface Overview {
  generatedAt: string; partial?: string[];
  kpis: { members: number; newToday: number; newWeek: number; liveNow: number; liveSignedIn: number; liveInApp: number; visitorsToday: number; installs: number; installsWeek: number; forecasts24h: number; reviews24h: number; follows24h: number };
  trend: Array<{ day: string; visitors: number; signups: number }>;
  live: Array<{ visitor: string; userId: string | null; name: string | null; username: string | null; avatarUrl: string | null; path: string; view: string | null; device: string; platform: string | null; inApp: boolean; since: number; lastSeen: number; active: boolean }>;
  installs: Array<{ visitor: string; userId: string | null; name: string | null; username: string | null; platform: string | null; device: string; source: string; installedAt: number; opens: number }>;
  signups: Array<{ id: string; name: string; username: string | null; email: string; createdAt: string; google: boolean }>;
  audit: AuditItem[];
  activityCounts: Array<{ type: string; n: number }>;
}
interface AuditItem { id: string; category: string; action: string; actor: string | null; target: string | null; detail?: Record<string, unknown>; at: string }
interface Member { id: string; name: string; username: string | null; email: string; avatarUrl: string | null; createdAt: string; google: boolean; suspended: boolean; verified: boolean; reviews: number; calls: number; followers: number; lastSeen: number | null; admin: boolean }
interface MemberDetail {
  id: string; name: string; username: string | null; email: string; avatarUrl: string | null; bio: string; region: string | null; createdAt: string; visibility: string; google: boolean; isAi: boolean; isDemo: boolean; admin: boolean; verified: boolean; verifiedAt: string | null;
  suspended: { at: string; reason: string | null } | null;
  counts: { reviews: number; calls: number; library: number; followers: number; following: number; sessions: number };
  reviews: Array<{ id: string; titleId: string; titleName: string; rating: number | null; kind: string; body: string; hidden: boolean; createdAt: string }>;
  calls: Array<{ titleId: string; choice: string; confidence: number; createdAt: string }>;
  audit: AuditItem[];
  devices: Array<{ device: string; platform: string | null; inApp: boolean; view: string | null; firstSeen: number; lastSeen: number; pings: number }>;
  installs: Array<{ platform: string | null; device: string; source: string; installedAt: number; opens: number }>;
}
interface ContentItem { id: string; userId: string; name: string; username: string | null; isAi: boolean; body: string; hidden: boolean; createdAt: string; reports: number; titleName: string | null; rating: number | null; kind: string | null; deleted: boolean }
interface EventItem { id: string; type: string; userId: string | null; username: string | null; meta: Record<string, unknown>; at: string }
type Tab = 'overview' | 'insights' | 'members' | 'verification' | 'content' | 'data' | 'audit' | 'activity' | 'system';

function Trend({ data }: { data: Overview['trend'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => Math.max(d.visitors, d.signups)));
  const w = 1000, h = 190, pad = 20;
  const step = (w - pad * 2) / Math.max(1, data.length - 1);
  const bw = Math.min(28, step * 0.6);
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2);
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${pad + i * step},${y(d.signups)}`).join(' ');
  const hd = hover !== null ? data[hover] : null;
  return (
    <div className="cpa-trend" onMouseLeave={() => setHover(null)}>
      {hd && (
        <div className="cpa-tip" style={{ left: `${Math.min(86, Math.max(14, ((pad + hover! * step) / w) * 100))}%` }}>
          <b>{new Date(hd.day + 'T00:00:00Z').toLocaleDateString([], { day: 'numeric', month: 'short' })}</b>
          <span><i className="is-bar" /> {hd.visitors} visitors</span>
          <span><i className="is-line" /> {hd.signups} sign-ups</span>
        </div>
      )}
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Visitors and sign-ups per day">
        {data.map((d, i) => {
          const bh = (d.visitors / max) * (h - pad * 2);
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onPointerDown={() => setHover((cur) => (cur === i ? null : i))}>
              <rect className="cpa-hit" x={pad + i * step - step / 2} y={0} width={step} height={h} />
              <rect className={`cpa-bar${hover === i ? ' is-hot' : ''}`} x={pad + i * step - bw / 2} y={h - pad - bh} width={bw} height={Math.max(1, bh)} rx={4} style={{ '--i': i } as CSSProperties} />
            </g>
          );
        })}
        <path className="cpa-line" d={line} />
        {data.map((d, i) => <circle key={d.day} className={`cpa-dot${hover === i ? ' is-hot' : ''}`} cx={pad + i * step} cy={y(d.signups)} r={hover === i ? 5 : 3} />)}
      </svg>
      <div className="cpa-axis"><span>{data[0]?.day.slice(5)}</span><span>Today</span></div>
    </div>
  );
}

// ─── Member drawer ───────────────────────────────────────────────────────────
function MemberDrawer({ id, onClose, onChanged, toast, openMember }: { id: string; onClose: () => void; onChanged: () => void; toast: (t: string) => void; openMember: (id: string) => void }) {
  const [m, setM] = useState<MemberDetail | null>(null);
  const [err, setErr] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api<MemberDetail>(`/admin/members/${encodeURIComponent(id)}`).then(setM).catch((e) => setErr((e as Error).message)); }, [id]);
  useEffect(() => { setM(null); setErr(''); load(); }, [load]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);

  const act = async (path: string, body?: unknown, done?: string) => {
    setBusy(true);
    try { await api(`/admin/members/${encodeURIComponent(id)}/${path}`, 'POST', body); toast(done || 'Done'); load(); onChanged(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const hideReview = async (rid: string, hidden: boolean) => {
    try { await api('/admin/content/hide', 'POST', { type: 'review', id: rid, hidden }); toast(hidden ? 'Review hidden' : 'Review restored'); load(); } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="cpa-drawer-wrap" role="dialog" aria-label="Member details" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="cpa-drawer">
        <button type="button" className="cpa-x" onClick={onClose} aria-label="Close"><X size={18} /></button>
        {err ? <p className="cpa-empty">{err}</p> : !m ? <div className="cpa-skel" style={{ height: 260 }} /> : (
          <>
            <header className="cpa-dhead">
              <Avatar name={m.name} src={m.avatarUrl} />
              <div>
                <h3>{m.name}{m.verified && <VerifiedMark size={18} />}</h3>
                <p>{m.username ? <a href={`/u/${m.username}`} target="_blank" rel="noreferrer">@{m.username}</a> : 'No username'} · {m.email}</p>
                <div className="cpa-badges">
                  {m.admin && <span className="cpa-tag is-admin">Admin</span>}
                  {m.isAi && <span className="cpa-tag is-event">AI persona</span>}
                  {m.isDemo && <span className="cpa-tag is-event">Demo</span>}
                  {m.suspended ? <span className="cpa-tag is-danger">Suspended</span> : <span className="cpa-tag is-ok">Active</span>}
                  <span className="cpa-tag">{m.google ? 'Google' : 'Email'} sign-in</span>
                  <span className="cpa-tag">Joined {dateOf(m.createdAt)}</span>
                  {m.verified && <span className="cpa-tag is-account">Verified{m.verifiedAt ? ` ${ago(m.verifiedAt)}` : ''}</span>}
                </div>
              </div>
            </header>
            {m.suspended && <p className="cpa-warn">Suspended {ago(m.suspended.at)}{m.suspended.reason ? `: ${m.suspended.reason}` : ''}.</p>}
            {m.bio && <p className="cpa-bio">{m.bio}</p>}
            <div className="cpa-stats">
              {Object.entries(m.counts).map(([k, v]) => <span key={k}><b>{v}</b>{k === 'sessions' ? 'active sessions' : k}</span>)}
            </div>

            {!m.admin && (
              <div className="cpa-actions">
                {m.suspended ? (
                  <ConfirmButton tone="ok" disabled={busy} onConfirm={() => act('unsuspend', undefined, 'Suspension lifted')}><UserCheck size={14} /> Lift suspension</ConfirmButton>
                ) : (
                  <>
                    <input className="cpa-input" placeholder="Reason (optional, logged)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
                    <ConfirmButton disabled={busy} onConfirm={() => act('suspend', { reason }, 'Member suspended and signed out')}><Ban size={14} /> Suspend</ConfirmButton>
                  </>
                )}
                <ConfirmButton tone="plain" disabled={busy || m.counts.sessions === 0} onConfirm={() => act('signout', undefined, 'Signed out of every device')}><LogOut size={14} /> Sign out everywhere</ConfirmButton>
              </div>
            )}

            <MemberMore id={m.id} member={{ name: m.name, username: m.username, bio: m.bio, email: m.email }} isAdmin={m.admin} sample={m.isAi || m.isDemo} toast={toast} onChanged={() => { load(); onChanged(); }} onDeleted={() => { onChanged(); onClose(); }} openMember={openMember} />

            <MemberNotes id={m.id} toast={toast} />

            <h4>Devices</h4>
            {m.devices.length ? <ul className="cpa-mini">{m.devices.map((d, i) => <li key={i}><span className="cpa-dev"><DeviceIcon device={d.device} /> {d.platform || label(d.device)}{d.inApp && <em>App</em>}</span><small>last seen {ago(d.lastSeen)} · on {d.view ? label(d.view) : 'site'}</small></li>)}</ul> : <p className="cpa-empty">No visits recorded since tracking began.</p>}
            {m.installs.length > 0 && (<><h4>App installs</h4><ul className="cpa-mini">{m.installs.map((x, i) => <li key={i}><span className="cpa-dev"><DeviceIcon device={x.device} /> {x.platform || label(x.device)}</span><small>{ago(x.installedAt)} · {x.opens} opens</small></li>)}</ul></>)}

            <h4>Reviews</h4>
            {m.reviews.length ? <ul className="cpa-mini">{m.reviews.map((r) => (
              <li key={r.id} className={r.hidden ? 'is-hidden' : ''}>
                <div><b>{r.titleName}</b>{r.rating ? ` · ${r.rating}★` : ''} <small>{ago(r.createdAt)}</small><p>{r.body}</p></div>
                <button type="button" className="cpa-icon-btn" onClick={() => void hideReview(r.id, !r.hidden)} title={r.hidden ? 'Restore' : 'Hide'}>{r.hidden ? <Eye size={14} /> : <EyeOff size={14} />}</button>
              </li>
            ))}</ul> : <p className="cpa-empty">No reviews.</p>}

            <h4>Recent calls</h4>
            {m.calls.length ? <ul className="cpa-mini">{m.calls.map((c, i) => <li key={i}><span><b className={c.choice === 'hit' ? 'is-hit' : 'is-flop'}>{label(c.choice)}</b> · <code>{c.titleId}</code> · {c.confidence}%</span><small>{ago(c.createdAt)}</small></li>)}</ul> : <p className="cpa-empty">No calls.</p>}

            <h4>Audit trail</h4>
            {m.audit.length ? <ul className="cpa-mini">{m.audit.map((a) => <li key={a.id}><span><span className={`cpa-tag is-${a.category}`}>{a.category}</span> {label(a.action)}{a.actor && a.category === 'admin' ? <small> by {a.actor}</small> : null}</span><small>{dateOf(a.at)}</small></li>)}</ul> : <p className="cpa-empty">Nothing logged for this member yet.</p>}
          </>
        )}
      </aside>
    </div>
  );
}

// ─── Tabs ────────────────────────────────────────────────────────────────────
function OverviewTab({ data, attention, days, setDays, openMember, goTab }: { data: Overview | null; attention: ReactNode; days: number; setDays: (d: number) => void; openMember: (id: string) => void; goTab: (t: Tab) => void }) {
  const k = data?.kpis;
  const kpis: Array<{ key: string; label: string; value?: number; sub: string; icon: ReactNode; tone: string; to?: Tab; live?: boolean }> = [
    { key: 'live', label: 'Live now', value: k?.liveNow, sub: k ? `${k.liveSignedIn} signed in · ${k.liveInApp} in the app` : '', icon: <Zap size={15} />, tone: 'mint', live: true },
    { key: 'today', label: 'Visitors today', value: k?.visitorsToday, sub: 'Unique browsers', icon: <Activity size={15} />, tone: 'sky', to: 'activity' },
    { key: 'members', label: 'Members', value: k?.members, sub: k ? `+${k.newToday} today · +${k.newWeek} this week` : '', icon: <Users size={15} />, tone: 'violet', to: 'members' },
    { key: 'installs', label: 'App installs', value: k?.installs, sub: k ? `+${k.installsWeek} this week` : '', icon: <Download size={15} />, tone: 'amber' },
    { key: 'calls', label: 'Calls (24h)', value: k?.forecasts24h, sub: 'Hit / flop forecasts', icon: <TrendingUp size={15} />, tone: 'mint', to: 'activity' },
    { key: 'reviews', label: 'Reviews (24h)', value: k?.reviews24h, sub: `${k?.follows24h ?? 0} new follows`, icon: <MessageSquare size={15} />, tone: 'rose', to: 'content' },
  ];
  return (
    <>
      {attention}
      <div className="cpa-kpis">
        {kpis.map((x, i) => {
          const body = (<><span className="cpa-kpi-label">{x.live && <i className="cpa-pulse" aria-hidden="true" />}{x.icon}{x.label}</span><b>{x.value === undefined ? '–' : x.value.toLocaleString()}</b><small>{x.sub}</small></>);
          return x.to
            ? <button key={x.key} type="button" className={`cpa-kpi is-${x.tone} is-link`} style={{ '--i': i } as CSSProperties} onClick={() => goTab(x.to!)}>{body}</button>
            : <div key={x.key} className={`cpa-kpi is-${x.tone}`} style={{ '--i': i } as CSSProperties}>{body}</div>;
        })}
      </div>
      <div className="cpa-grid">
        <Card title="Visitors and sign-ups" icon={<TrendingUp size={15} />} wide extra={<Seg value={String(days) as '7' | '14' | '30'} onChange={(v) => setDays(Number(v))} options={[['7', '7 days'], ['14', '14 days'], ['30', '30 days']]} />}>
          {data ? <Trend data={data.trend} /> : <div className="cpa-skel" />}
        </Card>
        <Card title="Live now" icon={<Zap size={15} />} wide extra={<span className="cpa-count">{data?.live.filter((l) => l.active).length ?? 0} active · last 15 min</span>}>
          {!data ? <div className="cpa-skel" /> : data.live.length === 0 ? <p className="cpa-empty">No one on the site in the last 15 minutes.</p> : (
            <div className="cpa-table-wrap"><table className="cpa-table">
              <thead><tr><th>Who</th><th>Where</th><th>Device</th><th>On site</th><th>Seen</th></tr></thead>
              <tbody>{data.live.map((l) => (
                <tr key={l.visitor + l.since} className={l.active ? 'is-active' : ''}>
                  <td><Who name={l.name} username={l.username} src={l.avatarUrl} sub={l.username ? `@${l.username}` : `Guest #${l.visitor}`} onOpen={l.userId ? () => openMember(l.userId!) : undefined} /></td>
                  <td><code>{l.view ? label(l.view) : l.path}</code></td>
                  <td><span className="cpa-dev"><DeviceIcon device={l.device} /> {l.platform || label(l.device)}{l.inApp && <em>App</em>}</span></td>
                  <td>{span(l.since, l.lastSeen)}</td>
                  <td>{l.active ? <span className="cpa-on"><i /> Now</span> : ago(l.lastSeen)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
        <Card title="App installs" icon={<Download size={15} />} extra={<span className="cpa-count">{data?.kpis.installs ?? 0} total</span>}>
          {!data ? <div className="cpa-skel" /> : data.installs.length === 0 ? <p className="cpa-empty">No installs yet. They appear when someone installs CinePulse or opens the installed app.</p> : (
            <ul className="cpa-list">{data.installs.map((a) => (
              <li key={a.visitor + a.installedAt}><Who name={a.name} username={a.username} sub={a.username ? `@${a.username}` : `Guest #${a.visitor}`} onOpen={a.userId ? () => openMember(a.userId!) : undefined} /><span className="cpa-meta"><span className="cpa-dev"><DeviceIcon device={a.device} /> {a.platform || label(a.device)}</span><small>{ago(a.installedAt)} · {a.opens} open{a.opens === 1 ? '' : 's'}</small></span></li>
            ))}</ul>
          )}
        </Card>
        <Card title="Newest members" icon={<UserPlus size={15} />} extra={<button type="button" className="cpa-link" onClick={() => goTab('members')}>All members →</button>}>
          {!data ? <div className="cpa-skel" /> : (
            <ul className="cpa-list">{data.signups.slice(0, 10).map((u) => (
              <li key={u.id}><Who name={u.name} username={u.username} onOpen={() => openMember(u.id)} /><span className="cpa-meta"><small className="cpa-email">{u.email}</small><small>{u.google ? 'Google' : 'Email'} · {ago(u.createdAt)}</small></span></li>
            ))}</ul>
          )}
        </Card>
        <Card title="Latest audit entries" icon={<KeyRound size={15} />} wide extra={<button type="button" className="cpa-link" onClick={() => goTab('audit')}>Full audit log →</button>}>
          {!data ? <div className="cpa-skel" /> : <AuditRows items={data.audit.slice(0, 8)} />}
        </Card>
      </div>
    </>
  );
}

function AuditRows({ items, onActor }: { items: AuditItem[]; onActor?: (a: AuditItem) => void }) {
  if (!items.length) return <p className="cpa-empty">Nothing logged yet. Sign-ins and admin actions appear here as they happen.</p>;
  return (
    <ul className="cpa-audit">{items.map((a) => (
      <li key={a.id}>
        <span className={`cpa-tag is-${a.category}`}>{a.category === 'admin' ? 'Admin' : 'Account'}</span>
        <b>{label(a.action)}</b>
        <span className="cpa-audit-who">{onActor && a.target?.startsWith('user:') ? <button type="button" className="cpa-link" onClick={() => onActor(a)}>{a.actor || 'Unknown'}</button> : a.actor || 'Unknown'}{a.target ? <> → <code>{a.target}</code></> : null}{a.detail && Object.keys(a.detail).length ? <small> {Object.entries(a.detail).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</small> : null}</span>
        <time title={dateOf(a.at)}>{ago(a.at)}</time>
      </li>
    ))}</ul>
  );
}

const BULK_MAX = 50; // matches lib/adminPower.ts
function MembersTab({ openMember, refreshKey, toast, onChanged }: { openMember: (id: string) => void; refreshKey: number; toast: (t: string) => void; onChanged: () => void }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'new' | 'active' | 'reviews' | 'followers'>('new');
  const [status, setStatus] = useState<'all' | 'verified' | 'suspended' | 'google'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [rows, setRows] = useState<Member[] | null>(null);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const dq = useDebounced(q);
  const filter = `q=${encodeURIComponent(dq)}&sort=${sort}&status=${status}`;
  const load = useCallback(async (offset = 0) => {
    setErr('');
    try {
      const r = await api<{ members: Member[]; total: number; hasMore: boolean }>(`/admin/members?${filter}&offset=${offset}`);
      setRows((prev) => (offset ? [...(prev ?? []), ...r.members] : r.members));
      setTotal(r.total); setMore(r.hasMore);
    } catch (e) { setErr((e as Error).message || 'Couldn’t load members.'); }
  }, [filter]);
  useEffect(() => { void load(0); }, [load, refreshKey]);
  useEffect(() => { setPicked(new Set()); }, [filter]);
  const toggle = (id: string) => setPicked((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const all = (rows ?? []).slice(0, BULK_MAX);
  const allPicked = all.length > 0 && all.every((m) => picked.has(m.id));
  const bulk = async (action: string, done: string) => {
    setBusy(true);
    try {
      const r = await api<{ done: number; failed: Array<{ id: string; error: string }> }>('/admin/members/bulk', 'POST', { action, ids: [...picked] });
      toast(`${done}: ${r.done}${r.failed.length ? `. ${r.failed.length} skipped: ${r.failed[0].error}` : ''}`);
      setPicked(new Set(r.failed.map((f) => f.id)));
      if (action === 'verify' || action === 'unverify') refreshVerified();
      onChanged();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const exportCsv = async () => {
    setBusy(true);
    try { await downloadFile(`/api/admin/members/export.csv?${filter}`, `cinepulse-members-${new Date().toISOString().slice(0, 10)}.csv`); toast('Export downloaded (logged in the audit log)'); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Card title={`Members (${total.toLocaleString()})`} icon={<Users size={15} />} wide extra={
      <div className="cpa-filters">
        <label className="cpa-search"><Search size={14} /><input placeholder="Name, @username or email" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <Seg value={status} onChange={setStatus} options={[['all', 'All'], ['verified', 'Verified'], ['suspended', 'Suspended'], ['google', 'Google']]} />
        <select className="cpa-select" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort members">
          <option value="new">Newest</option><option value="active">Recently active</option><option value="reviews">Most reviews</option><option value="followers">Most followers</option>
        </select>
        <button type="button" className="cpa-btn" onClick={() => void exportCsv()} disabled={busy}><Download size={14} /> CSV</button>
      </div>
    }>
      {err ? <LoadFailed message={err} onRetry={() => void load(0)} /> : !rows ? <div className="cpa-skel" /> : rows.length === 0 ? <p className="cpa-empty">No members match.</p> : (
        <div className="cpa-table-wrap"><table className="cpa-table is-click">
          <thead><tr><th className="cpa-pick"><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(all.map((m) => m.id)))} aria-label={`Select the first ${all.length} members`} /></th><th>Member</th><th>Email</th><th>Reviews</th><th>Calls</th><th>Followers</th><th>Last seen</th><th>Joined</th><th>Status</th></tr></thead>
          <tbody>{rows.map((m) => (
            <tr key={m.id} className={picked.has(m.id) ? 'is-picked' : ''} onClick={() => openMember(m.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) openMember(m.id); }}>
              <td className="cpa-pick" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={picked.has(m.id)} disabled={!picked.has(m.id) && picked.size >= BULK_MAX} onChange={() => toggle(m.id)} aria-label={`Select ${m.name}`} /></td>
              <td><Who name={m.name} username={m.username} src={m.avatarUrl} /></td>
              <td><span className="cpa-email">{m.email}</span></td><td>{m.reviews}</td><td>{m.calls}</td><td>{m.followers}</td>
              <td>{ago(m.lastSeen)}</td><td>{ago(m.createdAt)}</td>
              <td>{m.admin ? <span className="cpa-tag is-admin">Admin</span> : m.suspended ? <span className="cpa-tag is-danger">Suspended</span> : <span className="cpa-tag is-ok">Active</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {more && <button type="button" className="cpa-more" onClick={() => void load(rows?.length ?? 0)}>Load more</button>}
      {picked.size > 0 && (
        <div className="cpa-bulk" role="toolbar" aria-label="Actions for selected members">
          <b>{picked.size} selected</b>
          <button type="button" className="cpa-btn is-ok" disabled={busy} onClick={() => void bulk('verify', 'Blue tick given')}><BadgeCheck size={14} /> Give tick</button>
          <button type="button" className="cpa-btn" disabled={busy} onClick={() => void bulk('unverify', 'Blue tick removed')}>Remove tick</button>
          <ConfirmButton tone="plain" disabled={busy} onConfirm={() => bulk('signout', 'Signed out')}><LogOut size={14} /> Sign out</ConfirmButton>
          <ConfirmButton disabled={busy} onConfirm={() => bulk('suspend', 'Suspended')}><Ban size={14} /> Suspend</ConfirmButton>
          <button type="button" className="cpa-btn" disabled={busy} onClick={() => void bulk('unsuspend', 'Suspension lifted')}>Lift suspension</button>
          <button type="button" className="cpa-icon-btn" onClick={() => setPicked(new Set())} aria-label="Clear selection"><X size={15} /></button>
        </div>
      )}
    </Card>
  );
}

function ContentTab({ openMember, toast }: { openMember: (id: string) => void; toast: (t: string) => void }) {
  const [type, setType] = useState<'reviews' | 'comments'>('reviews');
  const [state, setState] = useState<'all' | 'visible' | 'hidden'>('all');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [items, setItems] = useState<ContentItem[] | null>(null);
  const [more, setMore] = useState(false);
  const load = useCallback(async (offset = 0) => {
    const r = await api<{ items: ContentItem[]; hasMore: boolean }>(`/admin/content?type=${type}&state=${state}&q=${encodeURIComponent(dq)}&offset=${offset}`);
    setItems((prev) => (offset ? [...(prev ?? []), ...r.items] : r.items)); setMore(r.hasMore);
  }, [type, state, dq]);
  useEffect(() => { setItems(null); void load(0); }, [load]);
  const toggle = async (it: ContentItem) => {
    try {
      await api('/admin/content/hide', 'POST', { type: type === 'reviews' ? 'review' : 'comment', id: it.id, hidden: !it.hidden });
      setItems((list) => list?.map((x) => (x.id === it.id ? { ...x, hidden: !x.hidden } : x)) ?? null);
      toast(it.hidden ? 'Restored' : 'Hidden from everyone');
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <Card title="Content" icon={<FileText size={15} />} wide extra={
      <div className="cpa-filters">
        <Seg value={type} onChange={setType} options={[['reviews', 'Reviews'], ['comments', 'Comments']]} />
        <Seg value={state} onChange={setState} options={[['all', 'All'], ['visible', 'Visible'], ['hidden', 'Hidden']]} />
        <label className="cpa-search"><Search size={14} /><input placeholder="Search text" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
    }>
      {!items ? <div className="cpa-skel" /> : items.length === 0 ? <p className="cpa-empty">Nothing here.</p> : (
        <ul className="cpa-content">{items.map((it) => (
          <li key={it.id} className={it.hidden ? 'is-hidden' : ''}>
            <div className="cpa-content-head">
              <Who name={it.name} username={it.username} onOpen={() => openMember(it.userId)} sub={`${it.username ? `@${it.username} · ` : ''}${ago(it.createdAt)}`} />
              <div className="cpa-badges">
                {it.isAi && <span className="cpa-tag is-event">AI</span>}
                {it.reports > 0 && <span className="cpa-tag is-danger">{it.reports} report{it.reports === 1 ? '' : 's'}</span>}
                {it.hidden && <span className="cpa-tag">Hidden</span>}
                {it.deleted && <span className="cpa-tag">Deleted by author</span>}
              </div>
            </div>
            {(it.titleName || it.kind) && <small className="cpa-content-on">{it.titleName ? `${it.titleName}${it.rating ? ` · ${it.rating}★` : ''}` : ''}{it.kind ? ` · ${label(it.kind)}` : ''}</small>}
            <p>{it.body}</p>
            <button type="button" className={`cpa-btn ${it.hidden ? 'is-ok' : 'is-danger'}`} onClick={() => void toggle(it)}>{it.hidden ? <><Eye size={14} /> Restore</> : <><EyeOff size={14} /> Hide</>}</button>
          </li>
        ))}</ul>
      )}
      {more && <button type="button" className="cpa-more" onClick={() => void load(items?.length ?? 0)}>Load more</button>}
    </Card>
  );
}

function AuditTab({ openMember }: { openMember: (id: string) => void }) {
  const [category, setCategory] = useState<'all' | 'account' | 'admin'>('all');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [err, setErr] = useState('');
  const qs = `category=${category}&q=${encodeURIComponent(dq)}`;
  const load = useCallback(async (before?: string) => {
    setErr('');
    try {
      const r = await api<{ items: AuditItem[]; nextBefore: string | null }>(`/admin/audit?${qs}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      setItems((prev) => (before ? [...(prev ?? []), ...r.items] : r.items)); setNext(r.nextBefore);
    } catch (e) { setErr((e as Error).message || 'Couldn’t load the audit log.'); }
  }, [qs]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile(`/api/admin/audit/export.csv?${qs}`, `cinepulse-audit-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) { setErr((e as Error).message); } finally { setExporting(false); }
  };
  return (
    <Card title="Audit log" icon={<KeyRound size={15} />} wide extra={
      <div className="cpa-filters">
        <Seg value={category} onChange={setCategory} options={[['all', 'All'], ['account', 'Sign-ins'], ['admin', 'Admin actions']]} />
        <label className="cpa-search"><Search size={14} /><input placeholder="Action, email or target" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <button type="button" className="cpa-btn is-ok" onClick={() => void exportCsv()} disabled={exporting}><Download size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}</button>
      </div>
    }>
      {err && !items ? <LoadFailed message={err} onRetry={() => void load()} /> : !items ? <div className="cpa-skel" /> : <AuditRows items={items} onActor={(a) => openMember(a.target!.slice(5))} />}
      {err && items && <LoadFailed message={err} onRetry={() => void load(next ?? undefined)} />}
      {next && <button type="button" className="cpa-more" onClick={() => void load(next)}>Load older</button>}
    </Card>
  );
}

function ActivityTab({ counts, openMember }: { counts: Overview['activityCounts']; openMember: (id: string) => void }) {
  const [type, setType] = useState('');
  const [items, setItems] = useState<EventItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async (before?: string) => {
    setErr('');
    try {
      const r = await api<{ items: EventItem[]; nextBefore: string | null }>(`/admin/activity?type=${encodeURIComponent(type)}${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      setItems((prev) => (before ? [...(prev ?? []), ...r.items] : r.items)); setNext(r.nextBefore);
    } catch (e) { setErr((e as Error).message || 'Couldn’t load activity.'); }
  }, [type]);
  useEffect(() => { setItems(null); void load(); }, [load]);
  return (
    <Card title="Activity" icon={<Activity size={15} />} wide extra={
      <div className="cpa-chips">
        <button type="button" className={!type ? 'is-on' : ''} onClick={() => setType('')}>All</button>
        {counts.map((c) => <button key={c.type} type="button" className={type === c.type ? 'is-on' : ''} onClick={() => setType(c.type)}>{label(c.type)} <b>{c.n}</b></button>)}
      </div>
    }>
      {err && !items ? <LoadFailed message={err} onRetry={() => void load()} /> : !items ? <div className="cpa-skel" /> : items.length === 0 ? <p className="cpa-empty">No activity.</p> : (
        <ul className="cpa-audit">{items.map((e) => (
          <li key={e.id}>
            <span className="cpa-tag is-event">Event</span>
            <b>{label(e.type)}</b>
            <span className="cpa-audit-who">{e.userId && e.username ? <button type="button" className="cpa-link" onClick={() => openMember(e.userId!)}>@{e.username}</button> : 'Guest'}{typeof e.meta.titleId === 'string' ? <> · <code>{e.meta.titleId}</code></> : null}{typeof e.meta.query === 'string' ? <> · “{String(e.meta.query).slice(0, 40)}”</> : null}</span>
            <time title={dateOf(e.at)}>{ago(e.at)}</time>
          </li>
        ))}</ul>
      )}
      {next && <button type="button" className="cpa-more" onClick={() => void load(next)}>Load older</button>}
    </Card>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────
const TABS: Tab[] = ['overview', 'insights', 'members', 'verification', 'content', 'data', 'audit', 'activity', 'system'];

export default function AdminConsole() {
  const [tab, setTabState] = useState<Tab>('overview');
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(14);
  const [member, setMember] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [toastText, setToastText] = useState('');
  const inFlight = useRef(false);
  const [, setTick] = useState(0);
  const [finding, setFinding] = useState(false);
  const { attention, error: attentionError, reload: reloadAttention } = useAttention(refreshKey, !!data);

  // The open section lives in the address (?tab=members), so it survives a refresh and can be shared.
  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    if (next === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
    window.history.replaceState(window.history.state, '', url);
  }, []);
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab') as Tab | null;
    if (wanted && TABS.includes(wanted)) setTabState(wanted);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFinding((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toast = useCallback((t: string) => { setToastText(t); window.setTimeout(() => setToastText((cur) => (cur === t ? '' : cur)), 3200); }, []);
  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try { setData(await api<Overview>(`/admin/overview?days=${days}`)); setError(''); }
    catch (e) { setError((e as Error).message || 'Admin access required'); }
    finally { inFlight.current = false; setBusy(false); }
  }, [days]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!auto || tab !== 'overview') return;
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000);
    return () => window.clearInterval(t);
  }, [auto, load, tab]);
  useEffect(() => { const t = window.setInterval(() => setTick((n) => n + 1), 10_000); return () => window.clearInterval(t); }, []);

  const tabs = useMemo<Array<[Tab, string, ReactNode]>>(() => [
    ['overview', 'Overview', <Zap key="o" size={14} />], ['insights', 'Insights', <TrendingUp key="i" size={14} />], ['members', 'Members', <Users key="m" size={14} />],
    ['verification', 'Verification', <BadgeCheck key="b" size={14} />],
    ['content', 'Content', <FileText key="c" size={14} />], ['data', 'Data', <Eye key="d" size={14} />], ['audit', 'Audit log', <KeyRound key="a" size={14} />],
    ['activity', 'Activity', <Activity key="v" size={14} />], ['system', 'System', <ShieldCheck key="s" size={14} />],
  ], []);

  if (error && !data) {
    return (
      <main className="cpa-page">
        <div className="cpa-denied">
          <Shield size={28} />
          <h1>Admin only</h1>
          <p>{/Admin|Authentication/.test(error) ? 'Sign in with an admin account to open the console.' : error}</p>
          <Link href="/" className="cpa-btn is-ok"><ArrowLeft size={15} /> Back to CinePulse</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="cpa-page">
      <header className="cpa-head">
        <div>
          <Link href="/" className="cpa-back"><ArrowLeft size={14} /> CinePulse</Link>
          <h1><ShieldCheck size={22} /> Admin console</h1>
          <p>{data ? <>Updated {ago(data.generatedAt)}{tab === 'overview' ? (auto ? ' · live, every 15 s' : ' · paused') : ''}</> : 'Loading…'}</p>
          {data?.partial?.length ? <p className="cpa-partial">Some sections didn’t load in time ({data.partial.join(', ')}); they fill in on the next refresh.</p> : null}
        </div>
        <div className="cpa-head-actions">
          <button type="button" className="cpa-btn" onClick={() => setFinding(true)}><Search size={14} /> Find <kbd className="cpa-kbd">Ctrl K</kbd></button>
          {tab === 'overview' && <button type="button" className="cpa-btn" onClick={() => setAuto((v) => !v)}>{auto ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Resume</>}</button>}
          <button type="button" className="cpa-btn is-ok" onClick={() => { void load(); setRefreshKey((n) => n + 1); }} disabled={busy}><RefreshCw size={14} className={busy ? 'is-spin' : ''} /> Refresh</button>
        </div>
      </header>

      <nav className="cpa-tabs" aria-label="Admin sections">
        <div className="cpa-tablist" role="tablist" aria-label="Sections">{tabs.map(([id, l, icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-on' : ''} onClick={() => setTab(id)}>{icon}{l}{id === 'verification' && !!attention?.counts.verification && <span className="cpa-dot-count">{attention.counts.verification}<span className="sr-only"> waiting</span></span>}</button>)}</div>
        <span className="cpa-tabs-gap" />
        <Link href="/admin/reports" className="cpa-tool"><Flag size={13} /> Reports{!!attention?.counts.reports && <span className="cpa-dot-count">{attention.counts.reports}<span className="sr-only"> open</span></span>}</Link>
        <Link href="/admin/announce" className="cpa-tool"><Mail size={13} /> Announce</Link>
        <Link href="/admin/demo-crowd" className="cpa-tool"><Users size={13} /> Demo crowd</Link>
        <Link href="/admin/ai-community" className="cpa-tool"><Bot size={13} /> AI community</Link>
      </nav>

      <div className="cpa-panel" key={tab}>
        {tab === 'overview' && <OverviewTab data={data} attention={<AttentionCard data={attention} error={attentionError} onRetry={reloadAttention} goTab={(t: AttentionTab) => setTab(t)} />} days={days} setDays={setDays} openMember={setMember} goTab={setTab} />}
        {tab === 'members' && <MembersTab openMember={setMember} refreshKey={refreshKey} toast={toast} onChanged={() => setRefreshKey((n) => n + 1)} />}
        {tab === 'verification' && <VerificationTab openMember={setMember} refreshKey={refreshKey} toast={toast} onChanged={() => setRefreshKey((n) => n + 1)} />}
        {tab === 'content' && <ContentTab openMember={setMember} toast={toast} />}
        {tab === 'audit' && <AuditTab openMember={setMember} />}
        {tab === 'activity' && <ActivityTab counts={data?.activityCounts ?? []} openMember={setMember} />}
        {tab === 'insights' && <InsightsTab openMember={setMember} />}
        {tab === 'data' && <DataTab openMember={setMember} />}
        {tab === 'system' && <SystemTab toast={toast} />}
      </div>

      {member && <MemberDrawer key={member} id={member} onClose={() => setMember(null)} onChanged={() => setRefreshKey((n) => n + 1)} toast={toast} openMember={setMember} />}
      {finding && <QuickFind onClose={() => setFinding(false)} openMember={setMember} goTab={setTab} tabs={tabs.map(([id, l]) => [id, l])} />}
      {toastText && <div className="cpa-toast" role="status">{toastText}</div>}
      <p className="cpa-foot">Every admin action here is recorded in the audit log. Visitors are counted by a random id on their device; guests stay anonymous.</p>
    </main>
  );
}
