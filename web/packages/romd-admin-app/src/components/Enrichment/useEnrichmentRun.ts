import {
  type ArtworkCompletionSummary,
  getJobArtworkSummary,
  type Job,
  listJobArtworkItems,
  type PageOfArtworkCompletionItem,
  queueArtworkCompletion,
} from '@romd/admin-api-client';
import {
  focusManager,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import {
  enrichmentWorkspaceKeys,
  invalidateEnrichmentWorkspace,
} from '../../hooks/api/enrichmentWorkspaceCache';
import { useCreateJob } from '../../hooks/api/useCreateJob';
import { jobKeys } from '../../hooks/api/useJobs';
import { createRequestId } from '../../utils/requestId';
import { isRunActive } from './runPresentation';

export type ArtworkRunJob = Extract<
  Job,
  {
    jobType?: 'artwork-completion';
  }
>;

/** The UI combines cheap execution state with the separately loaded review summary. */
export type EnrichmentRun = ArtworkCompletionSummary &
  Pick<ArtworkRunJob, 'phase' | 'mode'> & {
    jobId: string;
    total: number;
    processed: number;
    nextAttemptAt: string | null;
    createdAt?: string | null;
  };

export type RunItemStatus = 'Review' | 'Failed' | 'Unfinished' | 'Working';
export type RunRetryStatus = 'Failed' | 'Unfinished';

// A summary read evaluates the review facts over the entire run. Job progress has its own cheaper poll.
export const RUN_POLL_INTERVAL = 15_000;
const DEFERRED_RUN_POLL_INTERVAL = 60_000;

/**
 * A run and its item lists share one prefix, so a refresh reloads counts and lists together. It sits inside the
 * workspace family, so workspace invalidations and job events refresh it as well.
 */
export const enrichmentRunKeys = {
  all: enrichmentWorkspaceKeys.runs,
  run: (jobId: string) =>
    [
      ...enrichmentRunKeys.all,
      jobId,
    ] as const,
  itemLists: (jobId: string) =>
    [
      ...enrichmentRunKeys.run(jobId),
      'items',
    ] as const,
  items: (jobId: string, status: RunItemStatus) =>
    [
      ...enrichmentRunKeys.itemLists(jobId),
      status,
    ] as const,
};

/**
 * One polling tick: the run and page one of each open list. A slow refresh is never cancelled by the next tick, and
 * later pages reload when the curator pages to them again, so each tick does bounded work.
 */
function refreshActiveRun(cache: QueryClient, jobId: string, finished = false) {
  const queryKey = enrichmentRunKeys.run(jobId);
  void cache.invalidateQueries({
    queryKey,
    type: 'inactive',
    refetchType: 'none',
  });
  for (const query of cache.getQueryCache().findAll({
    queryKey,
    type: 'active',
  })) {
    void refreshRunQuery(
      cache,
      query.queryKey,
      query.queryKey[queryKey.length] === 'items',
      finished,
    );
  }
}

async function refreshRunQuery(
  cache: QueryClient,
  queryKey: QueryKey,
  isItemList: boolean,
  finished: boolean,
): Promise<void> {
  const filters = {
    queryKey,
    exact: true,
  };
  if (finished && cache.getQueryState(queryKey)?.fetchStatus === 'fetching') {
    // A request already underway may have read the previous execution state.
    await cache.refetchQueries(
      {
        ...filters,
        type: 'active',
      },
      {
        cancelRefetch: false,
      },
    );
  }
  if (isItemList) {
    cache.setQueriesData<InfiniteData<PageOfArtworkCompletionItem>>(
      {
        ...filters,
        type: 'active',
        fetchStatus: 'idle',
      },
      (data) =>
        data && data.pages.length > 1
          ? {
              pages: data.pages.slice(0, 1),
              pageParams: data.pageParams.slice(0, 1),
            }
          : data,
    );
  }
  await cache.invalidateQueries(filters, {
    cancelRefetch: false,
  });
}

/** Execution comes from the host's canonical job; summary facts and open lists refresh on their own cadence. */
export function useEnrichmentRun(job: ArtworkRunJob) {
  const cache = useQueryClient();
  const jobId = job.id;
  const active = isRunActive(job.phase);
  const nextAttemptAt = job.nextAttemptAt;
  const previouslyActive = useRef<boolean | undefined>(undefined);
  const query = useQuery({
    queryKey: enrichmentRunKeys.run(jobId),
    // This panel may first see a finished job while its cached review summary still reflects active work.
    refetchOnMount: active ? true : 'always',
    // The active run refreshes its summary and open list together when the tab returns.
    refetchOnWindowFocus: !active,
    queryFn: async ({ signal }) => {
      const summary = await getJobArtworkSummary({
        path: {
          jobId,
        },
        signal,
      });
      if (summary.error || !summary.data)
        throw new Error(
          summary.response?.status === 404
            ? 'This run is no longer available.'
            : 'Could not load the results for this run.',
        );
      return summary.data;
    },
    select: (summary): EnrichmentRun => ({
      ...summary,
      jobId,
      phase: job.phase,
      mode: job.mode,
      total: Number(job.total ?? 0),
      processed: Number(job.processed ?? 0),
      nextAttemptAt: job.nextAttemptAt ?? null,
      createdAt: job.createdAt ?? null,
    }),
  });

  useEffect(() => {
    const wasActive = previouslyActive.current;
    previouslyActive.current = active;
    if (!active) {
      if (wasActive) refreshActiveRun(cache, jobId, true);
      else if (wasActive === undefined) {
        // Inactive pages can predate completion. Start from page one when a list is opened.
        cache.removeQueries({
          queryKey: enrichmentRunKeys.itemLists(jobId),
          type: 'inactive',
        });
      }
      return;
    }

    const dueAt = nextAttemptAt ? Date.parse(nextAttemptAt) : 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const remaining = dueAt - Date.now();
      timer = setTimeout(
        refreshAndSchedule,
        remaining > 0 ? Math.min(remaining, DEFERRED_RUN_POLL_INTERVAL) : RUN_POLL_INTERVAL,
      );
    };
    const refreshAndSchedule = () => {
      if (!focusManager.isFocused()) return;
      refreshActiveRun(cache, jobId);
      schedule();
    };
    if (focusManager.isFocused()) schedule();
    const unsubscribe = focusManager.subscribe((focused) => {
      clearTimeout(timer);
      if (focused) refreshAndSchedule();
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [
    active,
    cache,
    jobId,
    nextAttemptAt,
  ]);

  return query;
}

export function useEnrichmentRunItems(jobId: string, status: RunItemStatus, active: boolean) {
  return useInfiniteQuery({
    queryKey: enrichmentRunKeys.items(jobId, status),
    refetchOnWindowFocus: !active,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listJobArtworkItems({
        path: {
          jobId,
        },
        query: {
          status,
          cursor: pageParam,
          limit: 100,
        },
        signal,
      });
      if (result.error || !result.data) throw new Error('Could not load titles in this run.');
      return result.data;
    },
    getNextPageParam: (page) => (page.hasNextPage ? (page.nextCursor ?? undefined) : undefined),
  });
}

class RetryRejectedError extends Error {
  constructor() {
    super('Nothing in this run can be retried now.');
  }
}

/** Queues a continuation of the run's recorded failures or unfinished items and returns the new run id. */
export function useRetryEnrichmentRun(jobId: string) {
  const { seedJob } = useCreateJob();
  const cache = useQueryClient();
  // A failed attempt keeps its id so trying again cannot queue the same retry twice.
  const requestIds = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async (retryStatus: RunRetryStatus) => {
      const key = `${jobId}:${retryStatus}`;
      const requestId = requestIds.current.get(key) ?? createRequestId();
      requestIds.current.set(key, requestId);
      const result = await queueArtworkCompletion({
        body: {
          requestId,
          scope: 'Retry',
          retryJobId: jobId,
          retryStatus,
        },
      });
      // The API rejects a retry that no longer covers any title, e.g. once the failed titles were removed.
      if (result.response?.status === 400) throw new RetryRejectedError();
      if (result.error || !result.data)
        throw new Error('Could not start the retry. Try again; it will not be queued twice.');
      seedJob(result.data);
      requestIds.current.delete(key);
      return result.data.jobId;
    },
    onSuccess: () => {
      void cache.invalidateQueries({
        queryKey: jobKeys.all,
      });
      void invalidateEnrichmentWorkspace(cache);
    },
    // A rejected retry means the run's counts are out of date; refresh them so the offered retries match.
    onError: (error) =>
      error instanceof RetryRejectedError
        ? cache.invalidateQueries({
            queryKey: enrichmentRunKeys.run(jobId),
          })
        : undefined,
  });
}
