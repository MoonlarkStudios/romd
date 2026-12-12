import { Alert, Anchor } from '@mantine/core';
import { Link } from 'react-router';
import type { useJobOperations } from '../../hooks/useJobOperations';
import { jobResultUrl } from './jobResults';
import { getJobTitle } from './jobTypeRegistry';

export function JobOperationFeedback({
  operations,
  onFollow,
  jobId,
}: {
  operations: ReturnType<typeof useJobOperations>;
  onFollow?: () => void;
  jobId?: string;
}) {
  const { feedback, clearFeedback } = operations;
  if (!feedback || (jobId && feedback.job.id !== jobId)) return null;
  return (
    <Alert
      variant="light"
      color={feedback.failed ? 'red' : 'teal'}
      role={feedback.failed ? 'alert' : 'status'}
      title={getJobTitle(feedback.job)}
      withCloseButton
      closeButtonLabel="Dismiss action result"
      onClose={clearFeedback}
      style={{
        overflowWrap: 'anywhere',
        backgroundColor: 'var(--mantine-color-body)',
        border: '1px solid var(--mantine-color-default-border)',
        position: 'sticky',
        top: onFollow ? 0 : 'calc(var(--app-shell-header-height, 0px) + var(--mantine-spacing-xs))',
        zIndex: 1,
      }}
    >
      {feedback.message}{' '}
      {!jobId && (
        <Anchor
          component={Link}
          to={jobResultUrl(feedback.job)}
          onClick={onFollow}
          size="sm"
        >
          View job
        </Anchor>
      )}
    </Alert>
  );
}
