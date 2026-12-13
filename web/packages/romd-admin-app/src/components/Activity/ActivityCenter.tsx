import {
  Alert,
  Anchor,
  Badge,
  Button,
  Divider,
  Drawer,
  Group,
  Progress,
  Skeleton,
  Stack,
  Text,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import type { Job } from '@romd/admin-api-client';
import { IconActivity, IconAlertTriangle } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ACTIVE_JOB_LIMIT } from '../../hooks/api/jobCache';
import { useJobs } from '../../hooks/api/useJobs';
import { useConnectionStatus } from '../../hooks/realtime/JobSocketContext';
import { useJobOperations } from '../../hooks/useJobOperations';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import { JobActions } from '../Jobs/JobActions';
import { JobOperationFeedback } from '../Jobs/JobOperationFeedback';
import { JobStatusBadge } from '../Jobs/JobStatusBadge';
import { formatGroupRange, groupConsecutiveJobs, type JobGroup } from '../Jobs/jobGrouping';
import { jobResultSummary, jobResultUrl, needsJobAttention } from '../Jobs/jobResults';
import { getJobOutcome, getJobTitle } from '../Jobs/jobTypeRegistry';
import workspace from '../Workspace/Workspace.module.css';
import classes from './ActivityCenter.module.css';

const EARLIER_LIMIT = 8;
type Operations = ReturnType<typeof useJobOperations>;

export function ActivityCenter() {
  const [opened, setOpened] = useState(false);
  const close = () => setOpened(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const summaryId = useId();
  const query = useJobs();
  const connection = useConnectionStatus();
  const operations = useJobOperations(close);
  useKeyboardShortcuts([
    {
      key: 'j',
      meta: true,
      description: 'Toggle activity panel',
      action: () => setOpened((value) => !value),
    },
  ]);

  const jobs = query.data ?? [];
  const active = jobs.filter((job) => !job.isTerminal);
  const attention = jobs.filter(needsJobAttention);
  const visible = attention.filter((job) => !hidden.has(job.id));
  const hiddenCount = attention.length - visible.length;
  const earlier = groupConsecutiveJobs(
    jobs.filter((job) => job.isTerminal && !needsJobAttention(job)),
  ).slice(0, EARLIER_LIMIT);

  return (
    <>
      <Button
        aria-label="Activity"
        aria-describedby={summaryId}
        aria-expanded={opened}
        variant="subtle"
        color="gray"
        px="xs"
        onClick={() => setOpened(true)}
      >
        <Group
          component="span"
          gap={6}
          wrap="nowrap"
        >
          <IconActivity
            size={19}
            color={visible.length ? 'var(--mantine-color-orange-light-color)' : undefined}
          />
          <Text
            component="span"
            size="sm"
            visibleFrom="sm"
          >
            Activity
          </Text>
          {active.length > 0 && (
            <Badge
              component="span"
              size="sm"
              variant="light"
              color="blue"
              visibleFrom="md"
            >
              {active.length} active
            </Badge>
          )}
          {visible.length > 0 && (
            <Badge
              component="span"
              size="sm"
              variant="light"
              color="orange"
              className={classes.exceptionCount}
              aria-hidden
              leftSection={<IconAlertTriangle size={12} />}
            >
              {visible.length}
            </Badge>
          )}
        </Group>
      </Button>
      <VisuallyHidden id={summaryId}>
        {query.isPending
          ? 'Loading recent activity'
          : query.isError
            ? 'Activity unavailable'
            : `${active.length} active, ${visible.length} ${visible.length === 1 ? 'needs' : 'need'} attention in recent jobs`}
      </VisuallyHidden>
      <Drawer
        opened={opened}
        onClose={close}
        position="right"
        size="md"
        title="Activity"
      >
        <Stack gap="md">
          <Group
            justify="space-between"
            gap="xs"
          >
            <Text
              size="xs"
              c="dimmed"
            >
              Latest {ACTIVE_JOB_LIMIT} unarchived jobs ·{' '}
              {connection === 'connected' ? 'Live' : 'Polling for updates'}
            </Text>
            <Anchor
              component={Link}
              to="/jobs?archive=all"
              size="sm"
              onClick={close}
            >
              Full history
            </Anchor>
          </Group>
          <JobOperationFeedback
            operations={operations}
            onFollow={close}
          />
          {query.isError && (
            <Alert
              color="red"
              title={query.data ? 'Could not refresh activity' : 'Could not load activity'}
            >
              {query.data && 'Showing the last available jobs. '}
              <Button
                size="compact-sm"
                variant="subtle"
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            </Alert>
          )}
          {query.isPending ? (
            <Skeleton
              height={84}
              aria-label="Loading activity"
            />
          ) : !query.isError && !jobs.length ? (
            <Text
              size="sm"
              c="dimmed"
            >
              No recent activity.
            </Text>
          ) : null}
          {attention.length > 0 && (
            <Stack gap="sm">
              <Group justify="space-between">
                <Title
                  order={3}
                  className={workspace.sectionHeading}
                >
                  Needs attention
                </Title>
                {hiddenCount > 0 && (
                  <Button
                    size="compact-sm"
                    variant="subtle"
                    onClick={() => setHidden(new Set())}
                  >
                    Show {hiddenCount} hidden
                  </Button>
                )}
              </Group>
              {visible.map((job) => (
                <ActivityRow
                  key={job.id}
                  job={job}
                  operations={operations}
                  close={close}
                  hide={() =>
                    setHidden(
                      new Set([
                        ...hidden,
                        job.id,
                      ]),
                    )
                  }
                />
              ))}
            </Stack>
          )}
          {active.length > 0 && (
            <Stack gap="sm">
              <Title
                order={3}
                className={workspace.sectionHeading}
              >
                In progress
              </Title>
              {active.map((job) => (
                <ActivityRow
                  key={job.id}
                  job={job}
                  operations={operations}
                  close={close}
                />
              ))}
            </Stack>
          )}
          {earlier.length > 0 && (
            <Stack gap="xs">
              <Title
                order={3}
                className={workspace.sectionHeading}
              >
                Earlier
              </Title>
              {earlier.map((group) => (
                <EarlierRow
                  key={group.jobs[0].id}
                  group={group}
                  close={close}
                  operations={operations}
                />
              ))}
            </Stack>
          )}
        </Stack>
      </Drawer>
    </>
  );
}

function ActivityRow({
  job,
  operations,
  close,
  hide,
}: {
  job: Job;
  operations: Operations;
  close: () => void;
  hide?: () => void;
}) {
  const progress = Number(job.progressPercent ?? 0);
  const summary = jobResultSummary(job);
  const deferral =
    job.nextAttemptAt && job.errors?.find((error) => error.item === 'deferral')?.message;
  const title = getJobTitle(job);
  return (
    <Stack
      gap={6}
      role="group"
      aria-label={title}
      style={{
        overflowWrap: 'anywhere',
      }}
    >
      <Divider />
      <Group
        justify="space-between"
        gap="xs"
      >
        <Anchor
          component={Link}
          to={jobResultUrl(job)}
          size="sm"
          fw={500}
          onClick={close}
        >
          {title}
        </Anchor>
        <JobStatusBadge job={job} />
      </Group>
      {!job.isTerminal &&
        (job.nextAttemptAt ? (
          <Text size="xs">Retry scheduled</Text>
        ) : getJobOutcome(job) === 'running' ? (
          <Stack gap={4}>
            <Progress
              value={progress}
              size="sm"
              aria-label={`Progress for ${title}`}
            />
            <Text
              size="xs"
              c="dimmed"
            >
              {job.phase} · {progress}%
            </Text>
          </Stack>
        ) : null)}
      {summary && <Text size="sm">{summary}</Text>}
      {deferral && (
        <Text
          size="xs"
          c="dimmed"
        >
          {deferral}
        </Text>
      )}
      <Group gap="xs">
        <JobActions
          job={job}
          inline
          {...operations}
        />
        {hide && (
          <Button
            variant="subtle"
            color="gray"
            size="compact-xs"
            disabled={operations.actionsPending}
            onClick={hide}
          >
            Hide until reload
          </Button>
        )}
      </Group>
    </Stack>
  );
}

function EarlierRow({
  group,
  close,
  operations,
}: {
  group: JobGroup;
  close: () => void;
  operations: Operations;
}) {
  const lead = group.jobs[0];
  const count = group.jobs.length;
  const [expanded, setExpanded] = useState(false);
  return (
    <Stack gap={4}>
      <Divider />
      {count > 1 && (
        <Button
          variant="subtle"
          w="fit-content"
          size="compact-xs"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? 'Show latest only' : `Show all ${count} jobs`}
        </Button>
      )}
      {(expanded
        ? group.jobs
        : [
            lead,
          ]
      ).map((job) => (
        <Group
          key={job.id}
          justify="space-between"
          gap={6}
          wrap="nowrap"
        >
          <Stack
            gap={3}
            style={{
              minWidth: 0,
              overflowWrap: 'anywhere',
            }}
          >
            <Anchor
              component={Link}
              to={jobResultUrl(job)}
              size="sm"
              onClick={close}
            >
              {getJobTitle(job)}
            </Anchor>
            {job.jobType === 'upload' && (
              <Text
                size="xs"
                c={job.romsRejected ? 'orange' : undefined}
              >
                {jobResultSummary(job)}
              </Text>
            )}
            <Text
              size="xs"
              c="dimmed"
            >
              {formatGroupRange(
                expanded
                  ? [
                      job,
                    ]
                  : group.jobs,
              )}
            </Text>
          </Stack>
          <Group
            gap={4}
            wrap="nowrap"
          >
            <JobStatusBadge job={job} />
            <JobActions
              job={job}
              {...operations}
            />
          </Group>
        </Group>
      ))}
    </Stack>
  );
}
