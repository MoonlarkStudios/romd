import { type MouseEvent, useLayoutEffect } from 'react';

let savedPosition:
  | {
      path: string;
      top: number;
      elementId?: string;
      row?: string;
    }
  | undefined;

export function rememberCatalogPosition(path: string, event: MouseEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return false;
  savedPosition = {
    path,
    top: window.scrollY,
    elementId: event.currentTarget.id || undefined,
    row:
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-inspector-row]')?.dataset.inspectorRow
        : undefined,
  };
  return true;
}

export function useRestoreCatalogPosition(path: string, ready: boolean) {
  useLayoutEffect(() => {
    if (!ready || savedPosition?.path !== path) return;
    const { top, elementId, row } = savedPosition;
    const target = elementId
      ? document.getElementById(elementId)
      : row
        ? Array.from(document.querySelectorAll<HTMLElement>('[data-inspector-row]'))
            .find((el) => el.dataset.inspectorRow === row)
            ?.querySelector<HTMLElement>('[data-catalog-title-link]')
        : undefined;
    target?.focus({
      preventScroll: true,
    });
    savedPosition = undefined;
    if (window.scrollY !== top)
      window.scrollTo({
        top,
        behavior: 'instant',
      });
  }, [
    path,
    ready,
  ]);
}
