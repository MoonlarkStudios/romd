import { useLayoutEffect, useRef } from 'react';
import { type Location, useLocation, useNavigate, useNavigationType } from 'react-router';
import { readCollectionCardReturn, readConsoleCardReturn } from './directoryNavigation';
import { collectionsSearch, readReturnContext, titleRailKey } from './titleNavigation';

interface Entry {
  key: string;
  path: string;
  href: string;
  backKey?: string;
  focused?: {
    href: string;
    rail?: string;
    role?: string;
  };
}

function parent(path: string, state: unknown) {
  if (path.startsWith('/collections/')) return `/collections${collectionsSearch(state)}`;
  if (path.startsWith('/systems/')) return '/systems';
  if (path === '/activity' || path === '/play-later') return '/my-games';
  if (path.startsWith('/activity/')) return '/activity';
  if (path.startsWith('/titles/')) return '/library';
  return '/';
}

// Keep real browser entries for navigate(delta), but give explicit return links
// the original page's parent. They push a new entry on top of the game or console.
function nextEntry(entries: Entry[], location: Location, replace: boolean): Entry {
  const { key, pathname: path, search, hash, state } = location;
  const href = path + search + hash;
  const previous = replace ? entries.pop() : entries.at(-1);
  if (state?.restoreTitleReturn || state?.restoreConsoleList || state?.restoreCollectionList) {
    const originKey = state.restoreConsoleList
      ? readConsoleCardReturn(state.restoreConsoleCard)?.entryKey
      : state.restoreCollectionList
        ? readCollectionCardReturn(state.restoreCollectionCard)?.entryKey
        : readReturnContext({
            titleReturn: state.restoreTitleReturn,
          }).titleCard?.entryKey;
    const origin = entries.find((entry) => entry.key === originKey && entry.href === href);
    return {
      key,
      path,
      href,
      backKey: origin?.backKey,
      focused: origin?.focused,
    };
  }
  const parentEntry = replace ? entries.find((entry) => entry.key === previous?.backKey) : previous;
  return {
    key,
    path,
    href,
    backKey:
      parentEntry?.path === path && !state?.catalogSearch ? parentEntry.backKey : parentEntry?.key,
  };
}

// Track only entries observed inside this mounted portal. Back can skip a
// title's tab changes without ever backing out into an identity provider or player.
export function usePortalHistory() {
  const navigate = useNavigate();
  const location = useLocation();
  const action = useNavigationType();
  const stack = useRef<Entry[]>([]);

  useLayoutEffect(() => {
    const entries = stack.current;
    const current = entries.at(-1);
    if (current?.key === location.key) return;
    const index = entries.findIndex((entry) => entry.key === location.key);
    if (action === 'POP' && index >= 0) {
      entries.length = index + 1;
      return;
    }
    if (action === 'POP') entries.length = 0;
    entries.push(nextEntry(entries, location, action === 'REPLACE'));
    if (entries.length > 64) entries.shift();
  }, [
    location,
    action,
  ]);

  function remember(element: HTMLElement) {
    const current = stack.current.at(-1);
    if (!current || !(element instanceof HTMLAnchorElement) || !element.closest('main')) return;
    current.focused = {
      href: element.href,
      rail: titleRailKey(element),
      role: element.dataset.titleCardLinkRole,
    };
  }

  function restore(main: HTMLElement) {
    const last = stack.current.at(-1)?.focused;
    if (!last) return;
    return Array.from(main.querySelectorAll<HTMLAnchorElement>('a[href]')).find(
      (link) =>
        link.href === last.href &&
        link.dataset.titleCardLinkRole === last.role &&
        titleRailKey(link) === last.rail &&
        !link.closest('[inert]'),
    );
  }

  function back() {
    const entries = stack.current;
    const path = location.pathname;
    const backKey = entries.at(-1)?.backKey;
    const index = entries.findIndex((entry) => entry.key === backKey);
    if (index >= 0) {
      void navigate(index - entries.length + 1);
      return;
    }
    const link = document.querySelector<HTMLAnchorElement>('main [data-controller-back]');
    if (link) link.click();
    else
      void navigate(parent(path, location.state), {
        replace: true,
      });
  }
  return {
    remember,
    restore,
    back,
  };
}
