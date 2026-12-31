'use client';
/** "Add to list" on a title page: tick the lists that should hold it, or start a new one with it. */
import { useEffect, useState } from 'react';
import { Check, ListPlus, LoaderCircle, Plus } from 'lucide-react';
import type { UserList } from '@/lib/types';
import { api } from './client';
import { useApp } from './Context';
import { ErrorBox, Modal } from './UI';
import { openList } from './listLinks';
import { ListFan, VISIBILITY, filmsLabel, fromOwn } from './listShared';

export function AddToListButton({ titleId, titleName }: { titleId: string; titleName: string }) {
  const { needAuth } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ovx-action" onClick={() => { if (needAuth()) setOpen(true); }} aria-haspopup="dialog"><ListPlus size={15} /> Add to list</button>
      {open && <AddToListDialog titleId={titleId} titleName={titleName} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddToListDialog({ titleId, titleName, onClose }: { titleId: string; titleName: string; onClose: () => void }) {
  const { toast } = useApp();
  const [lists, setLists] = useState<UserList[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const load = () => {
    setError('');
    api<{ lists: UserList[] }>(`/lists/mine?title=${encodeURIComponent(titleId)}`)
      .then((r) => setLists(r.lists))
      .catch((e) => setError((e as Error).message || 'Your lists could not load.'));
  };
  useEffect(load, [titleId]);

  const patch = (id: string, change: Partial<UserList>) => setLists((all) => (all ?? []).map((l) => (l.id === id ? { ...l, ...change } : l)));
  async function toggle(l: UserList) {
    if (busy.has(l.id)) return;
    const on = !l.contains;
    setBusy((b) => new Set(b).add(l.id));
    patch(l.id, { contains: on, itemCount: (l.itemCount ?? 0) + (on ? 1 : -1) });
    try {
      const r = await api<{ itemCount: number }>(`/lists/${encodeURIComponent(l.id)}/films/${encodeURIComponent(titleId)}`, on ? 'PUT' : 'DELETE');
      patch(l.id, { itemCount: r.itemCount });
    } catch (e) {
      patch(l.id, { contains: !on, itemCount: l.itemCount });
      toast((e as Error).message);
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(l.id); return n; });
    }
  }
  async function create() {
    if (!name.trim() || creating) return;
    setCreating(true);
    try {
      await api('/lists', 'POST', { name, titleIds: [titleId] });
      setName('');
      load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal label={`Add ${titleName} to a list`} onClose={onClose}>
      <div className="al">
        <header><h2>Add to list</h2><p>{titleName}</p></header>
        <form className="al-new" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Start a new list with it" aria-label="Name for a new list" />
          <button type="submit" className="button primary small" disabled={!name.trim() || creating}>{creating ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />} Create</button>
        </form>
        {error ? <ErrorBox message={error} retry={load} /> : lists === null ? (
          <div className="al-rows" aria-busy="true" role="status" aria-label="Loading your lists">{[0, 1, 2].map((i) => <div key={i} className="ex-skel al-skel" />)}</div>
        ) : lists.length === 0 ? (
          <p className="al-none">You have no lists yet. Name one above and this title goes straight in. New lists are public; you can change that when you edit one.</p>
        ) : (
          <ul className="al-rows">
            {lists.map((l) => (
              <li key={l.id}>
                <button type="button" className={`al-row ${l.contains ? 'is-on' : ''}`} onClick={() => void toggle(l)} aria-pressed={Boolean(l.contains)}>
                  <ListFan covers={fromOwn(l).covers} />
                  <span><b>{l.name}</b><small>{filmsLabel(l.itemCount ?? 0)} · {VISIBILITY[l.visibility].label}</small></span>
                  <i aria-hidden="true"><Check size={15} /></i>
                </button>
                <button type="button" className="al-open" onClick={() => { onClose(); openList(l.id); }} aria-label={`Open ${l.name}`}>Open</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
