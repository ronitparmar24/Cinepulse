'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Clock, LoaderCircle, RotateCcw, X } from 'lucide-react';
import { api } from './client';
import { useApp } from './Context';
import { VerifiedMark, refreshVerified } from './VerifiedBadge';

interface State {
  verified: boolean; verifiedAt: string | null; canApplyAt: string | null;
  request: { id: string; category: string; statement: string; link: string | null; status: 'pending' | 'approved' | 'declined' | 'withdrawn'; recheck: boolean; createdAt: string; note: string | null } | null;
  categories: Array<{ key: string; label: string }>;
}
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
const MIN = 20;
const MAX = 500;

/** Profile → Overview: ask for the blue tick, see how the request is going, or see that you have it. */
export function VerifyCard() {
  const { user, refresh, toast } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('');
  const [statement, setStatement] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api<State>('/verification').then((s) => {
      if (!alive) return;
      setState(s);
      // Decided since this page loaded: bring the name and every tick on the page up to date.
      if (s.verified !== Boolean(user?.isVerified)) { void refresh(); refreshVerified(); }
    }).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.username, user?.displayName]);

  if (!state) return null;
  const { request } = state;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!category) { setError('Pick what describes you best.'); return; }
    if (statement.trim().length < MIN) { setError(`Tell us a little more: at least ${MIN} characters.`); return; }
    setBusy(true);
    try {
      setState(await api<State>('/verification', 'POST', { category, statement, link }));
      setOpen(false);
      toast('Request sent. You’ll get a notification when it’s decided.');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function withdraw() {
    setBusy(true);
    try { setState(await api<State>('/verification', 'DELETE')); toast('Request taken back.'); }
    catch (err) { toast((err as Error).message); }
    finally { setBusy(false); }
  }

  if (state.verified) {
    return (
      <div className="vf-card is-on">
        <VerifiedMark size={34} />
        <div className="vf-text"><b>You’re verified</b><small>{state.verifiedAt ? `Since ${day(state.verifiedAt)}. ` : ''}Changing your name or username takes the tick off until it’s checked again.</small></div>
      </div>
    );
  }
  if (request?.status === 'pending') {
    return (
      <div className="vf-card is-wait">
        <span className="vf-icon"><Clock size={18} /></span>
        <div className="vf-text"><b>{request.recheck ? 'Your new name is being checked' : 'Your request is with the team'}</b><small>Sent {day(request.createdAt)}. You’ll get a notification either way.</small></div>
        <button type="button" className="vf-btn" onClick={() => void withdraw()} disabled={busy}><X size={14} /> Take back</button>
      </div>
    );
  }
  const declined = request?.status === 'declined';
  return (
    <div className={`vf-card${open ? ' is-open' : ''}`}>
      <VerifiedMark size={34} className="is-ghost" />
      <div className="vf-text">
        <b>{declined ? 'Your last request wasn’t approved' : 'Get verified'}</b>
        <small>
          {declined && request?.note ? `“${request.note}” ` : ''}
          {state.canApplyAt ? `You can ask again from ${day(state.canApplyAt)}.` : 'For creators, critics, people in film and organisations. An admin checks every request.'}
        </small>
      </div>
      {!state.canApplyAt && !open && <button type="button" className="vf-btn is-main" onClick={() => setOpen(true)}>{declined ? <><RotateCcw size={14} /> Ask again</> : <>Request <ArrowRight size={14} /></>}</button>}
      {open && (
        <form className="vf-form" onSubmit={submit} noValidate>
          <fieldset>
            <legend>What describes you best?</legend>
            <div className="vf-cats">
              {state.categories.map((c) => (
                <label key={c.key} className={category === c.key ? 'is-on' : ''}>
                  <input type="radio" name="vf-category" value={c.key} checked={category === c.key} onChange={() => setCategory(c.key)} />{c.label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="vf-field">Why should people know it’s really you?
            <textarea rows={3} maxLength={MAX} value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="Where your work appears, what you’re known for…" />
            <small>{statement.length}/{MAX}</small>
          </label>
          <label className="vf-field">A link that shows it <span>(optional, helps a lot)</span>
            <input type="url" inputMode="url" maxLength={300} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://your-site-or-channel" />
          </label>
          <p className="vf-note">Only CinePulse admins see this. Never send ID documents or passwords.</p>
          {error && <p className="vf-error" role="alert">{error}</p>}
          <div className="vf-row">
            <button type="button" className="vf-btn" onClick={() => { setOpen(false); setError(''); }}>Cancel</button>
            <button type="submit" className="vf-btn is-main" disabled={busy}>{busy ? <><LoaderCircle size={14} className="spin" /> Sending…</> : 'Send request'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
