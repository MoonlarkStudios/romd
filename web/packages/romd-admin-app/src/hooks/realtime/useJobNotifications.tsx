import { Anchor } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Job } from '@romd/admin-api-client';
import { hashKey, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  jobResultSummary,
  jobResultUrl,
  needsJobAttention,
  relatedJobsUrl,
} from '../../components/Jobs/jobResults';
import {
  getJobOutcome,
  getJobTitle,
  getJobTypeConfig,
  isEnrichmentJobType,
  jobOutcomes,
} from '../../components/Jobs/jobTypeRegistry';
import { enrichmentWorkspaceKeys } from '../api/enrichmentWorkspaceCache';
import { ACTIVE_JOB_LIMIT } from '../api/jobCache';
import { enrichmentStatsKeys } from '../api/useEnrichmentStats';
import { useJobs } from '../api/useJobs';
import { cancelLibraryPreviewChecks, libraryManagementKeys } from '../api/useLibraryManagement';
import { trackedCollectionKeys } from '../api/useTrackedCollection';
import { createStatsInvalidationScheduler } from './statsInvalidation';

/** Refresh data for every transition, even when its feedback is local, grouped or muted. */
function useJobInvalidation(jobs: Job[] | undefined) {
  const queryClient = useQueryClient();
  const previous = useRef<Map<string, Job> | null>(null);
  const workspaceRefreshRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stats = useRef<ReturnType<typeof createStatsInvalidationScheduler> | null>(null);

  useEffect(() => {
    stats.current = createStatsInvalidationScheduler(queryClient);
    return () => {
      stats.current?.dispose();
      clearTimeout(workspaceRefreshRef.current);
      workspaceRefreshRef.current = undefined;
    };
  }, [
    queryClient,
  ]);

  useEffect(() => {
    if (!jobs) return;
    const prevMap = previous.current;
    previous.current = new Map(
      jobs.map((job) => [
        job.id,
        job,
      ]),
    );
    if (!prevMap) return;

    let refreshWorkspaceImmediately = false;
    let workspaceProgressChanged = false;
    const finishedRunIds = new Set<string>();
    const invalidations = new Map<string, QueryKey>();
    for (const job of jobs) {
      const prev = prevMap.get(job.id);
      const enrichment = isEnrichmentJobType(job.jobType);
      if (enrichment || job.jobType === 'artwork-import') {
        if (!prev) refreshWorkspaceImmediately = true;
        else if (
          !job.isTerminal &&
          (prev.progressPercent !== job.progressPercent ||
            prev.currentItem !== job.currentItem ||
            prev.phase !== job.phase ||
            prev.nextAttemptAt !== job.nextAttemptAt)
        )
          workspaceProgressChanged = true;
      }

      if (!job.isTerminal || prev?.isTerminal) continue;
      if (job.jobType === 'artwork-completion') finishedRunIds.add(job.id);
      if (enrichment || job.jobType === 'metadata-rematerialization')
        stats.current?.invalidate(enrichmentStatsKeys.stats());
      if (job.jobType === 'upload' || job.jobType === 'replace_dat')
        stats.current?.invalidate(trackedCollectionKeys.stats());
      for (const key of getJobTypeConfig(job.jobType).invalidates(job)) {
        if (key[0] === 'enrichment-workspace') refreshWorkspaceImmediately = true;
        else invalidations.set(hashKey(key), key);
      }
    }
    if (
      invalidations.has(hashKey(libraryManagementKeys.all)) ||
      invalidations.has(hashKey(libraryManagementKeys.previews()))
    ) {
      cancelLibraryPreviewChecks(queryClient);
    }
    for (const key of invalidations.values())
      void queryClient.invalidateQueries({
        queryKey: key,
      });

    if (refreshWorkspaceImmediately) {
      clearTimeout(workspaceRefreshRef.current);
      workspaceRefreshRef.current = undefined;
      const isFinishedRun = (key: QueryKey) =>
        key[1] === enrichmentWorkspaceKeys.runs[1] &&
        typeof key[2] === 'string' &&
        finishedRunIds.has(key[2]);
      // An open run refreshes itself. Keep unopened runs stale for their next visit.
      if (finishedRunIds.size > 0) {
        void queryClient.invalidateQueries({
          queryKey: enrichmentWorkspaceKeys.runs,
          type: 'inactive',
          refetchType: 'none',
          predicate: (query) => isFinishedRun(query.queryKey),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: enrichmentWorkspaceKeys.all,
        predicate: (query) => !isFinishedRun(query.queryKey),
      });
    } else if (workspaceProgressChanged && workspaceRefreshRef.current === undefined) {
      // Coalesce continuous bursts without postponing refresh forever. Run details poll independently.
      workspaceRefreshRef.current = setTimeout(() => {
        workspaceRefreshRef.current = undefined;
        void queryClient.invalidateQueries({
          queryKey: enrichmentWorkspaceKeys.all,
          predicate: (query) =>
            query.queryKey[1] !== 'counts' && query.queryKey[1] !== enrichmentWorkspaceKeys.runs[1],
        });
      }, 15_000);
    }
  }, [
    jobs,
    queryClient,
  ]);
}

function remember(set: Set<string>, value: string) {
  set.add(value);
  if (set.size > ACTIVE_JOB_LIMIT * 2) {
    const oldest = set.values().next();
    if (!oldest.done) set.delete(oldest.value);
  }
}

const noticeId = 'jobs-needing-attention';

/** Activity holds progress and outcomes. Only new exceptions need an interruption. */
export function useJobNotifications() {
  const { data: jobs } = useJobs();
  useJobInvalidation(jobs);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const initialBoundary = useRef<number | null>(null);
  const handled = useRef(new Set<string>());
  const announced = useRef(new Set<string>());
  const visibleGroup = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (visibleGroup.current) notifications.hide(noticeId);
    },
    [],
  );

  useEffect(() => {
    if (!jobs) return;
    const pending = new Map<string, Job>();
    // Archiving an item can expose an older, already finished record beyond the initial page.
    // Compare server timestamps only, never the workstation clock.
    const initial = initialBoundary.current === null;
    if (initial) {
      const timestamps = jobs.map((job) => Date.parse(job.createdAt ?? '')).filter(Number.isFinite);
      initialBoundary.current = timestamps.length ? Math.min(...timestamps) : 0;
    }
    const params = new URLSearchParams(search);
    for (const job of jobs) {
      if (!job.isTerminal || handled.current.has(job.id)) continue;
      remember(handled.current, job.id);
      // Historical failures remain in Activity. A job in progress at mount can still fail later.
      if (initial || !needsJobAttention(job)) continue;
      if (job.completedAt && Date.parse(job.completedAt) < (initialBoundary.current ?? 0)) continue;
      // Batch pages show one receipt at a time and filtered history can omit siblings.
      // Only mute a specific open job, never every failure in its correlation group.
      if (
        pathname === `/jobs/${job.id}` ||
        (pathname === '/roms/import' && job.jobType === 'upload' && params.get('job') === job.id)
      )
        continue;
      const id = job.correlationId ? `job-group-${job.correlationId}` : `job-${job.id}`;
      if (!announced.current.has(id) || visibleGroup.current === id) pending.set(id, job);
    }
    const first = pending.entries().next();
    if (first.done) return;

    // Use a single transient slot, including when unrelated batches fail together.
    // The durable Activity list remains available after the notice is closed.
    const [id, job] = first.value;
    const updating = visibleGroup.current !== null;
    const mixed = pending.size > 1 || (updating && visibleGroup.current !== id);
    const grouped =
      !!job.correlationId &&
      (updating ||
        jobs.some(
          (other) =>
            other.id !== job.id &&
            other.correlationId === job.correlationId &&
            needsJobAttention(other),
        ));
    visibleGroup.current = mixed ? 'multiple' : id;
    for (const key of pending.keys()) remember(announced.current, key);
    const outcome = getJobOutcome(job);
    const url = mixed ? '/jobs' : grouped ? relatedJobsUrl(job.correlationId) : jobResultUrl(job);
    const details = mixed || grouped ? null : jobResultSummary(job);
    const notice = {
      id: noticeId,
      title: mixed
        ? 'Several jobs need attention'
        : grouped
          ? 'Related jobs need attention'
          : `${getJobTitle(job)} · ${jobOutcomes[outcome].label}`,
      message: (
        <>
          {details && `${details} `}
          <Anchor
            href={url}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              void navigate(url);
              notifications.hide(noticeId);
            }}
          >
            {mixed
              ? 'View job history'
              : grouped
                ? 'View related jobs'
                : job.jobType === 'upload'
                  ? 'View import results'
                  : 'View job'}
          </Anchor>
        </>
      ),
      color: !mixed && !grouped && outcome === 'failed' ? 'red' : 'orange',
      autoClose: 6000,
      withCloseButton: true,
      styles: {
        title: {
          overflowWrap: 'anywhere' as const,
        },
      },
      onClose: () => {
        visibleGroup.current = null;
      },
    };
    if (updating) notifications.update(notice);
    else notifications.show(notice);
  }, [
    jobs,
    navigate,
    pathname,
    search,
  ]);
}
