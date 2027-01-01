import {
  browseLibraryTitles,
  type CountLibraryTitlesData,
  countLibraryTitles,
  type LibraryBrowseOrder,
  type LibraryViewDefinition,
} from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { libraryManagementKeys } from '../../hooks/api/useLibraryManagement';

type Filters = NonNullable<CountLibraryTitlesData['query']>;
export const pageSize = 48;
type Changes = Record<string, string | null>;
const resetPage = {
  after: null,
  game: null,
};
const noFilters = {
  find: null,
  systemKey: null,
  genre: null,
  completeness: null,
};

function readFilters(params: URLSearchParams): Filters {
  const coverage = params.get('coverage');
  const completeness = params.get('completeness');
  return {
    query: params.get('find')?.trim() || undefined,
    systemKey: params.get('systemKey') || undefined,
    genre: params.get('genre') || undefined,
    collectionId: params.get('onShelf') || undefined,
    coverage: coverage === 'Multiple' || coverage === 'Uncovered' ? coverage : undefined,
    completeness:
      completeness === 'Playable' || completeness === 'Incomplete' ? completeness : undefined,
  };
}

export function useLibraryBrowser(libraryId: string) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const filters = readFilters(params);
  const sort = params.get('order');
  const order: LibraryBrowseOrder =
    sort === 'System' || sort === 'Name' ? sort : filters.collectionId ? 'Shelf' : 'Name';
  const cursor = params.get('after') || undefined;
  // Keep only the seek tokens for Previous. Games from earlier pages can be collected immediately.
  const history: string[] =
    cursor && Array.isArray(state?.libraryHistory) ? state.libraryHistory : [];
  const attempt: number = state?.libraryAttempt ?? 0;
  const [refreshed, setRefreshed] = useState(false);
  const input = params.get('find') ?? '';
  const [search, setSearch] = useState(input);
  useEffect(() => {
    setSearch(input);
  }, [
    input,
  ]);

  function change(changes: Changes, trail: string[] = [], replace = true, revision = attempt) {
    if (changes.after !== undefined) setRefreshed(false);
    const next = new URLSearchParams(params);
    next.set('tab', 'browse');
    for (const [key, value] of Object.entries({
      ...resetPage,
      ...changes,
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, {
      replace,
      state: {
        ...state,
        libraryHistory: trail,
        libraryAttempt: revision,
      },
      preventScrollReset: true,
    });
  }

  function filter(changes: Changes, replace = true) {
    setRefreshed(false);
    change(
      {
        find: search,
        ...changes,
      },
      [],
      replace,
    );
  }
  const commitSearch = useEffectEvent(() =>
    filter({
      find: search,
    }),
  );
  useEffect(() => {
    if (search === input) return;
    const timer = window.setTimeout(commitSearch, 250);
    return () => window.clearTimeout(timer);
  }, [
    search,
    input,
  ]);

  const path = {
    libraryId,
  };
  const key = [
    ...libraryManagementKeys.previews(),
    'live-browser',
    libraryId,
    attempt,
  ];
  const page = useQuery({
    queryKey: [
      ...key,
      'page',
      filters,
      order,
      cursor,
    ],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await browseLibraryTitles({
        path,
        query: {
          ...filters,
          order,
          cursor,
          limit: pageSize,
        },
        signal,
      });
      if (error || !data) throw new Error(error?.errorCode || 'Unavailable');
      return data;
    },
  });
  const count = useQuery({
    queryKey: [
      ...key,
      'count',
      filters,
    ],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await countLibraryTitles({
        path,
        query: filters,
        signal,
      });
      if (error || !data) throw new Error(error?.errorCode || 'Unavailable');
      return data;
    },
  });

  const expired =
    page.error?.message === 'Libraries.BrowseExpired' ||
    !!(
      page.data &&
      count.data &&
      page.data.observationId !== count.data.observationId &&
      !page.isFetching &&
      !count.isFetching
    );
  const refresh = () => {
    setRefreshed(true);
    // Change the query generation and remove the expired cursor in the same navigation.
    change({}, [], true, attempt + 1);
  };
  const refreshExpired = useEffectEvent(refresh);
  useEffect(() => {
    if (expired && !refreshed) refreshExpired();
  }, [
    expired,
    refreshed,
  ]);
  const data = expired || page.error ? undefined : page.data;
  const total =
    data && count.data?.observationId === data.observationId ? count.data.count : undefined;

  const next = data?.titles.nextCursor;
  return {
    data,
    filters,
    libraryId,
    definition: {
      version: 1,
      ...filters,
      order,
    } satisfies LibraryViewDefinition,
    openView: (view: LibraryViewDefinition) => {
      setSearch(view.query ?? '');
      // Opening even the already displayed view must fetch the latest Live matches.
      change(
        {
          find: view.query ?? null,
          systemKey: view.systemKey ?? null,
          genre: view.genre ?? null,
          onShelf: view.collectionId ?? null,
          coverage: view.coverage === 'All' ? null : (view.coverage ?? null),
          completeness: view.completeness === 'All' ? null : (view.completeness ?? null),
          order: view.order,
          layout: null,
        },
        [],
        false,
        attempt + 1,
      );
    },
    setLayout: (layout: string) => {
      const next = new URLSearchParams(params);
      next.set('layout', layout);
      setParams(next, {
        replace: true,
        preventScrollReset: true,
        state,
      });
    },
    order,
    filter,
    params,
    search,
    setSearch,
    expired,
    refreshed,
    refresh,
    error: page.error?.message,
    pending: page.isFetching || input !== search,
    total,
    countFailed: count.isError,
    recount: count.refetch,
    start: cursor && !history.length ? undefined : history.length * pageSize + 1,
    previous: cursor
      ? () =>
          change(
            {
              after: history.at(-1) ?? null,
            },
            history.slice(0, -1),
          )
      : undefined,
    next: next
      ? () =>
          change(
            {
              after: next,
            },
            [
              ...history,
              cursor ?? '',
            ],
          )
      : undefined,
    clear: () => {
      setSearch('');
      filter(
        filters.collectionId
          ? {
              ...noFilters,
              coverage: null,
            }
          : noFilters,
      );
    },
    reset: () => {
      setSearch('');
      filter({
        ...noFilters,
        onShelf: null,
        coverage: null,
        order: null,
        layout: null,
      });
    },
    scope: (value: string) =>
      filter(
        {
          onShelf: value.startsWith('s:') ? value.slice(2) : null,
          coverage: value === 'Multiple' || value === 'Uncovered' ? value : null,
          order: null,
          layout: null,
        },
        false,
      ),
  };
}
export type LibraryBrowserState = ReturnType<typeof useLibraryBrowser>;
