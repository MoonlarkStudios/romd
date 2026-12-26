import { useLayoutEffect, useRef } from 'react';
import { type Location, useLocation, useNavigationType } from 'react-router';
import { readConsoleCardReturn } from './consoleNavigation';
import { focusControl } from './spatialNavigation';
import { type ReturnContext, readReturnContext, titleRailKey } from './titleNavigation';

/** Wait briefly for cached/asynchronous shelves to mount; user scrolling always wins. */
export function useReturnScrollRestoration() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const previousLocation = useRef<Location | null>(null);
  const pagePositions = useRef(new Map<string, number>());
  const consoleListKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousLocation.current;
    const changedPage = previous?.pathname !== location.pathname;
    previousLocation.current = location;
    const isConsoleList = location.pathname === '/systems';
    const isCollectionPage =
      location.pathname === '/collections' || location.pathname.startsWith('/collections/');
    const isPersonalPage =
      location.pathname === '/my-games' ||
      location.pathname === '/activity' ||
      location.pathname === '/play-later';
    const isConsolePage = isConsoleList || location.pathname.startsWith('/systems/');
    const explicitConsoleReturn = isConsoleList && location.state?.restoreConsoleList === true;
    const previousConsoleCard = isConsoleList
      ? readConsoleCardReturn(previous?.state?.consoleCardReturn)
      : undefined;
    const consoleCard = explicitConsoleReturn
      ? readConsoleCardReturn(location.state?.restoreConsoleCard)
      : previousConsoleCard &&
          (navigationType !== 'POP' || previousConsoleCard.entryKey === location.key) &&
          previous?.pathname === `/systems/${encodeURIComponent(previousConsoleCard.systemKey)}`
        ? previousConsoleCard
        : undefined;
    const positions = pagePositions.current;
    const savedKey =
      consoleCard?.entryKey ??
      (explicitConsoleReturn
        ? consoleListKey.current
        : (isConsolePage || isCollectionPage || isPersonalPage) && navigationType === 'POP'
          ? location.key
          : undefined);
    const pagePosition = savedKey === undefined ? undefined : positions.get(savedKey);
    const explicitReturn = location.state?.restoreTitleReturn;
    const previousTitle =
      navigationType === 'POP' && previous?.pathname.startsWith('/titles/')
        ? readReturnContext(previous.state)
        : navigationType === 'POP' &&
            previous?.pathname === '/library' &&
            previous.state?.browseOrigin
          ? readReturnContext({
              titleReturn: previous.state.browseOrigin,
            })
          : undefined;
    const context = explicitReturn
      ? readReturnContext({
          titleReturn: explicitReturn,
        })
      : previousTitle?.titleCard?.entryKey === location.key
        ? previousTitle
        : undefined;
    const returningToOrigin =
      context?.href === `${location.pathname}${location.search}${location.hash}`;
    const titleCard = returningToOrigin ? context?.titleCard : undefined;
    const scroll: ReturnContext['scroll'] =
      (returningToOrigin ? context?.scroll : undefined) ??
      (pagePosition !== undefined
        ? {
            y: pagePosition,
            rails: {},
          }
        : undefined);
    // Selecting Home again is the pointer equivalent of Back from the shelves.
    if (
      !scroll &&
      !changedPage &&
      location.pathname === '/' &&
      navigationType !== 'POP' &&
      previous?.key !== location.key
    ) {
      const featured = document.querySelector<HTMLElement>(
        '[data-controller-spotlight] [data-controller-default]:not([inert] *)',
      );
      if (featured) focusControl(featured);
      else if (window.scrollY > 0) window.scrollTo(0, 0);
    }
    if (
      !scroll &&
      changedPage &&
      (((location.pathname === '/' || (previous && location.pathname === '/library')) &&
        window.scrollY > 0) ||
        isConsolePage ||
        isPersonalPage ||
        isCollectionPage ||
        previous?.pathname.startsWith('/collections') ||
        location.pathname.startsWith('/titles/'))
    ) {
      window.scrollTo(0, 0);
    }
    // A new page starts reading from its content; a return puts focus back on the card that left.
    if (changedPage && navigationType === 'PUSH' && !titleCard && !consoleCard) {
      document.querySelector<HTMLElement>('main')?.focus({
        preventScroll: true,
      });
    }
    const rememberPagePosition = () => {
      positions.set(location.key, window.scrollY);
    };
    const stopRemembering = () => {
      window.removeEventListener('scroll', rememberPagePosition);
      window.removeEventListener('click', rememberPagePosition, true);
    };
    if (isConsoleList) {
      consoleListKey.current = location.key;
    }
    if (isConsolePage || isCollectionPage || isPersonalPage) {
      positions.delete(location.key);
      rememberPagePosition();
      // Keep recent browser entries in this session, including the latest console list.
      if (positions.size > 32) {
        const oldest = [
          ...positions.keys(),
        ].find((key) => key !== consoleListKey.current);
        if (oldest !== undefined) positions.delete(oldest);
      }
      window.addEventListener('scroll', rememberPagePosition, {
        passive: true,
      });
      // Read the departing position before a link can replace the page or the scroll event arrives.
      window.addEventListener('click', rememberPagePosition, true);
    }
    const savedScroll =
      scroll &&
      Number.isFinite(scroll.y) &&
      scroll.y >= 0 &&
      scroll.rails &&
      typeof scroll.rails === 'object'
        ? scroll
        : undefined;
    if (!savedScroll && !titleCard && !consoleCard) return stopRemembering;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let focusRestored = !titleCard && !consoleCard;
    const deadline = Date.now() + 5000;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
    };
    const restore = () => {
      if (stopped) return;
      let scrollRestored = true;
      if (savedScroll) {
        const found = new Set<string>();
        for (const rail of document.querySelectorAll<HTMLElement>('[data-navigation-rail]')) {
          const key = rail.dataset.navigationRail ?? '';
          const left = savedScroll.rails[key];
          if (Number.isFinite(left) && left >= 0) {
            rail.scrollTo({
              left,
              behavior: 'instant',
            });
            if (Math.abs(rail.scrollLeft - left) < 2) found.add(key);
          }
        }
        window.scrollTo(0, savedScroll.y);
        scrollRestored =
          Math.abs(window.scrollY - savedScroll.y) < 2 &&
          Object.keys(savedScroll.rails).every((key) => found.has(key));
      }
      if (!focusRestored && titleCard) {
        const links = Array.from(
          document.querySelectorAll<HTMLAnchorElement>('a[data-title-card-link]'),
        ).filter((link) => link.dataset.titleCardLink === titleCard.titleId && link.tabIndex >= 0);
        const originatingLinks = links.filter((link) => titleRailKey(link) === titleCard.railKey);
        const link =
          originatingLinks.find((item) => item.dataset.titleCardLinkRole === titleCard.linkRole) ??
          originatingLinks[0];
        link?.focus({
          preventScroll: true,
        });
        focusRestored = Boolean(link && document.activeElement === link);
      }
      if (!focusRestored && consoleCard) {
        const link = Array.from(
          document.querySelectorAll<HTMLAnchorElement>('a[data-console-card]'),
        ).find((item) => item.dataset.consoleCard === consoleCard.systemKey);
        link?.focus({
          preventScroll: true,
        });
        focusRestored = Boolean(link && document.activeElement === link);
      }
      if ((scrollRestored && focusRestored) || Date.now() >= deadline) return;
      timer = setTimeout(restore, 50);
    };
    if (navigationType === 'POP' && (pagePosition !== undefined || consoleCard)) {
      // Let the browser finish its history traversal before restoring the SPA position.
      timer = setTimeout(restore, 0);
    } else {
      restore();
    }
    window.addEventListener('wheel', stop, {
      passive: true,
    });
    window.addEventListener('touchstart', stop, {
      passive: true,
    });
    window.addEventListener('keydown', stop);
    window.addEventListener('romd-controller-input', stop);
    window.addEventListener('pointerdown', stop);
    return () => {
      stop();
      stopRemembering();
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
      window.removeEventListener('romd-controller-input', stop);
      window.removeEventListener('pointerdown', stop);
    };
  }, [
    location,
    navigationType,
  ]);
}
