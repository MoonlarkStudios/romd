// An insertion line is a gap in the original list (0 through length).
// Convert it to the final zero-based position only after removing the source.
export function positionAtLine(from: number, line: number) {
  return line > from ? line - 1 : line;
}

export function moveItem<T>(items: readonly T[], from: number, to: number) {
  const next = items.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function insertionLine(list: HTMLElement, y: number, target?: EventTarget | null) {
  const row = target instanceof Element ? target.closest<HTMLElement>('[data-order-row]') : null;
  if (row?.parentElement === list) {
    const bounds = row.getBoundingClientRect();
    return Number(row.dataset.orderRow) + Number(y >= bounds.top + bounds.height / 2);
  }
  // Pointer capture targets the grip even when the pointer is over a different row.
  // Search the actual row centres, including wrapped rows and gaps. No per-row observers.
  let lo = 0;
  let hi = list.children.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const bounds = list.children[mid].getBoundingClientRect();
    if (y < bounds.top + bounds.height / 2) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function scrollContainer(list: HTMLElement): HTMLElement {
  for (let el: HTMLElement | null = list; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
      return el;
  }
  return document.documentElement;
}

export function dragTarget(
  list: HTMLElement,
  scroller: HTMLElement,
  overlays: NodeListOf<HTMLElement>,
  x: number,
  y: number,
) {
  const rect = list.getBoundingClientRect();
  const viewport = scroller === document.documentElement ? null : scroller.getBoundingClientRect();
  let top = Math.max(0, rect.top, viewport?.top ?? 0);
  let bottom = Math.min(window.innerHeight, rect.bottom, viewport?.bottom ?? window.innerHeight);
  // Sticky toolbars can move as the page scrolls. Keep the drop area and
  // the stationary-pointer auto-scroll zones inside the visible rows.
  for (const overlay of overlays) {
    const bounds = overlay.getBoundingClientRect();
    if (!bounds.height || x < bounds.left || x > bounds.right) continue;
    if (overlay.hasAttribute('data-order-toolbar')) top = Math.max(top, bounds.bottom);
    else bottom = Math.min(bottom, bounds.top);
  }
  if (bottom <= top || x < rect.left || x > rect.right || y < top || y > bottom)
    return {
      line: undefined,
      step: 0,
    };
  const edge = Math.min(48, (bottom - top) / 4);
  const scrollList = scroller === list;
  const step =
    y < top + edge && (scrollList || rect.top < top)
      ? -Math.ceil((12 * (top + edge - y)) / edge)
      : y > bottom - edge && (scrollList || rect.bottom > bottom)
        ? Math.ceil((12 * (y - bottom + edge)) / edge)
        : 0;
  return {
    line: insertionLine(list, y),
    step,
  };
}
