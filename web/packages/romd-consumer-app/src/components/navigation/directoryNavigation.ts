import type { Location } from 'react-router';

export interface ConsoleCardReturn {
  systemKey: string;
  entryKey: string;
  search?: string;
}

export function readConsoleCardReturn(value: unknown): ConsoleCardReturn | undefined {
  const card = value as Partial<ConsoleCardReturn> | null;
  if (typeof card?.systemKey === 'string' && typeof card.entryKey === 'string') {
    return {
      systemKey: card.systemKey,
      entryKey: card.entryKey,
      ...(typeof card.search === 'string' &&
        card.search.startsWith('?') && {
          search: card.search,
        }),
    };
  }
}

export interface CollectionCardReturn {
  collectionId: string;
  entryKey: string;
}

export function readCollectionCardReturn(value: unknown): CollectionCardReturn | undefined {
  const card = value as Partial<CollectionCardReturn> | null;
  if (typeof card?.collectionId === 'string' && typeof card.entryKey === 'string') {
    return {
      collectionId: card.collectionId,
      entryKey: card.entryKey,
    };
  }
}

// Both detail pages can return via browser history, a breadcrumb, or a game
// that opened from the detail page. Only restore the card in its own directory.
export function directoryCard(location: Location, previous: Location | null, pop: boolean) {
  const { pathname, state } = location;
  const origin = previous?.state?.restoreTitleReturn ?? previous?.state;
  if (pathname === '/systems') {
    const explicit = !pop && state?.restoreConsoleList;
    const card = readConsoleCardReturn(
      explicit ? state.restoreConsoleCard : origin?.consoleCardReturn,
    );
    if (
      card &&
      (explicit ||
        ((!pop || card.entryKey === location.key) &&
          (card.search ?? '') === location.search &&
          previous?.pathname === `/systems/${encodeURIComponent(card.systemKey)}`))
    )
      return {
        entryKey: card.entryKey,
        selector: 'a[data-console-card]',
        key: 'consoleCard',
        value: card.systemKey,
      };
  }
  if (pathname === '/collections') {
    const explicit = !pop && state?.restoreCollectionList;
    const card = readCollectionCardReturn(
      explicit ? state.restoreCollectionCard : origin?.collectionCardReturn,
    );
    if (
      card &&
      (explicit ||
        (pop &&
          card.entryKey === location.key &&
          previous?.pathname === `/collections/${encodeURIComponent(card.collectionId)}`))
    )
      return {
        entryKey: card.entryKey,
        selector: 'a[data-collection-card]',
        key: 'collectionCard',
        value: card.collectionId,
      };
  }
}
