import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Select,
  Skeleton,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useHotkeys, useLocalStorage } from '@mantine/hooks';
import type { LibraryPickGame, LibraryPickScope } from '@romd/admin-api-client';
import {
  IconArrowLeft,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDeviceGamepad2,
  IconMinus,
  IconPin,
  IconPlus,
} from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { useManagedSystems } from '../../hooks/api/useManagedSystems';
import { GENRES } from '../Catalog/CatalogFilters';
import type { CatalogView } from '../Catalog/CatalogGrid';
import { GameLayoutControl, GameSearch, GameSystemFilter } from '../Catalog/GameBrowserControls';
import { collectionDirectory } from '../Collections/collectionNavigation';
import { ChangeTray } from './GameSelectionReview';
import { InlineSource } from './InlineSource';
import workspace from './Libraries.module.css';
import classes from './LibraryPicks.module.css';
import { previewPath } from './libraryNavigation';
import { RuleChoices, SavedRules } from './SelectionRules';
import {
  type LibraryPicksState,
  pickLimit,
  pickPageSize,
  useLibraryPicks,
} from './useLibraryPicks';

const scopes: {
  value: LibraryPickScope;
  label: string;
}[] = [
  {
    value: 'Available',
    label: 'Not picked',
  },
  {
    value: 'Picked',
    label: 'Handpicked',
  },
  {
    value: 'All',
    label: 'All games',
  },
];

function PickerFilters({ browser }: { browser: LibraryPicksState }) {
  const { filters, filter, busy } = browser;
  const systems = useManagedSystems();
  const input = useRef<HTMLInputElement>(null);
  useHotkeys([
    [
      '/',
      () => input.current?.focus(),
    ],
  ]);
  return (
    <div className={classes.filters}>
      <GameSearch
        label="Search games"
        inputRef={input}
        value={filters.search}
        onChange={(search) =>
          filter({
            search: search.slice(0, 200),
          })
        }
        busy={busy}
      />
      <GameSystemFilter
        choices={systems.data?.filter((s) => s.enabled || s.key === filters.systemKey) ?? []}
        value={filters.systemKey}
        onChange={(value) =>
          filter({
            systemKey: value ?? undefined,
          })
        }
        loading={systems.isLoading}
        failed={systems.isError}
      />
      <Select
        label="Genre"
        data={GENRES}
        value={filters.genre ?? null}
        onChange={(value) =>
          filter({
            genre: value ?? undefined,
          })
        }
        placeholder="All genres"
        clearable
        searchable
      />
      <Checkbox
        checked={filters.localFilesOnly}
        label="Local files only"
        onChange={(e) =>
          filter({
            localFilesOnly: e.currentTarget.checked,
          })
        }
      />
    </div>
  );
}

function facts(game: LibraryPickGame) {
  return [
    game.system.compactLabel || game.system.name,
    game.releaseDate?.slice(0, 4),
  ]
    .filter(Boolean)
    .join(' · ');
}

function GameTile({ browser, game }: { browser: LibraryPicksState; game: LibraryPickGame }) {
  const changed = browser.staged(game);
  const member = browser.collection && game.isPicked && !game.isAutomatic;
  const pinned = browser.pins.includes(game.id);
  const skipped = browser.exceptions.some((x) => x.id === game.id);
  const blocked = game.isExcluded && !game.isPicked && !game.isSkipped;
  const action = member
    ? 'In collection'
    : skipped
      ? 'Restore'
      : changed
        ? 'Undo'
        : game.isAutomatic
          ? 'Skip'
          : game.isSkipped
            ? 'Restore to rules'
            : blocked
              ? 'Excluded'
              : game.isPicked
                ? 'Remove'
                : 'Add';
  const removing = changed && !pinned && (game.isAutomatic || game.isPicked);
  const Icon = pinned
    ? IconPin
    : removing
      ? IconMinus
      : changed || game.isPicked || game.isAutomatic
        ? IconCheck
        : IconPlus;
  const state = changed
    ? removing
      ? 'remove'
      : 'add'
    : game.isAutomatic
      ? 'automatic'
      : game.isPicked
        ? 'picked'
        : undefined;
  const status = member
    ? 'In collection'
    : skipped
      ? 'Skipped'
      : pinned
        ? 'Pinning'
        : changed
          ? game.isAutomatic
            ? 'Skipping'
            : game.isSkipped
              ? 'Restoring'
              : removing
                ? 'Removing'
                : 'Adding'
          : game.isAutomatic
            ? 'Automatic'
            : game.isSkipped
              ? 'Skipped'
              : blocked
                ? 'Excluded'
                : game.isPicked
                  ? 'Picked'
                  : game.isLive
                    ? 'Live'
                    : undefined;
  const locked =
    browser.checking ||
    !!browser.matchError ||
    browser.save.isPending ||
    browser.stale ||
    browser.updating;
  return (
    <div className={classes.cell}>
      <UnstyledButton
        className={classes.game}
        data-state={state}
        aria-pressed={changed}
        aria-label={`${action} ${game.name}, ${facts(game)}`}
        title={blocked ? 'Excluded by game access' : `${action} ${game.name}`}
        disabled={
          blocked ||
          member ||
          locked ||
          (!changed && !skipped && browser.changes.length >= pickLimit) ||
          (changed && browser.exceptions.length >= pickLimit && !game.isPicked)
        }
        onClick={() =>
          browser.stage(
            [
              game,
            ],
            changed,
          )
        }
      >
        <span className={classes.frame}>
          <span className={classes.art}>
            {game.coverUrl ? (
              <GameCover
                className={classes.cover}
                url={game.coverUrl}
              />
            ) : (
              <span className={classes.placeholder}>
                <IconDeviceGamepad2
                  size={30}
                  stroke={1.4}
                />
                <span>{game.name}</span>
              </span>
            )}
          </span>
          {status && <span className={classes.status}>{status}</span>}
          {!blocked && !member && (
            <span className={classes.indicator}>
              {state === 'picked' && (
                <IconMinus
                  className={classes.minus}
                  size={17}
                  stroke={2.5}
                />
              )}
              <Icon
                className={classes.check}
                size={17}
                stroke={2.5}
              />
            </span>
          )}
        </span>
        <span className={classes.description}>
          <Text
            component="span"
            size="sm"
            fw={650}
            lineClamp={2}
          >
            {game.name}
          </Text>
          <Text
            component="span"
            size="xs"
            c="dimmed"
            lineClamp={1}
          >
            {facts(game)}
          </Text>
          <Text
            component="span"
            size="xs"
            c="dimmed"
          >
            {[
              !game.isTracked && 'Untracked',
              !game.hasLocalFiles && !game.isLive && 'No local files',
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </span>
      </UnstyledButton>
      {game.isAutomatic && (
        <ActionIcon
          className={classes.pin}
          variant="default"
          disabled={
            locked || (!pinned && browser.changes.length + browser.pins.length >= pickLimit)
          }
          aria-label={`${pinned ? 'Undo pin' : 'Pin'} ${game.name}`}
          title={pinned ? 'Undo pin' : 'Keep even if it stops matching'}
          aria-pressed={pinned}
          onClick={() => browser.pin(game)}
        >
          <IconPin size={16} />
        </ActionIcon>
      )}
    </div>
  );
}

function PickerResults({
  browser,
  view,
  setView,
}: {
  browser: LibraryPicksState;
  view: CatalogView;
  setView: (value: CatalogView) => void;
}) {
  const { filters, filter, changes, games, page, eligible, remaining, pages, busy } = browser;
  const [params] = useSearchParams();
  const fromSources = !browser.collection && params.get('from') === 'sources';
  const once = fromSources && !browser.inline;
  const filtered = !!(
    filters.search ||
    filters.genre ||
    filters.systemKey ||
    filters.localFilesOnly
  );
  const systems = useManagedSystems();
  const currentSystem = systems.data?.find((s) => s.key === filters.systemKey);
  const label =
    [
      filters.systemKey &&
        (games[0]?.system.compactLabel ||
          currentSystem?.shortName ||
          currentSystem?.name ||
          filters.systemKey.toUpperCase()),
      filters.genre,
      filters.search.trim() && `“${filters.search.trim()}”`,
      filters.localFilesOnly && 'Local files',
    ]
      .filter(Boolean)
      .join(' · ') || 'Entire catalog';
  const first = pages.length * pickPageSize + 1;
  const controls = useRef<HTMLDivElement>(null);
  const paginate = (go: () => void) => {
    go();
    controls.current?.scrollIntoView?.({
      block: 'start',
    });
  };
  const pagination = (
    <Group
      gap="xs"
      wrap="nowrap"
    >
      <Text
        size="sm"
        c="dimmed"
        role="status"
      >
        {busy
          ? 'Loading…'
          : games.length
            ? `${first.toLocaleString()}–${(first + games.length - 1).toLocaleString()} of ${page?.matchCount?.toLocaleString() ?? games.length}`
            : '0 games'}
      </Text>
      <ActionIcon
        variant="default"
        aria-label="Previous page"
        disabled={!pages.length || busy}
        onClick={() => paginate(browser.previous)}
      >
        <IconChevronLeft size={16} />
      </ActionIcon>
      <ActionIcon
        variant="default"
        aria-label="Next page"
        disabled={!page?.titles.nextCursor || busy}
        onClick={() => paginate(browser.next)}
      >
        <IconChevronRight size={16} />
      </ActionIcon>
    </Group>
  );
  return (
    <>
      {!fromSources && <SavedRules browser={browser} />}
      <Group
        justify="space-between"
        gap="xs"
        mt="xs"
      >
        <Group
          className={classes.scopes}
          role="group"
          aria-label="Catalog view"
        >
          {scopes.map((s) => (
            <UnstyledButton
              key={s.value}
              aria-pressed={filters.scope === s.value}
              onClick={() =>
                filter({
                  scope: s.value,
                })
              }
            >
              {browser.collection && s.value === 'Picked'
                ? 'In collection'
                : browser.collection && s.value === 'Available'
                  ? 'Available'
                  : s.label}{' '}
              {s.value === 'Picked' && page && <span>{page.pickedCount.toLocaleString()}</span>}
            </UnstyledButton>
          ))}
          {(browser.rules.length > 0 || filters.scope === 'Automatic') && (
            <UnstyledButton
              aria-pressed={filters.scope === 'Automatic'}
              onClick={() =>
                filter({
                  scope: 'Automatic',
                })
              }
            >
              Automatic <span>{page?.automaticCount?.toLocaleString()}</span>
            </UnstyledButton>
          )}
          {(!!page?.skippedCount || filters.scope === 'Skipped') && (
            <UnstyledButton
              aria-pressed={filters.scope === 'Skipped'}
              onClick={() =>
                filter({
                  scope: 'Skipped',
                })
              }
            >
              Skipped <span>{page?.skippedCount?.toLocaleString()}</span>
            </UnstyledButton>
          )}
        </Group>
        {filtered && (
          <Button
            variant="subtle"
            size="compact-xs"
            color="gray"
            onClick={browser.clearFilters}
          >
            Clear filters
          </Button>
        )}
      </Group>
      <PickerFilters browser={browser} />
      <RuleChoices
        browser={browser}
        once={once}
      />
      {browser.source && <InlineSource browser={browser} />}
      <div
        className={classes.toolbar}
        ref={controls}
      >
        <Group gap="sm">
          <GameLayoutControl
            view={view}
            setView={setView}
          />
          {!once &&
            !busy &&
            page &&
            !browser.updating &&
            !page.availableCount &&
            !browser.captured &&
            filters.scope === 'Available' &&
            filtered &&
            !filters.search.trim() &&
            !browser.currentFollowed &&
            page.selectionMode !== 'Rules' &&
            (browser.inline ? 0 : browser.rules.length) + browser.following.length < 32 && (
              <Button
                size="compact-sm"
                variant="light"
                disabled={browser.stale || browser.checking || !!browser.matchError}
                onClick={() => browser.addAll(label, true)}
              >
                Follow future matches
              </Button>
            )}
          {!busy && page && !browser.updating && page.availableCount > 0 && (
            <Button
              size="compact-sm"
              variant={browser.captured ? 'light' : 'filled'}
              disabled={
                browser.captured ||
                browser.checking ||
                browser.stale ||
                browser.save.isPending ||
                browser.captures.length >= 32 ||
                !!browser.matchError
              }
              onClick={() => browser.addAll(label, browser.creating && !filters.search.trim())}
            >
              {browser.captured
                ? 'Matches selected'
                : browser.collection && browser.currentFollowed
                  ? `Pin all ${page.availableCount.toLocaleString()} matching`
                  : `Add all ${page.availableCount.toLocaleString()} matching`}
            </Button>
          )}
          {!browser.updating && eligible.length > 0 && (
            <Button
              size="compact-sm"
              variant="light"
              disabled={
                browser.stale ||
                browser.checking ||
                !!browser.matchError ||
                browser.save.isPending ||
                (remaining.length > 0 && remaining.length + changes.length > pickLimit) ||
                (!remaining.length && browser.exceptions.length + eligible.length > pickLimit)
              }
              onClick={() =>
                remaining.length ? browser.stage(remaining) : browser.stage(eligible, true)
              }
            >
              {remaining.length ? `Add ${remaining.length} on page` : 'Clear page additions'}
            </Button>
          )}
        </Group>
        {pagination}
      </div>
      {browser.matchError && !browser.stale && (
        <Alert
          color="red"
          mb="sm"
        >
          {browser.matchError.message}{' '}
          <Button
            variant="subtle"
            onClick={() => void browser.retryMatches()}
          >
            Retry selection
          </Button>
        </Alert>
      )}
      {browser.stale && (
        <Alert
          color="orange"
          mb="sm"
        >
          The catalog or saved selection changed. Discard and reload to choose from the latest
          games.
        </Alert>
      )}
      {(changes.length >= pickLimit ||
        browser.exceptions.length >= pickLimit ||
        browser.captures.length >= 32) && (
        <Alert mb="sm">Save these changes before selecting more games.</Alert>
      )}
      {browser.error ? (
        <Alert
          color="red"
          title="Could not load games"
        >
          {browser.error.message}{' '}
          <Button
            variant="subtle"
            size="compact-sm"
            onClick={browser.retry}
          >
            {pages.length ? 'First page' : 'Retry'}
          </Button>
        </Alert>
      ) : busy ? (
        <div
          className={classes.games}
          data-view={view}
        >
          {Array.from(
            {
              length: 6,
            },
            (_, i) => (
              <Skeleton
                key={String(i)}
                h={view === 'grid' ? 236 : 72}
                radius="md"
              />
            ),
          )}
        </div>
      ) : games.length === 0 ? (
        <Stack
          align="center"
          gap="sm"
          py={56}
        >
          <IconDeviceGamepad2
            size={42}
            stroke={1.4}
          />
          <Title
            order={2}
            size="lg"
          >
            {filtered
              ? 'No games match these filters'
              : filters.scope === 'Skipped'
                ? 'No games skipped'
                : filters.scope === 'Automatic'
                  ? 'No automatic games yet'
                  : filters.scope === 'Picked'
                    ? browser.collection
                      ? 'No games in this collection yet'
                      : 'No handpicked games yet'
                    : filters.scope === 'Available'
                      ? 'No games left to pick'
                      : 'Your catalog is empty'}
          </Title>
          {filtered ? (
            <Button
              variant="light"
              onClick={browser.clearFilters}
            >
              Show without filters
            </Button>
          ) : (
            filters.scope !== 'All' && (
              <Button
                variant="light"
                onClick={() =>
                  filter({
                    scope: 'All',
                  })
                }
              >
                Browse all games
              </Button>
            )
          )}
        </Stack>
      ) : (
        <div
          className={classes.games}
          data-view={view}
        >
          {games.map((game) => (
            <GameTile
              key={game.id}
              game={game}
              browser={browser}
            />
          ))}
        </div>
      )}
      {games.length > 0 && (pages.length > 0 || page?.titles.nextCursor) && (
        <Group
          justify="flex-end"
          mt="md"
        >
          {pagination}
        </Group>
      )}
    </>
  );
}

export function LibraryPicks({
  libraryId,
  collection = false,
}: {
  libraryId: string;
  collection?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const browser = useLibraryPicks(libraryId, params, collection);
  const [view, setView] = useLocalStorage<CatalogView>({
    key: 'romd-picks-layout',
    defaultValue: 'grid',
    getInitialValueInEffect: false,
  });
  const fromGames = params.get('from') === 'games';
  const origin = new URLSearchParams(params);
  const management = collection ? 'selection' : 'sources';
  const fromManagement = params.get('from') === management;
  origin.set(
    'tab',
    fromManagement ? management : collection ? 'build' : fromGames ? 'games' : 'browse',
  );
  origin.delete('from');
  origin.delete('picks');
  origin.delete('create');
  const linkedId = browser.save.data?.sourceCollectionId;
  useEffect(() => {
    if ((!linkedId && !browser.checkingSources) || browser.selection) return;
    const next = new URLSearchParams(params);
    next.set('tab', 'sources');
    for (const key of [
      'create',
      'from',
      'picks',
      'choose',
    ])
      next.delete(key);
    setParams(next, {
      replace: true,
      state: {
        ...state,
        linkedSourceId: linkedId,
      },
    });
  }, [
    linkedId,
    browser.selection,
    browser.checkingSources,
    params,
    setParams,
    state,
  ]);
  const success = useRef<HTMLDivElement>(null);
  const { page, saved } = browser;
  const fromDirectory = collection && params.get('from') === 'directory';
  useEffect(() => {
    if (!saved) return;
    success.current?.scrollIntoView?.({
      block: 'nearest',
    });
    success.current?.focus({
      preventScroll: true,
    });
  }, [
    saved,
  ]);
  const name = page?.name ?? state?.pickLibraryName ?? (collection ? 'collection' : 'library');
  return (
    <div className={workspace.page}>
      <Anchor
        component={Link}
        to={fromDirectory ? collectionDirectory(params).directoryPath : `?${origin}`}
        state={
          fromDirectory
            ? {
                collectionId: libraryId,
              }
            : state
        }
        size="sm"
        c="dimmed"
      >
        <Group gap={6}>
          <IconArrowLeft size={14} />
          {fromDirectory
            ? 'All collections'
            : fromManagement
              ? collection
                ? 'Back to Selection'
                : 'Back to Sources'
              : collection
                ? 'Back to collection'
                : fromGames
                  ? 'Back to game access'
                  : 'Back to Live'}
        </Group>
      </Anchor>
      <Group
        gap="sm"
        mt="xs"
        mb={4}
      >
        <Title
          order={1}
          className={workspace.heading}
        >
          {browser.creating ? 'Create a collection for' : 'Add games to'} {name}
        </Title>
        <Badge variant="light">{collection ? 'Collection' : 'Draft'}</Badge>
      </Group>
      <Text
        size="sm"
        c="dimmed"
      >
        {browser.creating ? (
          'Filter the catalog, then choose Add all matching. Skip any games you want to leave out. Individual picks stay in this library.'
        ) : collection ? (
          'Choose games or keep a filter updated. Review changes to shared shelves and library drafts before saving.'
        ) : (
          <>
            {page?.selectionMode === 'Rules'
              ? 'Individual picks bypass genre and source filters. Other limits still apply.'
              : page?.selectionMode === 'Builder'
                ? 'Add games once or choose Keep updated to use a collection. Individual picks stay in this library.'
                : 'Choose games from the catalog. Library limits still apply.'}{' '}
            Live stays the same until you publish.{' '}
            {fromManagement &&
              !browser.inline &&
              'These are one-time picks. Use a Dynamic collection to follow future matches.'}
          </>
        )}
      </Text>
      {saved && (
        <Alert
          mt="md"
          className={classes.success}
          tabIndex={-1}
          ref={success}
          color="teal"
          icon={<IconCheck size={17} />}
          title={saved}
        >
          <Anchor
            component={Link}
            to={
              collection
                ? `?${origin}`
                : previewPath(origin, {
                    mode: 'Draft',
                  })
            }
            state={state}
            size="sm"
          >
            {collection ? 'View collection' : 'Preview draft'}
          </Anchor>
        </Alert>
      )}
      <PickerResults
        browser={browser}
        view={view}
        setView={setView}
      />
      {browser.selection && (
        <ChangeTray
          browser={browser}
          libraryName={name}
        />
      )}
    </div>
  );
}
