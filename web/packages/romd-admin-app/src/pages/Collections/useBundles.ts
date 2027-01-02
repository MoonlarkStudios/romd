import {
  type BundleDetail,
  createBundle,
  deleteBundle,
  getBundle,
  listBundles,
  type PreviewBundleRequest,
  previewBundle,
  replaceBundle,
  type SaveBundleRequest,
} from '@romd/admin-api-client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ApiClientError, libraryManagementKeys } from '../../hooks/api/useLibraryManagement';

// Library publication and membership changes also invalidate bundle usage and counts.
export function useBundles(query: string, enabled = true) {
  const term = query.trim();
  return useInfiniteQuery({
    enabled,
    queryKey: [
      ...libraryManagementKeys.all,
      'bundles',
      'list',
      term,
    ],
    queryFn: async ({ pageParam, signal }) => {
      const result = await listBundles({
        query: {
          query: term || undefined,
          cursor: pageParam,
          limit: 32,
        },
        signal,
      });
      if (!result.data || result.error)
        throw new ApiClientError(
          result.error?.detail ?? 'Could not load bundles.',
          result.response?.status,
        );
      return result.data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasNextPage ? page.nextCursor : undefined),
  });
}

export function useBundle(id?: string) {
  return useQuery({
    enabled: !!id,
    queryKey: [
      ...libraryManagementKeys.all,
      'bundles',
      'detail',
      id,
    ],
    queryFn: async ({ signal }) => {
      if (!id) throw new Error('Choose a bundle.');
      const result = await getBundle({
        path: {
          bundleId: id,
        },
        signal,
      });
      if (!result.data || result.error)
        throw new ApiClientError(
          result.error?.detail ?? 'Could not load the bundle.',
          result.response?.status,
        );
      return result.data;
    },
  });
}

export async function reviewBundle(body: PreviewBundleRequest) {
  const result = await previewBundle({
    body,
  });
  if (!result.data || result.error)
    throw new ApiClientError(
      result.error?.detail ?? 'Could not review the bundle.',
      result.response?.status,
    );
  return result.data;
}

function version(bundle: BundleDetail) {
  return {
    path: {
      bundleId: bundle.id,
    },
    headers: {
      'If-Match': `"${bundle.revision}"`,
    },
  };
}

export async function saveBundle(body: SaveBundleRequest, current?: BundleDetail) {
  const result = current
    ? await replaceBundle({
        ...version(current),
        body,
      })
    : await createBundle({
        body,
      });
  if (!result.data || result.error)
    throw new ApiClientError(
      result.error?.detail ?? 'Could not save the bundle.',
      result.response?.status,
    );
  return result.data;
}

export async function removeBundle(bundle: BundleDetail) {
  const result = await deleteBundle(version(bundle));
  if (result.error)
    throw new ApiClientError(
      result.error.detail ?? 'Could not delete the bundle.',
      result.response?.status,
    );
}
