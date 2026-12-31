import { Alert, Button, Group, SegmentedControl, Stack, Text, Title } from '@mantine/core';
import type {
  LibraryPreviewStats,
  LibraryPreviewStatsView,
  LibraryPreviewTitle,
} from '@romd/admin-api-client';
import type { ShelfCollection } from '@romd/consumer-ui';
import { IconRefresh } from '@tabler/icons-react';
import { type PreviewGroup, useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import { SectionTabs } from '../Workspace/SectionTabs';
import workspace from '../Workspace/Workspace.module.css';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import { AudienceGames, PreviewChanges } from './AudienceGames';
import { AudienceHome, Directory, PreviewLoading } from './AudienceShelves';
import { type PreviewNavigation, usePreviewNavigation } from './previewNavigation';

interface PreviewProps {
  libraryId: string;
  defaultMode: LibraryPreviewStatsView;
  /** A collection workspace always previews its own shelf. */
  collectionId?: string;
  onInspect: (title: LibraryPreviewTitle) => void;
  onReview: () => void;
}

export function AudiencePreview(props: PreviewProps) {
  const nav = usePreviewNavigation(props.defaultMode, props.collectionId);
  const view = nav.mode === 'Live' ? 'Live' : 'Draft';
  const stats = useLibraryPreviewStats(props.libraryId, view);
  const unpublished = stats.data?.liveCount === null;
  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title
          order={2}
          className={workspace.sectionHeading}
        >
          Audience shelves and games
        </Title>
        <SegmentedControl
          aria-label="Preview mode"
          value={nav.mode}
          onChange={(mode) => {
            if (mode === 'Live' || mode === 'Draft' || mode === 'Changes') {
              nav.go({
                mode,
                filter: undefined,
                reason: undefined,
                search: undefined,
              });
            }
          }}
          data={[
            {
              value: 'Draft',
              label: 'Draft',
            },
            {
              value: 'Live',
              label: 'Live',
              disabled: unpublished,
            },
            {
              value: 'Changes',
              label: 'Changes',
            },
          ]}
        />
      </Group>
      {stats.isError || stats.expired ? (
        <Alert
          color="red"
          title={stats.expired ? 'The preview changed again' : `${view} preview unavailable`}
        >
          {stats.expired
            ? 'Library inputs or shelves changed. Refresh to check again.'
            : stats.error?.message}
          <Button
            {...workspaceActionProps}
            variant="subtle"
            onClick={stats.refresh}
          >
            Retry
          </Button>
        </Alert>
      ) : stats.isPending || stats.restarting ? (
        <PreviewLoading
          label={
            view === 'Draft' ? 'Calculating the saved draft…' : 'Loading the published library…'
          }
        />
      ) : (
        <>
          <Group
            justify="space-between"
            gap="xs"
          >
            <Text
              size="sm"
              c="dimmed"
            >
              {view === 'Draft' ? 'Saved rules' : 'Published games'}
              {' · '}Checked{' '}
              <time dateTime={stats.data.checkedAt}>
                {new Date(stats.data.checkedAt).toLocaleString(undefined, {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </time>
              {unpublished && (
                <>
                  {' '}
                  ·{' '}
                  <span
                    style={{
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Not published
                  </span>
                </>
              )}
            </Text>
            <Button
              {...workspaceActionProps}
              variant="subtle"
              size="compact-sm"
              leftSection={
                <IconRefresh
                  aria-hidden
                  size={15}
                />
              }
              loading={stats.isFetching}
              onClick={stats.refresh}
            >
              Refresh
            </Button>
          </Group>
          {view === 'Live' && unpublished ? (
            <Alert>Choose Draft to preview this library before its first publication.</Alert>
          ) : (
            <PreviewContent
              {...props}
              stats={stats.data}
              group={stats.group}
              nav={nav}
            />
          )}
        </>
      )}
    </Stack>
  );
}

function PreviewContent({
  stats,
  group,
  nav,
  collectionId,
  onReview,
  onInspect,
}: PreviewProps & {
  stats: LibraryPreviewStats;
  group: PreviewGroup;
  nav: PreviewNavigation;
}) {
  const current = stats.collections.find((item) => item.collectionId === nav.shelf);
  if (nav.section === 'shelf' && !current) {
    return (
      <Alert color="yellow">
        {nav.mode === 'Live'
          ? 'This shelf hasn’t been published in this library.'
          : 'This shelf is outside the current draft.'}
        {!collectionId && (
          <Button
            {...workspaceActionProps}
            variant="subtle"
            onClick={() =>
              nav.go({
                section: 'collections',
                shelf: undefined,
              })
            }
          >
            All collections
          </Button>
        )}
      </Alert>
    );
  }

  if (nav.mode === 'Changes') {
    return (
      <PreviewChanges
        stats={stats}
        current={current}
        nav={nav}
        group={group}
        onInspect={onInspect}
        onReview={onReview}
      />
    );
  }

  const shelves = stats.collections.map((item) => ({
    id: item.collectionId,
    name: item.name,
    coverUrl: item.coverUrl,
    description: item.description,
    isFeatured: item.isFeatured,
    itemCount: (nav.mode === 'Live' ? item.liveCount : item.draftCount) ?? 0,
  })) satisfies ShelfCollection[];
  const visible = shelves.filter((item) => item.itemCount > 0);
  const count = nav.mode === 'Live' ? stats.liveCount : stats.draft?.visibleCount;
  const shelf = shelves.find((item) => item.id === nav.shelf);

  return (
    <>
      {!collectionId && (
        <SectionTabs
          label="Audience content"
          current={nav.section}
          state={nav.state}
          items={[
            {
              id: 'home',
              label: 'Home',
              to: nav.sectionHref('home'),
            },
            {
              id: 'collections',
              label: 'Collections',
              count: visible.length,
              to: nav.sectionHref('collections'),
            },
            {
              id: 'games',
              label: 'Games',
              count: count ?? undefined,
              to: nav.sectionHref('games'),
            },
            ...(shelf
              ? [
                  {
                    id: 'shelf',
                    label: shelf.name,
                    count: shelf.itemCount,
                    to: nav.sectionHref('shelf', shelf.id),
                  },
                ]
              : []),
          ]}
        />
      )}
      {nav.section === 'home' ? (
        <AudienceHome
          group={group}
          visible={visible}
          nav={nav}
        />
      ) : nav.section === 'collections' ? (
        <Directory
          visible={visible}
          nav={nav}
        />
      ) : (
        <AudienceGames
          group={group}
          nav={nav}
          shelf={shelf}
          onInspect={onInspect}
          total={current?.totalCount}
          collectionWorkspace={!!collectionId}
        />
      )}
    </>
  );
}
