import { useDebouncedValue } from '@mantine/hooks';
import {
  applyGameSelection,
  type GameSelection,
  type GameSelectionFilter,
  type GameSelectionItem,
  type LibraryPickGame,
  type LibraryPickScope,
  listCollectionPicks,
  listLibraryPicks,
  type PreviewGameSelectionRequest,
  previewGameSelection,
} from '@romd/admin-api-client';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDraft } from '../../components/Administration/DraftGuard';
import { collectionKeys } from '../../hooks/api/useCollectionManagement';
import {
  ApiClientError,
  invalidateLibraries,
  libraryManagementKeys,
} from '../../hooks/api/useLibraryManagement';

export const pickLimit = 1000;
export const pickPageSize = 24;
type PickFilters = {
  scope: LibraryPickScope;
  search: string;
  systemKey?: string;
  genre?: string;
  localFilesOnly: boolean;
};
const initial: PickFilters = {
  scope: 'Available',
  search: '',
  localFilesOnly: false,
};
type Capture = {
  filter: GameSelectionFilter;
  label: string;
};
type ExceptionGame = Pick<LibraryPickGame, 'id' | 'name' | 'system' | 'coverUrl'>;
type Basket = {
  revision: string;
  captures: Capture[];
  manual: Map<string, LibraryPickGame>;
  exceptions: Map<string, ExceptionGame>;
};

export async function previewSelection(body: PreviewGameSelectionRequest, signal: AbortSignal) {
  const response = await previewGameSelection({
    body,
    signal,
  });
  if (response.error || !response.data)
    throw new ApiClientError(
      response.error?.detail ?? 'Could not check the selection.',
      response.response?.status,
    );
  return response.data;
}

export function useLibraryPicks(targetId: string, origin: URLSearchParams, collection = false) {
  const cache = useQueryClient();
  const [filters, setFilters] = useState<PickFilters>(() => ({
    ...initial,
    scope: !collection && origin.get('picks') === 'selected' ? 'Picked' : 'Available',
    search: origin.get('find') ?? '',
    systemKey: origin.get('systemKey') || undefined,
    genre: origin.get('genre') || undefined,
  }));
  const [search] = useDebouncedValue(filters.search.trim(), 250);
  const waiting = search !== filters.search.trim();
  const [pages, setPages] = useState<string[]>([]);
  const [basket, setBasket] = useState<Basket>();
  const [saved, setSaved] = useState<string>();
  const { scope, systemKey, genre, localFilesOnly } = filters;
  const query = {
    scope,
    query: search || undefined,
    systemKey,
    genre,
    localFilesOnly,
    cursor: pages.at(-1),
    limit: pickPageSize,
  };
  const result = useQuery({
    queryKey: [
      ...(collection ? collectionKeys.all : libraryManagementKeys.all),
      'picks',
      targetId,
      query,
    ],
    enabled: !waiting,
    gcTime: 0,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = collection
        ? await listCollectionPicks({
            path: {
              collectionId: targetId,
            },
            query,
            signal,
          })
        : await listLibraryPicks({
            path: {
              libraryId: targetId,
            },
            query,
            signal,
          });
      if (response.error || !response.data)
        throw new ApiClientError(
          response.error?.detail ?? 'Could not load games.',
          response.response?.status,
        );
      return response.data;
    },
  });
  const page = result.data;
  const busy = waiting || result.isFetching || result.isPlaceholderData;
  const games = busy || result.isError ? [] : (page?.titles.items ?? []);
  const changes = Array.from(basket?.manual.values() ?? []);
  const added = changes.filter((g) => !g.isPicked);
  const removed = changes.filter((g) => g.isPicked);
  const captures = basket?.captures ?? [];
  const exceptions = Array.from(basket?.exceptions.values() ?? []);
  const bulk = captures.length > 0;
  const selection: GameSelection | undefined = basket
    ? {
        target: collection ? 'Collection' : 'Library',
        targetId,
        revision: basket.revision,
        filters: captures.map((c) => c.filter),
        add: added.map((g) => g.id),
        remove: removed.map((g) => g.id),
        except: exceptions.map((g) => g.id),
      }
    : undefined;
  const visibleIds = games.map((g) => g.id);
  // The browser only asks which cards on this page belong to the union. Avoid storing
  // individual IDs for a whole system, even across many searches.
  // Skipping and restoring a matched title is local and instant. Re-resolve only
  // when the filter union, manual additions or visible catalog page changes.
  const union = selection
    ? {
        ...selection,
        except: [],
      }
    : undefined;
  const matches = useQuery({
    queryKey: [
      'selection-matches',
      union,
      visibleIds,
    ],
    gcTime: 0,
    retry: false,
    enabled: bulk && !busy && !result.isError && basket?.revision === page?.revision,
    queryFn: ({ signal }) => {
      if (!union) throw new Error('Missing selection');
      return previewSelection(
        {
          selection: union,
          review: false,
          visibleIds,
        },
        signal,
      );
    },
  });
  const checking = bulk && !matches.data && !matches.isError;
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (reviewKey: string) => {
      if (!selection) throw new Error('Missing selection');
      const response = await applyGameSelection({
        body: {
          selection,
          reviewKey,
        },
      });
      if (response.error || !response.data)
        throw new ApiClientError(
          response.error?.detail ?? 'Could not save. Your changes are still here.',
          response.response?.status,
        );
      return response.data;
    },
    onSuccess: (data) => {
      setBasket(undefined);
      setPages([]);
      setSaved(
        collection
          ? `Collection saved · ${data.pickedCount.toLocaleString()} games`
          : `Draft saved · ${data.pickedCount.toLocaleString()} handpicked`,
      );
      if (collection)
        void cache.invalidateQueries({
          queryKey: collectionKeys.all,
        });
      void invalidateLibraries(cache);
    },
    onError: () => {
      void result.refetch();
    },
  });
  useDraft(
    !!basket,
    'Your game selection has not been saved. Stay here to finish, or discard it.',
    save.isPending,
  );
  const stale = !!(
    basket &&
    ((page && page.revision !== basket.revision) ||
      (save.error instanceof ApiClientError && save.error.status === 412) ||
      (matches.error instanceof ApiClientError && matches.error.status === 409))
  );
  const filter = (patch: Partial<PickFilters>) => {
    setFilters({
      ...filters,
      ...patch,
    });
    setPages([]);
  };
  const clearFilters = () => {
    setFilters({
      ...initial,
      scope,
    });
    setPages([]);
  };
  const staged = (game: LibraryPickGame) =>
    !!(
      basket?.manual.has(game.id) ||
      (matches.data?.visibleMatches.includes(game.id) && !basket?.exceptions.has(game.id))
    );
  function update(
    manual: Basket['manual'],
    exceptions: Basket['exceptions'],
    nextCaptures = captures,
  ) {
    const revision = basket?.revision ?? page?.revision;
    if (
      !revision ||
      save.isPending ||
      manual.size > pickLimit ||
      exceptions.size > pickLimit ||
      stale
    )
      return;
    setSaved(undefined);
    save.reset();
    setBasket(
      manual.size || nextCaptures.length
        ? {
            revision,
            manual,
            exceptions,
            captures: nextCaptures,
          }
        : undefined,
    );
  }
  function stage(items: LibraryPickGame[], undo = false) {
    if (!page || busy || checking || matches.isError) return;
    const manual = new Map(basket?.manual);
    const except = new Map(basket?.exceptions);
    for (const game of items) {
      if ((game.isExcluded && !game.isPicked) || (collection && game.isPicked)) continue;
      const matched = matches.data?.visibleMatches.includes(game.id);
      manual.delete(game.id);
      except.delete(game.id);
      if (undo && matched) except.set(game.id, game);
      if (!undo && !matched) manual.set(game.id, game);
    }
    update(manual, except);
  }
  function undo(item: GameSelectionItem) {
    const manual = new Map(basket?.manual);
    manual.delete(item.id);
    const except = new Map(basket?.exceptions);
    if (item.matched) except.set(item.id, item);
    update(manual, except);
  }
  function restore(id: string) {
    const except = new Map(basket?.exceptions);
    except.delete(id);
    update(new Map(basket?.manual), except);
  }
  const captured = captures.some((c) => c.filter.matchKey === page?.matchKey);
  function addAll(label: string) {
    if (!page?.availableCount || captured || busy || captures.length >= 32) return;
    const capture = {
      label,
      filter: {
        matchKey: page.matchKey,
        query: search || null,
        systemKey: systemKey ?? null,
        genre: genre ?? null,
        localFilesOnly,
      },
    };
    update(new Map(basket?.manual), new Map(basket?.exceptions), [
      ...captures,
      capture,
    ]);
  }
  const eligible = games.filter((g) => !g.isPicked && !g.isExcluded);
  const remaining = eligible.filter((g) => !staged(g));
  const reset = () => {
    setBasket(undefined);
    save.reset();
    if (stale || result.isError) {
      setPages([]);
      if (!pages.length) void result.refetch();
    }
  };
  return {
    filters,
    filter,
    clearFilters,
    page,
    stale,
    busy,
    games,
    changes,
    staged,
    stage,
    reset,
    save,
    saved,
    collection,
    selection,
    bulk,
    captures,
    exceptions,
    captured,
    addAll,
    undo,
    restore,
    checking,
    addCount: bulk
      ? matches.data
        ? matches.data.addCount - exceptions.length
        : undefined
      : added.length,
    removeCount: removed.length,
    matchError: matches.error,
    retryMatches: matches.refetch,
    error: result.error,
    retry: () => (pages.length ? setPages([]) : void result.refetch()),
    pages,
    next: () => {
      const cursor = page?.titles.nextCursor;
      if (cursor && !busy)
        setPages([
          ...pages,
          cursor,
        ]);
    },
    previous: () => setPages(pages.slice(0, -1)),
    eligible,
    remaining,
  };
}
export type LibraryPicksState = ReturnType<typeof useLibraryPicks>;
