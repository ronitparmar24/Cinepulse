'use client';
/**
 * Create or edit a list: details on one side, a search to add films on the other. Films are
 * reordered by dragging the handle, with the up/down buttons, or with the arrow keys on the handle.
 * Unsaved work is kept for the tab, so closing the editor by accident loses nothing.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Clapperboard, GripVertical, ListOrdered, LoaderCircle, MessageSquareText, Plus, Search, X } from 'lucide-react';
import type { Title, UserList, VisibilityLevel } from '@/lib/types';
import { dropIndex, moveItem, type RowBox } from '@/lib/reorder';
import { api, tmdbImg } from './client';
import { useApp } from './Context';
import { Modal } from './UI';
import { prefersReducedMotion } from './PredictKit';
import { VISIBILITY, filmsLabel, useTitleSearch, type ListDetailView, type ListFilmView } from './listShared';

const NAME_MAX = 100, DESCRIPTION_MAX = 600, NOTE_MAX = 280, FILMS_MAX = 250;
type Draft = { name: string; description: string; isRanked: boolean; visibility: VisibilityLevel; films: ListFilmView[] };

const draftKey = (id: string | undefined) => `cinepulse:list-draft:${id ?? 'new'}`;
function readDraft(key: string): Draft | null {
  try { const d = JSON.parse(sessionStorage.getItem(key) || 'null'); return d && Array.isArray(d.films) ? d : null; } catch { return null; }
}
const poster = (f: ListFilmView, size: 92 | 154 = 92) => (f.poster
  ? <img src={tmdbImg(f.poster, size)} alt="" loading="lazy" decoding="async" />
  : <span className="le-noposter"><Clapperboard size={16} /></span>);
const year = (d: string | null | undefined) => (d ? d.slice(0, 4) : 'TBA');

export function ListEditor({ list, startName = '', onClose, onSaved }: {
  /** The list being edited; leave out to create one. */
  list?: ListDetailView;
  startName?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { toast } = useApp();
  const key = draftKey(list?.id);
  const saved = useMemo<Draft>(() => ({
    name: list?.name ?? startName, description: list?.description ?? '', isRanked: list?.isRanked ?? false,
    visibility: list?.visibility ?? 'public', films: list?.films ?? [],
  }), [list, startName]);
  const [restored, setRestored] = useState(() => !startName && readDraft(key) !== null);
  const [draft, setDraft] = useState<Draft>(() => (startName ? null : readDraft(key)) ?? saved);
  const [query, setQuery] = useState('');
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const { results, searching, failed } = useTitleSearch(query);
  const { films } = draft;
  const inList = useMemo(() => new Set(films.map((f) => f.titleId)), [films]);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    try { if (dirty) sessionStorage.setItem(key, JSON.stringify(draft)); else sessionStorage.removeItem(key); } catch {}
  }, [draft, dirty, key]);

  function toggleFilm(t: Title) {
    if (inList.has(t.id)) { set({ films: films.filter((f) => f.titleId !== t.id) }); setSaid(`${t.title} removed`); return; }
    if (films.length >= FILMS_MAX) { toast(`A list can hold up to ${FILMS_MAX} titles.`); return; }
    set({ films: [...films, { titleId: t.id, title: t.title, poster: t.poster, releaseDate: t.releaseDate, mediaType: t.mediaType }] });
    setSaid(`${t.title} added`);
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= films.length || to === from) return;
    setSaid(`${films[from].title} moved to number ${to + 1} of ${films.length}`);
    setDraft((d) => ({ ...d, films: moveItem(d.films, from, to) }));
  }

  // ─── Reordering ───────────────────────────────────────────────────────────
  const rowsRef = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const tops = useRef(new Map<string, number>());
  const settleFrom = useRef<{ id: string; top: number } | null>(null);
  const order = films.map((f) => f.titleId).join('|');
  // After any change of order each row glides from where it was to where it is now.
  useLayoutEffect(() => {
    const el = rowsRef.current;
    if (!el) { tops.current = new Map(); return; }
    const still = prefersReducedMotion();
    const next = new Map<string, number>();
    const dropped = settleFrom.current;
    settleFrom.current = null;
    for (const row of Array.from(el.children) as HTMLElement[]) {
      const id = row.dataset.id!;
      const top = row.offsetTop;
      next.set(id, top);
      // Rows a drag already slid into place only need the dropped one to settle.
      const before = dropped ? (dropped.id === id ? dropped.top : undefined) : tops.current.get(id);
      if (!still && before !== undefined && Math.abs(before - top) > 1) {
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    tops.current = next;
  }, [order]);

  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  function startDrag(e: React.PointerEvent, from: number) {
    if (e.button !== 0 || stopDrag.current) return;
    const el = rowsRef.current;
    if (!el || films.length < 2) return;
    e.preventDefault();
    const rows = Array.from(el.children) as HTMLElement[];
    const boxes: RowBox[] = rows.map((r) => ({ top: r.offsetTop, height: r.offsetHeight }));
    const step = boxes[1].top - boxes[0].top - boxes[0].height + boxes[from].height; // its height plus the gap
    const scroller = el.closest<HTMLElement>('.modal-scroller');
    const scroll0 = scroller?.scrollTop ?? 0;
    const y0 = e.clientY;
    let y = y0, to = from, raf = 0;
    const id = films[from].titleId;
    setDragging(id);
    const draw = () => {
      const dy = y - y0 + ((scroller?.scrollTop ?? 0) - scroll0);
      to = dropIndex(boxes, from, dy);
      rows.forEach((row, i) => {
        if (i === from) { row.style.transform = `translateY(${dy}px)`; return; }
        const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
        row.style.transform = shift ? `translateY(${shift}px)` : '';
      });
      return dy;
    };
    const loop = () => {
      // Near the top or bottom edge the list scrolls under the row being dragged.
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        const edge = 70;
        const pull = y < box.top + edge ? y - box.top - edge : y > box.bottom - edge ? y - box.bottom + edge : 0;
        if (pull) { scroller.scrollTop += Math.max(-14, Math.min(14, pull / 5)); draw(); }
      }
      raf = requestAnimationFrame(loop);
    };
    const moved = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) { y = ev.clientY; draw(); } };
    const end = (keep: boolean) => {
      const dy = draw();
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', moved);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      stopDrag.current = null;
      rows.forEach((r) => { r.style.transition = 'none'; r.style.transform = ''; });
      requestAnimationFrame(() => rows.forEach((r) => { r.style.transition = ''; }));
      setDragging(null);
      if (keep && to !== from) { settleFrom.current = { id, top: boxes[from].top + dy }; move(from, to); }
      else if (!prefersReducedMotion()) rows[from].animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) end(true); };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) end(false); };
    window.addEventListener('pointermove', moved);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    stopDrag.current = () => end(false);
    raf = requestAnimationFrame(loop);
  }

  async function save() {
    if (saving) return;
    if (!draft.name.trim()) { setError('Give your list a name first.'); return; }
    setSaving(true);
    setError('');
    const payload = {
      name: draft.name, description: draft.description, isRanked: draft.isRanked, visibility: draft.visibility,
      items: films.map((f) => (f.note?.trim() ? { titleId: f.titleId, note: f.note } : { titleId: f.titleId })),
    };
    try {
      const id = list ? (await api(`/lists/${encodeURIComponent(list.id)}`, 'PUT', payload), list.id) : (await api<{ list: UserList }>('/lists', 'POST', payload)).list.id;
      try { sessionStorage.removeItem(key); } catch {}
      toast(list ? 'List saved.' : 'Your list is ready.');
      onSaved(id);
    } catch (e) {
      setError((e as Error).message || 'The list could not be saved. Try again.');
      setSaving(false);
    }
  }

  return (
    <Modal label={list ? `Edit ${list.name}` : 'New list'} wide onClose={onClose}>
      <form className="le" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <header className="le-head">
          <h2>{list ? 'Edit list' : 'New list'}</h2>
          {restored && dirty && (
            <p className="le-restored">Your unsaved changes are back. <button type="button" onClick={() => { setDraft(saved); setRestored(false); }}>Discard them</button></p>
          )}
        </header>

        <div className="le-details">
          <label className="le-field">
            <span>Name</span>
            <input value={draft.name} maxLength={NAME_MAX} placeholder="Heists that actually work" onChange={(e) => { set({ name: e.target.value }); setError(''); }} aria-invalid={Boolean(error) && !draft.name.trim()} />
          </label>
          <label className="le-field">
            <span>Description <small>{draft.description.length > DESCRIPTION_MAX - 120 ? `${DESCRIPTION_MAX - draft.description.length} left` : 'optional'}</small></span>
            <textarea rows={3} value={draft.description} maxLength={DESCRIPTION_MAX} placeholder="What ties these together?" onChange={(e) => set({ description: e.target.value })} />
          </label>
          <fieldset className="le-field">
            <legend>Who can see it</legend>
            <div className="le-seg">
              {(Object.keys(VISIBILITY) as VisibilityLevel[]).map((v) => {
                const { label, Icon } = VISIBILITY[v];
                return (
                  <label key={v} className={draft.visibility === v ? 'is-on' : ''}>
                    <input type="radio" name="visibility" checked={draft.visibility === v} onChange={() => set({ visibility: v })} />
                    <Icon size={14} aria-hidden="true" /> {label}
                  </label>
                );
              })}
            </div>
            <small className="le-hint">{VISIBILITY[draft.visibility].hint}.</small>
          </fieldset>
          <label className="le-switch">
            <input type="checkbox" role="switch" checked={draft.isRanked} onChange={(e) => set({ isRanked: e.target.checked })} />
            <i aria-hidden="true" />
            <span><b><ListOrdered size={14} aria-hidden="true" /> Ranked list</b><small>Number the titles in order.</small></span>
          </label>
        </div>

        <section className="le-search" aria-label="Add titles">
          <div className="le-box">
            {searching ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search films and series to add" aria-label="Search films and series to add"
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
          </div>
          <ul className="le-results" aria-label={query.trim() ? 'Search results' : 'Trending titles'}>
            {results === null
              ? Array.from({ length: 6 }, (_, i) => <li key={i} className="ex-skel le-skel" />)
              : results.length === 0
                ? <li className="le-none">{failed ? 'Search isn’t responding. Try again in a moment.' : `Nothing found for “${query.trim()}”.`}</li>
                : results.map((t) => {
                  const on = inList.has(t.id);
                  return (
                    <li key={t.id}>
                      <button type="button" className={`le-result ${on ? 'is-on' : ''}`} onClick={() => toggleFilm(t)} aria-pressed={on} aria-label={`${on ? 'Remove' : 'Add'} ${t.title} (${year(t.releaseDate)})`}>
                        {poster({ titleId: t.id, title: t.title, poster: t.poster, releaseDate: t.releaseDate })}
                        <span><b>{t.title}</b><small>{year(t.releaseDate)} · {t.mediaType === 'tv' ? 'Series' : 'Film'}</small></span>
                        <i aria-hidden="true"><Plus size={16} className="is-plus" /><Check size={16} className="is-check" /></i>
                      </button>
                    </li>
                  );
                })}
          </ul>
        </section>

        <section className="le-films" aria-label="Titles in this list">
          <h3>In this list <small>{filmsLabel(films.length)}</small></h3>
          {films.length === 0 ? (
            <p className="le-none is-box">Nothing here yet. Search and tap a title to add it.</p>
          ) : (
            <ol ref={rowsRef} className={dragging ? 'is-dragging' : ''}>
              {films.map((f, i) => (
                <li key={f.titleId} data-id={f.titleId} className={`le-row ${dragging === f.titleId ? 'is-drag' : ''}`}>
                  <button type="button" className="le-grip" onPointerDown={(e) => startDrag(e, i)} aria-label={`Move ${f.title}. Use the up and down arrow keys.`}
                    onKeyDown={(e) => { if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); } if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); } }}>
                    <GripVertical size={16} />
                  </button>
                  {draft.isRanked && <span className="le-num">{i + 1}</span>}
                  {poster(f)}
                  <span className="le-name"><b>{f.title}</b><small>{year(f.releaseDate)}{f.note && noteFor !== f.titleId ? ` · “${f.note}”` : ''}</small></span>
                  <span className="le-tools">
                    <button type="button" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${f.title} up`}><ArrowUp size={15} /></button>
                    <button type="button" onClick={() => move(i, i + 1)} disabled={i === films.length - 1} aria-label={`Move ${f.title} down`}><ArrowDown size={15} /></button>
                    <button type="button" className={f.note ? 'is-on' : ''} onClick={() => setNoteFor(noteFor === f.titleId ? null : f.titleId)} aria-expanded={noteFor === f.titleId} aria-label={`${f.note ? 'Edit' : 'Add'} note for ${f.title}`}><MessageSquareText size={15} /></button>
                    <button type="button" onClick={() => { set({ films: films.filter((x) => x.titleId !== f.titleId) }); setSaid(`${f.title} removed`); }} aria-label={`Remove ${f.title}`}><X size={15} /></button>
                  </span>
                  {noteFor === f.titleId && (
                    <textarea className="le-note" rows={2} autoFocus maxLength={NOTE_MAX} value={f.note ?? ''} placeholder="Why is it on the list?" aria-label={`Note for ${f.title}`}
                      onChange={(e) => set({ films: films.map((x) => (x.titleId === f.titleId ? { ...x, note: e.target.value } : x)) })} />
                  )}
                </li>
              ))}
            </ol>
          )}
          <p className="sr-only" role="status">{said}</p>
        </section>

        <footer className="le-foot">
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="button primary" disabled={saving}>{saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />} {list ? 'Save changes' : 'Create list'}</button>
        </footer>
      </form>
    </Modal>
  );
}
