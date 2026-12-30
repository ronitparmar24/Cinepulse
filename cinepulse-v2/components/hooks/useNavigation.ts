import { useState, useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { replaceAddress } from '../historyAddress';
import { isView, parseNavigation, navigationUrl, sectionOf, VIEW_LABELS, type DetailTab, type NavigationState, type View } from '@/lib/navigation';

// The page's own title on first load (kept for Home), so view changes can name the view instead.
let baseDocumentTitle: string | null = null;
import { viewOrder } from './useNavDirection';

interface ViewTransitionLike {
  ready?: Promise<void>;
  finished?: Promise<void>;
}

/**
 * Entrance animations (cards rising in, fades) that start while a view transition is already
 * cross-fading the page would play twice. Jump those to their end state: the transition is the
 * entrance. Only finite CSS animations under <main> whose first keyframe is fully transparent are
 * touched, so loaders, progress bars and hover effects keep running.
 */
export function settleEntranceAnimations(root: Node | null = typeof document !== 'undefined' ? document.querySelector('main') : null) {
  if (!root || typeof document === 'undefined' || typeof document.getAnimations !== 'function') return;
  for (const animation of document.getAnimations()) {
    if (typeof CSSAnimation === 'undefined' || !(animation instanceof CSSAnimation)) continue;
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!effect || !target || !root.contains(target)) continue;
    if (animation.playState === 'finished' || effect.getComputedTiming().iterations === Infinity) continue;
    const first = effect.getKeyframes()[0];
    if (!first || first.offset !== 0 || String(first.opacity ?? '') !== '0') continue;
    try {
      animation.finish();
    } catch {
      // A zero-length or detached animation cannot be finished; leave it alone.
    }
  }
}

let transitionToken = 0;

/**
 * A page that serves one view at its own path (/receipts, /receipts/<id>) passes that view in as
 * `initialView`. The path then stands for the view: no ?view= is needed there, and leaving for
 * another view goes back to the app root so the address never claims the wrong page.
 */
export interface PathRoute {
  path: string;
  view: View;
  titleId?: string;
}

type LocationLike = Pick<Location, 'pathname' | 'search' | 'hash'>;

function onPathRoute(location: LocationLike, route: PathRoute | null): route is PathRoute {
  return !!route && location.pathname === route.path;
}

/** The navigation state for a location, falling back to the path's own view when there is no ?view=. */
export function resolveNavigation(location: LocationLike, route: PathRoute | null): NavigationState {
  const state = parseNavigation(location.search);
  if (onPathRoute(location, route) && !new URLSearchParams(location.search).has('view')) {
    return { ...state, view: route.view };
  }
  return state;
}

/** The address for a navigation state, keeping a path route's own view on its path. */
export function resolveNavigationUrl(location: LocationLike, state: NavigationState, route: PathRoute | null): string {
  if (!onPathRoute(location, route)) return navigationUrl(location, state);
  // The path already says which view this is, so only the title (if any) goes in the query.
  if (state.view === route.view) return navigationUrl(location, { ...state, view: 'discover' });
  return navigationUrl({ pathname: '/', hash: location.hash }, state);
}

export interface UseNavigationOptions {
  onSyncTitle?: (titleId: string | null, tab: DetailTab) => void;
  onNavigateTitle?: () => void;
  initialView?: View;
  /** Title a path route opens with (e.g. a receipt permalink), used on first load only. */
  initialTitleId?: string;
}

export interface UseNavigationReturn {
  view: View;
  setView: React.Dispatch<React.SetStateAction<View>>;
  search: string;
  setSearch: React.Dispatch<React.SetStateAction<string>>;
  shortcut: string;
  searchRef: React.RefObject<HTMLInputElement | null>;
  navigate: (next: View) => void;
  updateUrl: (
    state: { view: View; titleId: string | null; tab: DetailTab },
    mode?: 'push' | 'replace',
    historyState?: Record<string, unknown>
  ) => void;
  syncUrl: () => void;
}

export function useNavigation(options: UseNavigationOptions = {}): UseNavigationReturn {
  const { onSyncTitle, onNavigateTitle } = options;
  const onSyncTitleRef = useRef(onSyncTitle);
  const onNavigateTitleRef = useRef(onNavigateTitle);

  useEffect(() => {
    onSyncTitleRef.current = onSyncTitle;
    onNavigateTitleRef.current = onNavigateTitle;
  });

  // Start with the view the server rendered (a path route's own view, else Discover). The syncUrl
  // effect below runs on mount and moves to whatever ?view= the URL asks for, so server and
  // client agree on the first render.
  const [view, setView] = useState<View>(options.initialView || 'discover');
  const initialRef = useRef({ view: options.initialView, titleId: options.initialTitleId });
  // Filled on mount when this page is a path route (see PathRoute).
  const pathRouteRef = useRef<PathRoute | null>(null);
  const [search, setSearch] = useState('');
  const [shortcut, setShortcut] = useState('Ctrl K');
  const searchRef = useRef<HTMLInputElement | null>(null);
  // The view being left, read when a navigation starts (to pick the slide direction).
  const viewRef = useRef<View>(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const updateUrl = useCallback(
    (
      state: { view: View; titleId: string | null; tab: DetailTab },
      mode: 'push' | 'replace' = 'replace',
      historyState?: Record<string, unknown>
    ) => {
      if (typeof window === 'undefined') return;
      const url = resolveNavigationUrl(window.location, state, pathRouteRef.current);
      if (mode === 'push') {
        window.history.pushState(historyState || null, '', url);
      } else {
        replaceAddress(url, historyState);
      }
    },
    []
  );

  const syncUrl = useCallback((first = false) => {
    if (typeof window === 'undefined') return;
    const route = pathRouteRef.current;
    const state = resolveNavigation(window.location, route);
    // A permalink's own title opens on arrival only, not every time history returns here.
    if (first && !state.titleId && route?.titleId && window.location.pathname === route.path) {
      state.titleId = route.titleId;
    }
    setView((prev) => (prev === state.view ? prev : state.view));
    if (onSyncTitleRef.current) {
      onSyncTitleRef.current(state.titleId, state.tab);
    }
  }, []);

  useEffect(() => {
    const initial = initialRef.current;
    if (initial.view && !pathRouteRef.current) {
      pathRouteRef.current = { path: window.location.pathname, view: initial.view, titleId: initial.titleId };
    }
    syncUrl(true);
    const onPop = () => syncUrl();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [syncUrl]);

  // Ctrl/Cmd+K itself is handled in Cinepulse.tsx (it opens the command palette); a second
  // listener here used to also focus the header input on every press.
  useEffect(() => {
    if (typeof navigator !== 'undefined') {
      setShortcut(/Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘ K' : 'Ctrl K');
    }
  }, []);

  const navigate = useCallback(
    (next: View) => {
      const apply = (instantScroll: boolean) => {
        setView(next);
        if (onNavigateTitleRef.current) {
          onNavigateTitleRef.current();
        }
        setSearch('');
        if (typeof window !== 'undefined') {
          const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          window.scrollTo({ top: 0, behavior: instantScroll || still ? 'auto' : 'smooth' });
          // Screen readers and the tab bar: name the new view, and move focus to the content
          // (it used to stay on the button that was pressed, with nothing announced).
          if (baseDocumentTitle === null) baseDocumentTitle = document.title;
          document.title = next === 'discover' ? baseDocumentTitle : `${VIEW_LABELS[next]} · CinePulse`;
          const main = document.getElementById('main');
          if (main) {
            if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
            main.focus({ preventScroll: true });
          }
        }
      };
      updateUrl({ view: next, titleId: null, tab: 'overview' }, 'push', { cinepulseNavigation: true });
      // Views that keep their own place in the address (an open list) go back to their front page.
      window.dispatchEvent(new Event('cinepulse:navigated'));
      const from = viewRef.current;
      viewRef.current = next;
      // Cross-fade + short slide between views with the browser's native View Transitions
      // (Chromium, Safari 18+). The slide follows the site's reading order: going further along
      // (Home → Films → Predict…) slides in from the right, going back from the left. The header
      // and bottom bar are excluded (chrome.css) so they stay perfectly still.
      const doc = typeof document !== 'undefined' ? (document as Document & { startViewTransition?: (cb: () => void) => ViewTransitionLike }) : null;
      const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (next !== from && doc?.startViewTransition && !reduced && doc.visibilityState === 'visible') {
        const html = doc.documentElement;
        const token = ++transitionToken;
        const clear = () => {
          delete html.dataset.navDir;
          delete html.dataset.navScope;
        };
        html.dataset.navDir = viewOrder(next) >= viewOrder(from) ? 'forward' : 'back';
        // Within one section the sub-nav stays put and only its pill glides.
        if (sectionOf(next).id === sectionOf(from).id) html.dataset.navScope = 'section';
        else delete html.dataset.navScope;
        try {
          const transition = doc.startViewTransition(() => {
            flushSync(() => apply(true));
            settleEntranceAnimations();
          });
          transition.ready?.then(() => settleEntranceAnimations()).catch(() => {});
          // A newer navigation owns the attributes once it has started.
          const cleanup = () => {
            if (token === transitionToken) clear();
          };
          (transition.finished ?? Promise.resolve()).then(cleanup, cleanup);
        } catch {
          clear();
          apply(false);
        }
      } else {
        apply(false);
      }
    },
    [updateUrl]
  );

  // In-app links outside this hook (e.g. Discover quick actions) dispatch
  // `cinepulse:navigate` with { view } instead of reloading the whole page.
  useEffect(() => {
    const onNavigateEvent = (event: Event) => {
      const next = (event as CustomEvent<{ view?: string }>).detail?.view;
      if (next && isView(next)) navigate(next);
    };
    window.addEventListener('cinepulse:navigate', onNavigateEvent);
    return () => window.removeEventListener('cinepulse:navigate', onNavigateEvent);
  }, [navigate]);

  return {
    view,
    setView,
    search,
    setSearch,
    shortcut,
    searchRef,
    navigate,
    updateUrl,
    syncUrl,
  };
}
