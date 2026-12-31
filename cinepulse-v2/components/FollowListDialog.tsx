'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { Search, UserCheck, UserPlus, Users } from 'lucide-react';
import { api } from './client';
import { Modal } from './UI';
import { VerifiedBadge } from './VerifiedBadge';
import { useLiveFollowCounts } from './hooks/useLiveFollowCounts';
import './follow-list.css';

export type FollowTab = 'followers' | 'following';

interface Person {
  id: string;
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  isFollowing?: boolean;
}

interface Page { items: Person[]; nextCursor: string | null; hasMore: boolean }

/**
 * Followers / Following for any member (your own included), like Instagram's: two tabs with live
 * counts, search, paging as you scroll, a Follow / Follow back / Following button per person, and a
 * tap opens their profile.
 */
export function FollowListDialog({ username, initialTab = 'followers', viewer, onClose, onChanged }: {
  username: string;
  initialTab?: FollowTab;
  /** The signed-in member, if any; their own row gets no button. */
  viewer: { id: string; username?: string | null } | null;
  onClose: () => void;
  /** Called after you follow or unfollow someone here (so the page can refresh its own numbers). */
  onChanged?: () => void;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<FollowTab>(initialTab);
  const [lists, setLists] = useState<Record<FollowTab, Person[]>>({ followers: [], following: [] });
  const [cursors, setCursors] = useState<Record<FollowTab, string | null | undefined>>({ followers: undefined, following: undefined });
  const [loading, setLoading] = useState<FollowTab | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const { counts, refresh } = useLiveFollowCounts(username);
  const isSelf = !!viewer?.username && viewer.username.toLowerCase() === username.toLowerCase();

  const loadPage = useCallback(async (which: FollowTab, cursor?: string | null) => {
    setLoading(which);
    setError(null);
    try {
      const res = await api<Page>(`/users/${encodeURIComponent(username)}/${which}?limit=30${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      setLists((prev) => {
        const seen = new Set(cursor ? prev[which].map((p) => p.id) : []);
        const next = (res.items || []).filter((p) => !seen.has(p.id));
        return { ...prev, [which]: cursor ? [...prev[which], ...next] : next };
      });
      setCursors((prev) => ({ ...prev, [which]: res.hasMore ? res.nextCursor : null }));
    } catch (e) {
      setError((e as Error)?.message === 'Private account' ? 'This account is private.' : 'Couldn’t load this list right now.');
      setCursors((prev) => ({ ...prev, [which]: prev[which] ?? null }));
    } finally {
      setLoading(null);
    }
  }, [username]);

  // First page of a tab the first time it's opened.
  useEffect(() => {
    if (cursors[tab] === undefined && loading !== tab) void loadPage(tab);
  }, [tab, cursors, loading, loadPage]);

  // Next page when the end of the list scrolls into view.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    const cursor = cursors[tab];
    if (!el || !cursor || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && loading === null) void loadPage(tab, cursor);
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [tab, cursors, loading, loadPage]);

  // Sliding underline under the active tab.
  const tabsRef = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = tabsRef.current?.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`);
    if (el) setInk({ left: el.offsetLeft, width: el.offsetWidth });
  }, [tab, counts]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = lists[tab];
    if (!q) return list;
    return list.filter((p) => p.username.toLowerCase().includes(q) || (p.displayName || '').toLowerCase().includes(q));
  }, [lists, tab, query]);

  const toggleFollow = async (person: Person) => {
    if (!viewer) return;
    setBusy((b) => new Set(b).add(person.id));
    const following = !!person.isFollowing;
    const set = (value: boolean) => setLists((prev) => ({
      followers: prev.followers.map((p) => (p.id === person.id ? { ...p, isFollowing: value } : p)),
      following: prev.following.map((p) => (p.id === person.id ? { ...p, isFollowing: value } : p)),
    }));
    set(!following); // optimistic
    try {
      if (following) await api(`/follows/${encodeURIComponent(person.username)}`, 'DELETE');
      else {
        const res = await api<{ status: 'accepted' | 'pending' }>(`/follows/${encodeURIComponent(person.username)}`, 'POST');
        if (res.status !== 'accepted') set(false);
      }
      void refresh();
      onChanged?.();
    } catch {
      set(following);
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(person.id); return n; });
    }
  };

  const open = (person: Person) => {
    onClose();
    router.push(`/u/${encodeURIComponent(person.username)}`);
  };

  const count = (which: FollowTab) => (counts ? (which === 'followers' ? counts.followerCount : counts.followingCount) : null);
  const list = lists[tab];
  const firstLoad = loading === tab && !list.length;

  return (
    <Modal label={tab === 'followers' ? 'Followers' : 'Following'} onClose={onClose}>
      <div className="fl">
        <header className="fl-head">
          <span className="fl-who">@{username}</span>
          <div className="fl-tabs" ref={tabsRef} role="tablist" aria-label="Followers and following">
            {ink && <span className="fl-ink" style={{ left: ink.left, width: ink.width } as CSSProperties} aria-hidden="true" />}
            {(['followers', 'following'] as FollowTab[]).map((which) => (
              <button
                key={which}
                type="button"
                role="tab"
                data-tab={which}
                aria-selected={tab === which}
                className={tab === which ? 'is-on' : ''}
                onClick={() => { setTab(which); setQuery(''); }}
              >
                <b>{count(which) === null ? '–' : count(which)!.toLocaleString()}</b>
                <span>{which === 'followers' ? 'Followers' : 'Following'}</span>
              </button>
            ))}
          </div>
          {list.length > 6 && (
            <label className="fl-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={`Search ${tab}`} />
            </label>
          )}
        </header>

        <div className="fl-body" key={tab} role="tabpanel">
          {firstLoad ? (
            <ul className="fl-list" aria-busy="true">
              {Array.from({ length: 6 }, (_, i) => <li key={i} className="fl-skel" style={{ '--i': i } as CSSProperties}><span /><span /></li>)}
            </ul>
          ) : error && !list.length ? (
            <div className="fl-empty"><Users size={24} aria-hidden="true" /><b>{error}</b></div>
          ) : !list.length ? (
            <div className="fl-empty">
              <Users size={24} aria-hidden="true" />
              <b>{tab === 'followers' ? (isSelf ? 'No followers yet' : 'No followers yet') : (isSelf ? 'You’re not following anyone yet' : 'Not following anyone yet')}</b>
              <small>{tab === 'followers' ? (isSelf ? 'When people follow you, they’ll show up here.' : 'People who follow them will show up here.') : 'Find people to follow in Community.'}</small>
            </div>
          ) : !shown.length ? (
            <div className="fl-empty"><Search size={22} aria-hidden="true" /><b>No one matches “{query}”</b>{cursors[tab] ? <small>Scroll to load more, then search again.</small> : null}</div>
          ) : (
            <ul className="fl-list">
              {shown.map((p, i) => {
                const name = p.displayName || p.username;
                const me = viewer && (p.id === viewer.id || p.username === viewer.username);
                return (
                  <li key={p.id} className="fl-row" style={{ '--i': Math.min(i, 12) } as CSSProperties}>
                    <button type="button" className="fl-person" onClick={() => open(p)}>
                      <span className="fl-avatar">
                        {p.avatarUrl ? <img src={p.avatarUrl} alt="" width={44} height={44} loading="lazy" /> : <span>{name.trim().charAt(0).toUpperCase() || '?'}</span>}
                      </span>
                      <span className="fl-names">
                        <b>{p.username}<VerifiedBadge username={p.username} size={14} /></b>
                        <small>{name !== p.username ? name : p.bio || ' '}</small>
                      </span>
                    </button>
                    {viewer && !me && (
                      <button
                        type="button"
                        className={`fl-btn${p.isFollowing ? ' is-following' : ''}`}
                        onClick={() => void toggleFollow(p)}
                        disabled={busy.has(p.id)}
                        aria-pressed={!!p.isFollowing}
                      >
                        {p.isFollowing ? <><UserCheck size={14} aria-hidden="true" /> Following</>
                          : <><UserPlus size={14} aria-hidden="true" /> {isSelf && tab === 'followers' ? 'Follow back' : 'Follow'}</>}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {cursors[tab] && <div ref={sentinel} className="fl-more">{loading === tab ? 'Loading…' : ''}</div>}
        </div>
      </div>
    </Modal>
  );
}
