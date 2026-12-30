'use client';
/**
 * Changes the current history entry's address and tells the Next.js router about it.
 *
 * Next marks its own history state with `__NA`. A replaceState that carries that marker is taken for
 * one of Next's own writes: the router is not told, and on its next update it writes the address it
 * last knew back over ours. Leaving the marker out is enough; Next adds it again itself.
 */
export function replaceAddress(url: string, extra?: Record<string, unknown>): void {
  const state: Record<string, unknown> = { ...window.history.state, ...extra };
  delete state.__NA;
  delete state._N;
  window.history.replaceState(state, '', url);
}
