import type {
  AddCollectionItemRequest,
  CollectionDetail,
  CollectionItem,
  CollectionSummary,
  CreateCollectionRequest,
  ProblemDetails,
  UpdateCollectionRequest,
} from '@romd/admin-api-client';
import {
  createCollection,
  createCollectionItem,
  deleteCollection,
  deleteCollectionItem,
  getCollection,
  getCollectionItem,
  listCollectionItems,
  listCollections,
  moveCollectionItem,
  updateCollection,
  updateCollectionItemNote,
} from '@romd/admin-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { collectPages } from '../../utils/collectPages';
import { ifMatch } from './titleConflict';
import { invalidateLibraries } from './useLibraryManagement';

export type CollectionDetailView = Omit<CollectionDetail, 'items'> & {
  items: CollectionDetail['items']['items'];
  nextCursor?: string | null;
};

async function fetchCollection(collectionId: string, signal?: AbortSignal) {
  const response = await getCollection({
    signal,
    path: {
      collectionId,
    },
  });
  if (response.error || !response.data)
    throw new ApiClientError('Failed to fetch collection', response.response?.status);
  return response.data;
}

export const collectionKeys = {
  all: [
    'collections',
  ] as const,
  lists: () =>
    [
      ...collectionKeys.all,
      'list',
    ] as const,
  list: (systemKey?: string) =>
    [
      ...collectionKeys.lists(),
      systemKey ?? 'all',
    ] as const,
  details: () =>
    [
      ...collectionKeys.all,
      'detail',
    ] as const,
  detail: (collectionId: string) =>
    [
      ...collectionKeys.details(),
      collectionId,
    ] as const,
};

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

export function useCollections(systemKey?: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: collectionKeys.list(systemKey),
    queryFn: async () => {
      return collectPages(async (cursor) => {
        const response = await listCollections({
          query: {
            systemKey,
            cursor,
            limit: 100,
          },
        });
        if (response.error || !response.data)
          throw new ApiClientError('Failed to fetch collections', response.response?.status);
        return response.data;
      });
    },
  });
}

export function useCollection(collectionId: string | null) {
  return useQuery({
    queryKey: collectionKeys.detail(collectionId ?? ''),
    queryFn: async ({ signal }): Promise<CollectionDetailView> => {
      if (!collectionId) {
        throw new ApiClientError('Collection ID is required');
      }

      const detail = await fetchCollection(collectionId, signal);
      return {
        ...detail,
        items: detail.items.items,
        nextCursor: detail.items.hasNextPage ? detail.items.nextCursor : undefined,
      };
    },
    enabled: collectionId !== null,
  });
}

export function useMemberPage(
  collectionId: string,
  search: string,
  cursor?: string,
  automatic?: boolean,
) {
  const term = search.trim();
  return useQuery({
    queryKey: [
      ...collectionKeys.detail(collectionId),
      'members',
      term,
      cursor,
      automatic,
    ],
    enabled: !!collectionId && (!!cursor || !!term || automatic !== undefined),
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const result = await listCollectionItems({
        signal,
        path: {
          collectionId,
        },
        query: {
          cursor,
          query: term || undefined,
          automatic,
          limit: 50,
        },
      });
      if (result.error || !result.data)
        throw new ApiClientError('Could not load these games.', result.response?.status);
      return result.data;
    },
  });
}

export function useCollectionMember(collectionId: string, titleId?: string | null) {
  return useQuery({
    queryKey: [
      ...collectionKeys.detail(collectionId),
      'member',
      titleId,
    ],
    enabled: !!titleId,
    queryFn: async ({ signal }) => {
      if (!titleId) throw new ApiClientError('A game is required.');
      const result = await getCollectionItem({
        path: {
          collectionId,
          titleId,
        },
        signal,
      });
      if (result.response?.status === 404) return null;
      if (result.error || !result.data)
        throw new ApiClientError('Could not load this game.', result.response?.status);
      return result.data;
    },
  });
}

export function useCreateCollection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (request: CreateCollectionRequest) => {
      const response = await createCollection({
        body: request,
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to create collection'),
          response.response?.status,
        );
      }

      return response.data as CollectionSummary;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: collectionKeys.lists(),
      });
      void invalidateLibraries(queryClient);
    },
  });
}

export function useUpdateCollection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      collectionId,
      request,
    }: {
      collectionId: string;
      request: UpdateCollectionRequest;
    }) => {
      const response = await updateCollection({
        path: {
          collectionId,
        },
        body: request,
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to update collection'),
          response.response?.status,
        );
      }

      return response.data as CollectionSummary;
    },
    onSuccess: (collection) => {
      queryClient.invalidateQueries({
        queryKey: collectionKeys.lists(),
      });
      void invalidateLibraries(queryClient);
      queryClient.invalidateQueries({
        queryKey: collectionKeys.detail(collection.id),
      });
    },
  });
}

export function useDeleteCollection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (collectionId: string) => {
      const response = await deleteCollection({
        path: {
          collectionId,
        },
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to delete collection'),
          response.response?.status,
        );
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: collectionKeys.lists(),
      });
      void invalidateLibraries(queryClient);
    },
  });
}

// A committed edit remains successful even if reloading the open page fails.
// Prefix invalidation refreshes only active pages, never every member.
function useItemMutation<
  TVars extends {
    collectionId: string;
  },
  TResult,
>(mutationFn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (_result, { collectionId }) => {
      void queryClient.invalidateQueries({
        queryKey: collectionKeys.detail(collectionId),
      });
      void queryClient.invalidateQueries({
        queryKey: collectionKeys.lists(),
      });
      void invalidateLibraries(queryClient);
    },
  });
}

export function useMoveCollectionItem() {
  return useItemMutation(
    async ({
      collectionId,
      titleId,
      position,
    }: {
      collectionId: string;
      titleId: string;
      position: number;
    }) => {
      const result = await moveCollectionItem({
        path: {
          collectionId,
          titleId,
        },
        body: {
          position,
        },
      });
      if (result.error)
        throw new ApiClientError(
          getApiErrorMessage(result.error, 'Could not move this game.'),
          result.response?.status,
        );
    },
  );
}

export function useAddCollectionItem() {
  return useItemMutation(
    async ({
      collectionId,
      request,
    }: {
      collectionId: string;
      request: AddCollectionItemRequest;
    }) => {
      const response = await createCollectionItem({
        path: {
          collectionId,
        },
        body: request,
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to add title to collection'),
          response.response?.status,
        );
      }

      return response.data as CollectionItem;
    },
  );
}

export function useRemoveCollectionItem() {
  return useItemMutation(
    async ({
      collectionId,
      titleId,
      revision,
    }: {
      collectionId: string;
      titleId: string;
      revision: string;
    }) => {
      if (!revision) throw new ApiClientError('Refresh the collection before trying again.', 412);
      const response = await deleteCollectionItem({
        path: {
          collectionId,
          titleId,
        },
        headers: ifMatch(revision),
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to remove title from collection'),
          response.response?.status,
        );
      }

      if (!response.data) throw new ApiClientError('The collection response was empty');
      return response.data;
    },
  );
}

export function useUpdateCollectionItemNote() {
  return useItemMutation(
    async ({
      collectionId,
      titleId,
      note,
    }: {
      collectionId: string;
      titleId: string;
      note: string | null;
    }) => {
      const response = await updateCollectionItemNote({
        path: {
          collectionId,
          titleId,
        },
        body: {
          note,
        },
      });
      if (response.error) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Failed to update note'),
          response.response?.status,
        );
      }

      if (!response.data) throw new ApiClientError('The collection response was empty');
      return response.data;
    },
  );
}
