import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  Progress,
  Stack,
  Text,
} from '@mantine/core';
import type { Job } from '@romd/admin-api-client';
import { IconChevronDown, IconX } from '@tabler/icons-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { JobActions } from '../../components/Jobs/JobActions';
import { JobStatusBadge } from '../../components/Jobs/JobStatusBadge';
import { canPerformJobAction, type JobAction } from '../../components/Jobs/jobActionEligibility';
import { formatJobDuration } from '../../components/Jobs/jobFormatting';
import { jobResultSummary, jobResultUrl } from '../../components/Jobs/jobResults';
import {
  getJobOutcome,
  getJobTitle,
  getJobTypeConfig,
} from '../../components/Jobs/jobTypeRegistry';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import type { useJobOperations } from '../../hooks/useJobOperations';
import { usePermissions } from '../../hooks/usePermissions';
import classes from './JobsTable.module.css';

type Operations = ReturnType<typeof useJobOperations>;
type BatchResult = NonNullable<Awaited<ReturnType<Operations['runBatch']>>>;
const actionLabels: Record<JobAction, string> = {
  archive: 'Archive',
  retry: 'Retry',
  cancel: 'Cancel',
};

function JobResult({ job, historyUrl }: { job: Job; historyUrl: string }) {
  const summary = jobResultSummary(job);
  return (
    <Stack gap={3}>
      {getJobOutcome(job) === 'running' && !job.nextAttemptAt && (
        <>
          <Text size="xs">
            {job.phase} · {Math.round(Number(job.progressPercent ?? 0))}%
          </Text>
          <Progress
            value={Number(job.progressPercent ?? 0)}
            size="xs"
            aria-label="Job progress"
          />
        </>
      )}
      {summary && <Text size="xs">{summary}</Text>}
      {job.isTerminal && (
        <Anchor
          component={Link}
          to={jobResultUrl(job)}
          state={{
            historyUrl,
          }}
          size="xs"
        >
          {job.jobType === 'upload' ? 'Import results' : 'View details'}
        </Anchor>
      )}
      {job.isArchived && (
        <Text
          size="xs"
          c="dimmed"
        >
          Archived
        </Text>
      )}
    </Stack>
  );
}

export const JobTableRow = memo(function JobTableRow({
  job,
  selected,
  toggle,
  operations,
  historyUrl,
}: {
  job: Job;
  selected: boolean;
  toggle: (id: string) => void;
  operations: Operations;
  historyUrl: string;
}) {
  const busy = operations.actionsPending;
  const created = job.createdAt ? new Date(job.createdAt) : null;
  return (
    <tr data-selected={selected || undefined}>
      <td>
        <Checkbox
          aria-label={`Select ${getJobTitle(job)}`}
          checked={selected}
          disabled={busy}
          onChange={() => toggle(job.id)}
        />
      </td>
      <td className={classes.job}>
        <Link
          className={classes.link}
          to={`/jobs/${job.id}`}
          state={{
            historyUrl: historyUrl,
          }}
        >
          {getJobTitle(job)}
        </Link>
        <Text
          size="xs"
          c="dimmed"
        >
          {getJobTypeConfig(job.jobType).label}
        </Text>
        <div className={classes.mobile}>
          <JobStatusBadge job={job} />
          <JobResult
            job={job}
            historyUrl={historyUrl}
          />
        </div>
      </td>
      <td className={classes.outcome}>
        <JobStatusBadge job={job} />
      </td>
      <td className={classes.result}>
        <JobResult
          job={job}
          historyUrl={historyUrl}
        />
      </td>
      <td className={classes.created}>
        {created ? (
          <time dateTime={job.createdAt}>
            {created.toLocaleDateString()}
            <Text
              component="span"
              display="block"
              size="xs"
              c="dimmed"
            >
              {created.toLocaleTimeString()}
            </Text>
          </time>
        ) : (
          '—'
        )}
      </td>
      <td className={classes.duration}>{formatJobDuration(job)}</td>
      <td>
        <JobActions
          job={job}
          {...operations}
        />
      </td>
    </tr>
  );
});

export function JobsTable({
  jobs,
  operations,
  updatedAt,
}: {
  jobs: Job[];
  operations: Operations;
  updatedAt?: number;
}) {
  const location = useLocation();
  const { hasRole } = usePermissions();
  const manager = hasRole('Manager');
  const admin = hasRole('Admin');
  const selectPage = useRef<HTMLInputElement>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmation, setConfirmation] = useState<JobAction | null>(null);
  const [result, setResult] = useState<BatchResult | null>(null);
  const selected = useMemo(
    () => jobs.filter((job) => selectedIds.has(job.id)),
    [
      jobs,
      selectedIds,
    ],
  );
  const busy = operations.actionsPending;
  const counts = useMemo(() => {
    const result = {
      archive: 0,
      retry: 0,
      cancel: 0,
    };
    for (const job of selected)
      for (const action of [
        'archive',
        'retry',
        'cancel',
      ] as const) {
        if (canPerformJobAction(job, action, manager, admin)) result[action]++;
      }
    return result;
  }, [
    selected,
    manager,
    admin,
  ]);
  const toggle = useCallback(
    (id: string) =>
      setSelectedIds((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );
  const run = async () => {
    if (!confirmation || busy) return;
    const outcome = await operations.runBatch(selected, confirmation, manager);
    if (outcome) {
      setResult(outcome);
      setSelectedIds(new Set(outcome.failed.map((job) => job.id)));
      setConfirmation(null);
    }
  };
  return (
    <Stack
      gap="sm"
      className={classes.container}
    >
      <section
        className={classes.toolbar}
        aria-label={selected.length ? 'Selection actions' : 'Job count'}
      >
        <Group
          gap="sm"
          wrap="nowrap"
        >
          <Text
            size="sm"
            role="status"
            className={classes.count}
          >
            {selected.length
              ? `${selected.length} selected`
              : `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} on this page`}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            className={classes.updated}
          >
            {updatedAt ? `Updated ${new Date(updatedAt).toLocaleTimeString()}` : ''}
          </Text>
        </Group>
        {selected.length > 0 && (
          <Group
            gap={4}
            wrap="nowrap"
          >
            {Object.values(counts).some(Boolean) ? (
              <Menu
                position="bottom-end"
                shadow="md"
                width={230}
              >
                <Menu.Target>
                  <Button
                    {...workspaceActionProps}
                    variant="light"
                    size="xs"
                    disabled={busy}
                    rightSection={<IconChevronDown size={14} />}
                  >
                    Actions
                  </Button>
                </Menu.Target>
                <Menu.Dropdown>
                  {(
                    [
                      'archive',
                      'retry',
                      'cancel',
                    ] as const
                  ).map(
                    (action) =>
                      counts[action] > 0 && (
                        <Menu.Item
                          key={action}
                          color={action === 'cancel' ? 'red' : undefined}
                          onClick={() => setConfirmation(action)}
                        >
                          {actionLabels[action]} selected ({counts[action]})
                        </Menu.Item>
                      ),
                  )}
                </Menu.Dropdown>
              </Menu>
            ) : (
              <Text
                size="xs"
                c="dimmed"
              >
                No available actions
              </Text>
            )}
            <ActionIcon
              aria-label="Clear selection"
              variant="subtle"
              color="gray"
              disabled={busy}
              onClick={() => {
                setSelectedIds(new Set());
                selectPage.current?.focus();
              }}
            >
              <IconX size={16} />
            </ActionIcon>
          </Group>
        )}
      </section>
      {result && (
        <Alert
          title={`${actionLabels[result.action]} results`}
          color={result.failed.length ? 'orange' : 'teal'}
          withCloseButton
          onClose={() => setResult(null)}
        >
          <Text size="sm">
            {result.succeeded} succeeded · {result.skipped} skipped · {result.failed.length} failed.
          </Text>
          {result.skipped > 0 && (
            <Text size="xs">
              Skipped jobs were ineligible or had no retryable failures remaining.
            </Text>
          )}
          {result.failed.length > 0 && (
            <>
              <Text size="sm">
                These jobs could not be updated. Inspect their current state before trying again.
              </Text>
              <ul>
                {result.failed.map((job) => (
                  <li key={job.id}>
                    <Link
                      to={`/jobs/${job.id}`}
                      state={{
                        historyUrl: location.pathname + location.search,
                      }}
                    >
                      {getJobTitle(job)}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Alert>
      )}
      {jobs.length === 0 ? (
        <EmptyState
          title="No matching jobs"
          description="Try another outcome, date range, or history filter."
        />
      ) : (
        <table
          className={classes.table}
          aria-label="Job history"
        >
          <thead>
            <tr>
              <th className={classes.selection}>
                <Checkbox
                  ref={selectPage}
                  aria-label="Select this page"
                  disabled={busy || !jobs.length}
                  checked={!!jobs.length && selected.length === jobs.length}
                  indeterminate={selected.length > 0 && selected.length < jobs.length}
                  onChange={(event) =>
                    setSelectedIds(
                      event.currentTarget.checked ? new Set(jobs.map((job) => job.id)) : new Set(),
                    )
                  }
                />
              </th>
              <th>Job</th>
              <th className={classes.outcome}>Outcome</th>
              <th className={classes.result}>Progress / result</th>
              <th className={classes.created}>Created</th>
              <th className={classes.duration}>Duration</th>
              <th className={classes.actions}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <JobTableRow
                key={job.id}
                job={job}
                selected={selectedIds.has(job.id)}
                toggle={toggle}
                operations={operations}
                historyUrl={location.pathname + location.search}
              />
            ))}
          </tbody>
        </table>
      )}
      <Modal
        opened={confirmation !== null}
        onClose={() => {
          if (!busy) setConfirmation(null);
        }}
        title={confirmation ? `${actionLabels[confirmation]} selected jobs` : ''}
        closeOnClickOutside={!busy}
        closeOnEscape={!busy}
        withCloseButton={!busy}
      >
        {confirmation && (
          <Stack>
            <Text>
              {counts[confirmation]} eligible {counts[confirmation] === 1 ? 'job' : 'jobs'} will be
              updated. {selected.length - counts[confirmation]} selected{' '}
              {selected.length - counts[confirmation] === 1 ? 'job' : 'jobs'} will be skipped.
            </Text>
            {confirmation === 'archive' && (
              <Text size="sm">
                Archived records remain accessible in history until scheduled deletion, 30 days
                after archival.
              </Text>
            )}
            {confirmation === 'cancel' && (
              <Text size="sm">
                Cancellation is requested for selected active jobs. Media jobs remain active until
                their work stops safely. Completed work is not undone.
              </Text>
            )}
            {confirmation === 'retry' && (
              <Text size="sm">
                Retryable enrichment failures are queued again. Disc convergence retries use each
                disc's current retained source.
              </Text>
            )}
            <Group justify="flex-end">
              <Button
                variant="default"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                Keep selection
              </Button>
              <Button
                {...workspaceActionProps}
                color={confirmation === 'cancel' ? 'red' : 'teal'}
                loading={busy}
                disabled={!counts[confirmation]}
                onClick={() => void run()}
              >
                Confirm {actionLabels[confirmation].toLowerCase()}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
