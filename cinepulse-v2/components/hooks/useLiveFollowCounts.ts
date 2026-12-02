'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../client';

export interface FollowCounts { followerCount: number; followingCount: number }

/**
 * Keeps a member's follower / following numbers live: fetched straight away, then every 12 s while
 * the tab is visible, and again when the tab comes back. A follow anywhere shows up within seconds.
 * `refresh()` re-reads at once (after you follow or unfollow).
 */
export function useLiveFollowCounts(username: string | null | undefined, intervalMs = 12_000) {
  const [counts, setCounts] = useState<FollowCounts | null>(null);
  const user = useRef(username);
  user.current = username;

  const refresh = useCallback(async () => {
    const name = user.current;
    if (!name) return;
    try {
      const next = await api<FollowCounts>(`/users/${encodeURIComponent(name)}/counts`);
      if (user.current !== name) return;
      setCounts((prev) => (prev && prev.followerCount === next.followerCount && prev.followingCount === next.followingCount ? prev : next));
    } catch {}
  }, []);

  useEffect(() => {
    setCounts(null);
    if (!username) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => { if (timer === undefined) timer = setInterval(() => void refresh(), intervalMs); };
    const stop = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined; } };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { void refresh(); start(); } else stop();
    };
    void refresh();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [username, intervalMs, refresh]);

  return { counts, refresh };
}
