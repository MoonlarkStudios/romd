import type { Job } from '@romd/admin-api-client';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { canPerformJobAction, type JobAction } from '../components/Jobs/jobActionEligibility';
import { useArchiveJob, useCancelJob, useRetryJob } from './api/useJobActions';
import { usePermissions } from './usePermissions';

export interface JobFeedback {
  job: Job;
  message: string;
  failed: boolean;
}

export function useJobOperations(onFollowJob?: () => void) {
  const [feedback, setFeedback] = useState<JobFeedback | null>(null);
  const clearFeedback = () => setFeedback(null);
  const reportFailure = (job: Job, reason: unknown, fallback: string) =>
    setFeedback({
      job,
      message: reason instanceof Error ? reason.message : fallback,
      failed: true,
    });
  const navigate = useNavigate();
  const { hasRole } = usePermissions();
  const cancelMutation = useCancelJob();
  const archiveMutation = useArchiveJob();
  const retryMutation = useRetryJob();
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const batchLock = useRef(false);
  const [batchPending, setBatchPending] = useState(false);
  const actionsPending =
    batchPending ||
    cancelMutation.isPending ||
    archiveMutation.isPending ||
    retryMutation.isPending;

  const eligible = (job: Job, action: JobAction) =>
    !actionsPending && canPerformJobAction(job, action, hasRole('Manager'), hasRole('Admin'));

  const handleCancel = async (job: Job) => {
    if (!eligible(job, 'cancel')) return;
    clearFeedback();
    try {
      await cancelMutation.mutateAsync(job.id);
      if (job.jobType === 'media-reconciliation')
        setFeedback({
          job,
          message:
            'Cancellation requested. This job remains active until its media work stops safely.',
          failed: false,
        });
    } catch (error) {
      reportFailure(job, error, 'Could not cancel this job. Try again.');
    }
  };

  const handleArchive = async (job: Job) => {
    if (!eligible(job, 'archive')) return;
    clearFeedback();
    try {
      await archiveMutation.mutateAsync(job.id);
    } catch (error) {
      reportFailure(job, error, 'Could not archive this job. Try again.');
    }
  };

  const handleRetry = async (job: Job) => {
    if (!eligible(job, 'retry')) return;
    clearFeedback();
    setRetryingId(job.id);
    try {
      const result = await retryMutation.mutateAsync(job);
      if (result.kind === 'media') {
        onFollowJob?.();
        navigate(`/jobs/${result.jobId}`);
        return;
      }
      const { requeued } = result;
      setFeedback({
        job,
        message:
          requeued > 0
            ? `Queued ${requeued} failed ${requeued === 1 ? 'title' : 'titles'} for retry.`
            : 'No retryable failures remained.',
        failed: false,
      });
    } catch (error) {
      reportFailure(job, error, 'Could not queue the retry. Try again.');
    } finally {
      setRetryingId(null);
    }
  };

  const runBatch = async (jobs: Job[], action: JobAction, isManager: boolean) => {
    if (batchLock.current || actionsPending) return null;
    clearFeedback();
    batchLock.current = true;
    setBatchPending(true);
    const result = {
      action,
      succeeded: 0,
      skipped: 0,
      failed: [] as Job[],
    };
    try {
      // A bounded page, processed sequentially, avoids flooding worker dispatch.
      for (const job of jobs) {
        if (!canPerformJobAction(job, action, isManager, hasRole('Admin'))) {
          result.skipped++;
          continue;
        }
        try {
          if (action === 'archive') await archiveMutation.mutateAsync(job.id);
          else if (action === 'cancel') await cancelMutation.mutateAsync(job.id);
          else {
            const retry = await retryMutation.mutateAsync(job);
            if (retry.kind === 'items' && retry.requeued === 0) {
              result.skipped++;
              continue;
            }
          }
          result.succeeded++;
        } catch {
          result.failed.push(job);
        }
      }
      return result;
    } finally {
      batchLock.current = false;
      setBatchPending(false);
    }
  };

  return {
    feedback,
    clearFeedback,
    onDownloadError: (job: Job) =>
      reportFailure(job, null, 'Could not download the export. Try again.'),
    onCancel: handleCancel,
    onArchive: handleArchive,
    onRetry: handleRetry,
    retryingId,
    actionsPending,
    runBatch,
  };
}
