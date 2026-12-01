'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Info, LoaderCircle, Shield, Sparkles, Trash2, Users, Zap } from 'lucide-react';
import { api } from '@/components/client';
import { DemoBadge } from '@/components/DemoBadge';
import './demo-crowd.css';

interface Status {
  counts: { members: number; reviews: number; firstImpressions: number; comments: number; replies: number; likes: number; follows: number; watched: number; watchlist: number; calls: number; activity: number };
  realMembers: number;
  lastTick: { at: string; actions: string[] } | null;
  ticksToday: number;
  dailyMax: number;
  aiConfigured: boolean;
}
type SeedResult = Status & { text?: { ai: number; template: number; provider: string | null; aiCallsUsed: number } };
type TickResult = { actions: string[]; skipped?: string; status: Status };

/** Admins only: seed, top up and remove the labelled demo crowd (lib/demoCrowd.ts). */
export default function DemoCrowdPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [denied, setDenied] = useState('');
  const [busy, setBusy] = useState<'' | 'seed' | 'tick' | 'remove'>('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState('');

  const load = async () => {
    try { setStatus(await api<Status>('/admin/demo-crowd')); setDenied(''); } catch (e) { setDenied((e as Error).message || 'Admin access required'); }
  };
  useEffect(() => { void load(); }, []);

  const run = async (kind: 'seed' | 'tick' | 'remove') => {
    setBusy(kind);
    setNote(kind === 'seed' ? 'Seeding… this can take up to a minute while reviews are written.' : '');
    try {
      if (kind === 'seed') {
        const r = await api<SeedResult>('/admin/demo-crowd/seed', 'POST');
        setStatus(r);
        setNote(`Done: ${r.counts.members} demo members, ${r.counts.reviews + r.counts.firstImpressions} reviews.${r.text ? ` New text this run: ${r.text.ai} written by AI${r.text.provider ? ` (${r.text.provider})` : ''}, ${r.text.template} from templates.` : ''} Seeding again only fills gaps.`);
      } else if (kind === 'tick') {
        const r = await api<TickResult>('/admin/demo-crowd/tick', 'POST');
        setStatus(r.status);
        setNote(r.actions.length ? `Added: ${r.actions.join('; ')}.` : r.skipped === 'not-seeded' ? 'Seed the demo crowd first.' : 'Nothing new to add right now.');
      } else {
        const r = await api<{ removedMembers: number; removedReviews: number; removedComments: number; status: Status }>('/admin/demo-crowd/remove', 'POST', { confirm: 'REMOVE' });
        setStatus(r.status);
        setConfirm('');
        setNote(`Removed ${r.removedMembers} demo members, ${r.removedReviews} reviews and ${r.removedComments} comments, plus their ratings, calls, likes and follows. Real members’ content is untouched.`);
      }
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const c = status?.counts;
  return (
    <main className="mod-page">
      <header className="mod-head">
        <Link href="/" className="text-link"><ArrowLeft size={15} /> Back to CinePulse</Link>
        <h1><Users size={24} /> Demo crowd</h1>
        <p>Sample members who post reviews, comments and calls so a new community doesn’t look empty. Add them while you grow; remove them in one click when real members arrive.</p>
      </header>

      {denied ? (
        <div className="mod-empty"><Shield size={28} /><h2>Admins only</h2><p>{denied}. Sign in with an account listed in ADMIN_EMAILS.</p></div>
      ) : !status || !c ? (
        <div className="mod-empty"><LoaderCircle size={24} className="spin" /><p>Counting…</p></div>
      ) : (
        <div className="dc">
          <div className="dc-note" role="note">
            <Info size={16} />
            <p>
              Demo members are labelled publicly: a <DemoBadge /> pill next to their name on every review, comment, feed item and leaderboard, and a
              “This is a demo profile” banner on their profile. They can’t sign in, have no deliverable email, never receive or trigger emails or
              notifications, and are left out of real-member counts, crowd percentages, the main leaderboard and the sitemap.
            </p>
          </div>

          <div className="dc-stats">
            <div><b>{c.members}</b><small>demo members</small></div>
            <div><b>{c.reviews + c.firstImpressions}</b><small>reviews &amp; first impressions</small></div>
            <div><b>{c.comments + c.replies}</b><small>comments &amp; replies</small></div>
            <div><b>{c.calls}</b><small>hit/flop calls</small></div>
            <div><b>{c.watched}</b><small>diary logs</small></div>
            <div><b>{c.likes}</b><small>likes</small></div>
            <div><b>{c.follows}</b><small>follows</small></div>
            <div className="is-real"><b>{status.realMembers}</b><small>real members (counted separately)</small></div>
          </div>

          <div className="dc-actions">
            <button type="button" className="button primary" disabled={Boolean(busy)} onClick={() => void run('seed')}>
              {busy === 'seed' ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />} {c.members ? 'Seed again (fill gaps)' : 'Seed demo crowd'}
            </button>
            <button type="button" className="button secondary" disabled={Boolean(busy) || !c.members} onClick={() => void run('tick')}>
              {busy === 'tick' ? <LoaderCircle size={15} className="spin" /> : <Zap size={15} />} Add activity now
            </button>
            <div className="dc-remove">
              <label>Type <code>REMOVE</code> to delete all demo members
                <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="REMOVE" autoComplete="off" disabled={Boolean(busy)} />
              </label>
              <button type="button" className="button danger" disabled={Boolean(busy) || confirm !== 'REMOVE' || !c.members} onClick={() => void run('remove')}>
                {busy === 'remove' ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />} Remove all
              </button>
            </div>
          </div>
          {note && <p className="dc-msg" role="status">{note}</p>}

          <div className="dc-log">
            <b>Ongoing activity</b>
            <small>
              The daily cron adds up to {status.dailyMax} demo actions a day ({status.ticksToday} so far today). Set DEMO_CROWD_AUTO_TICK=0 to stop it,
              or DEMO_CROWD_DAILY_MAX to change the cap. Review text is {status.aiConfigured ? 'written by the configured AI provider (within a small budget), with templates as the fallback' : 'built from templates (no AI provider key is set)'}.
            </small>
            {status.lastTick && status.lastTick.actions.length > 0 && (
              <>
                <small>Last run {new Date(status.lastTick.at).toLocaleString('en-IN')}:</small>
                <ul>{status.lastTick.actions.map((a) => <li key={a}>{a}</li>)}</ul>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
