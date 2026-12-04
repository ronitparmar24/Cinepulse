'use client';
/** Admin console, part two: Insights, Data, System tabs and the member panel's deeper sections. */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bot, Database, Download, Film, Globe, HardDrive, KeyRound, Laptop, ListChecks, Megaphone, PieChart, Search, Server, Smartphone, Sparkles, Trash2, TrendingUp, Users } from 'lucide-react';
import { api } from '@/components/client';

const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const toMs = (v: string | number) => (typeof v === 'number' ? v : Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z'));
function ago(v: string | number | null): string {
  if (v === null) return 'never';
  const s = Math.max(0, Math.round((Date.now() - toMs(v)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function Card({ title, icon, children, extra, wide }: { title: string; icon: ReactNode; children: ReactNode; extra?: ReactNode; wide?: boolean }) {
  return <section className={`cpa-card${wide ? ' is-wide' : ''}`}><header><h2>{icon}{title}</h2>{extra}</header>{children}</section>;
}
function Bars({ items, total }: { items: Array<{ key: string; n: number }>; total?: number }) {
  const max = total ?? Math.max(1, ...items.map((i) => i.n));
  if (!items.length) return <p className="cpa-empty">No data yet.</p>;
  return (
    <ul className="cpa-bars">{items.map((i, k) => (
      <li key={i.key + k}><span>{i.key}</span><i style={{ width: `${Math.max(2, (i.n / max) * 100)}%` }} /><b>{i.n.toLocaleString()}</b></li>
    ))}</ul>
  );
}

// ─── Insights ────────────────────────────────────────────────────────────────
interface Insights {
  days: number;
  active: { dau: number; wau: number; mau: number; signedInMau: number; returning7d: number };
  devices: Array<{ key: string; n: number }>; platforms: Array<{ key: string; n: number }>; inApp: number;
  topTitles: Array<{ titleId: string; title: string; opens: number }>; topSearches: Array<{ q: string; n: number }>;
  signupMethods: { google: number; email: number };
  topMembers: Array<{ id: string; username: string | null; name: string; reviews: number; calls: number; saves: number }>;
  events: Array<{ type: string; n: number }>;
}
export function InsightsTab({ openMember }: { openMember: (id: string) => void }) {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<Insights | null>(null);
  const [err, setErr] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setD(null); setErr('');
    api<Insights>(`/admin/insights?days=${days}`)
      .then((r) => { if (alive) setD(r); })
      .catch((e) => { if (alive) setErr((e as Error).message || 'Couldn’t load insights.'); });
    return () => { alive = false; };
  }, [days, attempt]);
  const stick = d ? (d.active.mau ? Math.round((d.active.dau / d.active.mau) * 100) : 0) : 0;
  return (
    <>
      <div className="cpa-rangebar">
        {[7, 30, 90].map((n) => <button key={n} type="button" className={days === n ? 'is-on' : ''} onClick={() => setDays(n)}>Last {n} days</button>)}
      </div>
      {err && (
        <p className="cpa-empty" role="alert">
          {err} <button type="button" className="cpa-link" onClick={() => setAttempt((a) => a + 1)}>Retry</button>
        </p>
      )}
      <div className="cpa-kpis">
        {[
          ['Daily active', d?.active.dau, 'Unique browsers today'],
          ['Weekly active', d?.active.wau, 'Last 7 days'],
          ['Monthly active', d?.active.mau, `${d?.active.signedInMau ?? 0} signed-in members`],
          ['Stickiness', d ? `${stick}%` : undefined, 'Daily ÷ monthly active'],
          ['Returning', d?.active.returning7d, 'Came back on 2+ days this week'],
          ['In the app', d?.inApp, `Installed-app visits, ${days} days`],
        ].map(([l, v, s], i) => (
          <div key={String(l)} className="cpa-kpi is-sky" style={{ ['--i' as string]: i }}><span className="cpa-kpi-label">{String(l)}</span><b>{v === undefined ? '–' : typeof v === 'number' ? v.toLocaleString() : v}</b><small>{String(s)}</small></div>
        ))}
      </div>
      <div className="cpa-grid">
        <Card title="Most-opened titles" icon={<Film size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={d.topTitles.map((t) => ({ key: t.title, n: t.opens }))} />}
        </Card>
        <Card title="Top searches" icon={<Search size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={d.topSearches.map((s) => ({ key: `“${s.q}”`, n: s.n }))} />}
        </Card>
        <Card title="Devices" icon={<Smartphone size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={d.devices.map((x) => ({ key: label(x.key), n: x.n }))} />}
        </Card>
        <Card title="Platforms" icon={<Laptop size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={d.platforms} />}
        </Card>
        <Card title="Sign-up method" icon={<KeyRound size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={[{ key: 'Google', n: d.signupMethods.google }, { key: 'Email', n: d.signupMethods.email }]} />}
        </Card>
        <Card title="What people do" icon={<PieChart size={15} />}>
          {!d ? <div className="cpa-skel" /> : <Bars items={d.events.slice(0, 10).map((e) => ({ key: label(e.type), n: e.n }))} />}
        </Card>
        <Card title="Most active members" icon={<Users size={15} />} wide>
          {!d ? <div className="cpa-skel" /> : !d.topMembers.length ? <p className="cpa-empty">No member activity in this period.</p> : (
            <div className="cpa-table-wrap"><table className="cpa-table is-click">
              <thead><tr><th>Member</th><th>Reviews</th><th>Calls</th><th>Library saves</th></tr></thead>
              <tbody>{d.topMembers.map((m) => (
                <tr key={m.id} onClick={() => openMember(m.id)} tabIndex={0}><td><b>{m.name}</b> <small className="cpa-dim">{m.username ? `@${m.username}` : ''}</small></td><td>{m.reviews}</td><td>{m.calls}</td><td>{m.saves}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      </div>
    </>
  );
}

// ─── Data (records browser) ──────────────────────────────────────────────────
interface Records { kinds: Array<{ key: string; label: string }>; kind: string; label: string; columns: string[]; hasMore: boolean; rows: Array<{ memberId: string; cells: string[] }> }
export function DataTab({ openMember }: { openMember: (id: string) => void }) {
  const [kind, setKind] = useState('calls');
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [data, setData] = useState<Records | null>(null);
  const [rows, setRows] = useState<Records['rows']>([]);
  useEffect(() => { const t = window.setTimeout(() => setDq(q), 300); return () => window.clearTimeout(t); }, [q]);
  const load = useCallback(async (offset = 0) => {
    const r = await api<Records>(`/admin/records?kind=${kind}&q=${encodeURIComponent(dq)}&offset=${offset}`);
    setData(r); setRows((prev) => (offset ? [...prev, ...r.rows] : r.rows));
  }, [kind, dq]);
  useEffect(() => { setData(null); setRows([]); void load(0); }, [load]);
  return (
    <Card title={data?.label ?? 'Records'} icon={<Database size={15} />} wide extra={
      <div className="cpa-filters">
        <select className="cpa-select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Record type">
          {(data?.kinds ?? [{ key: 'calls', label: 'Calls (hit / flop)' }]).map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
        <label className="cpa-search"><Search size={14} /><input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
    }>
      {!data ? <div className="cpa-skel" /> : !rows.length ? <p className="cpa-empty">No records.</p> : (
        <div className="cpa-table-wrap"><table className="cpa-table is-click">
          <thead><tr>{data.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i} onClick={() => openMember(r.memberId)} tabIndex={0} title="Open member">{r.cells.map((c, k) => <td key={k} className={k === 0 ? '' : 'cpa-wrap'}>{c}</td>)}</tr>
          ))}</tbody>
        </table></div>
      )}
      {data?.hasMore && <button type="button" className="cpa-more" onClick={() => void load(rows.length)}>Load more</button>}
    </Card>
  );
}

// ─── System ──────────────────────────────────────────────────────────────────
interface System {
  database: { dialect: string; latencyMs: number; schema: string; expiredCacheRows: number };
  counts: Record<string, number>;
  runtime: { region: string; commit: string | null; commitMessage: string | null; node: string; env: string };
  integrations: Array<{ key: string; label: string; status: 'on' | 'off' | 'partial' }>;
  ai: { communityEnabled: boolean; crewReviews: number };
  notice: { id: string; text: string; tone: string; link: string | null; setAt: string } | null;
}
export function SystemTab({ toast }: { toast: (t: string) => void }) {
  const [s, setS] = useState<System | null>(null);
  const [crewId, setCrewId] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState({ text: '', tone: 'info', link: '', hours: 168 });
  const load = useCallback(() => { api<System>('/admin/system').then((x) => { setS(x); if (x.notice) setNotice((n) => ({ ...n, text: x.notice!.text, tone: x.notice!.tone, link: x.notice!.link || '' })); }).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const post = async (path: string, body: unknown, ok: (r: any) => string) => {
    setBusy(path);
    try { const r = await api<any>(`/admin/system/${path}`, 'POST', body); toast(ok(r)); load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(''); }
  };
  if (!s) return <div className="cpa-skel" style={{ height: 300 }} />;
  return (
    <div className="cpa-grid">
      <Card title="Health" icon={<Server size={15} />}>
        <ul className="cpa-kv">
          <li><span>Database</span><b>{s.database.dialect === 'postgres' ? 'Postgres (Supabase)' : 'SQLite'}</b></li>
          <li><span>Query round trip</span><b className={s.database.latencyMs > 300 ? 'is-warn' : 'is-ok'}>{s.database.latencyMs} ms</b></li>
          <li><span>Schema</span><b>{s.database.schema}</b></li>
          <li><span>Region</span><b>{s.runtime.region}</b></li>
          <li><span>Environment</span><b>{s.runtime.env}</b></li>
          <li><span>Deployed commit</span><b title={s.runtime.commitMessage ?? ''}>{s.runtime.commit ?? 'local'}</b></li>
          <li><span>Node</span><b>{s.runtime.node}</b></li>
        </ul>
        {s.runtime.commitMessage && <p className="cpa-dim cpa-small">{s.runtime.commitMessage}</p>}
      </Card>
      <Card title="Data size" icon={<HardDrive size={15} />}>
        <ul className="cpa-kv">{Object.entries(s.counts).map(([k, v]) => <li key={k}><span>{label(k)}</span><b>{v.toLocaleString()}</b></li>)}</ul>
        <div className="cpa-row-actions">
          <span className="cpa-dim cpa-small">{s.database.expiredCacheRows.toLocaleString()} expired cache rows</span>
          <button type="button" className="cpa-btn" disabled={busy === 'purge-cache' || !s.database.expiredCacheRows} onClick={() => void post('purge-cache', {}, (r) => `Removed ${r.removed} expired rows`)}><Trash2 size={14} /> Purge expired</button>
        </div>
      </Card>
      <Card title="Integrations" icon={<Globe size={15} />} wide extra={<span className="cpa-count">Shown as configured or not, never by value</span>}>
        <div className="cpa-integrations">{s.integrations.map((i) => <span key={i.key} className={`is-${i.status}`}><i />{i.label}<small>{i.status === 'on' ? 'On' : i.status === 'partial' ? 'Half set up' : 'Off'}</small></span>)}</div>
      </Card>
      <Card title="AI Pulse Crew" icon={<Bot size={15} />}>
        <ul className="cpa-kv">
          <li><span>AI community</span><b className={s.ai.communityEnabled ? 'is-ok' : 'is-warn'}>{s.ai.communityEnabled ? 'Running' : 'Paused'}</b></li>
          <li><span>Crew reviews posted</span><b>{s.ai.crewReviews.toLocaleString()}</b></li>
        </ul>
        <div className="cpa-row-actions">
          <button type="button" className={`cpa-btn ${s.ai.communityEnabled ? 'is-danger' : 'is-ok'}`} disabled={busy === 'ai'} onClick={() => void post('ai', { enabled: !s.ai.communityEnabled }, (r) => (r.enabled ? 'AI community resumed' : 'AI community paused'))}>{s.ai.communityEnabled ? 'Pause AI community' : 'Resume AI community'}</button>
        </div>
        <div className="cpa-row-actions">
          <input className="cpa-input" placeholder="movie-1022789" value={crewId} onChange={(e) => setCrewId(e.target.value.trim())} aria-label="Title id" />
          <button type="button" className="cpa-btn is-ok" disabled={!crewId || busy === 'crew'} onClick={() => void post('crew', { titleId: crewId }, (r) => (r.created ? `Crew wrote ${r.created} takes` : `No takes written (${r.status})`))}><Sparkles size={14} /> {busy === 'crew' ? 'Writing…' : 'Write crew takes now'}</button>
        </div>
      </Card>
      <Card title="Site notice" icon={<Megaphone size={15} />} extra={s.notice ? <span className="cpa-tag is-ok">Live</span> : <span className="cpa-tag">None</span>}>
        <textarea className="cpa-input cpa-textarea" rows={3} maxLength={240} placeholder="A banner every visitor sees, e.g. scheduled maintenance tonight 11 pm IST." value={notice.text} onChange={(e) => setNotice({ ...notice, text: e.target.value })} />
        <div className="cpa-row-actions">
          <select className="cpa-select" value={notice.tone} onChange={(e) => setNotice({ ...notice, tone: e.target.value })} aria-label="Tone"><option value="info">Info</option><option value="warn">Warning</option><option value="success">Good news</option></select>
          <input className="cpa-input" placeholder="Link (optional, https:// or /path)" value={notice.link} onChange={(e) => setNotice({ ...notice, link: e.target.value })} />
          <select className="cpa-select" value={notice.hours} onChange={(e) => setNotice({ ...notice, hours: Number(e.target.value) })} aria-label="Show for"><option value={24}>1 day</option><option value={72}>3 days</option><option value={168}>1 week</option><option value={720}>30 days</option></select>
        </div>
        <div className="cpa-row-actions">
          <button type="button" className="cpa-btn is-ok" disabled={!notice.text.trim() || busy === 'notice'} onClick={() => void post('notice', notice, () => 'Notice is live for every visitor')}><Megaphone size={14} /> Publish notice</button>
          {s.notice && <button type="button" className="cpa-btn is-danger" disabled={busy === 'notice'} onClick={() => void post('notice', { text: '' }, () => 'Notice removed')}>Remove</button>}
        </div>
      </Card>
    </div>
  );
}

// ─── Member panel: deeper sections and actions ───────────────────────────────
interface Deep {
  verified: boolean;
  library: { counts: Record<string, number>; items: Array<{ titleId: string; title: string; poster: string | null; status: string; rating: number | null; at: string }> };
  lists: Array<{ id: string; title: string; visibility: string; items: number; createdAt: string }>;
  followers: Array<{ id: string; username: string | null; name: string; since: string }>;
  following: Array<{ id: string; username: string | null; name: string; since: string }>;
  sessions: Array<{ id: string; createdAt: string; expiresAt: string }>;
  signIns: string[];
  reportsBy: Array<{ type: string; id: string; reason: string; at: string; resolved: boolean }>;
  reportsAgainst: Array<{ type: string; id: string; reason: string; at: string; resolved: boolean }>;
  feedback: Record<string, number>;
  notifications: { total: number; unread: number };
}
export function MemberMore({ id, member, isAdmin, toast, onChanged, onDeleted, openMember }: {
  id: string; member: { name: string; username: string | null; bio: string; email: string }; isAdmin: boolean;
  toast: (t: string) => void; onChanged: () => void; onDeleted: () => void; openMember: (id: string) => void;
}) {
  const [d, setD] = useState<Deep | null>(null);
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ displayName: member.name, username: member.username || '', bio: member.bio });
  const [confirm, setConfirm] = useState('');
  const [tab, setTab] = useState<'library' | 'social' | 'security' | 'reports'>('library');
  const load = useCallback(() => { api<Deep>(`/admin/members/${encodeURIComponent(id)}/deep`).then(setD).catch(() => {}); }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setForm({ displayName: member.name, username: member.username || '', bio: member.bio }); }, [member.name, member.username, member.bio]);
  const post = async (path: string, body: unknown, ok: string) => {
    try { await api(`/admin/members/${encodeURIComponent(id)}/${path}`, 'POST', body); toast(ok); load(); onChanged(); return true; }
    catch (e) { toast((e as Error).message); return false; }
  };
  const exportJson = async () => {
    const res = await fetch(`/api/admin/members/${encodeURIComponent(id)}/export`, { credentials: 'same-origin' });
    if (!res.ok) { toast('Export failed'); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = `cinepulse-member-${(member.username || id).slice(0, 24)}.json`; a.click(); URL.revokeObjectURL(url);
    toast('Export downloaded (logged in the audit log)');
  };
  return (
    <>
      <div className="cpa-actions cpa-actions-2">
        <button type="button" className="cpa-btn" onClick={() => setEdit((v) => !v)}>{edit ? 'Close editor' : 'Edit profile'}</button>
        {d && <button type="button" className={`cpa-btn ${d.verified ? '' : 'is-ok'}`} onClick={() => void post('verify', { verified: !d.verified }, d.verified ? 'Verified badge removed' : 'Member verified')}>{d.verified ? 'Remove verified badge' : 'Verify member'}</button>}
        <button type="button" className="cpa-btn" onClick={() => void exportJson()}><Download size={14} /> Export data (JSON)</button>
      </div>
      {edit && (
        <div className="cpa-editor">
          <label>Display name<input className="cpa-input" value={form.displayName} maxLength={80} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></label>
          <label>Username<input className="cpa-input" value={form.username} maxLength={30} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })} /></label>
          <label>Bio<textarea className="cpa-input cpa-textarea" rows={3} maxLength={300} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} /></label>
          <button type="button" className="cpa-btn is-ok" onClick={() => void post('profile', form, 'Profile updated').then((ok) => ok && setEdit(false))}>Save changes</button>
        </div>
      )}

      <div className="cpa-subtabs" role="tablist">
        {([['library', 'Library & lists'], ['social', 'Followers'], ['security', 'Sessions & sign-ins'], ['reports', 'Reports & feedback']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {!d ? <div className="cpa-skel" style={{ height: 120 }} /> : (
        <div className="cpa-subpanel">
          {tab === 'library' && (
            <>
              <div className="cpa-chips">{Object.entries(d.library.counts).map(([k, v]) => <span key={k}>{label(k)} <b>{v}</b></span>)}{!Object.keys(d.library.counts).length && <span>Empty library</span>}</div>
              {d.library.items.length > 0 && <div className="cpa-posters">{d.library.items.map((it) => (
                <span key={it.titleId} title={`${it.title} · ${label(it.status)}${it.rating ? ` · ${it.rating}★` : ''}`}>
                  {it.poster ? <img src={it.poster.replace('/w500/', '/w185/')} alt="" loading="lazy" /> : <i>{it.title.slice(0, 2)}</i>}
                  <small>{label(it.status)}</small>
                </span>
              ))}</div>}
              <h4><ListChecks size={13} /> Lists</h4>
              {d.lists.length ? <ul className="cpa-mini">{d.lists.map((l) => <li key={l.id}><span><b>{l.title}</b> · {l.items} titles</span><small>{l.visibility} · {ago(l.createdAt)}</small></li>)}</ul> : <p className="cpa-empty">No lists.</p>}
            </>
          )}
          {tab === 'social' && (
            <div className="cpa-two">
              {(['followers', 'following'] as const).map((k) => (
                <div key={k}>
                  <h4>{k === 'followers' ? `Followers (${d.followers.length})` : `Following (${d.following.length})`}</h4>
                  {d[k].length ? <ul className="cpa-mini">{d[k].map((p) => <li key={p.id}><button type="button" className="cpa-link" onClick={() => openMember(p.id)}>{p.name}{p.username ? ` @${p.username}` : ''}</button><small>{ago(p.since)}</small></li>)}</ul> : <p className="cpa-empty">None.</p>}
                </div>
              ))}
            </div>
          )}
          {tab === 'security' && (
            <>
              <h4>Active sessions ({d.sessions.length})</h4>
              {d.sessions.length ? <ul className="cpa-mini">{d.sessions.map((s) => (
                <li key={s.id}><span>Signed in {ago(s.createdAt)} <small>· expires {new Date(toMs(s.expiresAt)).toLocaleDateString()}</small></span>
                  {!isAdmin && <button type="button" className="cpa-btn is-danger" onClick={() => void post('session', { session: s.id }, 'Session revoked')}>Revoke</button>}</li>
              ))}</ul> : <p className="cpa-empty">No active sessions.</p>}
              <h4>Sign-in history</h4>
              {d.signIns.length ? <ul className="cpa-mini">{d.signIns.map((t, i) => <li key={i}><span>Signed in</span><small>{new Date(toMs(t)).toLocaleString()}</small></li>)}</ul> : <p className="cpa-empty">No sign-ins recorded since the audit log started.</p>}
              <p className="cpa-dim cpa-small">Notifications: {d.notifications.total} received, {d.notifications.unread} unread.</p>
            </>
          )}
          {tab === 'reports' && (
            <>
              <h4>Reports against their posts ({d.reportsAgainst.length})</h4>
              {d.reportsAgainst.length ? <ul className="cpa-mini">{d.reportsAgainst.map((r, i) => <li key={i}><span>{label(r.reason)} <small>· {r.type}</small></span><small>{r.resolved ? 'resolved' : 'open'} · {ago(r.at)}</small></li>)}</ul> : <p className="cpa-empty">None.</p>}
              <h4>Reports they filed ({d.reportsBy.length})</h4>
              {d.reportsBy.length ? <ul className="cpa-mini">{d.reportsBy.map((r, i) => <li key={i}><span>{label(r.reason)} <small>· {r.type}</small></span><small>{r.resolved ? 'resolved' : 'open'} · {ago(r.at)}</small></li>)}</ul> : <p className="cpa-empty">None.</p>}
              <h4>Recommendation feedback</h4>
              <div className="cpa-chips">{Object.entries(d.feedback).map(([k, v]) => <span key={k}>{label(k)} <b>{v}</b></span>)}{!Object.keys(d.feedback).length && <span>No feedback</span>}</div>
            </>
          )}
        </div>
      )}

      {!isAdmin && (
        <div className="cpa-danger-zone">
          <h4><Trash2 size={13} /> Danger zone</h4>
          <p>Deleting removes the account and everything they posted, permanently. Type <b>{member.username || member.email}</b> to confirm.</p>
          <div className="cpa-row-actions">
            <input className="cpa-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={member.username || member.email} aria-label="Type the username to confirm" />
            <button type="button" className="cpa-btn is-danger" disabled={confirm.trim().toLowerCase() !== (member.username || member.email).toLowerCase()}
              onClick={() => void post('delete', { confirm }, 'Account deleted').then((ok) => ok && onDeleted())}><Trash2 size={14} /> Delete account</button>
          </div>
        </div>
      )}
    </>
  );
}
