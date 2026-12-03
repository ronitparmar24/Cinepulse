'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity, ArrowLeft, Bot, Download, Flag, KeyRound, Laptop, Mail, MessageSquare, Pause, Play, RefreshCw,
  Shield, Smartphone, Tablet, TrendingUp, UserPlus, Users, Zap,
} from 'lucide-react';
import { api } from '@/components/client';
import './admin-dash.css';

interface Overview {
  generatedAt: string;
  partial?: string[];
  kpis: {
    members: number; newToday: number; newWeek: number; liveNow: number; liveSignedIn: number; liveInApp: number;
    visitorsToday: number; installs: number; installsWeek: number; forecasts24h: number; reviews24h: number; follows24h: number;
  };
  trend: Array<{ day: string; visitors: number; signups: number }>;
  live: Array<{ visitor: string; name: string | null; username: string | null; avatarUrl: string | null; path: string; view: string | null; device: string; platform: string | null; inApp: boolean; since: number; lastSeen: number; pings: number; active: boolean }>;
  installs: Array<{ visitor: string; name: string | null; username: string | null; platform: string | null; device: string; source: string; installedAt: number; lastOpen: number; opens: number }>;
  signups: Array<{ id: string; name: string; username: string | null; email: string; createdAt: string; google: boolean }>;
  audit: Array<{ id: string; category: string; action: string; actor: string | null; target: string | null; detail: Record<string, unknown>; at: string }>;
  activity: Array<{ type: string; username: string | null; meta: Record<string, unknown>; at: string }>;
  activityCounts: Array<{ type: string; n: number }>;
}

const REFRESH_MS = 15_000;
const toMs = (v: string | number) => (typeof v === 'number' ? v : Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z'));
function ago(v: string | number): string {
  const s = Math.max(0, Math.round((Date.now() - toMs(v)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
function span(fromMs: number, toMsV: number): string {
  const m = Math.max(1, Math.round((toMsV - fromMs) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

function DeviceIcon({ device }: { device: string }) {
  return device === 'phone' ? <Smartphone size={14} /> : device === 'tablet' ? <Tablet size={14} /> : <Laptop size={14} />;
}

function Who({ name, username, visitor, avatarUrl }: { name: string | null; username: string | null; visitor: string; avatarUrl?: string | null }) {
  return (
    <span className="ad-who">
      <span className="ad-ava">{avatarUrl ? <img src={avatarUrl} alt="" /> : (name || 'G').charAt(0).toUpperCase()}</span>
      <span>
        {username ? <a href={`/u/${username}`} target="_blank" rel="noreferrer">{name || username}</a> : <b>Guest</b>}
        <small>{username ? `@${username}` : `#${visitor}`}</small>
      </span>
    </span>
  );
}

function Card({ title, icon, children, extra, className = '' }: { title: string; icon: ReactNode; children: ReactNode; extra?: ReactNode; className?: string }) {
  return (
    <section className={`ad-card ${className}`}>
      <header><h2>{icon}{title}</h2>{extra}</header>
      {children}
    </section>
  );
}

function Trend({ data }: { data: Overview['trend'] }) {
  const max = Math.max(1, ...data.map((d) => Math.max(d.visitors, d.signups)));
  const w = 1000, h = 190, pad = 20;
  const step = (w - pad * 2) / Math.max(1, data.length - 1);
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2);
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${pad + i * step},${y(d.signups)}`).join(' ');
  return (
    <div className="ad-trend">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Visitors and sign-ups over the last 14 days">
        {data.map((d, i) => {
          const bh = (d.visitors / max) * (h - pad * 2);
          return <rect key={d.day} className="ad-bar" x={pad + i * step - 14} y={h - pad - bh} width={28} height={Math.max(1, bh)} rx={4} style={{ '--i': i } as CSSProperties}><title>{`${d.day}: ${d.visitors} visitors, ${d.signups} sign-ups`}</title></rect>;
        })}
        <path className="ad-line" d={line} />
        {data.map((d, i) => <circle key={d.day} className="ad-dot" cx={pad + i * step} cy={y(d.signups)} r={3} />)}
      </svg>
      <div className="ad-trend-axis"><span>{data[0]?.day.slice(5)}</span><span>Today</span></div>
      <div className="ad-legend"><span><i className="is-bar" /> Visitors</span><span><i className="is-line" /> Sign-ups</span></div>
    </div>
  );
}

export default function AdminDashboard() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const [auditFilter, setAuditFilter] = useState<'all' | 'account' | 'admin'>('all');
  const [, setTick] = useState(0);

  const inFlight = useRef(false);
  const load = useCallback(async () => {
    if (inFlight.current) return; // a slow load never stacks up behind the auto-refresh
    inFlight.current = true;
    setBusy(true);
    try {
      setData(await api<Overview>('/admin/overview'));
      setError('');
    } catch (e) {
      setError((e as Error).message || 'Admin access required');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!auto) return;
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    return () => window.clearInterval(t);
  }, [auto, load]);
  useEffect(() => { const t = window.setInterval(() => setTick((n) => n + 1), 5000); return () => window.clearInterval(t); }, []);

  const audit = useMemo(() => (data?.audit ?? []).filter((a) => auditFilter === 'all' || a.category === auditFilter), [data, auditFilter]);

  if (error && !data) {
    return (
      <main className="ad-page">
        <div className="ad-denied">
          <Shield size={28} />
          <h1>Admin only</h1>
          <p>{error.includes('Admin') || error.includes('Authentication') ? 'Sign in with an admin account to see the dashboard.' : error}</p>
          <Link href="/" className="ad-btn"><ArrowLeft size={15} /> Back to CinePulse</Link>
        </div>
      </main>
    );
  }

  const k = data?.kpis;
  const kpis: Array<{ key: string; label: string; value: number | undefined; sub: string; icon: ReactNode; tone: string; live?: boolean }> = [
    { key: 'live', label: 'Live now', value: k?.liveNow, sub: k ? `${k.liveSignedIn} signed in · ${k.liveInApp} in the app` : '', icon: <Zap size={15} />, tone: 'mint', live: true },
    { key: 'today', label: 'Visitors today', value: k?.visitorsToday, sub: 'Unique browsers', icon: <Activity size={15} />, tone: 'sky' },
    { key: 'members', label: 'Members', value: k?.members, sub: k ? `+${k.newToday} today · +${k.newWeek} this week` : '', icon: <Users size={15} />, tone: 'violet' },
    { key: 'installs', label: 'App installs', value: k?.installs, sub: k ? `+${k.installsWeek} this week` : '', icon: <Download size={15} />, tone: 'amber' },
    { key: 'calls', label: 'Calls (24h)', value: k?.forecasts24h, sub: 'Hit / flop forecasts', icon: <TrendingUp size={15} />, tone: 'mint' },
    { key: 'reviews', label: 'Reviews (24h)', value: k?.reviews24h, sub: `${k?.follows24h ?? 0} new follows`, icon: <MessageSquare size={15} />, tone: 'rose' },
  ];

  return (
    <main className="ad-page">
      <header className="ad-head">
        <div>
          <Link href="/" className="ad-back"><ArrowLeft size={14} /> CinePulse</Link>
          <h1><Shield size={22} /> Admin dashboard</h1>
          <p>{data ? <>Updated {ago(data.generatedAt)}{auto ? ' · refreshes every 15 s' : ' · paused'}</> : 'Loading…'}</p>
          {data?.partial?.length ? <p className="ad-partial">Some sections didn’t load in time ({data.partial.join(', ')}). They’ll fill in on the next refresh.</p> : null}
        </div>
        <div className="ad-head-actions">
          <button type="button" className="ad-btn is-ghost" onClick={() => setAuto((v) => !v)}>{auto ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Resume</>}</button>
          <button type="button" className="ad-btn" onClick={() => void load()} disabled={busy}><RefreshCw size={14} className={busy ? 'is-spin' : ''} /> Refresh</button>
        </div>
      </header>

      <nav className="ad-tools" aria-label="Admin tools">
        <Link href="/admin/reports"><Flag size={14} /> Moderation</Link>
        <Link href="/admin/announce"><Mail size={14} /> Announcements</Link>
        <Link href="/admin/demo-crowd"><Users size={14} /> Demo crowd</Link>
        <Link href="/admin/ai-community"><Bot size={14} /> AI community</Link>
      </nav>

      <div className="ad-kpis">
        {kpis.map((x, i) => (
          <div key={x.key} className={`ad-kpi is-${x.tone}`} style={{ '--i': i } as CSSProperties}>
            <span className="ad-kpi-label">{x.live && <i className="ad-pulse" aria-hidden="true" />}{x.icon}{x.label}</span>
            <b>{x.value === undefined ? '–' : x.value.toLocaleString()}</b>
            <small>{x.sub}</small>
          </div>
        ))}
      </div>

      <div className="ad-grid">
        <Card title="Last 14 days" icon={<TrendingUp size={15} />} className="is-wide">
          {data ? <Trend data={data.trend} /> : <div className="ad-skel" />}
        </Card>

        <Card title="Live now" icon={<Zap size={15} />} className="is-wide" extra={<span className="ad-count">{data?.live.filter((l) => l.active).length ?? 0} active · last 15 min shown</span>}>
          {!data ? <div className="ad-skel" /> : data.live.length === 0 ? <p className="ad-empty">No one on the site in the last 15 minutes.</p> : (
            <div className="ad-table-wrap"><table className="ad-table">
              <thead><tr><th>Who</th><th>Where</th><th>Device</th><th>On site</th><th>Seen</th></tr></thead>
              <tbody>
                {data.live.map((l) => (
                  <tr key={l.visitor + l.since} className={l.active ? 'is-active' : ''}>
                    <td><Who name={l.name} username={l.username} visitor={l.visitor} avatarUrl={l.avatarUrl} /></td>
                    <td><code>{l.view ? label(l.view) : l.path}</code></td>
                    <td><span className="ad-dev"><DeviceIcon device={l.device} /> {l.platform || label(l.device)}{l.inApp && <em>App</em>}</span></td>
                    <td>{span(l.since, l.lastSeen)}</td>
                    <td>{l.active ? <span className="ad-on"><i /> Now</span> : ago(l.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </Card>

        <Card title="App installs" icon={<Download size={15} />} extra={<span className="ad-count">{data?.kpis.installs ?? 0} total</span>}>
          {!data ? <div className="ad-skel" /> : data.installs.length === 0 ? <p className="ad-empty">No installs recorded yet. They show up when someone installs CinePulse or opens the installed app.</p> : (
            <ul className="ad-list">
              {data.installs.map((a) => (
                <li key={a.visitor + a.installedAt}>
                  <Who name={a.name} username={a.username} visitor={a.visitor} />
                  <span className="ad-meta"><span className="ad-dev"><DeviceIcon device={a.device} /> {a.platform || label(a.device)}</span><small>{ago(a.installedAt)} · {a.opens} open{a.opens === 1 ? '' : 's'}</small></span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Newest members" icon={<UserPlus size={15} />}>
          {!data ? <div className="ad-skel" /> : (
            <ul className="ad-list">
              {data.signups.map((u) => (
                <li key={u.id}>
                  <Who name={u.name} username={u.username} visitor={u.id.slice(0, 6)} />
                  <span className="ad-meta"><small className="ad-email">{u.email}</small><small>{u.google ? 'Google' : 'Email'} · {ago(u.createdAt)}</small></span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Audit log" icon={<KeyRound size={15} />} className="is-wide" extra={
          <div className="ad-seg" role="group" aria-label="Filter audit log">
            {(['all', 'account', 'admin'] as const).map((f) => <button key={f} type="button" className={auditFilter === f ? 'is-on' : ''} onClick={() => setAuditFilter(f)}>{f === 'all' ? 'All' : f === 'account' ? 'Sign-ins' : 'Admin actions'}</button>)}
          </div>
        }>
          {!data ? <div className="ad-skel" /> : audit.length === 0 ? <p className="ad-empty">Nothing logged yet. Sign-ins and admin actions appear here from now on.</p> : (
            <ul className="ad-audit">
              {audit.map((a) => (
                <li key={a.id}>
                  <span className={`ad-tag is-${a.category}`}>{a.category === 'admin' ? 'Admin' : 'Account'}</span>
                  <b>{label(a.action)}</b>
                  <span className="ad-audit-who">{a.actor || 'Unknown'}{a.target ? <> → <code>{a.target}</code></> : null}</span>
                  <time>{ago(a.at)}</time>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent activity" icon={<Activity size={15} />} className="is-wide" extra={
          <div className="ad-chips">{data?.activityCounts.slice(0, 6).map((c) => <span key={c.type}>{label(c.type)} <b>{c.n}</b></span>)}</div>
        }>
          {!data ? <div className="ad-skel" /> : data.activity.length === 0 ? <p className="ad-empty">No activity yet.</p> : (
            <ul className="ad-audit">
              {data.activity.map((e, i) => (
                <li key={i}>
                  <span className="ad-tag is-event">Event</span>
                  <b>{label(e.type)}</b>
                  <span className="ad-audit-who">{e.username ? `@${e.username}` : 'Guest'}{typeof e.meta.titleId === 'string' ? <> · <code>{e.meta.titleId}</code></> : null}</span>
                  <time>{ago(e.at)}</time>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <p className="ad-foot">Visitors are counted by a random id stored on their device; guests stay anonymous. Presence older than 30 days and audit entries older than 180 days are removed automatically.</p>
    </main>
  );
}
