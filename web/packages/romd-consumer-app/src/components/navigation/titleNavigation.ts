import { createContext } from 'react';
import {
  type CollectionCardReturn,
  type ConsoleCardReturn,
  readCollectionCardReturn,
  readConsoleCardReturn,
} from './directoryNavigation';

export type TitleCardLinkRole = 'cover' | 'title' | 'details';

export interface TitleCardReturn {
  titleId: string;
  entryKey: string;
  linkRole: TitleCardLinkRole;
  railKey?: string;
}

export interface ReturnContext {
  href: string;
  label: string;
  section: 'home' | 'browse' | 'systems' | 'collections' | 'personal';
  scroll?: {
    y: number;
    rails: Record<string, number>;
  };
  titleCard?: TitleCardReturn;
  collectionsSearch?: string;
  collectionCardReturn?: CollectionCardReturn;
  consoleCardReturn?: ConsoleCardReturn;
  /** The curated shelf can differ from the destination of the Back button. */
  collectionId?: string;
}
export const DestinationNavigationName = createContext<string | null>(null);
const systemDetailPath = /^\/systems\/[A-Za-z0-9_-]+$/;
function personalLabel(path: string) {
  if (path === '/my-games') return 'My Games';
  if (path === '/play-later') return 'Play Later';
  if (path === '/activity') return 'Play history';
  if (/^\/activity\/sessions\/[A-Za-z0-9_-]+$/.test(path)) return 'Play session';
}

const fallback: ReturnContext = {
  href: '/library',
  label: 'Browse',
  section: 'browse',
};

/** Accept only supported internal destinations, including history restored by the browser. */
export function readReturnContext(state: unknown): ReturnContext {
  const candidate = (
    state as {
      titleReturn?: ReturnContext & {
        browseCard?: TitleCardReturn;
      };
    } | null
  )?.titleReturn;
  if (!candidate || typeof candidate.href !== 'string') return fallback;
  const path = candidate.href.split(/[?#]/)[0];
  const section =
    path === '/library'
      ? 'browse'
      : personalLabel(path)
        ? 'personal'
        : path === '/'
          ? 'home'
          : /^\/collections\/[A-Za-z0-9_-]+$/.test(path)
            ? 'collections'
            : systemDetailPath.test(path)
              ? 'systems'
              : null;
  if (!section) return fallback;
  const { titleCard: savedCard, browseCard, collectionId, ...entry } = candidate;
  const titleCard = savedCard ?? (section === 'browse' ? browseCard : undefined);
  const validTitleCard =
    titleCard &&
    typeof titleCard.titleId === 'string' &&
    typeof titleCard.entryKey === 'string' &&
    (titleCard.railKey === undefined || typeof titleCard.railKey === 'string') &&
    (titleCard.linkRole === 'cover' ||
      titleCard.linkRole === 'title' ||
      titleCard.linkRole === 'details');
  return {
    ...entry,
    ...(path === '/' && typeof collectionId === 'string' && /^[A-Za-z0-9_-]+$/.test(collectionId)
      ? {
          collectionId,
        }
      : {}),
    ...(validTitleCard
      ? {
          titleCard,
        }
      : {}),
    section,
    label:
      path === '/'
        ? 'Home'
        : section === 'personal'
          ? (personalLabel(path) ?? 'My Games')
          : path === '/library'
            ? 'Browse'
            : typeof candidate.label === 'string' && candidate.label.trim()
              ? candidate.label
              : section === 'systems'
                ? 'Console'
                : 'Collection',
  };
}

export function collectionsSearch(state: unknown) {
  const entry = state as {
    collectionsSearch?: unknown;
    restoreTitleReturn?: ReturnContext;
  } | null;
  const search = entry?.collectionsSearch ?? entry?.restoreTitleReturn?.collectionsSearch;
  return typeof search === 'string' && search.startsWith('?') ? search : '';
}

export function titleOrigin(
  location: {
    pathname: string;
    search: string;
    hash: string;
    state: unknown;
  },
  destinationName: string | null,
): ReturnContext {
  if (location.pathname.startsWith('/titles/')) return readReturnContext(location.state);
  if (location.pathname === '/library')
    return {
      href: `/library${location.search}${location.hash}`,
      label: 'Browse',
      section: 'browse',
    };
  const personal = personalLabel(location.pathname);
  if (personal)
    return {
      href: location.pathname + location.search + location.hash,
      label: personal,
      section: 'personal',
    };
  const state = location.state as {
    collectionCardReturn?: unknown;
    consoleCardReturn?: unknown;
    restoreTitleReturn?: ReturnContext;
  } | null;
  const origin = state?.restoreTitleReturn ?? state;
  if (/^\/collections\/[A-Za-z0-9_-]+$/.test(location.pathname)) {
    const search = collectionsSearch(location.state);
    const collectionCardReturn = readCollectionCardReturn(origin?.collectionCardReturn);
    return {
      ...(collectionCardReturn && {
        collectionCardReturn,
      }),
      ...(search && {
        collectionsSearch: search,
      }),
      href: `${location.pathname}${location.search}${location.hash}`,
      label: destinationName ?? 'Collection',
      section: 'collections',
    };
  }
  if (systemDetailPath.test(location.pathname)) {
    const consoleCardReturn = readConsoleCardReturn(origin?.consoleCardReturn);
    return {
      ...(consoleCardReturn && {
        consoleCardReturn,
      }),
      href: `${location.pathname}${location.search}${location.hash}`,
      label: destinationName ?? 'Console',
      section: 'systems',
    };
  }
  return {
    href: location.pathname === '/' ? `/${location.search}${location.hash}` : '/',
    label: 'Home',
    section: 'home',
  };
}

export function titleRailKey(element: Element): string | undefined {
  return (
    element.closest<HTMLElement>('[data-navigation-entry]')?.dataset.navigationEntry ??
    element.closest<HTMLElement>('[data-navigation-rail]')?.dataset.navigationRail
  );
}

/** A global search can leave Browse without clicking the selected game. */
export function captureBrowseOrigin(location: {
  key: string;
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
}): ReturnContext {
  const titleId =
    document.querySelector<HTMLElement>('[data-browse-selection]')?.dataset.browseSelection;
  return {
    ...titleOrigin(location, null),
    scroll: captureReturnScroll(),
    titleCard: titleId
      ? {
          titleId,
          entryKey: location.key,
          linkRole: 'cover',
        }
      : undefined,
  };
}

export function captureReturnScroll(): NonNullable<ReturnContext['scroll']> {
  const rails: Record<string, number> = {};
  for (const element of document.querySelectorAll<HTMLElement>('[data-navigation-rail]')) {
    const key = element.dataset.navigationRail;
    if (key) rails[key] = element.scrollLeft;
  }
  return {
    y: window.scrollY,
    rails,
  };
}
