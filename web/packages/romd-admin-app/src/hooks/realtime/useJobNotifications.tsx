import { Anchor } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Job } from '@romd/admin-api-client';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import {
  getJobOutcome,
  getJobTitle,
  getJobTypeConfig,
  isEnrichmentJobType,
  mediaReconciliationSummary,
  publicationOutcomeCopy,
} from '../../components/Jobs/jobTypeRegistry';
import { enrichmentWorkspaceKeys } from '../api/enrichmentWorkspaceCache';
import { ACTIVE_JOB_LIMIT } from '../api/jobCache';
import { useJobs } from '../api/useJobs';

interface JobSnapshot {
  jobType: Job['jobType'];
  isTerminal: boolean;
  hasErrors: boolean;
  progressPercent: number;
  currentItem: string | null | undefined;
  phase: string;
  nextAttemptAt: string | null | undefined;
  mediaSummary: string | null;
}

function jobNotificationId(jobId: string): string {
  return `job-${jobId}`;
}

function buildProgressMessage(job: Job): string {
  const parts: string[] = [];
  if (getJobOutcome(job) === 'deferred') parts.push('Deferred');
  else if (job.phase) parts.push(job.phase);
  if (!job.isTerminal && job.nextAttemptAt)
    parts.push(`Next attempt ${new Date(job.nextAttemptAt).toLocaleString()}`);
  if (job.currentItem) parts.push(job.currentItem);
  const mediaSummary = mediaReconciliationSummary(job);
  if (mediaSummary) parts.push(mediaSummary);
  const pct = Number(job.progressPercent ?? 0);
  if (pct > 0) parts.push(`(${pct}%)`);
  return parts.join(': ') || 'Processing...';
}

function snapshotJob(job: Job): JobSnapshot {
  return {
    jobType: job.jobType,
    isTerminal: job.isTerminal ?? false,
    hasErrors: job.hasErrors ?? false,
    progressPercent: job.progressPercent ?? 0,
    currentItem: job.currentItem,
    phase: job.phase ?? '',
    nextAttemptAt: job.nextAttemptAt,
    mediaSummary: mediaReconciliationSummary(job),
  };
}

function buildTerminalNotification(
  job: Job,
  label: string,
): {
  title: string;
  message: string;
  color: string;
} {
  const outcome = getJobOutcome(job);
  const mediaSummary = mediaReconciliationSummary(job);
  if (
    job.jobType === 'metadata-rematerialization' &&
    [
      'completed',
      'partial',
    ].includes(outcome)
  ) {
    const deferred = Number(job.deferredCount ?? 0);
    return {
      title: `${label}: ${outcome === 'partial' ? 'Completed with errors' : 'Complete'}`,
      message: deferred
        ? `${job.sourceFilename} · ${deferred.toLocaleString()} ${deferred === 1 ? 'title' : 'titles'} will retry automatically.`
        : `${job.sourceFilename} · Titles updated.`,
      color: outcome === 'partial' ? 'yellow' : 'green',
    };
  }
  if (job.jobType === 'artwork-completion' && (outcome === 'partial' || outcome === 'failed'))
    return {
      title:
        outcome === 'partial'
          ? 'Enrichment run finished with errors'
          : 'Enrichment run stopped with an error',
      message: getJobTitle(job),
      color: outcome === 'partial' ? 'yellow' : 'red',
    };
  switch (outcome) {
    case 'partial':
      return {
        title: `${label}: Completed with errors`,
        message: mediaSummary ?? `${job.sourceFilename}: ${job.errors?.length ?? 0} error(s)`,
        color: 'yellow',
      };
    case 'failed':
      return {
        title: `${label}: Failed`,
        message: mediaSummary ?? `${job.sourceFilename}: ${job.errors?.length ?? 0} error(s)`,
        color: 'red',
      };
    case 'cancelled':
      return {
        title: `${label}: Cancelled`,
        message: job.sourceFilename,
        color: 'gray',
      };
    case 'unknown':
      return {
        title: `${label}: Unknown outcome`,
        message: job.phase || 'No outcome reported',
        color: 'gray',
      };
    case 'superseded':
      return {
        title: `${label}: Superseded`,
        message: 'The source changed before this attempt published a replacement.',
        color: 'gray',
      };
    case 'deferred':
      return {
        title: `${label}: Deferred`,
        message:
          job.jobType === 'materialization'
            ? publicationOutcomeCopy(job.phase, job.publicationOutcome)
            : 'Review the job for next steps.',
        color: 'gray',
      };
    default:
      return {
        title: `${label}: Complete`,
        message: mediaSummary ?? `${job.sourceFilename} processed successfully`,
        color: 'green',
      };
  }
}

/** Keeps job caches current and surfaces terminal enrichment failures in the global notifications. */
export function useJobNotifications() {
  const { data: jobs } = useJobs();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const initializedRef = useRef(false);
  const prevJobsRef = useRef<Map<string, JobSnapshot>>(new Map());
  const handledEnrichmentFailuresRef = useRef(new Set<string>());
  const errorCooldownRef = useRef<Map<string, number>>(new Map());
  const workspaceRefreshRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(workspaceRefreshRef.current), []);

  useEffect(() => {
    if (!jobs) return;

    const handledEnrichmentFailures = handledEnrichmentFailuresRef.current;
    // Keep recent terminal failures across active-page churn.
    function rememberEnrichmentFailure(jobId: string) {
      handledEnrichmentFailures.add(jobId);
      if (handledEnrichmentFailures.size > ACTIVE_JOB_LIMIT * 2) {
        const oldest = handledEnrichmentFailures.values().next();
        if (!oldest.done) handledEnrichmentFailures.delete(oldest.value);
      }
    }

    // First load is a snapshot of activity the user may already have seen.
    if (!initializedRef.current) {
      initializedRef.current = true;
      for (const job of jobs) {
        prevJobsRef.current.set(job.id, snapshotJob(job));
        if (isEnrichmentJobType(job.jobType)) {
          const outcome = getJobOutcome(job);
          if (outcome === 'partial' || outcome === 'failed') rememberEnrichmentFailure(job.id);
        }
      }
      return;
    }

    let refreshWorkspaceImmediately = false;
    let workspaceProgressChanged = false;
    const finishedRunIds = new Set<string>();
    const invalidateJobQueries = (job: Job) => {
      for (const key of getJobTypeConfig(job.jobType).invalidates(job)) {
        if (key[0] === 'enrichment-workspace') refreshWorkspaceImmediately = true;
        else
          void queryClient.invalidateQueries({
            queryKey: key,
          });
      }
    };
    const prevMap = prevJobsRef.current;
    const now = Date.now();
    const currentJobIds = new Set(jobs.map((j) => j.id));

    for (const job of jobs) {
      const prev = prevMap.get(job.id);
      const notifId = jobNotificationId(job.id);
      const isEnrichment = isEnrichmentJobType(job.jobType);
      const affectsWorkspace = isEnrichment || job.jobType === 'artwork-import';
      const isTerminal = job.isTerminal ?? false;
      const newlyTerminal = isTerminal && !prev?.isTerminal;
      const progressChanged =
        prev &&
        !isTerminal &&
        (prev.progressPercent !== (job.progressPercent ?? 0) ||
          prev.currentItem !== job.currentItem ||
          prev.phase !== (job.phase ?? '') ||
          prev.nextAttemptAt !== job.nextAttemptAt ||
          prev.mediaSummary !== mediaReconciliationSummary(job));

      if (!prev && affectsWorkspace) refreshWorkspaceImmediately = true;
      if (affectsWorkspace && progressChanged) workspaceProgressChanged = true;
      if (newlyTerminal) {
        if (job.jobType === 'artwork-completion') finishedRunIds.add(job.id);
        invalidateJobQueries(job);
      }

      const config = getJobTypeConfig(job.jobType);
      if (isEnrichment) {
        if (!newlyTerminal || handledEnrichmentFailures.has(job.id)) continue;
        const outcome = getJobOutcome(job);
        if (outcome !== 'partial' && outcome !== 'failed') continue;

        rememberEnrichmentFailure(job.id);
        const notification = buildTerminalNotification(job, config.label);
        const jobUrl = `/jobs/${encodeURIComponent(job.id)}`;
        notifications.show({
          id: notifId,
          ...notification,
          message: (
            <>
              {notification.message}
              <Anchor
                href={jobUrl}
                ml="xs"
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
                  void navigate(jobUrl);
                  notifications.hide(notifId);
                }}
              >
                View job
              </Anchor>
            </>
          ),
          autoClose: 5000,
          withCloseButton: true,
        });
        continue;
      }

      if (!prev) {
        if (isTerminal) {
          notifications.show({
            id: notifId,
            ...buildTerminalNotification(job, config.label),
            autoClose: 5000,
          });
        } else {
          notifications.show({
            id: notifId,
            title: config.label,
            message: buildProgressMessage(job),
            loading: true,
            autoClose: false,
            withCloseButton: false,
          });
        }
      } else if (newlyTerminal) {
        notifications.update({
          id: notifId,
          ...buildTerminalNotification(job, config.label),
          loading: false,
          autoClose: 5000,
          withCloseButton: true,
        });
      } else if (!isTerminal) {
        if (progressChanged) {
          notifications.update({
            id: notifId,
            title: config.label,
            message: buildProgressMessage(job),
            loading: true,
            autoClose: false,
            withCloseButton: false,
          });
        }

        // Mid-job error toast (rate-limited per job)
        if (job.hasErrors && !prev.hasErrors) {
          const lastError = errorCooldownRef.current.get(job.id) ?? 0;
          if (now - lastError > 10_000) {
            errorCooldownRef.current.set(job.id, now);
            notifications.update({
              id: notifId,
              title: `${config.label}: Warning`,
              message: `${job.sourceFilename}: error during ${job.phase}`,
              color: 'yellow',
              loading: true,
              autoClose: false,
              withCloseButton: false,
            });
          }
        }
      }
    }

    if (refreshWorkspaceImmediately) {
      clearTimeout(workspaceRefreshRef.current);
      workspaceRefreshRef.current = undefined;
      const isFinishedRun = (key: QueryKey) =>
        key[1] === enrichmentWorkspaceKeys.runs[1] &&
        typeof key[2] === 'string' &&
        finishedRunIds.has(key[2]);
      // An open run refreshes itself when its job becomes terminal. Keep unopened runs stale for their next visit.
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
      // Coalesce bursts across jobs without postponing refresh forever during a
      // continuous stream. Completion and curator mutations still refresh immediately.
      // Run details own their periodic refresh. Global counts only refresh for new and finished jobs.
      workspaceRefreshRef.current = setTimeout(() => {
        workspaceRefreshRef.current = undefined;
        void queryClient.invalidateQueries({
          queryKey: enrichmentWorkspaceKeys.all,
          predicate: (query) =>
            query.queryKey[1] !== 'counts' && query.queryKey[1] !== enrichmentWorkspaceKeys.runs[1],
        });
      }, 15_000);
    }

    // Cleanup orphans: jobs that disappeared while non-terminal
    for (const [id, snapshot] of prevMap) {
      if (
        !currentJobIds.has(id) &&
        !snapshot.isTerminal &&
        !isEnrichmentJobType(snapshot.jobType)
      ) {
        notifications.hide(jobNotificationId(id));
      }
    }

    // Update snapshot
    const nextMap = new Map<string, JobSnapshot>();
    for (const job of jobs) {
      nextMap.set(job.id, snapshotJob(job));
    }
    prevJobsRef.current = nextMap;

    // Clean up stale error cooldowns
    for (const [id] of errorCooldownRef.current) {
      if (!nextMap.has(id)) {
        errorCooldownRef.current.delete(id);
      }
    }
  }, [
    jobs,
    queryClient,
    navigate,
  ]);
}
