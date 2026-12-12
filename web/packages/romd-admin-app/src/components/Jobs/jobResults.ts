import type { Job } from '@romd/admin-api-client';
import { importReceiptUrl } from '../Import/importReceiptLinks';
import {
  getJobOutcome,
  mediaReconciliationSummary,
  publicationOutcomeCopy,
} from './jobTypeRegistry';

export function jobResultUrl(job: Job) {
  return job.jobType === 'upload' && job.isTerminal
    ? importReceiptUrl(job.id)
    : `/jobs/${encodeURIComponent(job.id)}`;
}

export function relatedJobsUrl(correlationId: string) {
  return `/jobs?correlationId=${encodeURIComponent(correlationId)}&archive=all`;
}

export function needsJobAttention(job: Job) {
  if (!job.isTerminal || job.isArchived) return false;
  const outcome = getJobOutcome(job);
  return (
    outcome === 'failed' || outcome === 'partial' || outcome === 'deferred' || outcome === 'unknown'
  );
}

/** Item counters can differ from the number of diagnostic records, including deferrals. */
export function jobResultSummary(job: Job): string | null {
  if (!job.isTerminal && job.nextAttemptAt)
    return `Next attempt ${new Date(job.nextAttemptAt).toLocaleString()}`;
  if (job.jobType === 'media-reconciliation' && job.selection)
    return mediaReconciliationSummary(job);
  if (job.jobType === 'materialization' && job.phase === 'Deferred')
    return publicationOutcomeCopy(job.phase, job.publicationOutcome);
  if (job.jobType === 'metadata-rematerialization' && job.deferredCount)
    return `${job.deferredCount.toLocaleString()} ${job.deferredCount === 1 ? 'title' : 'titles'} will retry automatically.`;
  if (job.jobType === 'bulk_enrichment' && job.failedCount)
    return `${job.failedCount.toLocaleString()} ${Number(job.failedCount) === 1 ? 'title' : 'titles'} failed`;
  if (
    job.jobType === 'upload' &&
    job.isTerminal &&
    (job.romsIngested || job.romsDeduplicated || job.romsRejected)
  )
    return [
      job.romsIngested && `${job.romsIngested.toLocaleString()} imported`,
      job.romsDeduplicated &&
        `${job.romsDeduplicated.toLocaleString()} ${job.romsDeduplicated === 1 ? 'duplicate' : 'duplicates'}`,
      job.romsRejected &&
        `${job.romsRejected.toLocaleString()} ${job.trackedOnly ? 'skipped' : 'rejected'}`,
    ]
      .filter(Boolean)
      .join(' · ');
  const count = job.errors?.filter((error) => error.item !== 'deferral').length ?? 0;
  if (count) return `${count.toLocaleString()} ${count === 1 ? 'error' : 'errors'}`;
  if (job.jobType === 'export' && job.isTerminal && job.hasDownload) return 'Download available';
  return null;
}

export function jobCancellationCopy(job: Job): string {
  switch (job.jobType) {
    case 'upload':
      if (job.importSourcePath || job.importMove)
        return job.importMove
          ? 'Files already stored will remain. Cancellation cannot restore originals already removed by the move. Check the server folder for remaining files.'
          : 'Files already stored will remain. The originals stay in the server folder for a later import.';
      return 'Files already stored will remain. Upload unprocessed files again to import them.';
    case 'media-reconciliation':
      return 'The job will remain active until media work stops safely. Completed conversions will remain in place.';
    case 'artwork-completion':
    case 'bulk_enrichment':
    case 'enrichment':
      return 'Changes already applied to titles will remain. Review the job for unfinished work.';
    default:
      return 'Cancellation stops the remaining work. Completed changes will remain in place.';
  }
}
