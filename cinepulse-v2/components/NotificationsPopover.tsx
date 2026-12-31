'use client';
import { useState, useEffect, useCallback, useLayoutEffect, useRef } from 'react';
import { Clapperboard, Target, Trophy, Bell, BellRing, Heart, MessageCircle, PlayCircle, UserPlus, Star, ListChecks, ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { NotificationRecord } from '@/lib/types';
import { api, money } from './client';
import { useApp } from './Context';
import { milestoneText } from '@/lib/goalText';
import { openList } from './listLinks';
import { VerifiedMark, refreshVerified } from './VerifiedBadge';

/** Alerts about a title rather than something a person did. */
const TITLE_ALERTS = new Set(['release_day', 'now_streaming', 'leaving_soon', 'person_project', 'call_resolved']);

export function NotificationsBell({
  currentUser,
}: {
  currentUser: { id: string; username?: string; name: string } | null;
}) {
  const [unreadCount, setUnreadCountState] = useState(0);
  const [open, setOpen] = useState(false);
  // The pop-up plays a short shrink-back-into-the-bell before it unmounts.
  const [closing, setClosing] = useState(false);
  // Ids that were unread when the pop-up opened. Opening marks everything seen (like Instagram),
  // but these stay highlighted under "New" until the pop-up closes.
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  // Bumped whenever the unread count goes up, so the badge pulses once for new arrivals.
  const [badgePulse, setBadgePulse] = useState(0);
  const lastCount = useRef(0);
  const closeTimer = useRef<number | undefined>(undefined);
  const loadedAt = useRef(0);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Older notifications, a page at a time ("Show earlier").
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLButtonElement>(null);
  const { openTitle } = useApp();
  const router = useRouter();

  const setUnreadCount = useCallback((next: number | ((prev: number) => number)) => {
    setUnreadCountState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      lastCount.current = value;
      return value;
    });
  }, []);

  // Poll unread count every 30s while the tab is visible
  const checkUnread = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await api<{ count: number }>('/notifications/unread-count');
      const next = res.count || 0;
      if (next > lastCount.current) setBadgePulse((k) => k + 1);
      setUnreadCount(next);
    } catch {}
  }, [currentUser, setUnreadCount]);

  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
  }, []);

  const close = useCallback((returnFocus = false) => {
    if (returnFocus) bellRef.current?.focus();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setOpen(false);
      setFresh(new Set());
      return;
    }
    setClosing(true);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      setFresh(new Set());
    }, 170);
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    let interval: ReturnType<typeof setInterval> | undefined;
    const start = () => { if (interval === undefined) interval = setInterval(checkUnread, 30_000); };
    const stop = () => { if (interval !== undefined) { clearInterval(interval); interval = undefined; } };
    // A hidden tab stops polling; coming back refreshes once and resumes.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { void checkUnread(); start(); }
      else stop();
    };
    void checkUnread();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [currentUser, checkUnread]);

  // Keep the pop-up on screen. It hangs from the bell's right edge, but on a phone the bell is not
  // at the screen edge (the avatar is), so a 360px box would run off the left side. There it is
  // pinned 12px from the right edge and narrowed to fit. Measured from the bell's wrapper (which
  // the scrolled header scales down), so the pop-up's own grow-in animation does not skew it.
  const [place, setPlace] = useState<{ right: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const anchor = popoverRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const scale = anchor.offsetWidth ? rect.width / anchor.offsetWidth || 1 : 1;
      const viewport = document.documentElement.clientWidth;
      const gutter = 12;
      const width = Math.min(360, (viewport - gutter * 2) / scale);
      const rightEdge = rect.right - width * scale < gutter ? viewport - gutter : Math.min(rect.right, viewport - gutter);
      setPlace({ right: (rect.right - rightEdge) / scale, width });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  // Close when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        close();
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    }
    if (open && !closing) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKey);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleKey);
      };
    }
  }, [open, closing, close]);

  // Load notification history. A list already on hand shows at once and refreshes quietly.
  const loadNotifications = useCallback(async (): Promise<NotificationRecord[] | null> => {
    if (!currentUser) return null;
    if (!loadedAt.current) setLoading(true);
    setLoadFailed(false);
    try {
      const res = await api<{ items: NotificationRecord[]; nextCursor?: string | null }>('/notifications?limit=30');
      const items = res.items || [];
      loadedAt.current = Date.now();
      setNotifications(items);
      setNextCursor(res.nextCursor ?? null);
      if (items.some((n) => n.type === 'verified' && !n.readAt)) refreshVerified();
      return items;
    } catch {
      setLoadFailed(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  const loadEarlier = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api<{ items: NotificationRecord[]; nextCursor?: string | null }>(`/notifications?limit=30&cursor=${encodeURIComponent(nextCursor)}`);
      setNotifications((prev) => {
        const ids = new Set(prev.map((n) => n.id));
        return [...prev, ...(res.items || []).filter((n) => !ids.has(n.id))];
      });
      setNextCursor(res.nextCursor ?? null);
    } catch {} finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore]);

  // Hovering or focusing the bell fetches ahead, so the pop-up opens already filled.
  const prefetch = useCallback(() => {
    if (Date.now() - loadedAt.current > 20_000 || lastCount.current > 0) void loadNotifications();
  }, [loadNotifications]);

  // Opening the pop-up counts as seeing everything in it.
  const markSeen = useCallback(async (items: NotificationRecord[]) => {
    const unread = items.filter((n) => !n.readAt).map((n) => n.id);
    if (!unread.length) return;
    setFresh((prev) => new Set([...prev, ...unread]));
    setUnreadCount(0);
    const now = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt: now })));
    try { await api('/notifications/read', 'POST'); } catch {}
  }, [setUnreadCount]);

  function handleToggleOpen() {
    if (closing) {
      // Tapped again mid-close: grow straight back out.
      window.clearTimeout(closeTimer.current);
      setClosing(false);
    } else if (!open) {
      setOpen(true);
      // Mark what's already on screen right away, then whatever the refresh brings.
      void markSeen(notifications);
      void loadNotifications().then((items) => { if (items) void markSeen(items); });
    } else {
      close();
    }
  }

  async function handleAcceptFollow(followerId: string, notificationId: number) {
    try {
      await api(`/follows/requests/${followerId}/accept`, 'POST');
      await api('/notifications/read', 'POST', { ids: [notificationId] });
      setNotifications((prev) => prev.map((n) => n.id === notificationId ? { ...n, readAt: new Date().toISOString(), type: 'followed_you' } : n));
    } catch {}
  }

  async function handleDeclineFollow(followerId: string, notificationId: number) {
    try {
      await api(`/follows/requests/${followerId}/decline`, 'POST');
      await api('/notifications/read', 'POST', { ids: [notificationId] });
      setNotifications((prev) => prev.filter((n) => n.id !== notificationId));
    } catch {}
  }

  /** Where a tap on a notification goes: the title it's about, else the person who did it. */
  function destination(n: NotificationRecord): (() => void) | null {
    if (n.targetType === 'list' && n.targetId) { const id = String(n.targetId); return () => openList(id); }
    const alertTitleId = n.title?.id || (n.type === 'release_day' || n.type === 'person_project' || n.type === 'call_resolved' ? n.targetId : n.type === 'now_streaming' || n.type === 'leaving_soon' ? String(n.targetId || '').split('|')[0] : null);
    if (TITLE_ALERTS.has(n.type)) return alertTitleId ? () => openTitle(alertTitleId, n.type === 'call_resolved' ? 'pulse' : 'overview') : null;
    if (n.targetTitleId && ['liked_review', 'commented', 'replied', 'friend_review', 'mention'].includes(n.type)) {
      const id = n.targetTitleId;
      return () => openTitle(id, 'reviews');
    }
    const username = n.actor?.username || n.actorUsername;
    if (username && n.type !== 'milestone' && n.type !== 'taste_recommendation' && n.type !== 'verification_declined') return () => router.push(`/u/${encodeURIComponent(username)}`);
    return null;
  }

  if (!currentUser) return null;

  const newOnes = notifications.filter((n) => fresh.has(n.id));
  const earlier = notifications.filter((n) => !fresh.has(n.id));

  const renderRow = (n: NotificationRecord, index: number) => {
    const actorName = n.actor?.displayName || n.actor?.username || n.actorDisplayName || 'Someone';
    const isNew = fresh.has(n.id);
    const go = destination(n);
    const isTitleAlert = TITLE_ALERTS.has(n.type);
    const on = n.targetType === 'list' ? 'list' : 'review';
    const of = (word: string) => (n.targetTitle ? <> {word} <em>{n.targetTitle}</em></> : null);
    let text: React.ReactNode;
    switch (n.type) {
      case 'milestone': text = <b>{milestoneText(n.targetId)}</b>; break;
      case 'release_day': text = <><b>{n.title?.title || 'A title you’re waiting for'}</b> is out today.</>; break;
      case 'now_streaming': text = <><b>{n.title?.title || 'A title on your watchlist'}</b> is now on {n.provider || 'one of your services'}.</>; break;
      case 'leaving_soon': text = <><b>{n.title?.title || 'A title on your watchlist'}</b> leaves {n.provider || 'streaming soon'}. Catch it while you can.</>; break;
      case 'person_project': text = <><b>{n.person?.name || 'Someone you follow'}</b> has a new project: <em>{n.title?.title || 'details inside'}</em>.</>; break;
      case 'call_resolved': text = n.outcome
        ? <>Your {n.outcome.choice} call on <b>{n.title?.title}</b> was {n.outcome.correct ? 'right' : 'wrong'}{n.outcome.revenue ? `: it made ${money(n.outcome.revenue)}` : ''}.</>
        : <>Your call on <b>{n.title?.title || 'a film'}</b> is settled.</>; break;
      case 'verified': text = <><b>You’re verified.</b> The blue tick now shows next to your name.</>; break;
      case 'verification_declined': text = <>Your <b>verification request</b> wasn’t approved this time{n.targetTitle ? <>: “{n.targetTitle}”</> : '.'}</>; break;
      case 'taste_recommendation': text = <><b>Taste match:</b> a film that fits your taste is in cinemas now.</>; break;
      case 'follow_request': text = <><b>{actorName}</b> asked to follow you.</>; break;
      case 'followed_you': text = <><b>{actorName}</b> started following you.</>; break;
      case 'liked_review': text = <><b>{actorName}</b> liked your review{of('of')}.</>; break;
      case 'liked_list': text = <><b>{actorName}</b> liked your list{of('')}.</>; break;
      case 'commented': text = <><b>{actorName}</b> commented on your {on}{of(on === 'list' ? '' : 'of')}.</>; break;
      case 'replied': text = <><b>{actorName}</b> replied to your comment{of('on')}.</>; break;
      case 'friend_review': text = <><b>{actorName}</b> reviewed {n.targetTitle ? <em>{n.targetTitle}</em> : 'a film'}.</>; break;
      case 'mention': text = <><b>{actorName}</b> mentioned you.</>; break;
      default: text = <><b>{actorName}</b> sent you a notification.</>;
    }
    const tone = n.type === 'liked_review' || n.type === 'liked_list' ? 'like'
      : n.type === 'commented' || n.type === 'replied' || n.type === 'mention' ? 'comment'
      : n.type === 'friend_review' ? 'review' : 'follow';
    const Badge = tone === 'like' ? Heart : tone === 'comment' ? MessageCircle : tone === 'review' ? Star : UserPlus;
    let avatar: React.ReactNode;
    if (isTitleAlert) {
      avatar = n.title?.poster
        ? <img className="nt-poster" src={n.title.poster.replace('/w500/', '/w185/')} alt="" width={36} height={54} />
        : <span className="nt-icon">{n.type === 'release_day' ? <BellRing size={16} /> : n.type === 'call_resolved' ? <Target size={16} /> : n.type === 'person_project' ? <Clapperboard size={16} /> : <PlayCircle size={16} />}</span>;
    } else if (n.type === 'verified' || n.type === 'verification_declined') {
      avatar = <span className="nt-icon is-verified"><VerifiedMark size={20} className={n.type === 'verified' ? '' : 'is-ghost'} /></span>;
    } else if (n.type === 'milestone' || n.type === 'taste_recommendation') {
      avatar = <span className="nt-icon">{n.type === 'milestone' ? <Trophy size={16} /> : <ListChecks size={16} />}</span>;
    } else {
      avatar = (
        <span className="nt-avatar">
          {n.actor?.avatarUrl ? <img src={n.actor.avatarUrl} alt="" width={40} height={40} loading="lazy" /> : <span>{actorName.trim().charAt(0).toUpperCase() || '?'}</span>}
          <i className={`nt-badge is-${tone}`}><Badge size={10} fill={tone === 'like' ? 'currentColor' : 'none'} /></i>
        </span>
      );
    }
    const body = (
      <>
        {avatar}
        <span className="nt-text">
          {text} <time dateTime={n.createdAt} title={new Date(n.createdAt).toLocaleString()}>{timeAgo(n.createdAt)}</time>
        </span>
        {go && <ChevronRight size={15} className="nt-go" aria-hidden="true" />}
      </>
    );
    return (
      <li key={n.id} className={`notif-item nt-row${isNew ? ' is-unread' : ''}`} style={{ '--i': Math.min(index, 10) } as React.CSSProperties}>
        {isNew && <span className="notif-unread-dot" aria-hidden="true" />}
        {go ? (
          <button type="button" className="nt-main" onClick={() => { close(); go(); }}>
            {isNew && <span className="sr-only">New: </span>}{body}
          </button>
        ) : (
          <div className="nt-main">{body}</div>
        )}
        {n.type === 'follow_request' && (
          <div className="nt-actions">
            <button type="button" className="button primary" onClick={() => handleAcceptFollow(n.actorId, n.id)}>Confirm</button>
            <button type="button" className="button secondary" onClick={() => handleDeclineFollow(n.actorId, n.id)}>Delete</button>
          </div>
        )}
      </li>
    );
  };

  return (
    <div style={{ position: 'relative' }} ref={popoverRef}>
      <button
        ref={bellRef}
        className={`icon notif-bell${open && !closing ? ' is-open' : ''}`}
        onClick={handleToggleOpen}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open && !closing}
        aria-controls={open ? 'notifications-popover' : undefined}
        style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <Bell size={19} />
        {unreadCount > 0 && (
          <span key={badgePulse} className="notif-badge" aria-hidden="true">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          id="notifications-popover"
          role="dialog"
          aria-label="Notifications"
          className={`glass notif-pop${closing ? ' is-closing' : ''}`}
          style={{
            position: 'absolute',
            top: '46px',
            right: `${place?.right ?? 0}px`,
            width: `${place?.width ?? 360}px`,
            maxWidth: 'calc(100vw - 24px)',
            // Still grows out of the bell when it is shifted off the bell's edge.
            transformOrigin: `calc(100% - ${19 - (place?.right ?? 0)}px) -12px`,
            maxHeight: 'min(520px, calc(100dvh - 140px))',
          }}
        >
          <div className="nt-head">
            <strong>Notifications</strong>
            {newOnes.length > 0 && <span className="nt-count">{newOnes.length} new</span>}
          </div>

          <div className="nt-scroll">
            {loading && !notifications.length ? (
              <ul className="nt-skel" aria-busy="true" aria-label="Loading notifications">
                {[0, 1, 2, 3].map((i) => <li key={i} style={{ '--i': i } as React.CSSProperties}><span /><span /></li>)}
              </ul>
            ) : loadFailed && !notifications.length ? (
              <div className="nt-empty">
                <Bell size={22} aria-hidden="true" />
                <b>Couldn’t load notifications</b>
                <button type="button" className="button secondary nt-retry" onClick={() => void loadNotifications().then((items) => { if (items) void markSeen(items); })}>Try again</button>
              </div>
            ) : notifications.length === 0 ? (
              <div className="nt-empty">
                <Bell size={22} aria-hidden="true" />
                <b>You’re all caught up</b>
                <small>Follows, likes and comments will show up here.</small>
              </div>
            ) : (
              <>
                {newOnes.length > 0 && (
                  <section>
                    <h3 className="nt-section">New</h3>
                    <ul className="notif-list nt-list">{newOnes.map((n, i) => renderRow(n, i))}</ul>
                  </section>
                )}
                {earlier.length > 0 && (
                  <section>
                    {newOnes.length > 0 && <h3 className="nt-section">Earlier</h3>}
                    <ul className="notif-list nt-list">{earlier.map((n, i) => renderRow(n, newOnes.length + i))}</ul>
                  </section>
                )}
                {nextCursor && (
                  <button type="button" className="nt-more" onClick={() => void loadEarlier()} disabled={loadingMore}>
                    {loadingMore ? 'Loading…' : 'Show earlier'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** "now", "5m", "3h", "2d", "4w", then a date, the way Instagram shows it. */
function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 35) return `${Math.floor(d / 7)}w`;
  return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
