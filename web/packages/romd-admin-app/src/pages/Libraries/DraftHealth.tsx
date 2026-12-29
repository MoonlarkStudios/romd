import { Alert, Button, Group, Stack, Text, Title } from '@mantine/core';
import type { LibraryPreviewStats, LibraryPreviewView } from '@romd/admin-api-client';
import { Link, useLocation, useSearchParams } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import classes from './Libraries.module.css';
import { exclusionReasons } from './libraryEvaluation';
import { previewPath } from './libraryNavigation';

export function DraftHealth({ libraryId }: { libraryId: string }) {
  const stats = useLibraryPreviewStats(libraryId);
  const [params] = useSearchParams();
  const { state } = useLocation();
  return (
    <Stack
      gap="sm"
      className={classes.panel}
    >
      <Group justify="space-between">
        <div>
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            Draft health
          </Title>
          <Text
            c="dimmed"
            size="sm"
            role="status"
          >
            {stats.isFetching
              ? 'Checking saved rules…'
              : stats.isError || !stats.data
                ? 'Draft counts unavailable'
                : `Saved rules checked ${new Date(stats.data.checkedAt).toLocaleString()}`}
          </Text>
        </div>
        <Group gap="xs">
          <Button
            {...workspaceActionProps}
            variant="subtle"
            onClick={stats.refresh}
            loading={stats.isFetching}
          >
            Refresh
          </Button>
          <Button
            {...workspaceActionProps}
            variant="light"
            component={Link}
            to={previewPath(params, {
              mode: 'Draft',
            })}
            state={state}
            id="preview-draft"
          >
            Preview draft
          </Button>
        </Group>
      </Group>
      {stats.isError ? (
        <Alert color="red">{stats.error.message}</Alert>
      ) : (
        stats.data && <HealthMetrics stats={stats.data} />
      )}
    </Stack>
  );
}

function HealthMetrics({ stats }: { stats: LibraryPreviewStats }) {
  const [params] = useSearchParams();
  const { state } = useLocation();
  const d = stats.draft;
  if (!d) return null;
  const games: [
    LibraryPreviewView,
    string,
    number,
  ][] = [
    [
      'Selected',
      'Selected games',
      d.selectedCount,
    ],
    [
      'Draft',
      'Visible owned games',
      d.visibleCount,
    ],
    [
      'Playable',
      'Owned and playable',
      d.playableCount,
    ],
    [
      'Incomplete',
      'Incomplete',
      d.incompleteCount,
    ],
    [
      'Hidden',
      'Hidden games',
      d.hiddenCount,
    ],
    [
      'Untracked',
      'Untracked',
      d.untrackedCount,
    ],
    [
      'Uncovered',
      'Without a shelf',
      d.uncoveredCount,
    ],
    [
      'Overlap',
      'On multiple shelves',
      d.overlapCount,
    ],
    [
      'Added',
      'Added',
      d.addedCount,
    ],
    [
      'Removed',
      'Removed',
      d.removedCount,
    ],
  ];
  const shelves: [
    string,
    string,
    number,
  ][] = [
    [
      'all',
      'Attached collections',
      stats.collections.length,
    ],
    [
      'featured',
      'Visible featured',
      d.visibleFeaturedCount,
    ],
    [
      'empty',
      'Empty in draft',
      d.emptyCollectionCount,
    ],
    [
      'new',
      'Newly visible',
      d.newlyVisibleCollectionCount,
    ],
    [
      'emptied',
      'Becoming empty',
      d.emptiedCollectionCount,
    ],
  ];
  const metric = (key: string, label: string, value: number, to: string) => (
    <Link
      key={key}
      id={`health-${key}`}
      className={classes.healthMetric}
      to={to}
      state={state}
    >
      {label} <strong>{value.toLocaleString()}</strong>
    </Link>
  );
  return (
    <>
      <div className={classes.healthMetrics}>
        {games.map(([filter, label, count]) =>
          metric(
            filter,
            label,
            count,
            previewPath(
              params,
              filter === 'Added' || filter === 'Removed'
                ? {
                    mode: 'Changes',
                    filter,
                  }
                : {
                    mode: 'Draft',
                    section: 'games',
                    filter,
                  },
            ),
          ),
        )}
        {shelves.map(([placements, label, count]) =>
          metric(
            placements,
            label,
            count,
            previewPath(params, {
              tab: 'collections',
              placements,
            }),
          ),
        )}
      </div>
      {d.hiddenReasons.length > 0 && (
        <div>
          <Text
            size="sm"
            fw={600}
          >
            Why games are hidden
          </Text>
          {d.hiddenReasons.map(({ reason, count }) =>
            metric(
              `reason-${reason}`,
              exclusionReasons[reason] ?? reason,
              count,
              previewPath(params, {
                mode: 'Draft',
                section: 'games',
                filter: 'Hidden',
                reason,
              }),
            ),
          )}
        </div>
      )}
    </>
  );
}
