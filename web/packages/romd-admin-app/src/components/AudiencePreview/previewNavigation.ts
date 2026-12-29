import type { LibraryPreviewStatsView, LibraryPreviewView } from '@romd/admin-api-client';
import { useCallback, useRef } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router';
import { exclusionReasons } from '../../pages/Libraries/libraryEvaluation';

export type Mode = LibraryPreviewStatsView | 'Changes';
type Section = 'home' | 'collections' | 'shelf' | 'games';

export const gameFilters = {
  Draft: 'Visible games',
  Selected: 'Selected games',
  Playable: 'Playable',
  Incomplete: 'Incomplete',
  Untracked: 'Untracked',
  Hidden: 'Hidden',
  Uncovered: 'Without a shelf',
  Overlap: 'On multiple shelves',
} satisfies Partial<Record<LibraryPreviewView, string>>;

type DrillDown = {
  mode?: Mode;
  section?: Section;
  shelf?: string;
  filter?: LibraryPreviewView;
  reason?: string;
  search?: string;
};

export function usePreviewNavigation(defaultMode: LibraryPreviewStatsView, collectionId?: string) {
  const [params, setParams] = useSearchParams();
  const { state, key } = useLocation();
  const action = useNavigationType();
  const previousShelfPicker = useRef<string>(undefined);
  // A previously visited Home can render after its rail queries settle.
  const shelfPicker = useCallback(
    (element: HTMLInputElement | null) => {
      if (action === 'POP' && previousShelfPicker.current === key) element?.focus();
    },
    [
      action,
      key,
    ],
  );
  const selectedMode = params.get('mode');
  const mode =
    selectedMode === 'Draft' || selectedMode === 'Live' || selectedMode === 'Changes'
      ? selectedMode
      : defaultMode;
  const selectedSection = params.get('section');
  const section = collectionId
    ? 'shelf'
    : selectedSection === 'games' ||
        selectedSection === 'collections' ||
        selectedSection === 'shelf'
      ? selectedSection
      : 'home';
  const shelf =
    collectionId ?? (section === 'shelf' ? (params.get('shelf') ?? undefined) : undefined);
  const selected = params.get('filter');
  let filter: LibraryPreviewView | undefined;
  if (mode === 'Changes') {
    if (selected === 'Added' || selected === 'Removed') filter = selected;
  } else if (mode === 'Draft') {
    if (section === 'shelf' && selected === 'HiddenOnShelf') filter = selected;
    if (section === 'games')
      filter = (Object.keys(gameFilters) as Array<keyof typeof gameFilters>).find(
        (key) => selected === key,
      );
  }
  const reasonParam = params.get('reason');
  const reason =
    reasonParam &&
    Object.hasOwn(exclusionReasons, reasonParam) &&
    (filter === 'Hidden' || filter === 'HiddenOnShelf' || filter === 'Removed')
      ? reasonParam
      : undefined;
  const search =
    mode === 'Changes' || section === 'games' || filter === 'HiddenOnShelf'
      ? (params.get('search')?.slice(0, 200) ?? '')
      : '';

  // Retain workspace filters, inspection origin and the review state on every preview navigation.
  function update(changes: DrillDown) {
    const next = new URLSearchParams(params);
    next.set('mode', mode);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    return next;
  }

  function go(changes: DrillDown, replace = false) {
    setParams(update(changes), {
      state,
      replace,
      preventScrollReset: true,
    });
  }

  function sectionHref(target: Section, id?: string) {
    return `?${update({
      section: target,
      shelf: id,
      filter: undefined,
      reason: undefined,
      search: undefined,
    })}`;
  }

  function openShelf(id: string) {
    previousShelfPicker.current = key;
    go({
      section: 'shelf',
      shelf: id,
      filter: undefined,
      reason: undefined,
      search: undefined,
    });
  }
  return {
    mode,
    section,
    shelf,
    filter,
    reason,
    search,
    state,
    go,
    sectionHref,
    openShelf,
    shelfPicker,
  };
}

export type PreviewNavigation = ReturnType<typeof usePreviewNavigation>;
