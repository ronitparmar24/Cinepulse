'use client';
/**
 * List Studio. The front page shows members' lists, your own and the ones you saved; opening one
 * shows its titles (numbered when ranked, with the owner's notes), how much of it you have seen,
 * likes, saves and comments. The open list lives in the address (&list=<id>) so it can be shared.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, Bookmark, BookmarkCheck, Clapperboard, Compass, Dices, Heart, ListOrdered, ListVideo, Pencil, Plus, Share2, Trash2, UserRound } from 'lucide-react';
import type { TrendingList, UserList } from '@/lib/types';
import { api, scrollBehavior, tmdbImg } from './client';
import { useApp } from './Context';
import { Empty, ErrorBox, Modal } from './UI';
import { PkHero, PkTabs, Ring, prefersReducedMotion, stagger } from './PredictKit';
import { ReviewThread } from './ReviewThread';
import { ListEditor } from './ListEditor';
import { OPEN_LIST_EVENT, listFromUrl, listUrl } from './listLinks';
import { ListFan, VISIBILITY, filmsLabel, fromOwn, fromTrending, type ListCardView, type ListDetailView } from './listShared';

type Shelf = 'discover' | 'mine' | 'saved';
const IDEAS = ['Films I can quote end to end', 'Best soundtracks, ranked', 'Watch these with the lights off', 'Comfort rewatches'];

/** Runs a state change inside a view transition, so the tapped cover grows into the page's cover. */
function morph(change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (!doc.startViewTransition || prefersReducedMotion()) { change(); return; }
  const html = document.documentElement;
  html.dataset.navScope = 'section';
  const done = () => { delete html.dataset.navScope; };
  doc.startViewTransition(() => flushSync(change)).finished.then(done, done);
}

export function ListsView() {
  const [openId, setOpenId] = useState<string | null>(() => listFromUrl());
  // What the shelf already knows about the list being opened, shown until the full list arrives.
  const [preview, setPreview] = useState<ListCardView | null>(null);
  const [shelf, setShelf] = useState<Shelf>('discover');
  const [editor, setEditor] = useState<{ startName?: string } | null>(null);
  const { needAuth } = useApp();

  useEffect(() => {
    const sync = () => {
      // A title opened over the list replaces the address for a moment; the list stays put behind it.
      if (new URLSearchParams(window.location.search).has('title')) return;
      setPreview(null);
      setOpenId(listFromUrl());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('cinepulse:navigated', sync);
    window.addEventListener(OPEN_LIST_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('cinepulse:navigated', sync);
      window.removeEventListener(OPEN_LIST_EVENT, sync);
    };
  }, []);

  const open = useCallback((id: string, card?: ListCardView, cover?: HTMLElement | null) => {
    window.history.pushState({ cinepulseList: true }, '', listUrl(id));
    if (cover) cover.style.viewTransitionName = 'list-cover';
    morph(() => {
      setPreview(card ?? null);
      setOpenId(id);
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  }, []);
  const back = useCallback(() => {
    if (window.history.state?.cinepulseList) { window.history.back(); return; }
    window.history.pushState(null, '', '/?view=lists');
    setOpenId(null);
  }, []);

  return (
    <div className="section ls-page">
      {openId ? (
        <ListPage key={openId} id={openId} preview={preview?.id === openId ? preview : null} onBack={back} />
      ) : (
        <Shelves shelf={shelf} onShelf={setShelf} onOpen={open} onCreate={(startName) => { if (needAuth()) setEditor({ startName }); }} />
      )}
      {editor && <ListEditor startName={editor.startName} onClose={() => setEditor(null)} onSaved={(id) => { setEditor(null); setShelf('mine'); open(id); }} />}
    </div>
  );
}

// ─── Front page ───────────────────────────────────────────────────────────────

function Shelves({ shelf, onShelf, onOpen, onCreate }: {
  shelf: Shelf; onShelf: (s: Shelf) => void; onOpen: (id: string, card: ListCardView, cover: HTMLElement | null) => void; onCreate: (startName?: string) => void;
}) {
  const { user, showAuth } = useApp();
  const [cards, setCards] = useState<Partial<Record<Shelf, ListCardView[]>>>({});
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const needsUser = shelf !== 'discover' && !user;

  useEffect(() => {
    if (needsUser) return;
    const controller = new AbortController();
    setError('');
    const get = <T,>(path: string) => api<T>(path, 'GET', undefined, controller.signal);
    const load = shelf === 'mine'
      ? get<{ lists: UserList[] }>('/lists/mine').then((r) => r.lists.map(fromOwn))
      : shelf === 'saved'
        ? get<{ lists: TrendingList[] }>(`/users/${encodeURIComponent(user?.username || 'me')}/bookmarks`).then((r) => r.lists.map((l) => ({ ...fromTrending(l), saved: true })))
        : get<{ lists: TrendingList[] }>('/explore/trending-lists?limit=30').then((r) => r.lists.map(fromTrending));
    load.then((list) => setCards((c) => ({ ...c, [shelf]: list })))
      .catch((e) => { if (!controller.signal.aborted) setError((e as Error).message || 'Lists could not load.'); });
    return () => controller.abort();
  }, [shelf, needsUser, attempt, user?.username]);

  const list = cards[shelf];
  return (
    <>
      <PkHero icon={ListVideo} kicker="Lists" title={<>Put your films <em>in order.</em></>}
        sub="Rank them, group them, say why each one is there. Share a list, or keep it to yourself.">
        <div className="ls-hero-actions">
          <button type="button" className="button primary" onClick={() => onCreate()}><Plus size={16} /> New list</button>
        </div>
      </PkHero>
      <div className="ls-toolbar">
        <PkTabs<Shelf> label="Lists" value={shelf} onChange={onShelf} tabs={[
          { id: 'discover', label: 'Discover', icon: Compass },
          { id: 'mine', label: 'My lists', icon: UserRound, count: cards.mine?.length },
          { id: 'saved', label: 'Saved', icon: Bookmark, count: cards.saved?.length },
        ]} />
      </div>

      {needsUser ? (
        <Empty icon={ListVideo} title={shelf === 'mine' ? 'Your lists live here.' : 'Saved lists live here.'} action={<button type="button" className="button primary small" onClick={showAuth}>Sign in</button>}>
          {shelf === 'mine' ? 'Sign in to make your first one.' : 'Sign in to keep other people’s lists for later.'}
        </Empty>
      ) : error && !list ? (
        <ErrorBox message={error} retry={() => setAttempt((a) => a + 1)} />
      ) : !list ? (
        <div className="ls-grid" aria-busy="true" role="status" aria-label="Loading lists">{Array.from({ length: 6 }, (_, i) => <div key={i} className="ex-skel ls-skel" />)}</div>
      ) : list.length === 0 ? (
        shelf === 'mine' ? (
          <div className="ls-ideas">
            <h3>Start with an idea</h3>
            <p>Pick one, or name your own.</p>
            <div>{IDEAS.map((idea) => <button key={idea} type="button" onClick={() => onCreate(idea)}><Plus size={14} aria-hidden="true" /> {idea}</button>)}</div>
          </div>
        ) : shelf === 'saved' ? (
          <Empty icon={Bookmark} title="Nothing saved yet." action={<button type="button" className="button secondary small" onClick={() => onShelf('discover')}>Browse lists</button>}>Tap Save on a list to keep it here.</Empty>
        ) : (
          <Empty icon={ListVideo} title="No public lists yet." action={<button type="button" className="button primary small" onClick={() => onCreate()}><Plus size={14} /> New list</button>}>Yours could be the first one here.</Empty>
        )
      ) : (
        <div className="ls-grid" key={shelf}>{list.map((l, i) => <ListCard key={l.id} list={l} index={i} own={shelf === 'mine'} onOpen={onOpen} />)}</div>
      )}
    </>
  );
}

function ListCard({ list, index, own, onOpen }: { list: ListCardView; index: number; own: boolean; onOpen: (id: string, card: ListCardView, cover: HTMLElement | null) => void }) {
  const cover = useRef<HTMLSpanElement>(null);
  const { Icon, label } = VISIBILITY[list.visibility];
  return (
    <button type="button" className="ls-card ex-in" style={stagger(index, 45)} onClick={() => onOpen(list.id, list, cover.current)}>
      <span className="ls-cover" ref={cover}><ListFan covers={list.covers} /></span>
      <span className="ls-card-body">
        <b>{list.name}</b>
        <small>
          {own ? <><Icon size={12} aria-hidden="true" /> {label}</> : list.owner && <>by {list.owner.displayName || list.owner.username}</>}
          <span>{filmsLabel(list.filmCount)}</span>
        </small>
        {list.description && <span className="ls-card-desc">{list.description}</span>}
        <span className="ls-card-foot">
          {list.isRanked && <i><ListOrdered size={13} aria-hidden="true" /> Ranked</i>}
          {list.likes > 0 && <i><Heart size={13} aria-hidden="true" /> {list.likes}<span className="sr-only"> likes</span></i>}
          {list.saves > 0 && <i><Bookmark size={13} aria-hidden="true" /> {list.saves}<span className="sr-only"> saves</span></i>}
        </span>
      </span>
    </button>
  );
}

// ─── One list ─────────────────────────────────────────────────────────────────

function ListPage({ id, preview, onBack }: { id: string; preview: ListCardView | null; onBack: () => void }) {
  const { user, library, openTitle, needAuth, toast } = useApp();
  const [list, setList] = useState<ListDetailView | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [unseenOnly, setUnseenOnly] = useState(false);
  const [popped, setPopped] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<{ list: ListDetailView }>(`/lists/${encodeURIComponent(id)}`, 'GET', undefined, controller.signal)
      .then((r) => setList(r.list))
      .catch((e) => { if (!controller.signal.aborted) setError((e as Error).message || 'This list could not load.'); });
    return () => controller.abort();
  }, [id, attempt, user?.id]);

  const watched = useMemo(() => new Set(library.filter((e) => e.status === 'watched').map((e) => e.title.id)), [library]);
  const films = useMemo(() => list?.films ?? [], [list]);
  const seen = films.filter((f) => watched.has(f.titleId)).length;
  const unseen = films.filter((f) => !watched.has(f.titleId));
  const shown = unseenOnly ? unseen : films;
  const own = Boolean(user && list && user.id === list.owner.id);
  const covers = list ? films.map((f) => f.poster).filter((p): p is string => Boolean(p)).slice(0, 4) : preview?.covers ?? [];
  const name = list?.name ?? preview?.name ?? '';
  const noted = films.some((f) => f.note);

  if (error && !list) {
    return (
      <>
        <button type="button" className="ls-back" onClick={onBack}><ArrowLeft size={16} /> All lists</button>
        <ErrorBox message={error} retry={() => setAttempt((a) => a + 1)} />
      </>
    );
  }

  /** Flips a like or a save at once, then puts it back if the server says no. */
  async function flip(kind: 'like' | 'save') {
    if (!list || busy.current || !needAuth()) return;
    busy.current = true;
    const was = list;
    const on = kind === 'like' ? !was.isLiked : !was.isBookmarked;
    const by = on ? 1 : -1;
    setList(kind === 'like' ? { ...was, isLiked: on, likesCount: Math.max(0, was.likesCount + by) } : { ...was, isBookmarked: on, bookmarksCount: Math.max(0, was.bookmarksCount + by) });
    if (kind === 'like') setPopped(on);
    try {
      if (kind === 'save') await api(`/lists/${encodeURIComponent(id)}/bookmark`, on ? 'POST' : 'DELETE');
      else if (on) await api('/likes', 'POST', { targetType: 'list', targetId: id });
      else await api(`/likes?targetType=list&targetId=${encodeURIComponent(id)}`, 'DELETE');
    } catch (e) {
      setList(was);
      toast((e as Error).message);
    } finally {
      busy.current = false;
    }
  }
  async function share() {
    const url = `${window.location.origin}${listUrl(id)}`;
    try {
      if (navigator.share && window.matchMedia('(pointer: coarse)').matches) await navigator.share({ title: name, url });
      else { await navigator.clipboard.writeText(url); toast('Link copied.'); }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast('The link could not be copied. Copy it from the address bar.');
    }
  }
  async function remove() {
    setDeleting(true);
    try {
      await api(`/lists/${encodeURIComponent(id)}`, 'DELETE');
      toast('List deleted.');
      onBack();
    } catch (e) {
      toast((e as Error).message);
      setDeleting(false);
    }
  }

  const visibility = list ? VISIBILITY[list.visibility] : null;
  return (
    <article className="ls-detail">
      <button type="button" className="ls-back" onClick={onBack}><ArrowLeft size={16} /> All lists</button>
      <header className="ls-hero">
        {covers[0] && <span className="ls-wash" style={{ backgroundImage: `url(${tmdbImg(covers[0], 342)})` }} aria-hidden="true" />}
        <span className="ls-cover is-large"><ListFan covers={covers} eager /></span>
        <div className="ls-hero-text">
          <h1>{name || <span className="ex-skel ls-skel-title" />}</h1>
          {list ? (
            <p className="ls-by">
              by <a href={`/u/${encodeURIComponent(list.owner.username)}`}>{list.owner.displayName || list.owner.username}</a>
              <span>{filmsLabel(list.filmCount)}</span>
              {list.isRanked && <span>Ranked</span>}
              {own && visibility && <span><visibility.Icon size={12} aria-hidden="true" /> {visibility.label}</span>}
            </p>
          ) : <p className="ls-by">{preview?.owner ? `by ${preview.owner.displayName}` : ' '}</p>}
          {(list?.description ?? preview?.description) && <p className="ls-desc">{list?.description ?? preview?.description}</p>}
          <div className="ls-actions">
            <button type="button" className={`ls-act is-like ${list?.isLiked ? 'is-on' : ''} ${popped ? 'is-pop' : ''}`} disabled={!list} onClick={() => void flip('like')} aria-pressed={Boolean(list?.isLiked)}>
              <Heart size={16} fill={list?.isLiked ? 'currentColor' : 'none'} /> {list?.isLiked ? 'Liked' : 'Like'}{list && list.likesCount > 0 && <b>{list.likesCount}</b>}
            </button>
            {!own && (
              <button type="button" className={`ls-act ${list?.isBookmarked ? 'is-on' : ''}`} disabled={!list} onClick={() => void flip('save')} aria-pressed={Boolean(list?.isBookmarked)}>
                {list?.isBookmarked ? <BookmarkCheck size={16} /> : <Bookmark size={16} />} {list?.isBookmarked ? 'Saved' : 'Save'}
              </button>
            )}
            {list?.visibility !== 'private' && <button type="button" className="ls-act" disabled={!list} onClick={() => void share()}><Share2 size={16} /> Share</button>}
            {own && <button type="button" className="ls-act" onClick={() => setEditing(true)}><Pencil size={15} /> Edit</button>}
            {own && <button type="button" className="ls-act is-danger" onClick={() => setConfirming(true)}><Trash2 size={15} /> Delete</button>}
          </div>
        </div>
        {user && films.length > 0 && (
          <div className="ls-seen">
            <Ring fill={seen / films.length} size={92} stroke={8} label={`You have seen ${seen} of ${films.length}`}><b>{seen}</b></Ring>
            <span>{seen === films.length ? 'All seen' : `of ${films.length} seen`}</span>
          </div>
        )}
      </header>

      {list && films.length > 0 && (
        <div className="ls-filter">
          {user && seen > 0 && unseen.length > 0 && (
            <button type="button" className={`ls-chip ${unseenOnly ? 'is-on' : ''}`} aria-pressed={unseenOnly} onClick={() => setUnseenOnly((v) => !v)}>Not seen yet <b>{unseen.length}</b></button>
          )}
          {films.length > 2 && (
            <button type="button" className="ls-chip" onClick={() => { const pool = unseen.length ? unseen : films; openTitle(pool[Math.floor(Math.random() * pool.length)].titleId); }}><Dices size={15} aria-hidden="true" /> Pick one for me</button>
          )}
        </div>
      )}

      {!list ? (
        <div className="ls-films" aria-busy="true" role="status" aria-label="Loading titles">{Array.from({ length: Math.min(Math.max(preview?.filmCount ?? 6, 4), 12) }, (_, i) => <div key={i} className="ex-skel ex-skel-poster" />)}</div>
      ) : films.length === 0 ? (
        <Empty icon={Clapperboard} title="This list is empty." action={own ? <button type="button" className="button primary small" onClick={() => setEditing(true)}><Plus size={14} /> Add titles</button> : undefined}>
          {own ? 'Add a few titles to get it going.' : 'Its owner hasn’t added anything yet.'}
        </Empty>
      ) : (
        <ol className={`ls-films ${list.isRanked ? 'is-ranked' : ''} ${noted ? 'has-notes' : ''}`} key={String(unseenOnly)}>
          {shown.map((f, i) => (
            <li key={f.titleId} className="ls-film">
              <button type="button" onClick={() => openTitle(f.titleId)} aria-label={`${list.isRanked ? `Number ${f.rank}: ` : ''}${f.title}${watched.has(f.titleId) ? ', seen' : ''}`}>
                <span className="ls-poster">
                  {f.poster ? <img src={tmdbImg(f.poster, 342)} alt="" loading={i < 8 ? 'eager' : 'lazy'} decoding="async" /> : <i className="ls-noposter"><Clapperboard size={22} /></i>}
                  {list.isRanked && <em>{f.rank}</em>}
                  {watched.has(f.titleId) && <u>Seen</u>}
                </span>
                <span className="ls-film-text"><b>{f.title}</b><small>{f.releaseDate ? f.releaseDate.slice(0, 4) : 'Date to be announced'}</small></span>
              </button>
              {f.note && <p>{f.note}</p>}
            </li>
          ))}
        </ol>
      )}

      {list && list.visibility !== 'private' && (
        <section className="ls-talk" id="list-comments">
          <h2>Comments</h2>
          <ReviewThread reviewId={id} target="list" authorName={list.owner.displayName || list.owner.username} />
        </section>
      )}

      {editing && list && <ListEditor list={list} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setUnseenOnly(false); setAttempt((a) => a + 1); window.scrollTo({ top: 0, behavior: scrollBehavior() }); }} />}
      {confirming && (
        <Modal label="Delete this list?" onClose={() => setConfirming(false)}>
          <div className="ls-confirm">
            <h2>Delete “{name}”?</h2>
            <p>The list, its likes and its comments go for good. The titles stay in your library.</p>
            <div>
              <button type="button" className="button secondary" onClick={() => setConfirming(false)}>Keep it</button>
              <button type="button" className="button danger" disabled={deleting} onClick={() => void remove()}>Delete list</button>
            </div>
          </div>
        </Modal>
      )}
    </article>
  );
}
