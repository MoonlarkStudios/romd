import type {
  CatalogFilters,
  CreateLibraryRequest,
  JobReference,
  Library,
  ProblemDetails,
  TitleDetail,
  UpdateLibraryRequest,
} from '@romd/admin-api-client';
import {
  createLibrary,
  deleteLibrary,
  getCatalogFilters,
  getLibrary,
  getLibrarySetup,
  getLibraryTitleVisibility,
  getTitle,
  listLibraries,
  listLibraryTitleReleaseDiagnostics,
  materializeLibrary,
  updateLibrary,
  updateLibrarySetup,
} from '@romd/admin-api-client';
import {
  onlineManager,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { gamePosterUrl } from '../../components/artworkPresentation';
import { collectPages } from '../../utils/collectPages';
import { announceInvalidation } from './crossTabCache';
import { useCreateJob } from './useCreateJob';

export const libraryManagementKeys = {
  all: [
    'libraries',
  ] as const,
  lists: () =>
    [
      ...libraryManagementKeys.all,
      'list',
    ] as const,
  list: () =>
    [
      ...libraryManagementKeys.lists(),
    ] as const,
  details: () =>
    [
      ...libraryManagementKeys.all,
      'detail',
    ] as const,
  previews: () =>
    [
      ...libraryManagementKeys.all,
      'preview',
    ] as const,
  previewStats: () =>
    [
      ...libraryManagementKeys.previews(),
      'stats',
    ] as const,
  evaluations: () =>
    [
      ...libraryManagementKeys.all,
      'evaluation',
    ] as const,
  visibilityForAllTitles: () =>
    [
      ...libraryManagementKeys.all,
      'visibility',
    ] as const,
  visibility: (titleId: string) =>
    [
      ...libraryManagementKeys.visibilityForAllTitles(),
      titleId,
    ] as const,
  detail: (libraryId: string) =>
    [
      ...libraryManagementKeys.details(),
      libraryId,
    ] as const,
  discSetOptions: () =>
    [
      ...libraryManagementKeys.all,
      'disc-set-options',
    ] as const,
  discSetOptionsFor: (libraryId: string) =>
    [
      ...libraryManagementKeys.discSetOptions(),
      libraryId,
    ] as const,
  diagnosticsFor: (libraryId: string) =>
    [
      ...libraryManagementKeys.all,
      'diagnostics',
      libraryId,
    ] as const,
  diagnostics: (libraryId: string, titleId: string) =>
    [
      ...libraryManagementKeys.diagnosticsFor(libraryId),
      titleId,
    ] as const,
};

// React Query normally reuses an in-flight first read during invalidation.
// Cancel it before refetching so a write cannot be followed by pre-write counts.
export function cancelLibraryPreviewChecks(client: QueryClient) {
  void client.cancelQueries({
    queryKey: libraryManagementKeys.previewStats(),
  });
}

function invalidateAfterWrite(client: QueryClient, queryKey: QueryKey) {
  cancelLibraryPreviewChecks(client);
  return client.invalidateQueries({
    queryKey,
  });
}

export function invalidateLibraries(client: QueryClient) {
  announceInvalidation(client, {
    kind: 'libraries',
  });
  return invalidateLibrariesInThisTab(client);
}

export function invalidateLibrariesInThisTab(client: QueryClient) {
  return invalidateAfterWrite(client, libraryManagementKeys.all);
}

export function invalidateLibraryPreviews(client: QueryClient) {
  return invalidateAfterWrite(client, libraryManagementKeys.previews());
}

export const catalogFacetKeys = {
  all: [
    'catalogFacets',
  ] as const,
  filters: () =>
    [
      ...catalogFacetKeys.all,
      'filters',
    ] as const,
};

export const titleLookupKeys = {
  all: [
    'titleLookup',
  ] as const,
  detail: (titleId: string) =>
    [
      ...titleLookupKeys.all,
      titleId,
    ] as const,
};

export interface TitlePickerGame {
  id: string;
  name: string;
  posterUrl: string | null;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

function isProblemDetails(error: unknown): error is ProblemDetails {
  return typeof error === 'object' && error !== null && ('detail' in error || 'title' in error);
}

function getApiErrorMessage(error: unknown, fallback: string): string {
  if (!isProblemDetails(error)) {
    return fallback;
  }

  return error.detail ?? error.title ?? fallback;
}

export function useLibraries(enabled = true, setupOnly = false) {
  return useQuery({
    enabled,
    queryKey: setupOnly
      ? [
          ...libraryManagementKeys.list(),
          'setup',
        ]
      : libraryManagementKeys.list(),
    queryFn: async () => {
      return collectPages(async (cursor) => {
        const response = await listLibraries({
          query: {
            ...(setupOnly
              ? {
                  setupOnly: true,
                }
              : {}),
            cursor,
            limit: 100,
          },
        });
        if (response.error || !response.data)
          throw new ApiClientError('Failed to fetch libraries', response.response?.status);
        return response.data;
      });
    },
  });
}

export function useLibrarySetup(libraryId: string) {
  return useQuery({
    queryKey: [
      ...libraryManagementKeys.detail(libraryId),
      'setup',
    ],
    queryFn: async ({ signal }) => {
      const response = await getLibrarySetup({
        path: {
          libraryId,
        },
        signal,
      });
      if (response.error || !response.data)
        throw new ApiClientError('Could not load this library.', response.response?.status);
      return response.data;
    },
  });
}

export function useLibrary(libraryId: string | null) {
  return useQuery({
    queryKey: libraryManagementKeys.detail(libraryId ?? ''),
    queryFn: async () => {
      if (!libraryId) {
        throw new ApiClientError('Library ID is required');
      }

      const response = await getLibrary({
        path: {
          libraryId,
        },
      });
      if (response.error) {
        throw new ApiClientError('Failed to fetch library', response.response?.status);
      }

      return response.data as Library;
    },
    enabled: libraryId !== null,
  });
}

export function useCatalogFilterFacets() {
  return useQuery({
    queryKey: catalogFacetKeys.filters(),
    queryFn: async () => {
      const response = await getCatalogFilters();
      if (response.error) {
        throw new ApiClientError('Failed to fetch catalog filters', response.response?.status);
      }

      return response.data as CatalogFilters;
    },
  });
}

export function useLibraryTitleReleaseDiagnostics(
  libraryId: string | null,
  titleId: string | null,
) {
  return useQuery({
    queryKey: libraryManagementKeys.diagnostics(libraryId ?? '', titleId ?? ''),
    queryFn: async () => {
      if (!libraryId || !titleId) {
        throw new ApiClientError('Library and title IDs are required');
      }

      return collectPages(async (cursor) => {
        const response = await listLibraryTitleReleaseDiagnostics({
          path: {
            libraryId,
            titleId,
          },
          query: {
            cursor,
            limit: 100,
          },
        });
        if (response.error || !response.data)
          throw new ApiClientError(
            'Failed to fetch release diagnostics',
            response.response?.status,
          );
        return response.data;
      });
    },
    enabled: libraryId !== null && titleId !== null,
  });
}

export function useLibraryTitleVisibility(libraryId: string, titleId: string | null) {
  return useQuery({
    queryKey: [
      ...libraryManagementKeys.visibility(titleId ?? ''),
      libraryId,
    ],
    enabled: titleId !== null,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const response = await getLibraryTitleVisibility({
        path: {
          libraryId,
          titleId: titleId ?? '',
        },
        signal,
      });
      if (response.error || !response.data)
        throw new ApiClientError(
          response.response?.status === 409
            ? (response.error?.detail ?? 'Game visibility is temporarily unavailable.')
            : 'Could not check game visibility.',
          response.response?.status,
        );
      return response.data;
    },
  });
}

export function usePickedGameMap(titleIds: string[]): Map<string, TitlePickerGame> {
  const uniqueTitleIds = Array.from(new Set(titleIds.filter((titleId) => titleId.length > 0)));
  const titleQueries = useQueries({
    queries: uniqueTitleIds.map((titleId) => ({
      queryKey: titleLookupKeys.detail(titleId),
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<TitlePickerGame | null> => {
        const response = await getTitle({
          signal,
          path: {
            titleId,
          },
        });
        if (response.error || !response.data) {
          return null;
        }

        const title = response.data as TitleDetail;
        return {
          id: title.id,
          name: title.name,
          posterUrl: gamePosterUrl(title.artwork),
        };
      },
      retry: false,
      staleTime: 5 * 60 * 1000,
    })),
  });

  return new Map(
    titleQueries.flatMap((query) =>
      query.data
        ? ([
            [
              query.data.id,
              query.data,
            ],
          ] as const)
        : [],
    ),
  );
}

export function useCreateLibrary() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (request: CreateLibraryRequest) => {
      const response = await createLibrary({
        body: request,
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to create library'),
          response.response?.status,
        );
      }

      return response.data as Library;
    },
    onSuccess: () => {
      void invalidateLibraries(queryClient);
    },
  });
}

export function useUpdateLibrary() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      libraryId,
      request,
      revision,
    }: {
      libraryId: string;
      request: UpdateLibraryRequest;
      revision?: string;
    }) => {
      const response =
        revision && request.configuration
          ? await updateLibrarySetup({
              path: {
                libraryId,
              },
              headers: {
                'If-Match': `"${revision}"`,
              },
              body: request.configuration,
            })
          : await updateLibrary({
              path: {
                libraryId,
              },
              body: request,
            });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to update library'),
          response.response?.status,
        );
      }

      return response.data as Library;
    },
    onSuccess: (library) => {
      if (library.revision)
        queryClient.setQueryData(
          [
            ...libraryManagementKeys.detail(library.id),
            'setup',
          ],
          library,
        );
      void invalidateLibraries(queryClient);
      queryClient.invalidateQueries({
        queryKey: libraryManagementKeys.detail(library.id),
      });
    },
  });
}

export function useDeleteLibrary() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (libraryId: string) => {
      const response = await deleteLibrary({
        path: {
          libraryId,
        },
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to delete library'),
          response.response?.status,
        );
      }
    },
    onSuccess: () => {
      void invalidateLibraries(queryClient);
    },
  });
}

export function useForceMaterializeLibrary() {
  const queryClient = useQueryClient();
  const { seedJob } = useCreateJob();

  return useMutation({
    // Explicit publication must fail offline, never queue ahead of a refreshed review.
    networkMode: 'always',
    retry: false,
    mutationFn: async ({
      libraryId,
      reviewedRevision,
    }: {
      libraryId: string;
      reviewedRevision: string;
    }): Promise<JobReference> => {
      if (!onlineManager.isOnline())
        throw new Error('Reconnect and review the changes again before publishing.');
      const response = await materializeLibrary({
        query: {
          reviewedRevision,
        },
        path: {
          libraryId,
        },
      });
      if (response.error || !response.data) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Could not start publication.'),
          response.response?.status,
        );
      }

      return response.data;
    },
    onSuccess: (jobReference, { libraryId }) => {
      seedJob(jobReference, {
        invalidateDelayMs: 0,
      });
      void invalidateLibraries(queryClient);
      queryClient.invalidateQueries({
        queryKey: libraryManagementKeys.detail(libraryId),
      });
    },
  });
}
