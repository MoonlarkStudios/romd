import { getConsumerLibraryPublication } from '@romd/consumer-api-client';
import { type Query, type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { playLaterAccountKey } from './playLaterQueryKeys';

export function refreshLibraryQueries(
  cache: QueryClient,
  isOutdated: (query: Query) => boolean = () => true,
) {
  // Reset infinite queries as well as single pages so cursors from an older publication
  // cannot keep old games in a later page or be sent with the new library.
  // Playback capability describes the deployment, not the library. Resetting it
  // would abort a discovery transfer that is still in flight.
  return cache.resetQueries({
    queryKey: [
      'consumer',
    ],
    predicate: (query) =>
      query.queryKey[1] !== 'currentUser' &&
      query.queryKey[1] !== 'playbackTitle' &&
      query.queryKey[1] !== 'browser-playback-capability' &&
      isOutdated(query),
  });
}

function settledBefore({ state }: Query, time: number) {
  const settledAt = Math.max(state.dataUpdatedAt, state.errorUpdatedAt);
  return settledAt > 0 && settledAt < time;
}

export function useRefreshLibrary() {
  const cache = useQueryClient();
  return useCallback(
    () => refreshLibraryQueries(cache),
    [
      cache,
    ],
  );
}

export function LibraryPublicationObserver({ onUnavailable }: { onUnavailable?: () => void } = {}) {
  const { user, isAuthenticated } = useAuth();
  const cache = useQueryClient();
  const userId = isAuthenticated ? user?.id : undefined;
  const previous = useRef<{
    userId?: string;
    version?: string | null;
  }>({});
  const requestedAt = useRef(0);
  const observed = useQuery({
    queryKey: [
      'library-publication',
      userId,
    ],
    enabled: !!userId,
    staleTime: 0,
    refetchInterval: 15_000,
    queryFn: async ({ signal }) => {
      requestedAt.current = Date.now();
      const result = await getConsumerLibraryPublication({
        signal,
      });
      if (result.error || !result.data) throw new Error('Could not check for library updates.');
      if (result.data.version == null) onUnavailable?.();
      return result.data.version;
    },
  });
  useEffect(() => {
    const old = previous.current;
    if (old.userId !== userId || observed.data !== undefined) {
      previous.current = {
        userId,
        version: observed.data,
      };
    }
    if (old.userId && old.userId !== userId) {
      const playLaterKey = playLaterAccountKey(old.userId);
      cache.removeQueries({
        queryKey: playLaterKey,
      });
      const mutations = cache.getMutationCache();
      for (const mutation of mutations.findAll({
        mutationKey: playLaterKey,
      })) {
        mutations.remove(mutation);
      }
      void cache.resetQueries({
        queryKey: [
          'consumer',
        ],
      });
    } else if (observed.data !== undefined && old.version !== observed.data) {
      // The first observation is requested ahead of the page's own reads, so those are kept. Only
      // replace results that settled before it, such as while the version was unavailable.
      const firstRequest = old.version === undefined ? requestedAt.current : undefined;
      void refreshLibraryQueries(
        cache,
        firstRequest === undefined ? undefined : (query) => settledBefore(query, firstRequest),
      );
    }
  }, [
    userId,
    observed.data,
    cache,
  ]);
  return null;
}
