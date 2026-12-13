import { Badge, VisuallyHidden } from '@mantine/core';
import type { Job } from '@romd/admin-api-client';
import { getJobOutcome, jobOutcomes } from './jobTypeRegistry';

export function JobStatusBadge({ job }: { job: Job }) {
  const outcome = getJobOutcome(job);
  const status = jobOutcomes[outcome];
  return (
    <Badge
      title={outcome === 'partial' ? status.label : undefined}
      color={status.color}
      size="sm"
      variant="light"
    >
      {outcome === 'partial' ? (
        <>
          <span aria-hidden="true">With errors</span>
          <VisuallyHidden>{status.label}</VisuallyHidden>
        </>
      ) : (
        status.label
      )}
    </Badge>
  );
}
