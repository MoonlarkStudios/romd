import {
  Alert,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import type {
  LibraryPreviewStats,
  LibraryPreviewStatsView,
  LibraryPreviewTitle,
} from '@romd/admin-api-client';
import { type PreviewDevice, previewDevices, type ShelfCollection } from '@romd/consumer-ui';
import { IconRefresh } from '@tabler/icons-react';
import { type PreviewGroup, useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import { PreviewDeviceSwitcher, usePreviewDevice } from '../Title/preview/PreviewDeviceSwitcher';
import { SectionTabs } from '../Workspace/SectionTabs';
import workspace from '../Workspace/Workspace.module.css';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import { AudienceGames, PreviewChanges } from './AudienceGames';
import classes from './AudiencePreview.module.css';
import { AudienceHome, Directory, PreviewLoading } from './AudienceShelves';
import { type PreviewNavigation, usePreviewNavigation } from './previewNavigation';

interface PreviewProps {
  libraryId: string;
  defaultMode: LibraryPreviewStatsView;
  /** A collection workspace always previews its own shelf. */
  collectionId?: string;
  onInspect: (title: LibraryPreviewTitle) => void;
  onReview: () => void;
  onEditShelves?: () => void;
}

export function AudiencePreview(props: PreviewProps) {
  const nav = usePreviewNavigation(props.defaultMode, props.collectionId);
  const view = nav.mode === 'Live' ? 'Live' : 'Draft';
  const stats = useLibraryPreviewStats(props.libraryId, view);
  const unpublished = stats.data?.liveCount === null;
  const device = usePreviewDevice();
  const showDevice = nav.mode !== 'Changes' && (!nav.filter || nav.filter === 'Draft');
  const heading = (
    <Title
      order={2}
      className={workspace.sectionHeading}
    >
      Audience shelves and games
    </Title>
  );
  return (
    <Stack
      gap="md"
      ref={device.ref}
      className={classes.preview}
      miw={0}
    >
      {props.collectionId ? heading : <VisuallyHidden component="div">{heading}</VisuallyHidden>}
      <div className={classes.toolbar}>
        <Group gap="sm">
          <SegmentedControl
            size="xs"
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
          {unpublished && (
            <Text
              size="sm"
              c="dimmed"
            >
              Not published
            </Text>
          )}
        </Group>
        {showDevice && (
          <PreviewDeviceSwitcher
            value={device.device}
            onChange={device.choose}
          />
        )}
        {stats.data && !stats.isError && !stats.expired && (
          <Group
            gap="xs"
            className={classes.refresh}
          >
            <Text
              size="sm"
              c="dimmed"
            >
              Checked{' '}
              <time
                dateTime={stats.data.checkedAt}
                title={new Date(stats.data.checkedAt).toLocaleString()}
              >
                {new Date(stats.data.checkedAt).toLocaleTimeString(undefined, {
                  timeStyle: 'short',
                })}
              </time>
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
        )}
      </div>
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
      ) : view === 'Live' && unpublished ? (
        <Alert>Choose Draft to preview this library before its first publication.</Alert>
      ) : (
        <PreviewContent
          {...props}
          device={device.device}
          stats={stats.data}
          group={stats.group}
          nav={nav}
        />
      )}
    </Stack>
  );
}

function shelfGuidance(
  section: PreviewNavigation['section'],
  shelves: ShelfCollection[],
  visible: ShelfCollection[],
) {
  if (section === 'collections' && !visible.length)
    return shelves.length
      ? 'These shelves have no games this audience can see.'
      : 'Add a shelf to show a collection here.';
  if (section !== 'home' || visible.some((item) => item.isFeatured)) return;
  if (shelves.some((item) => item.isFeatured))
    return 'Starred shelves have no games this audience can see.';
  if (visible.length) return 'Star a shelf to feature it on Home.';
  return shelves.length
    ? 'Shelves need visible games and a star to appear on Home.'
    : 'Add a shelf and star it to feature it on Home.';
}

function PreviewContent({
  device,
  stats,
  group,
  nav,
  collectionId,
  onEditShelves,
  onReview,
  onInspect,
}: PreviewProps & {
  device: PreviewDevice;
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
  const screen = previewDevices[device];
  const reviewing = !!nav.filter && nav.filter !== 'Draft';

  const guidance =
    nav.mode === 'Draft' && !collectionId && shelfGuidance(nav.section, shelves, visible);

  return (
    <>
      {onEditShelves && guidance && (
        <Group
          gap="xs"
          justify="center"
        >
          <Text
            size="sm"
            c="dimmed"
          >
            {guidance}
          </Text>
          <Button
            {...workspaceActionProps}
            variant="light"
            size="compact-sm"
            onClick={onEditShelves}
          >
            Edit shelves
          </Button>
        </Group>
      )}
      <section
        className={classes.window}
        style={{
          maxWidth: reviewing ? undefined : screen.width,
        }}
        aria-label={collectionId ? 'Collection preview' : 'Library preview'}
      >
        {!collectionId && (
          <div className={classes.browserBar}>
            <div
              aria-hidden
              className={classes.dots}
            >
              <span />
            </div>
            <SectionTabs
              label="Audience content"
              current={nav.section === 'shelf' ? 'collections' : nav.section}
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
              ]}
            />
            <Text
              className={classes.resolution}
              size="xs"
              c="dimmed"
            >
              {reviewing ? 'Review' : `${screen.width} px wide`}
            </Text>
          </div>
        )}
        {nav.section === 'home' ? (
          <AudienceHome
            device={device}
            group={group}
            visible={visible}
            nav={nav}
          />
        ) : nav.section === 'collections' ? (
          <Directory
            device={device}
            visible={visible}
            nav={nav}
          />
        ) : (
          <AudienceGames
            key={nav.shelf ?? nav.section}
            device={device}
            group={group}
            nav={nav}
            shelf={shelf}
            onInspect={onInspect}
            total={current?.totalCount}
            collectionWorkspace={!!collectionId}
          />
        )}
      </section>
    </>
  );
}
