import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import { collectionsSearch } from './titleNavigation';

interface Entry {
  key: string;
  path: string;
  focused?: {
    href: string;
    rail?: string;
    role?: string;
  };
}

function parent(path: string, state: unknown) {
  if (path.startsWith('/collections/')) return `/collections${collectionsSearch(state)}`;
  if (path.startsWith('/systems/')) return '/systems';
  if (path.startsWith('/activity/')) return '/activity';
  if (path.startsWith('/titles/')) return '/library';
  return '/';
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
    if (action === 'REPLACE') entries.pop();
    entries.push({
      key: location.key,
      path: location.pathname,
    });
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
      rail: element.closest<HTMLElement>('[data-navigation-rail]')?.dataset.navigationRail,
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
        link.closest<HTMLElement>('[data-navigation-rail]')?.dataset.navigationRail === last.rail &&
        !link.closest('[inert]'),
    );
  }

  function back() {
    const entries = stack.current;
    const path = location.pathname;
    let index = entries.length - 2;
    while (index >= 0 && entries[index].path === path) index--;
    if (index >= 0 && !location.state?.restoreTitleReturn && !location.state?.restoreConsoleList) {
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
