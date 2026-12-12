import { Badge, Button, Group, Skeleton, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import {
  IconAlertTriangle,
  IconBarrierBlock,
  IconBook,
  IconChevronRight,
  IconCircleCheck,
  IconDeviceGamepad2,
  IconFileUnknown,
  IconLibrary,
  IconRoute,
} from '@tabler/icons-react';
import { Link } from 'react-router';
import workspace from '../../components/Workspace/Workspace.module.css';
import { publicationStatus } from '../Libraries/libraryRefresh';
import {
  groupSystemSubscriptions,
  systemNeedsAttention,
  systemSubscriptionStatus,
} from '../Systems/systemsListStatus';
import classes from './Dashboard.module.css';
import type { useOverview } from './useOverview';

type Overview = ReturnType<typeof useOverview>;
interface Issue {
  label: string;
  count: number;
  to: string;
  icon: typeof IconBook;
  more?: boolean;
  color?: string;
}
export function Attention({ model }: { model: Overview }) {
  const {
    health,
    deferred,
    partial,
    libraries,
    systems,
    subscriptions,
    unroutedDats,
    permissions,
    enrichmentCounts,
  } = model;
  const starter =
    model.assignedLibrary.data?.starterSetupComplete === false && health.data?.totalRoms === 0;
  const issues: Issue[] = [];
  const checks: [
    string,
    {
      isError: boolean;
      isPending: boolean;
      refetch: () => unknown;
    },
  ][] = [];
  function jobs(query: typeof partial, outcome: string, label: string, color: string) {
    checks.push([
      label,
      query,
    ]);
    if (query.isSuccess)
      issues.push({
        label,
        to: `/jobs?outcome=${outcome}`,
        count: query.data.items.length,
        more: query.data.hasNextPage,
        icon: IconAlertTriangle,
        color,
      });
  }
  checks.push([
    'File and job counts',
    health,
  ]);
  if (health.isSuccess)
    issues.push({
      label: 'Failed jobs',
      count: health.data.failedJobCount,
      to: '/jobs?outcome=failed',
      icon: IconAlertTriangle,
      color: 'red',
    });
  jobs(partial, 'partial', 'Jobs completed with errors', 'orange');
  if (permissions.canManageUsers)
    jobs(deferred, 'deferred&type=materialization', 'Deferred publications', 'orange');
  if (permissions.canUploadRoms) {
    if (health.isSuccess)
      issues.push(
        {
          label: 'Unidentified files',
          count: health.data.unidentifiedCount,
          to: '/roms?tab=all&status=unidentified',
          icon: IconFileUnknown,
        },
        {
          label: 'Files without a destination',
          count: health.data.unroutedCount,
          to: '/roms?tab=all&status=unrouted',
          icon: IconRoute,
        },
      );
  }
  if (permissions.canManageUsers) {
    checks.push(
      [
        'Systems',
        systems,
      ],
      [
        'Subscriptions',
        subscriptions,
      ],
      [
        'Libraries',
        libraries,
      ],
    );
    if (systems.isSuccess && subscriptions.isSuccess) {
      const bySystem = groupSystemSubscriptions(subscriptions.data);
      const count = systems.data.filter(
        (system) =>
          system.enabled &&
          systemNeedsAttention(system, systemSubscriptionStatus(bySystem.get(system.key) ?? [])),
      ).length;
      issues.push({
        label: 'Systems needing attention',
        count,
        to: '/systems?attention=1',
        icon: IconDeviceGamepad2,
      });
    }
    if (libraries.isSuccess) {
      const states = libraries.data.map(publicationStatus);
      const pendingLibraries = states.filter(
        (state) => state === 'Draft' || state === 'Unpublished changes',
      ).length;
      const onlyStarter =
        starter &&
        pendingLibraries === 1 &&
        libraries.data.some(
          (library) =>
            library.id === model.assignedLibrary.data?.id && publicationStatus(library) === 'Draft',
        );
      issues.push(
        {
          label: 'Invalid library rules',
          count: states.filter((state) => state === 'Needs attention').length,
          to: '/libraries?status=invalid',
          icon: IconLibrary,
          color: 'red',
        },
        {
          label: 'Libraries awaiting publication',
          count: onlyStarter ? 0 : pendingLibraries,
          to: '/libraries?status=unpublished',
          icon: IconLibrary,
          color: 'teal',
        },
      );
    }
  }
  if (permissions.canManageTitles) {
    checks.push([
      'Curation',
      enrichmentCounts,
    ]);
    checks.push([
      'Catalogs',
      unroutedDats,
    ]);
    if (unroutedDats.isSuccess)
      issues.push({
        label: 'Catalogs without a system',
        icon: IconRoute,
        count: unroutedDats.data.items.length,
        more: unroutedDats.data.hasNextPage,
        to: '/roms?tab=attention',
      });
    if (enrichmentCounts.isSuccess)
      issues.push(
        {
          label: 'Blocked titles',
          count: enrichmentCounts.data.blocked,
          to: '/catalog?view=review&state=Blocked',
          icon: IconBarrierBlock,
        },
        {
          label: 'Titles needing review',
          count: enrichmentCounts.data.needsReview,
          to: '/catalog?view=review&state=NeedsReview',
          icon: IconBook,
          color: 'teal',
        },
      );
  }
  const pending = checks.some(([, query]) => query.isPending);
  const errors = checks.filter(([, query]) => query.isError);
  const rows = issues.filter((issue) => issue.count > 0);
  if (starter && !rows.length && !errors.length && !pending) return null;
  return (
    <Stack
      className={workspace.panel}
      gap="xs"
      component="section"
      aria-labelledby="dashboard-attention"
    >
      <Title
        order={2}
        className={workspace.sectionHeading}
        id="dashboard-attention"
      >
        Needs attention
      </Title>
      {rows.length > 0 && (
        <ul className={classes.queue}>
          {rows.map(({ label, to, count, more, icon: Icon, color = 'orange' }) => (
            <li key={to}>
              <Link
                to={to}
                className={classes.issue}
                aria-label={`Review ${label.toLowerCase()}`}
                aria-describedby={`count-${label.replaceAll(' ', '-')}`}
              >
                <ThemeIcon
                  size="md"
                  color={color}
                  variant="light"
                  aria-hidden
                >
                  <Icon size={17} />
                </ThemeIcon>
                <Text
                  className={classes.issueLabel}
                  size="sm"
                >
                  {label}
                </Text>
                <Badge
                  id={`count-${label.replaceAll(' ', '-')}`}
                  variant="light"
                  color={color}
                  size="md"
                >
                  {count.toLocaleString()}
                  {more ? '+' : ''}
                </Badge>
                <IconChevronRight
                  size={16}
                  color="var(--mantine-color-dimmed)"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {pending && <Skeleton height={34} />}
      {errors.length > 0 && (
        <Group
          justify="space-between"
          gap="xs"
        >
          <Text
            size="sm"
            c="orange"
            role="alert"
          >
            Unavailable — {errors.map(([name]) => name).join(', ')}
          </Text>
          <Button
            size="compact-sm"
            variant="light"
            onClick={() => void Promise.allSettled(errors.map(([, query]) => query.refetch()))}
          >
            Retry checks
          </Button>
        </Group>
      )}
      {!pending && !errors.length && !rows.length && (
        <Group
          gap="xs"
          py="xs"
        >
          <IconCircleCheck
            color="var(--mantine-primary-color-filled)"
            size={19}
          />
          <Text size="sm">No outstanding items</Text>
        </Group>
      )}
    </Stack>
  );
}
