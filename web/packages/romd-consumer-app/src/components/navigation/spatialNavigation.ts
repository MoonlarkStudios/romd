import { romdLayout } from '@romd/foundation';
import { control } from './navigationActions';

export type Direction = 'up' | 'down' | 'left' | 'right';

const controlSelector =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="menuitem"], [tabindex]';
const excluded =
  '[hidden], [inert], [aria-hidden="true"], [data-controller-more], [data-controller-shelf] [data-controller-directory], [data-controller-skip], [data-controller-action="play-later"], [data-controller-action="previous-pick"], [data-controller-action="next-pick"]';
const overlaySelector = '[role="dialog"], [role="menu"], [data-controller-drawer]';

export function isRendered(element: HTMLElement) {
  return (
    element.getClientRects().length > 0 &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    getComputedStyle(element).visibility === 'visible'
  );
}

export function topLayer() {
  return Array.from(document.querySelectorAll<HTMLElement>(overlaySelector))
    .reverse()
    .find(isRendered);
}

export function isTarget(element: HTMLElement) {
  return (
    element.matches(controlSelector) &&
    !element.matches(':disabled') &&
    (!element.matches('[aria-disabled="true"]') ||
      (element === document.activeElement && element.matches('[aria-busy="true"]'))) &&
    (element.tabIndex >= 0 ||
      element.matches(
        '[role="menuitem"], [role="tab"], summary, [data-controller-scroll]:focus',
      )) &&
    !element.closest(excluded) &&
    isRendered(element)
  );
}

export function controls(scope: HTMLElement) {
  return Array.from(scope.querySelectorAll<HTMLElement>(controlSelector)).filter(isTarget);
}

export function firstControl(scope: HTMLElement) {
  const items = controls(scope);
  return (
    items.find((item) => item.matches('[data-controller-default]')) ??
    items.find((item) =>
      item.matches(
        '[data-autofocus], [aria-current="page"], [role="menuitem"][aria-current="true"]',
      ),
    ) ??
    items[0]
  );
}

// Prefer the adjacent row, then the closest column. A wide button may overlap
// multiple columns, so a small change in the centre isn't a new row.
function distance(from: DOMRect, to: DOMRect, direction: Direction) {
  const horizontal = direction === 'left' || direction === 'right';
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const forward = (horizontal ? dx : dy) * (direction === 'up' || direction === 'left' ? -1 : 1);
  if (forward < 2) return Infinity;
  if (horizontal) {
    if (from.bottom <= to.top || to.bottom <= from.top) return Infinity;
    return forward + Math.abs(dy) * 2;
  }
  // In a row of mixed-height boxes or wrapped captions, edges stay aligned.
  if (Math.max(from.top, to.top) < Math.min(from.bottom, to.bottom) - 2) return Infinity;
  const gap = direction === 'up' ? from.top - to.bottom : to.top - from.bottom;
  const offset = Math.max(0, from.left - to.right, to.left - from.right);
  return gap + Math.min(100, offset * 0.6) + Math.abs(dx) * 0.08;
}

export function neighbour(current: HTMLElement, items: HTMLElement[], direction: Direction) {
  const from = current.getBoundingClientRect();
  const horizontal = direction === 'left' || direction === 'right';
  let best = Infinity;
  let winner: HTMLElement | undefined;
  for (const item of items) {
    if (item === current || (!horizontal && item.matches('[role="tab"][aria-selected="false"]')))
      continue;
    const rect = item.getBoundingClientRect();
    if (
      !horizontal &&
      item.closest('[data-navigation-rail]') &&
      (rect.right < rect.width / 2 || rect.left + rect.width / 2 > window.innerWidth)
    )
      continue;
    const score = distance(from, rect, direction);
    if (score < best) {
      best = score;
      winner = item;
    }
  }
  return winner;
}

export function focusFirstShelf(from: HTMLElement) {
  const shelves = from.closest('.romd-home')?.querySelector<HTMLElement>('[data-home-shelves]');
  const target = shelves && firstControl(shelves);
  if (!target) return false;
  focusControl(target);
  return true;
}

// Commit focus before starting the scroll. A second direction can immediately
// retarget native scrolling, even while the previous row is still in flight.
function revealHomeControl(item: HTMLElement) {
  const feature = item.closest('[data-controller-spotlight]');
  const shelf = item.closest('[data-home-shelves] [data-controller-shelf]');
  if (!feature && !shelf) return false;

  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'instant'
    : 'smooth';
  const rect = item.getBoundingClientRect();
  const inset = romdLayout.headerHeight + romdLayout.sectionGap;
  const top = shelf ? window.scrollY + shelf.getBoundingClientRect().top - inset : 0;
  // Long descriptions and short landscape windows can put a control below the
  // fold even with its heading at the top. Keep the action above the hints.
  const visible =
    feature && feature.getBoundingClientRect().height <= window.innerHeight
      ? 0
      : window.scrollY + rect.bottom - window.innerHeight + inset;
  window.scrollTo({
    top: Math.max(0, top, visible),
    behavior,
  });

  const rail = item.closest<HTMLElement>('[data-navigation-rail]');
  if (rail) {
    const bounds = rail.getBoundingClientRect();
    const left =
      Math.min(0, rect.left - bounds.left - 10) + Math.max(0, rect.right - bounds.right + 10);
    if (left)
      rail.scrollBy({
        left,
        behavior: 'instant',
      });
  }
  return true;
}

export function focusControl(item: HTMLElement | undefined) {
  if (!item) return;
  item.focus({
    preventScroll: true,
  });
  if (document.activeElement !== item) return;
  if (item.closest('[data-controller-header]')) {
    if (item.getBoundingClientRect().top < 0) window.scrollTo(0, 0);
    return;
  }
  if (revealHomeControl(item)) return;
  item.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'instant',
  });
}

// The sticky title tabs can overlap scrolled rows. Follow the tab/panel
// relationship at those boundaries instead of measuring the sticky position.
export function tabBackTarget(item: HTMLElement) {
  const tabs = item.closest('[data-controller-tabs]');
  if (!tabs) return;
  const target = item.matches('[role="tab"]')
    ? tabs.closest('main')?.querySelector<HTMLElement>('[data-controller-default]')
    : tabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (target && isTarget(target)) return target;
}

export function moveFocus(current: HTMLElement, direction: Direction, layer?: HTMLElement) {
  const header = document.querySelector<HTMLElement>('[data-controller-header]');
  const main = document.querySelector<HTMLElement>('main');
  const inHeader = header?.contains(current);
  const scope = layer ?? (inHeader ? header : main);
  if (!scope) return;
  if (!layer && inHeader && direction === 'down' && main) {
    return focusControl(firstControl(main));
  }
  if (!layer && direction === 'down' && current.hasAttribute('data-controller-jump')) {
    current.click();
    return;
  }
  if (layer && direction === 'down' && current.matches('[data-controller-search] input')) {
    const result = controls(layer).find(
      (item) =>
        !item.closest('form') &&
        (current.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );
    if (result) return focusControl(result);
  }
  if (!layer && direction === 'left' && current.matches('[data-controller-default]')) {
    // The sticky filter control can sit beside any row. Keep horizontal movement
    // within that row until the first column, then open without moving focus off the card.
    const results = current.closest<HTMLElement>('.romd-browse-results, [data-directory-results]');
    if (results) {
      const previous = neighbour(current, controls(results), 'left');
      if (previous) return focusControl(previous);
      return control('filters')?.click();
    }
  }
  const horizontal = direction === 'left' || direction === 'right';
  // The drawer scrolls between two fixed rows. Measuring all three regions
  // together would jump to Apply before reaching the options below the fold.
  const options = layer?.querySelector<HTMLElement>('[data-controller-filter-options]');
  if (options && layer) {
    if (options.contains(current)) {
      const next = neighbour(current, controls(options), direction);
      if (next || horizontal) return focusControl(next);
      const fixed = controls(layer).filter((item) => !options.contains(item));
      return focusControl(direction === 'up' ? fixed[0] : fixed.at(-1));
    }
    if (!horizontal) {
      const before =
        (current.compareDocumentPosition(options) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      if (before && direction === 'down') return focusControl(controls(options)[0]);
      if (!before && direction === 'up') return focusControl(controls(options).at(-1));
      return;
    }
    return focusControl(
      neighbour(
        current,
        controls(layer).filter((item) => !options.contains(item)),
        direction,
      ),
    );
  }
  const rail = horizontal && current.closest<HTMLElement>('[data-navigation-rail]');
  // Overflowing guides need a reading position of their own so Select
  // can't activate a link that has scrolled behind the sticky header.
  if (layer && current.hasAttribute('data-controller-scroll')) {
    if (horizontal) return;
    const step = layer.clientHeight * 0.65;
    layer.scrollBy({
      top: direction === 'down' ? step : -step,
      behavior: 'instant',
    });
    if (direction === 'up' && layer.scrollTop <= 1) {
      const links = layer.querySelector<HTMLElement>('[data-controller-guide]');
      if (links) focusControl(controls(links).at(-1));
    }
    return;
  }
  const tabs = current.closest<HTMLElement>('[data-controller-tabs]');
  const panel = tabs && current.closest<HTMLElement>('[role="tabpanel"]');
  let candidates = controls(rail || panel || tabs || scope);
  if (tabs && !panel) {
    if (direction === 'up') {
      candidates = controls(scope).filter((item) => !tabs.contains(item));
    } else if (direction === 'down') {
      const first = candidates.find((item) => item.closest('[role="tabpanel"]'));
      if (first) return focusControl(first);
      candidates = [];
    } else {
      candidates = candidates.filter((item) => item.matches('[role="tab"]'));
    }
  }
  const next = neighbour(current, candidates, direction);
  if (next) {
    focusControl(next);
    if (current.matches('[role="tab"]') && next.matches('[role="tab"]')) next.click();
    return;
  }
  if (panel && direction === 'up') return focusControl(tabBackTarget(current));
  if (layer && direction === 'down' && layer.scrollHeight > layer.clientHeight) {
    const guide = layer.querySelector<HTMLElement>('[data-controller-scroll]');
    if (!guide) return;
    guide.focus({
      preventScroll: true,
    });
    layer.scrollBy({
      top: layer.clientHeight * 0.65,
      behavior: 'instant',
    });
    return;
  }
  if (layer || inHeader) return;
  const spotlight = current.closest('[data-controller-spotlight]');
  if (spotlight && horizontal) {
    control(direction === 'left' ? 'previous-pick' : 'next-pick', spotlight)?.click();
    return;
  }
  if (direction === 'up' && header) {
    focusControl(firstControl(header));
    return;
  }
  // Static descriptions/credits after the last interactive row are readable too.
  if (direction === 'down')
    window.scrollBy({
      top: window.innerHeight * 0.6,
      behavior: 'instant',
    });
}
