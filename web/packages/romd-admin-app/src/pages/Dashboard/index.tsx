import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  Stack,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import type { EnrichmentWorkbenchCounts } from '@romd/admin-api-client';
import { IconExternalLink, IconRefresh, IconUpload } from '@tabler/icons-react';
import { Link } from 'react-router';
import { type TitleStatus, titleStatusLabels } from '../../components/Title/enrichmentPresentation';
import workspace from '../../components/Workspace/Workspace.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { Attention } from './Attention';
import { Capacity } from './Capacity';
import { CollectionProgress } from './CollectionProgress';
import classes from './Dashboard.module.css';
import { FirstLibrary } from './FirstLibrary';
import { OverviewJobs } from './OverviewJobs';
import { OverviewSection } from './OverviewSection';
import { Quality } from './Quality';
import { useOverview } from './useOverview';

/** Workspace views in chip order; Settled is deliberately not counted here. */
const enrichmentViews: {
  status: Exclude<TitleStatus, 'Settled'>;
  count: keyof EnrichmentWorkbenchCounts;
}[] = [
  {
    status: 'NeedsReview',
    count: 'needsReview',
  },
  {
    status: 'Blocked',
    count: 'blocked',
  },
  {
    status: 'Processing',
    count: 'processing',
  },
  {
    status: 'Automatic',
    count: 'automatic',
  },
];

export function Dashboard() {
  const model = useOverview();
  const {
    health,
    systems,
    enrichment,
    collection,
    running,
    queued,
    audit,
    permissions,
    consumerPortalUrl,
    assignedLibrary,
  } = model;
  const starter =
    assignedLibrary.data?.starterSetupComplete === false ? assignedLibrary.data : undefined;

  // Independent snapshots can briefly contain the same job as it starts running.
  const active = running.isSuccess ? running.data.items : [];
  const waiting = queued.isSuccess ? queued.data.items : [];
  const jobs = [
    ...active,
    ...waiting.filter((job) => !active.some((item) => item.id === job.id)),
  ];
  const hasJobs = jobs.length > 0;
  const showProgress =
    !starter || collection.isError || !!Number(collection.data?.trackedTitleCount);
  return (
    <Stack
      className={`${workspace.page} ${classes.dashboard}`}
      gap="md"
    >
      <Group
        className={workspace.hero}
        justify="space-between"
        gap="xs"
      >
        <Title
          order={1}
          className={workspace.heading}
        >
          Dashboard
        </Title>
        <Group
          gap="xs"
          className={classes.heroActions}
        >
          {consumerPortalUrl && !starter && (
            <Anchor
              component="a"
              href={consumerPortalUrl}
              size="sm"
              mr={4}
              aria-label="Open consumer portal"
            >
              <Group gap={5}>
                <span className={classes.portalLabel}>Open consumer portal</span>
                <span className={classes.portalCompact}>Consumer portal</span>
                <IconExternalLink size={15} />
              </Group>
            </Anchor>
          )}
          <Tooltip label="Refresh">
            <ActionIcon
              variant="default"
              size="lg"
              aria-label="Refresh"
              loading={model.refreshing}
              onClick={() => void model.refresh()}
            >
              <IconRefresh size={17} />
            </ActionIcon>
          </Tooltip>
          {permissions.canUploadRoms && (!starter || systems.isError || health.isError) && (
            <Button
              component={Link}
              to="/roms/import"
              {...workspaceActionProps}
              leftSection={<IconUpload size={16} />}
            >
              Import files
            </Button>
          )}
        </Group>
      </Group>
      {starter && systems.isSuccess && health.isSuccess && (
        <FirstLibrary
          library={starter}
          health={health.data}
          systems={systems.data}
        />
      )}
      {assignedLibrary.isError && (
        <Alert color="orange">
          Your assigned library could not be loaded.{' '}
          <Button
            variant="subtle"
            size="compact-sm"
            onClick={() => void assignedLibrary.refetch()}
          >
            Retry library
          </Button>
        </Alert>
      )}
      <div className={classes.overview}>
        <Attention model={model} />
        {(!starter ||
          hasJobs ||
          running.isError ||
          queued.isError ||
          health.data?.totalRoms !== 0) && (
          <Stack
            className={workspace.panel}
            gap="sm"
          >
            <Group justify="space-between">
              <Title
                order={2}
                className={workspace.sectionHeading}
              >
                Background jobs
              </Title>
              <Anchor
                component={Link}
                to="/jobs"
                size="sm"
              >
                All jobs
              </Anchor>
            </Group>
            <Group gap="lg">
              {[
                {
                  query: running,
                  outcome: 'running',
                  name: 'Running',
                },
                {
                  query: queued,
                  outcome: 'queued',
                  name: 'Queued',
                },
              ].map(({ query, outcome, name }) =>
                query.isError ? (
                  <Button
                    key={outcome}
                    color="red"
                    variant="subtle"
                    size="compact-sm"
                    onClick={() => void query.refetch()}
                  >
                    {name} unavailable
                  </Button>
                ) : (
                  <Anchor
                    component={Link}
                    key={outcome}
                    to={`/jobs?outcome=${outcome}`}
                    size="sm"
                  >
                    {name} · {query.isPending ? '…' : query.data.items.length}
                    {query.data?.hasNextPage ? '+' : ''}
                  </Anchor>
                ),
              )}
            </Group>
            {hasJobs ? (
              <OverviewJobs jobs={jobs.slice(0, 3)} />
            ) : (
              running.isSuccess &&
              queued.isSuccess && (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  No jobs are running.
                </Text>
              )
            )}
            {jobs.length > 3 && (
              <Text
                size="xs"
                c="dimmed"
              >
                Showing three jobs. Open a queue for the full list.
              </Text>
            )}
            {permissions.canManageUsers && <Capacity />}
          </Stack>
        )}
      </div>
      {showProgress && <CollectionProgress collection={collection} />}
      {permissions.canManageTitles && showProgress && <Curation model={model} />}
      {showProgress && <Quality enrichment={enrichment} />}
      {permissions.canManageUsers && (!starter || audit.isError || !!audit.data?.items.length) && (
        <OverviewSection
          title="Recent administrative changes"
          query={audit}
          action={
            <Anchor
              component={Link}
              to="/audit"
              size="sm"
            >
              Open audit log
            </Anchor>
          }
        >
          {audit.data?.items.length ? (
            <Stack gap="sm">
              {audit.data.items.slice(0, 5).map((item) => (
                <Group
                  key={item.id}
                  justify="space-between"
                  align="start"
                >
                  <div>
                    <Anchor
                      component={Link}
                      to={`/audit?type=${encodeURIComponent(item.targetType)}`}
                      size="sm"
                    >
                      {item.action}
                    </Anchor>
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {item.actorEmail ?? 'System or deleted account'} · {item.targetType}
                    </Text>
                  </div>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {new Date(item.occurredAt).toLocaleString()}
                  </Text>
                </Group>
              ))}
            </Stack>
          ) : (
            <Text
              size="sm"
              c="dimmed"
            >
              No administrative changes recorded yet.
            </Text>
          )}
        </OverviewSection>
      )}
    </Stack>
  );
}
function Curation({ model }: { model: ReturnType<typeof useOverview> }) {
  const counts = model.enrichmentCounts;
  const tracked = Number(counts.data?.total ?? 0);
  return (
    <OverviewSection
      title="Enrichment"
      query={counts}
      action={
        <Anchor
          component={Link}
          to="/catalog?view=review"
          size="sm"
        >
          Open review queue
        </Anchor>
      }
    >
      <div className={classes.metrics}>
        {enrichmentViews.map(({ status, count }) => (
          <Link
            key={status}
            className={classes.metric}
            aria-label={titleStatusLabels[status]}
            aria-describedby={`status-count-${status}`}
            to={`/catalog?view=review&state=${status}`}
          >
            <Text
              c="dimmed"
              className={classes.metricLabel}
              size="sm"
            >
              {titleStatusLabels[status]}
            </Text>
            <Text
              id={`status-count-${status}`}
              size="lg"
              fw={600}
            >
              {Number(counts.data?.[count] ?? 0).toLocaleString()}
            </Text>
          </Link>
        ))}
      </div>
      <Group gap="xs">
        <Text size="xs">
          {tracked.toLocaleString()} tracked {tracked === 1 ? 'title' : 'titles'}
        </Text>
        <Text
          size="xs"
          c="dimmed"
        >
          A title can appear in more than one count.
        </Text>
      </Group>
    </OverviewSection>
  );
}
