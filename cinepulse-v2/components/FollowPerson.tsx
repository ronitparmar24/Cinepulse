'use client';
/** Follow / Following for an actor, director, writer or composer. */
import { useEffect, useState } from 'react';
import { BellRing, Plus } from 'lucide-react';
import { api } from './client';
import { useApp } from './Context';
import './people.css';

/** Fired after a follow or unfollow, so every button and page showing that person agrees. */
export const PERSON_FOLLOW_EVENT = 'cinepulse:person-follow';
type FollowChange = { id: number; following: boolean };

export function FollowPersonButton({ personId, name, following, small = false }: {
  personId: number; name: string;
  /** Pass it when already known; left out, the button asks the server. */
  following?: boolean; small?: boolean;
}) {
  const { user, needAuth, toast } = useApp();
  const [on, setOn] = useState(Boolean(following));
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (following !== undefined) setOn(following); }, [following]);
  useEffect(() => {
    if (following !== undefined) return;
    if (!user) { setOn(false); return; }
    const controller = new AbortController();
    api<{ following: boolean }>(`/people/${personId}`, 'GET', undefined, controller.signal).then((r) => setOn(r.following)).catch(() => {});
    return () => controller.abort();
  }, [personId, user, following]);
  useEffect(() => {
    const changed = (e: Event) => { const d = (e as CustomEvent<FollowChange>).detail; if (d.id === personId) setOn(d.following); };
    window.addEventListener(PERSON_FOLLOW_EVENT, changed);
    return () => window.removeEventListener(PERSON_FOLLOW_EVENT, changed);
  }, [personId]);

  const toggle = async () => {
    if (!needAuth() || busy) return;
    const next = !on;
    setBusy(true);
    setOn(next);
    try {
      await api(`/people/${personId}/follow`, next ? 'POST' : 'DELETE');
      window.dispatchEvent(new CustomEvent<FollowChange>(PERSON_FOLLOW_EVENT, { detail: { id: personId, following: next } }));
      if (next) toast(`Following ${name}. We’ll tell you when a new project is announced.`);
    } catch (e) {
      setOn(!next);
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" className={`fp ${on ? 'is-on' : ''} ${small ? 'is-small' : ''}`} onClick={() => void toggle()} aria-pressed={on} aria-label={on ? `Following ${name}. Tap to unfollow` : `Follow ${name}`}>
      <span className="fp-a" aria-hidden="true"><Plus size={15} /> Follow</span>
      <span className="fp-b" aria-hidden="true"><BellRing size={14} /> Following</span>
    </button>
  );
}
