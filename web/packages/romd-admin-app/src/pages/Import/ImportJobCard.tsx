import { Alert, Button, Group, Loader, Text } from '@mantine/core';
import { Link } from 'react-router';
import { ImportReceipt } from '../../components/Import/ImportReceipt';
import { useJob } from '../../hooks/api/useJobs';
import { LiveImportPanel } from './LiveImportPanel';

/**
 * Tracks one import job and renders the live (Act 2) or results (Act 3) view.
 * The job is kept fresh by the SignalR socket writing into the React Query
 * cache, with polling as a fallback (see useJob).
 */
export function ImportJobCard({ jobId, onDismiss }: { jobId: string; onDismiss: () => void }) {
  const { data: job, isError, refetch } = useJob(jobId);
  if (isError || (job && job.jobType !== 'upload'))
    return (
      <Alert
        color="red"
        title="Import status unavailable"
      >
        <Group gap="sm">
          <Button
            component={Link}
            variant="light"
            to={`/jobs/${jobId}`}
          >
            View job details
          </Button>
          {isError && (
            <Button
              variant="subtle"
              onClick={() => void refetch()}
            >
              Retry status
            </Button>
          )}
          <Button
            variant="subtle"
            color="gray"
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </Group>
      </Alert>
    );

  if (!job) {
    return (
      <Group gap="sm">
        <Loader size="sm" />
        <Text
          size="sm"
          c="dimmed"
        >
          Starting import…
        </Text>
      </Group>
    );
  }

  return job.isTerminal ? (
    <ImportReceipt
      job={job}
      onDismiss={onDismiss}
    />
  ) : (
    <LiveImportPanel job={job} />
  );
}
