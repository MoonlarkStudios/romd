import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Pagination,
  Select,
  Skeleton,
  Stack,
  Text,
  Title,
  Tooltip,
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
  IconPlus,
  IconRotateClockwise2,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { useManagedSystems } from '../../hooks/api/useManagedSystems';
import { GENRES } from '../Catalog/CatalogFilters';
import type { CatalogView } from '../Catalog/CatalogGrid';
import { GameLayoutControl, GameSearch, GameSystemFilter } from '../Catalog/GameBrowserControls';
import workspace from './Libraries.module.css';
import classes from './LibraryPicks.module.css';
import { previewPath } from './libraryNavigation';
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
  const blocked = game.isExcluded && !game.isPicked;
  const action = changed ? 'Undo' : blocked ? 'Excluded' : game.isPicked ? 'Remove' : 'Add';
  const Icon = changed
    ? game.isPicked
      ? IconMinus
      : IconCheck
    : game.isPicked
      ? IconCheck
      : IconPlus;
  const state = changed ? (game.isPicked ? 'remove' : 'add') : game.isPicked ? 'picked' : undefined;
  const status = changed
    ? game.isPicked
      ? 'Removing'
      : 'Adding'
    : blocked
      ? 'Excluded'
      : game.isPicked
        ? 'Picked'
        : game.isLive
          ? 'Live'
          : undefined;
  return (
    <UnstyledButton
      className={classes.game}
      data-state={state}
      aria-pressed={changed}
      aria-label={`${action} ${game.name}, ${facts(game)}`}
      title={blocked ? 'Excluded by game access' : `${action} ${game.name}`}
      disabled={
        blocked ||
        browser.save.isPending ||
        browser.stale ||
        (!changed && browser.changes.length >= pickLimit)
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
        {!blocked && (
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
  );
}

function summary(browser: LibraryPicksState) {
  return [
    browser.added.length > 0 && `${browser.added.length} to add`,
    browser.removed.length > 0 && `${browser.removed.length} to remove`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function ChangeTray({ browser, libraryName }: { browser: LibraryPicksState; libraryName: string }) {
  const [review, setReview] = useState(false);
  const [reviewPage, setReviewPage] = useState(1);
  const { changes, added, page, save, stale } = browser;
  const size = 8;
  const count = Math.ceil(changes.length / size);
  const current = Math.min(count, reviewPage);
  const hidden = added.filter(
    (g) =>
      (!g.isTracked && !page?.includeUntrackedTitles) ||
      (!g.hasLocalFiles && !page?.showMissingGames && !g.isLive),
  );
  const saving = save.isPending;
  const close = () => {
    if (!saving) setReview(false);
  };
  return (
    <>
      <div className={classes.tray}>
        <Group
          gap="md"
          wrap="nowrap"
        >
          <div className={classes.fan}>
            {changes.slice(-3).map((g) => (
              <GameCover
                key={g.id}
                url={g.coverUrl}
              />
            ))}
          </div>
          <output>
            <Text
              component="span"
              size="sm"
              fw={650}
            >
              {summary(browser)}
            </Text>
            <Text
              component="span"
              className={classes.trayHint}
              size="xs"
              c="dimmed"
            >
              Unsaved changes to {libraryName}
            </Text>
          </output>
        </Group>
        <Button
          onClick={() => {
            setReviewPage(1);
            setReview(true);
          }}
        >
          Review changes
        </Button>
      </div>
      <Modal
        opened={review}
        onClose={close}
        title={`Review picks · ${libraryName}`}
        size="lg"
        centered
      >
        <Stack gap="md">
          <Text fw={650}>{summary(browser)}</Text>
          <Text size="sm">
            Only the draft will change. Preview the audience before publishing.{' '}
            {page?.selectionMode !== 'IncludeOnly' &&
              'Games can also qualify through rules or collections.'}
          </Text>
          {!!hidden.length && (
            <Alert color="yellow">
              {hidden.length} {hidden.length === 1 ? 'addition may' : 'additions may'} stay hidden
              because of tracking or missing files. Library limits still apply.
            </Alert>
          )}
          <ul className={classes.review}>
            {changes.slice((current - 1) * size, current * size).map((g) => (
              <li key={g.id}>
                <GameCover url={g.coverUrl} />
                <div>
                  <Text
                    size="sm"
                    fw={600}
                  >
                    {g.name}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {facts(g)}
                    {g.isLive ? ' · Live' : ''}
                    {hidden.includes(g) ? ' · Check visibility' : ''}
                  </Text>
                </div>
                <Badge
                  color={g.isPicked ? 'orange' : 'teal'}
                  variant="light"
                >
                  {g.isPicked ? 'Remove' : 'Add'}
                </Badge>
                <Tooltip label="Undo">
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    disabled={saving}
                    aria-label={`Undo change to ${g.name}`}
                    onClick={() =>
                      browser.stage(
                        [
                          g,
                        ],
                        true,
                      )
                    }
                  >
                    <IconRotateClockwise2 size={16} />
                  </ActionIcon>
                </Tooltip>
              </li>
            ))}
          </ul>
          {count > 1 && (
            <Pagination
              size="xs"
              total={count}
              value={current}
              onChange={setReviewPage}
            />
          )}
          {stale ? (
            <Alert color="orange">
              The draft changed. Check your list before discarding these changes and reloading.
            </Alert>
          ) : (
            save.error && <Alert color="red">{save.error.message}</Alert>
          )}
          <Group justify="space-between">
            <Button
              variant="subtle"
              color="gray"
              onClick={close}
              disabled={saving}
            >
              Keep browsing
            </Button>
            {stale ? (
              <Button
                onClick={browser.reset}
                color="orange"
              >
                Discard and reload
              </Button>
            ) : (
              <Button
                loading={saving}
                onClick={browser.submit}
              >
                Save to draft
              </Button>
            )}
          </Group>
        </Stack>
      </Modal>
    </>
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
  const filtered = !!(
    filters.search ||
    filters.genre ||
    filters.systemKey ||
    filters.localFilesOnly
  );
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
        {busy ? 'Loading…' : games.length ? `${first}–${first + games.length - 1}` : '0 games'}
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
              {s.label}{' '}
              {s.value === 'Picked' && page && <span>{page.pickedCount.toLocaleString()}</span>}
            </UnstyledButton>
          ))}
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
      <div
        className={classes.toolbar}
        ref={controls}
      >
        <Group gap="sm">
          <GameLayoutControl
            view={view}
            setView={setView}
          />
          {eligible.length > 0 && (
            <Button
              size="compact-sm"
              variant="light"
              disabled={
                browser.stale ||
                browser.save.isPending ||
                remaining.length + changes.length > pickLimit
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
      {browser.stale && (
        <Alert
          color="orange"
          mb="sm"
        >
          The draft changed. Review your changes before reloading.
        </Alert>
      )}
      {changes.length >= pickLimit && (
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
              : filters.scope === 'Picked'
                ? 'No handpicked games yet'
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

export function LibraryPicks({ libraryId }: { libraryId: string }) {
  const [params] = useSearchParams();
  const { state } = useLocation();
  const browser = useLibraryPicks(libraryId, params);
  const [view, setView] = useLocalStorage<CatalogView>({
    key: 'romd-picks-layout',
    defaultValue: 'grid',
    getInitialValueInEffect: false,
  });
  const fromGames = params.get('from') === 'games';
  const origin = new URLSearchParams(params);
  origin.set('tab', fromGames ? 'games' : 'browse');
  origin.delete('from');
  origin.delete('picks');
  const success = useRef<HTMLDivElement>(null);
  const { page, saved, changes } = browser;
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
  const name = page?.name ?? state?.pickLibraryName ?? 'library';
  return (
    <div className={workspace.page}>
      <Anchor
        component={Link}
        to={`?${origin}`}
        state={state}
        size="sm"
        c="dimmed"
      >
        <Group gap={6}>
          <IconArrowLeft size={14} />
          {fromGames ? 'Back to game access' : 'Back to Live'}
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
          Add games to {name}
        </Title>
        <Badge variant="light">Draft</Badge>
      </Group>
      <Text
        size="sm"
        c="dimmed"
      >
        {page?.selectionMode === 'Rules'
          ? 'Individual picks bypass genre and source filters. Other limits still apply.'
          : page?.selectionMode === 'Builder'
            ? 'Picks join your sources. Removing a pick lets the sources decide.'
            : 'Choose games from the catalog. Library limits still apply.'}{' '}
        Live stays the same until you publish.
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
            to={previewPath(origin, {
              mode: 'Draft',
            })}
            state={state}
            size="sm"
          >
            Preview draft
          </Anchor>
        </Alert>
      )}
      <PickerResults
        browser={browser}
        view={view}
        setView={setView}
      />
      {changes.length > 0 && (
        <ChangeTray
          browser={browser}
          libraryName={name}
        />
      )}
    </div>
  );
}
