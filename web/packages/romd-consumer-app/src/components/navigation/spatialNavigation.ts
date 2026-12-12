export type Direction = 'up' | 'down' | 'left' | 'right';

const controlSelector =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="menuitem"], [tabindex]';
const excluded =
  '[hidden], [inert], [aria-hidden="true"], [data-controller-more], [data-controller-shelf] .romd-all-collections, .romd-play-later-icon, .romd-rail-arrow, .romd-spotlight-controls, .romd-spotlight-pagination, .romd-skip-link, .romd-brand';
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
    !element.matches(':disabled, [aria-disabled="true"]') &&
    (element.tabIndex >= 0 || element.matches('[role="menuitem"], [role="tab"], summary')) &&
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
  const rail = current.closest('[data-navigation-rail]');
  let best = Infinity;
  let winner: HTMLElement | undefined;
  for (const item of items) {
    if (item === current || (!horizontal && item.matches('[role="tab"][aria-selected="false"]')))
      continue;
    if (horizontal && rail && !rail.contains(item)) continue;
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

export function focusControl(item: HTMLElement | undefined) {
  if (!item) return;
  item.focus({
    preventScroll: true,
  });
  if (document.activeElement !== item || item.closest('[data-controller-header]')) return;
  item.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'instant',
  });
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
  const next = neighbour(current, controls(scope), direction);
  if (next) {
    focusControl(next);
    if (current.matches('[role="tab"]') && next.matches('[role="tab"]')) next.click();
    return;
  }
  if (layer || inHeader) return;
  const spotlight = current.closest('.romd-spotlight-carousel');
  if (spotlight && (direction === 'left' || direction === 'right')) {
    const arrows = spotlight.querySelectorAll<HTMLButtonElement>('.romd-spotlight-control');
    arrows[direction === 'left' ? 0 : 1]?.click();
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
