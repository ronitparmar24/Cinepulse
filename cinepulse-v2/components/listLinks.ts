'use client';
import { replaceAddress } from './historyAddress';

/**
 * Addresses for member lists: /?view=lists opens List Studio, &list=<id> opens one list.
 * ListsView reads the address itself, so these work from any page.
 */
export const OPEN_LIST_EVENT = 'cinepulse:open-list';
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export const listUrl = (id: string) => `/?view=lists&list=${encodeURIComponent(id)}`;

/** The list the address points at, if any. */
export function listFromUrl(search = typeof window === 'undefined' ? '' : window.location.search): string | null {
  const id = new URLSearchParams(search).get('list');
  return id && SAFE_ID.test(id) ? id : null;
}

export function openList(id: string): void {
  if (window.location.pathname !== '/') {
    window.location.href = listUrl(id);
    return;
  }
  // The app shell adds ?view=lists to the history; that entry then becomes this list's address.
  window.dispatchEvent(new CustomEvent('cinepulse:navigate', { detail: { view: 'lists' } }));
  replaceAddress(listUrl(id));
  window.dispatchEvent(new CustomEvent(OPEN_LIST_EVENT, { detail: { id } }));
}
