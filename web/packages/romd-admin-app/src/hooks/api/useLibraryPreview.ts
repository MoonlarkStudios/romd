import {
  getLibraryPreviewStats,
  type LibraryPreviewStats,
  type LibraryPreviewStatsView,
  type LibraryPreviewView,
  type ListLibraryPreviewTitlesData,
  listLibraryPreviewTitles,
} from '@romd/admin-api-client';
import {
  type QueryClient,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, libraryManagementKeys } from './useLibraryManagement';

const statsKey = (libraryId: string | undefined, view: LibraryPreviewStatsView) =>
  [
    ...libraryManagementKeys.previewStats(),
    libraryId,
    view,
  ] as const;

export function cachedDraftObservation(client: QueryClient, libraryId: string) {
  return client.getQueryData<LibraryPreviewStats>(statsKey(libraryId, 'Draft'))?.observationId;
}

export type PreviewFilters = Omit<
  NonNullable<ListLibraryPreviewTitlesData['query']>,
  'observationId' | 'cursor' | 'view'
> & {
  view: LibraryPreviewView;
};

export interface PreviewGroup {
  libraryId?: string;
  view: LibraryPreviewStatsView;
  observationId?: string;
  checkedAt?: string;
  onExpired: () => void;
}

const resultsKey = (
  libraryId: string | undefined,
  view: LibraryPreviewStatsView,
  observationId: string | undefined,
) =>
  [
    ...libraryManagementKeys.previews(),
    'results',
    libraryId,
    view,
    observationId,
  ] as const;

class PreviewExpired extends Error {}

/** A single stats read pins every rail, page, and change list to the same audience. */
export function useLibraryPreviewStats(
  libraryId?: string,
  view: LibraryPreviewStatsView = 'Draft',
) {
  const client = useQueryClient();
  const stats = useQuery({
    queryKey: statsKey(libraryId, view),
    enabled: !!libraryId,
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!libraryId) throw new Error('Choose an audience.');
      const result = await getLibraryPreviewStats({
        path: {
          libraryId,
        },
        query: {
          view,
        },
        signal,
      });
      if (result.error || !result.data)
        throw new ApiClientError(
          result.error?.detail ?? 'Could not check audience visibility.',
          result.response?.status,
        );
      return result.data;
    },
  });

  const { refetch, data } = stats;
  const scope = `${libraryId}:${view}`;
  const restarted = useRef<string | undefined>(undefined);
  const [blocked, setBlocked] = useState<string>();
  const expired = blocked === scope;
  const restarting = !!data && stats.isFetching;
  const onExpired = useCallback(() => {
    // Several rails can expire together. Ignore observers of a superseded or refreshing read.
    const current = client.getQueryState(statsKey(libraryId, view));
    if (!data || current?.data !== data || current.fetchStatus !== 'idle') return;
    client.removeQueries({
      queryKey: resultsKey(libraryId, view, data.observationId),
    });
    if (restarted.current === scope) {
      setBlocked(scope);
      return;
    }
    restarted.current = scope;
    void refetch({
      cancelRefetch: false,
    });
  }, [
    client,
    data,
    libraryId,
    view,
    scope,
    refetch,
  ]);

  function refresh() {
    restarted.current = undefined;
    setBlocked(undefined);
    void refetch();
  }

  const group: PreviewGroup = {
    libraryId,
    view,
    observationId:
      stats.isSuccess && !expired && !restarting ? stats.data.observationId : undefined,
    checkedAt: data?.checkedAt,
    onExpired,
  };
  return {
    ...stats,
    group,
    expired,
    restarting,
    refresh,
  };
}

// Invalidation refreshes stats first. Never refetch a page against an old observation.
// A fresh check also refreshes read-time artwork even if the membership is unchanged.
function pageOptions(group: PreviewGroup, kind: 'rail' | 'pages', filters?: PreviewFilters) {
  return {
    queryKey: [
      ...resultsKey(group.libraryId, group.view, group.observationId),
      group.checkedAt,
      kind,
      filters,
    ],
    enabled: !!group.libraryId && !!group.observationId && !!filters,
    staleTime: 'static' as const,
    refetchInterval: false as const,
    retry: false,
  };
}

async function readPage(
  { libraryId, observationId }: PreviewGroup,
  filters: PreviewFilters | undefined,
  signal: AbortSignal,
  cursor?: string,
) {
  if (!libraryId || !observationId || !filters) throw new Error('Refresh audience visibility.');
  const result = await listLibraryPreviewTitles({
    path: {
      libraryId,
    },
    query: {
      ...filters,
      observationId,
      cursor,
    },
    signal,
  });
  if (result.response?.status === 409 && result.error?.errorCode === 'Libraries.PreviewExpired')
    throw new PreviewExpired('The audience changed. Refresh the preview.');
  if (result.error || !result.data)
    throw new ApiClientError(
      result.error?.detail ?? 'Could not load audience games.',
      result.response?.status,
    );
  return result.data;
}

function useExpiry(expired: boolean, onExpired: () => void) {
  useEffect(() => {
    if (expired) onExpired();
  }, [
    expired,
    onExpired,
  ]);
}

export function useLibraryPreviewTitles(group: PreviewGroup, filters?: PreviewFilters) {
  const pages = useInfiniteQuery({
    ...pageOptions(group, 'pages', filters),
    queryFn: ({ signal, pageParam }) => readPage(group, filters, signal, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasNextPage ? (last.nextCursor ?? undefined) : undefined),
  });
  useExpiry(pages.error instanceof PreviewExpired, group.onExpired);
  return pages;
}

export function useLibraryPreviewRails(group: PreviewGroup, collectionIds: readonly string[]) {
  const rails = useQueries({
    queries: collectionIds.map((collectionId) => {
      const filters = {
        view: group.view,
        collectionId,
        limit: 24,
      };
      return {
        ...pageOptions(group, 'rail', filters),
        queryFn: ({ signal }: { signal: AbortSignal }) => readPage(group, filters, signal),
      };
    }),
  });
  useExpiry(
    rails.some((rail) => rail.error instanceof PreviewExpired),
    group.onExpired,
  );
  return rails;
}
