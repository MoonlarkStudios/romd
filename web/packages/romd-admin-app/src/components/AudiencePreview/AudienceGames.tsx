import {
  Alert,
  Button,
  Group,
  NativeSelect,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type {
  LibraryPreviewCollection,
  LibraryPreviewStats,
  LibraryPreviewTitle,
  LibraryPreviewView,
} from '@romd/admin-api-client';
import {
  GamesGrid,
  OrderedShelf,
  type PreviewDevice,
  type ShelfCollection,
} from '@romd/consumer-ui';
import { IconSearch } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { type PreviewGroup, useLibraryPreviewTitles } from '../../hooks/api/useLibraryPreview';
import { exclusionReasons } from '../../pages/Libraries/libraryEvaluation';
import { GameCover } from '../GameCover';
import workspace from '../Workspace/Workspace.module.css';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './AudiencePreview.module.css';
import { PreviewLoading, PreviewScreen } from './AudienceShelves';
import { gameFilters, type PreviewNavigation } from './previewNavigation';

interface GameQuery {
  group: PreviewGroup;
  nav: PreviewNavigation;
  onInspect: (title: LibraryPreviewTitle) => void;
}

function GameRows({
  items,
  onInspect,
}: Pick<GameQuery, 'onInspect'> & {
  items: LibraryPreviewTitle[];
}) {
  return (
    <ul className={classes.rows}>
      {items.map((game) => {
        const hidden = !!game.reason || game.isOwned === false || game.isEligible === false;
        const explanation = game.reason
          ? (exclusionReasons[game.reason] ?? game.reason)
          : hidden
            ? 'No qualifying owned release'
            : game.isPlayable === false
              ? 'Incomplete files'
              : undefined;
        const action = hidden ? 'Why hidden?' : 'Inspect';
        return (
          <li key={game.id}>
            <GameCover url={game.coverUrl} />
            <div>
              <Text
                size="sm"
                fw={600}
              >
                {game.name}
              </Text>
              <Text
                size="xs"
                c="dimmed"
              >
                {[
                  game.platformName,
                  game.isTracked === false && game.reason !== 'Untracked' && 'Untracked',
                  explanation,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </div>
            <Button
              id={`inspect-${game.id}`}
              {...workspaceActionProps}
              size="compact-sm"
              variant="subtle"
              aria-label={`${action} ${game.name}`}
              onClick={() => onInspect(game)}
            >
              {action}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function GamePage({
  group,
  nav,
  view,
  onInspect,
  children,
}: GameQuery & {
  view: LibraryPreviewView;
  children?: (items: LibraryPreviewTitle[], pagination: ReactNode) => ReactNode;
}) {
  const [term] = useDebouncedValue(nav.search, 250);
  const pages = useLibraryPreviewTitles(group, {
    view,
    collectionId: nav.shelf,
    query: term.trim() || undefined,
    reason: nav.reason,
    limit: 24,
  });
  if (nav.search !== term || pages.isPending) return <PreviewLoading label="Loading games…" />;
  if (pages.isError && !pages.isFetchNextPageError) {
    return (
      <Alert
        className={classes.pageError}
        color="red"
      >
        {pages.error.message}
        <Button
          {...workspaceActionProps}
          variant="subtle"
          onClick={() => void pages.refetch()}
        >
          Retry
        </Button>
      </Alert>
    );
  }
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  if (!items.length)
    return (
      <Text
        role="status"
        className={classes.noMatches}
      >
        No games match this view.
      </Text>
    );
  const pagination = (
    <Group
      justify="space-between"
      gap="sm"
      className={classes.paging}
    >
      <Text
        size="sm"
        c="dimmed"
        role="status"
      >
        {items.length} {items.length === 1 ? 'game' : 'games'}
        {pages.hasNextPage && ' loaded'}
      </Text>
      {pages.isFetchNextPageError && (
        <Text
          role="alert"
          c="red"
        >
          {pages.error.message}
        </Text>
      )}
      {pages.hasNextPage && (
        <Button
          {...workspaceActionProps}
          variant="light"
          loading={pages.isFetchingNextPage}
          onClick={() => void pages.fetchNextPage()}
        >
          {pages.isFetchNextPageError ? 'Retry' : 'Show more games'}
        </Button>
      )}
    </Group>
  );
  if (children) return children(items, pagination);
  return (
    <Stack
      gap="sm"
      className={classes.rowsPanel}
    >
      <GameRows
        items={items}
        onInspect={onInspect}
      />
      {pagination}
    </Stack>
  );
}

function Search({ nav }: { nav: PreviewNavigation }) {
  return (
    <TextInput
      aria-label="Search preview games"
      placeholder="Search"
      leftSection={
        <IconSearch
          size={16}
          aria-hidden
        />
      }
      maxLength={200}
      className={classes.search}
      value={nav.search}
      onChange={(event) =>
        nav.go(
          {
            search: event.currentTarget.value,
          },
          true,
        )
      }
    />
  );
}

function Reason({ nav }: { nav: PreviewNavigation }) {
  if (!nav.reason) return null;
  return (
    <Group gap="xs">
      <Text size="sm">{exclusionReasons[nav.reason]}</Text>
      <Button
        {...workspaceActionProps}
        variant="subtle"
        size="compact-sm"
        onClick={() =>
          nav.go({
            reason: undefined,
          })
        }
      >
        Clear reason
      </Button>
    </Group>
  );
}

export function AudienceGames({
  device,
  group,
  nav,
  onInspect,
  shelf,
  total,
  collectionWorkspace,
}: GameQuery & {
  device: PreviewDevice;
  shelf?: ShelfCollection;
  total?: number;
  collectionWorkspace: boolean;
}) {
  const view = nav.filter ?? group.view;
  const inspectShelf = view === 'HiddenOnShelf';
  const audience = view === 'Draft' || view === 'Live';
  return (
    <div className={audience ? classes.games : undefined}>
      {shelf ? (
        <Group
          justify="space-between"
          className={classes.tools}
          gap="xs"
        >
          <Text size="sm">
            {shelf.name} · {shelf.itemCount} of {total} visible
          </Text>
          {nav.mode === 'Draft' && (
            <Button
              {...workspaceActionProps}
              variant="light"
              size="compact-sm"
              onClick={() =>
                nav.go({
                  filter: inspectShelf ? undefined : 'HiddenOnShelf',
                  reason: undefined,
                  search: undefined,
                })
              }
            >
              {inspectShelf
                ? 'Back to shelf'
                : `Hidden on this shelf (${(total ?? 0) - (shelf.itemCount ?? 0)})`}
            </Button>
          )}
        </Group>
      ) : (
        <Group
          gap="sm"
          className={classes.tools}
        >
          {nav.mode === 'Draft' && (
            <NativeSelect
              aria-label="Filter games"
              value={view}
              data={Object.entries(gameFilters).map(([value, label]) => ({
                value,
                label,
              }))}
              onChange={(event) =>
                nav.go({
                  filter: event.currentTarget.value as keyof typeof gameFilters,
                  reason: undefined,
                })
              }
            />
          )}
          <Search nav={nav} />
          {view === 'Uncovered' && (
            <Button
              {...workspaceActionProps}
              component={Link}
              to="/collections"
              variant="light"
            >
              Build collections
            </Button>
          )}
        </Group>
      )}
      {(inspectShelf || nav.reason) && (
        <Group className={classes.tools}>
          {inspectShelf && <Search nav={nav} />}
          <Reason nav={nav} />
        </Group>
      )}
      {shelf?.itemCount === 0 && !inspectShelf ? (
        <div className={classes.empty}>
          <Text role="status">No visible games in this collection</Text>
          <Text
            size="sm"
            c="dimmed"
          >
            Empty shelves are omitted from Home and Collections.
          </Text>
        </div>
      ) : (
        <GamePage
          group={group}
          nav={nav}
          view={view}
          onInspect={onInspect}
        >
          {audience
            ? (items, pagination) => (
                <>
                  <VisuallyHidden
                    component="ol"
                    aria-label="Visible games in play order"
                  >
                    {items.map((game) => (
                      <li key={game.id}>
                        {game.name} · {game.platformName}
                      </li>
                    ))}
                  </VisuallyHidden>
                  <PreviewScreen
                    device={device}
                    tools={
                      <>
                        {!collectionWorkspace && (
                          <Select
                            id="inspect-visible-game"
                            aria-label="Inspect a visible game"
                            placeholder="Inspect a visible game…"
                            maw="100%"
                            searchable
                            value={null}
                            data={items.map((item) => ({
                              value: item.id,
                              label: `${item.name} · ${item.platformName}`,
                            }))}
                            onChange={(id) => {
                              const game = items.find((item) => item.id === id);
                              if (game) onInspect(game);
                            }}
                          />
                        )}
                        {pagination}
                      </>
                    }
                  >
                    {shelf ? (
                      <OrderedShelf
                        collection={shelf}
                        games={items}
                      />
                    ) : (
                      <GamesGrid games={items} />
                    )}
                  </PreviewScreen>
                </>
              )
            : undefined}
        </GamePage>
      )}
    </div>
  );
}

export function PreviewChanges({
  stats,
  current,
  nav,
  group,
  onInspect,
  onReview,
}: GameQuery & {
  stats: LibraryPreviewStats;
  current?: LibraryPreviewCollection;
  onReview: () => void;
}) {
  const scope = current
    ? [
        current,
      ]
    : stats.collections;
  const appearing = scope.filter((item) => !item.liveCount && item.draftCount);
  const disappearing = scope.filter((item) => item.liveCount && !item.draftCount);
  return (
    <Stack gap="md">
      <Group
        justify="space-between"
        gap="sm"
      >
        <Text size="sm">
          {current && `${current.name} · `}Game access changes compared with{' '}
          {stats.publishedAt ? 'published access' : 'an empty library'}. Review &amp; publish also
          shows shelf updates.
        </Text>
        <Button
          variant="light"
          {...workspaceActionProps}
          onClick={onReview}
        >
          Review publication
        </Button>
      </Group>
      {!!appearing.length && (
        <Text size="sm">Newly visible · {appearing.map((item) => item.name).join(', ')}</Text>
      )}
      {!!disappearing.length && (
        <Text size="sm">Becoming empty · {disappearing.map((item) => item.name).join(', ')}</Text>
      )}
      <Group gap="sm">
        <Search nav={nav} />
        {nav.filter && (
          <Button
            {...workspaceActionProps}
            variant="subtle"
            onClick={() =>
              nav.go({
                filter: undefined,
                reason: undefined,
              })
            }
          >
            Show both lists
          </Button>
        )}
      </Group>
      <Reason nav={nav} />
      {(
        [
          'Added',
          'Removed',
        ] as const
      ).map((view) => {
        if (nav.filter && nav.filter !== view) return null;
        const count = view === 'Added' ? stats.draft?.addedCount : stats.draft?.removedCount;
        return (
          <Stack
            key={view}
            gap="xs"
            className={workspace.panel}
          >
            <Title
              order={3}
              className={workspace.sectionHeading}
            >
              {view}
              {!current && count != null && ` · ${count}`}
            </Title>
            {count === 0 ? (
              <Text role="status">No games {view.toLowerCase()}.</Text>
            ) : (
              <GamePage
                group={group}
                nav={nav}
                view={view}
                onInspect={onInspect}
              />
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}
