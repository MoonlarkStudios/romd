import { useDebouncedValue } from '@mantine/hooks';
import {
  type LibraryPickGame,
  type LibraryPickScope,
  listLibraryPicks,
  updateLibraryPicks,
} from '@romd/admin-api-client';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDraft } from '../../components/Administration/DraftGuard';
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

export function useLibraryPicks(libraryId: string, origin: URLSearchParams) {
  const cache = useQueryClient();
  const [filters, setFilters] = useState<PickFilters>(() => ({
    ...initial,
    scope: origin.get('picks') === 'selected' ? 'Picked' : 'Available',
    search: origin.get('find') ?? '',
    systemKey: origin.get('systemKey') || undefined,
    genre: origin.get('genre') || undefined,
  }));
  const [search] = useDebouncedValue(filters.search.trim(), 250);
  const waiting = search !== filters.search.trim();
  const [pages, setPages] = useState<string[]>([]);
  const [selection, setSelection] = useState<{
    revision: string;
    games: Map<string, LibraryPickGame>;
  }>();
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
      ...libraryManagementKeys.all,
      'picks',
      libraryId,
      query,
    ],
    enabled: !waiting,
    gcTime: 0,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await listLibraryPicks({
        path: {
          libraryId,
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
  const changes = Array.from(selection?.games.values() ?? []);
  const added = changes.filter((game) => !game.isPicked);
  const removed = changes.filter((game) => game.isPicked);
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (revision: string) => {
      const response = await updateLibraryPicks({
        path: {
          libraryId,
        },
        headers: {
          'If-Match': `"${revision}"`,
        },
        body: {
          add: added.map((g) => g.id),
          remove: removed.map((g) => g.id),
        },
      });
      if (response.error || !response.data)
        throw new ApiClientError(
          response.error?.detail ?? 'Could not save picks. Your changes are still here.',
          response.response?.status,
        );
      return response.data;
    },
    onSuccess: (data) => {
      setSelection(undefined);
      setPages([]);
      setSaved(`Draft saved · ${data.pickedCount.toLocaleString()} handpicked`);
      void invalidateLibraries(cache);
    },
  });
  useDraft(
    !!selection,
    'Your game selection has not been saved. Stay here to finish, or discard it.',
    save.isPending,
  );
  const page = result.data;
  const stale = !!(
    selection &&
    ((page && page.revision !== selection.revision) ||
      (save.error instanceof ApiClientError && save.error.status === 412))
  );
  const busy = waiting || result.isFetching || result.isPlaceholderData;
  const games = busy || result.isError ? [] : (page?.titles.items ?? []);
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
  const staged = (game: LibraryPickGame) => selection?.games.has(game.id) ?? false;
  function stage(items: LibraryPickGame[], undo = false) {
    if (save.isPending || (!undo && (!page || stale || busy))) return;
    const next = new Map(selection?.games);
    for (const game of items) {
      if (undo) next.delete(game.id);
      else if (!game.isExcluded || game.isPicked) next.set(game.id, game);
    }
    const revision = selection?.revision ?? page?.revision;
    if (next.size > pickLimit || !revision) return;
    setSaved(undefined);
    if (!next.size || !stale) save.reset();
    setSelection(
      next.size
        ? {
            revision,
            games: next,
          }
        : undefined,
    );
  }
  const eligible = games.filter((g) => !g.isPicked && !g.isExcluded);
  const remaining = eligible.filter((g) => !staged(g));
  const reset = () => {
    setSelection(undefined);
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
    added,
    removed,
    staged,
    stage,
    reset,
    save,
    saved,
    submit: () => {
      if (selection && !stale && !save.isPending) save.mutate(selection.revision);
    },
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
