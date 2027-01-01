import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  NativeSelect,
  Select,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  useElementSize,
  useHotkeys,
  useLocalStorage,
  useMediaQuery,
  useMergedRef,
} from '@mantine/hooks';
import type { LibraryPreviewCollection, LibraryPreviewTitle } from '@romd/admin-api-client';
import {
  IconArrowLeft,
  IconBooks,
  IconBoxOff,
  IconChevronLeft,
  IconChevronRight,
  IconLayersIntersect,
  IconLayoutGrid,
  IconPlus,
  IconSearch,
  IconStarFilled,
} from '@tabler/icons-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { ArtworkFrame } from '../../components/ArtworkFrame';
import { titleSectionPath } from '../../components/Title/titleSections';
import { InspectorLayout } from '../../components/Workspace/InspectorLayout';
import { InspectorPanel } from '../../components/Workspace/InspectorPanel';
import {
  useInspectorSelection,
  useInspectorSize,
} from '../../components/Workspace/useInspectorSelection';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useAuth } from '../../contexts/AuthContext';
import { useLibrarySetup } from '../../hooks/api/useLibraryManagement';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import { useManagedSystems } from '../../hooks/api/useManagedSystems';
import { GENRES } from '../Catalog/CatalogFilters';
import { type CatalogView, GameResults } from '../Catalog/CatalogGrid';
import { catalogInspectorId } from '../Catalog/CatalogInspector';
import { rememberCatalogPosition, useRestoreCatalogPosition } from '../Catalog/catalogNavigation';
import {
  GameFilterPills,
  GameLayoutControl,
  GameSearch,
  GameSystemFilter,
} from '../Catalog/GameBrowserControls';
import { GameExplanation } from './GameExplanation';
import workspace from './Libraries.module.css';
import classes from './LibraryBrowser.module.css';
import { DraftResults } from './LibraryGames';
import { LibraryHeader } from './LibraryHeader';
import { LibrarySections } from './LibrarySections';
import { LiveSelectionBar, LiveSelectionTools } from './LiveSelection';
import { libraryDirectory, previewPath } from './libraryNavigation';
import { SavedLibraryViews } from './SavedLibraryViews';
import { type LibraryBrowserState, useLibraryBrowser } from './useLibraryBrowser';
import { type LiveSelectionState, useLiveSelection } from './useLiveSelection';

const scopes = [
  {
    value: 'All',
    label: 'All games',
    icon: IconLayoutGrid,
  },
  {
    value: 'Uncovered',
    label: 'Without a shelf',
    icon: IconBoxOff,
  },
  {
    value: 'Multiple',
    label: 'On multiple shelves',
    icon: IconLayersIntersect,
  },
];

function ScopeRail({
  browser,
  shelves,
  arrange,
  actor,
  selection,
}: {
  actor: string;
  selection: LiveSelectionState;
  browser: LibraryBrowserState;
  shelves: ReturnType<typeof useLibraryPreviewStats>;
  arrange: string;
}) {
  const [search, setSearch] = useState('');
  const { filters } = browser;
  const compact = useMediaQuery('(max-width: 1050px)');
  const scope = (value: string) => selection.askBeforeSwitch(() => browser.scope(value));
  const active = filters.collectionId ? `s:${filters.collectionId}` : (filters.coverage ?? 'All');
  const options = shelves.data?.collections ?? [];
  const saved = actor ? (
    <SavedLibraryViews
      actor={actor}
      browser={browser}
      compact={compact}
      shelf={options.find((s) => s.collectionId === filters.collectionId)?.name}
      onOpen={(definition) => selection.askBeforeSwitch(() => browser.openView(definition))}
    />
  ) : null;
  const shown = options.filter((s) =>
    s.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <nav
        aria-label="Library views"
        className={classes.rail}
      >
        {scopes.map(({ value, icon: Icon, label }) => (
          <UnstyledButton
            key={value}
            className={classes.scope}
            aria-current={active === value ? 'page' : undefined}
            onClick={() => scope(value)}
          >
            <Icon size={17} />
            {label}
          </UnstyledButton>
        ))}
        {!compact && saved}
        <Group
          justify="space-between"
          mt="lg"
          mb="xs"
          px="xs"
        >
          <Text
            size="sm"
            fw={650}
          >
            Shelves
          </Text>
          <Anchor
            component={Link}
            to={arrange}
            size="xs"
          >
            Edit shelves
          </Anchor>
        </Group>
        {options.length > 7 && (
          <TextInput
            mb="xs"
            aria-label="Search shelves"
            placeholder="Find a shelf"
            size="xs"
            leftSection={<IconSearch size={14} />}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
        )}
        {!shown.length && !shelves.isError && (
          <Text
            size="xs"
            c="dimmed"
            px="xs"
          >
            {shelves.isPending
              ? 'Loading shelves…'
              : search
                ? 'No matching shelves'
                : 'No shelves yet'}
          </Text>
        )}
        {shown.map((s) => (
          <UnstyledButton
            className={classes.scope}
            key={s.collectionId}
            aria-current={active === `s:${s.collectionId}` ? 'page' : undefined}
            onClick={() => scope(`s:${s.collectionId}`)}
          >
            {s.isFeatured ? (
              <IconStarFilled
                size={14}
                className={classes.star}
                aria-label="Featured"
              />
            ) : (
              <IconBooks size={15} />
            )}
            <span>{s.name}</span>
            <span className={classes.tally}>{s.liveCount?.toLocaleString() ?? '—'}</span>
          </UnstyledButton>
        ))}
      </nav>
      <Group
        className={classes.mobile}
        wrap="nowrap"
        gap="xs"
      >
        <Select
          aria-label="Library view"
          flex={1}
          searchable
          allowDeselect={false}
          value={active}
          data={[
            ...scopes.map(({ value, label }) => ({
              value,
              label,
            })),
            ...options.map((s) => ({
              value: `s:${s.collectionId}`,
              label: s.name,
            })),
          ]}
          onChange={(v) => v && scope(v)}
        />
        {compact && saved}
      </Group>
    </>
  );
}

function BrowserFilters({ browser }: { browser: LibraryBrowserState }) {
  const systems = useManagedSystems();
  const input = useRef<HTMLInputElement>(null);
  useHotkeys([
    [
      '/',
      () => input.current?.focus(),
    ],
  ]);
  const { filter, filters, search, setSearch, pending, clear } = browser;
  const choices = systems.data?.filter((s) => s.enabled || s.key === filters.systemKey) ?? [];
  const pills = [
    {
      key: 'systemKey',
      label: choices.find((s) => s.key === filters.systemKey)?.name ?? filters.systemKey,
    },
    {
      key: 'genre',
      label: filters.genre,
    },
    {
      key: 'completeness',
      label: filters.completeness,
    },
  ].flatMap(({ key, label }) =>
    label
      ? [
          {
            key,
            label,
            remove: () =>
              filter({
                [key]: null,
              }),
          },
        ]
      : [],
  );
  return (
    <Stack gap="xs">
      <div className={classes.filters}>
        <GameSearch
          inputRef={input}
          label="Search games"
          value={search}
          onChange={setSearch}
          busy={pending}
        />
        <GameSystemFilter
          choices={choices}
          value={filters.systemKey}
          onChange={(systemKey) =>
            filter({
              systemKey,
            })
          }
          loading={systems.isLoading}
          failed={systems.isError}
        />
        <Select
          label="Genre"
          clearable
          searchable
          data={GENRES}
          value={filters.genre ?? null}
          placeholder="All genres"
          onChange={(genre) =>
            filter({
              genre,
            })
          }
        />
        <Select
          label="Availability"
          clearable
          data={[
            'Playable',
            'Incomplete',
          ]}
          value={filters.completeness ?? null}
          placeholder="Any"
          onChange={(completeness) =>
            filter({
              completeness,
            })
          }
        />
      </div>
      {filters.collectionId && (
        <Checkbox
          size="xs"
          label="Also on other shelves"
          checked={filters.coverage === 'Multiple'}
          onChange={(e) =>
            filter({
              coverage: e.currentTarget.checked ? 'Multiple' : null,
            })
          }
        />
      )}
      <GameFilterPills
        items={pills}
        clear={clear}
      />
    </Stack>
  );
}

function ShelfHeading({
  shelf,
  titles,
}: {
  shelf: LibraryPreviewCollection;
  titles: LibraryPreviewTitle[];
}) {
  const art = shelf.coverUrl
    ? [
        shelf.coverUrl,
      ]
    : titles
        .flatMap((t) =>
          t.coverUrl
            ? [
                t.coverUrl,
              ]
            : [],
        )
        .slice(0, 3);
  return (
    <div className={classes.shelf}>
      <div>
        <Group gap="xs">
          <Text
            size="xs"
            fw={650}
            tt="uppercase"
          >
            {shelf.isFeatured ? 'Featured shelf' : 'Shelf'}
          </Text>
          <Text size="xs">{shelf.liveCount?.toLocaleString() ?? '—'} games</Text>
        </Group>
        <Title order={2}>{shelf.name}</Title>
        {shelf.description && (
          <Text
            size="sm"
            lineClamp={2}
          >
            {shelf.description}
          </Text>
        )}
      </div>
      <div
        className={classes.art}
        aria-hidden="true"
      >
        {art.length ? (
          art.map((src) => (
            <img
              src={src}
              key={src}
              alt=""
            />
          ))
        ) : (
          <span>{shelf.name.slice(0, 1)}</span>
        )}
      </div>
    </div>
  );
}

export function LibraryBrowser({ libraryId }: { libraryId: string }) {
  const { user } = useAuth();
  const actor = user?.roles.includes('Admin') ? user.id : '';
  return (
    <LiveBrowser
      key={`${actor}:${libraryId}`}
      actor={actor}
      libraryId={libraryId}
    />
  );
}
function LiveBrowser({ libraryId, actor }: { libraryId: string; actor: string }) {
  const browser = useLibraryBrowser(libraryId);
  const selection = useLiveSelection(browser, actor);
  const { params, data, error, filters, order, total, previous, next, start } = browser;
  const shelves = useLibraryPreviewStats(libraryId, 'Live');
  const shelf = shelves.data?.collections.find((s) => s.collectionId === filters.collectionId);
  const scopeLabel = filters.collectionId
    ? (shelf?.name ?? 'Shelf')
    : (scopes.find((s) => s.value === filters.coverage)?.label ?? 'All games');
  const location = useLocation();
  const returnTo = location.pathname + location.search;
  const directory = libraryDirectory(params);
  const navigate = useNavigate();
  const tab = (value: string) => {
    if (value === 'preview')
      return previewPath(params, {
        mode: 'Draft',
      });
    const next = new URLSearchParams(params);
    next.set('tab', value);
    return `?${next}`;
  };
  const [layout, setLayout] = useLocalStorage<{
    games?: CatalogView;
    shelves?: CatalogView;
  }>({
    key: 'romd-library-layout',
    defaultValue: {},
    getInitialValueInEffect: false,
  });
  const context = filters.collectionId ? 'shelves' : 'games';
  const requestedView = params.get('layout');
  const view =
    requestedView === 'grid' || requestedView === 'list'
      ? requestedView
      : (layout[context] ?? (filters.collectionId ? 'grid' : 'list'));
  const size = useInspectorSize(800);
  const toolbar = useElementSize<HTMLDivElement>();
  const pageTop = useRef<HTMLDivElement>(null);
  const toolbarNode = useRef<HTMLDivElement>(null);
  const toolbarRef = useMergedRef(toolbar.ref, toolbarNode);
  const titles = data?.titles.items ?? [];
  const preview = useInspectorSelection({
    param: 'game',
    ids: titles.map((t) => t.id),
    panelId: catalogInspectorId,
  });
  const selected = titles.find((t) => t.id === preview.selectedId);
  const poster = selected?.artwork?.find((a) => a.role === 'Poster');
  const memberships = selected ? (data?.shelvesByTitle[selected.id] ?? []) : [];
  const anchor = useRef<{
    id?: string;
    offset: number;
  } | null>(null);
  const setView = (newView: CatalogView) => {
    if (newView === view) return;
    const bottom = toolbarNode.current?.getBoundingClientRect().bottom ?? 0;
    const first = Array.from(document.querySelectorAll<HTMLElement>('[data-inspector-row]')).find(
      (el) => el.getBoundingClientRect().bottom > bottom,
    );
    if (first)
      anchor.current = {
        id: first.dataset.inspectorRow,
        offset: Math.max(bottom, first.getBoundingClientRect().top),
      };
    browser.setLayout(newView);
    setLayout({
      ...layout,
      [context]: newView,
    });
  };
  useLayoutEffect(() => {
    const saved = anchor.current;
    if (!saved || !view) return;
    anchor.current = null;
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-inspector-row]')).find(
      (el) => el.dataset.inspectorRow === saved.id,
    );
    if (row) window.scrollBy?.(0, row.getBoundingClientRect().top - saved.offset);
  }, [
    view,
  ]);
  useRestoreCatalogPosition(returnTo, !!data);
  const page = (step: () => void) => {
    step();
    // Scroll to a normal-flow marker. A sticky toolbar is already in view even at row 48.
    pageTop.current?.scrollIntoView?.({
      block: 'start',
    });
    toolbarNode.current?.focus({
      preventScroll: true,
    });
  };
  const pagination = (
    <Group
      gap={4}
      wrap="nowrap"
    >
      <Tooltip label="Previous page">
        <ActionIcon
          variant="default"
          aria-label="Previous page"
          disabled={!previous || browser.pending}
          onClick={() => previous && page(previous)}
        >
          <IconChevronLeft size={16} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Next page">
        <ActionIcon
          variant="default"
          aria-label="Next page"
          disabled={!next || browser.pending}
          onClick={() => next && page(next)}
        >
          <IconChevronRight size={16} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
  if (error === 'Libraries.InvalidBaseline')
    return (
      <Navigate
        replace
        to={tab('overview')}
      />
    );
  const draft = data && !data.publishedAt;
  const hasFilters = !!(
    filters.query ||
    filters.systemKey ||
    filters.completeness ||
    filters.genre ||
    (filters.collectionId && filters.coverage)
  );
  const titleState = {
    libraryReturnTo: location.pathname + tab('browse'),
    libraryHistory: location.state?.libraryHistory,
  };
  return (
    <div className={workspace.page}>
      <LibraryHeader
        name={data?.name}
        status={draft ? 'Draft' : data?.hasPendingChanges ? 'Unpublished changes' : null}
        back={
          <Button
            component={Link}
            to={directory.directoryPath}
            variant="subtle"
            color="gray"
            px={0}
            leftSection={<IconArrowLeft size={15} />}
          >
            All libraries
          </Button>
        }
        extras={
          <Button
            component={Link}
            to={`${tab('sources')}&choose=1`}
            state={{
              ...location.state,
              selectionOrigin: data?.name,
            }}
            onClick={(e) => rememberCatalogPosition(returnTo, e)}
            id="add-games"
            aria-label="Add collections…"
            variant="subtle"
            leftSection={<IconPlus size={16} />}
            size="sm"
          >
            Add<span className={classes.addLabel}>&nbsp;collections…</span>
          </Button>
        }
        actions={
          <Button
            {...workspaceActionProps}
            component={Link}
            state={location.state}
            to={`${tab('overview')}&review=publication`}
            variant={draft || data?.hasPendingChanges ? 'filled' : 'light'}
          >
            Review &amp; publish
          </Button>
        }
      >
        <LibrarySections
          active="browse"
          returnTo={returnTo}
          onChange={(destination) =>
            navigate(tab(destination), {
              state: {
                ...location.state,
                selectionOrigin: destination === 'sources' ? data?.name : undefined,
              },
            })
          }
        />
      </LibraryHeader>
      {draft ? (
        <UnpublishedGames libraryId={libraryId} />
      ) : (
        <div className={classes.workspace}>
          <ScopeRail
            browser={browser}
            shelves={shelves}
            arrange={tab('collections')}
            actor={actor}
            selection={selection}
          />
          <div
            ref={size.ref}
            className={classes.main}
          >
            <InspectorLayout
              wide={size.wide}
              narrow="stack"
              inspector={
                selected && (
                  <InspectorPanel
                    id={catalogInspectorId}
                    title={selected.name}
                    onClose={preview.close}
                    navigation={{
                      onPrevious: selected !== titles[0] ? () => preview.move(-1) : undefined,
                      onNext: selected !== titles.at(-1) ? () => preview.move(1) : undefined,
                    }}
                  >
                    <Stack gap="sm">
                      <div className={classes.poster}>
                        <ArtworkFrame
                          artworkRole="Poster"
                          title={selected.name}
                          src={poster?.url ?? selected.coverUrl}
                          fit={poster?.fit === 'Cover' ? 'Cover' : 'Contain'}
                        />
                      </div>
                      <Text
                        fw={600}
                        size="sm"
                      >
                        {selected.system?.name ?? selected.platformName}
                        {selected.releaseDate ? ` · ${selected.releaseDate.slice(0, 4)}` : ''}
                      </Text>
                      <Text size="sm">
                        {selected.isPlayable
                          ? 'At least one eligible release is complete in this library.'
                          : 'No eligible release is complete in this library. Check the required files.'}
                      </Text>
                      <GameExplanation
                        targetId={libraryId}
                        gameId={selected.id}
                        name={selected.name}
                      />
                      <Text
                        fw={650}
                        size="xs"
                        c="dimmed"
                        tt="uppercase"
                      >
                        On shelves
                      </Text>
                      {memberships.length ? (
                        memberships.map((id) => (
                          <Anchor
                            key={id}
                            component="button"
                            size="sm"
                            ta="left"
                            onClick={() =>
                              selection.askBeforeSwitch(() => browser.scope(`s:${id}`))
                            }
                          >
                            {shelves.data?.collections.find((s) => s.collectionId === id)?.name ??
                              'View shelf'}
                          </Anchor>
                        ))
                      ) : (
                        <Text size="sm">No shelf yet</Text>
                      )}
                      {actor && (
                        <Button
                          variant="default"
                          disabled={selection.busy}
                          onClick={() => {
                            selection.range(selected.id, selected.name);
                            preview.close();
                          }}
                        >
                          {selection.from?.name && selection.from.id !== selected.id
                            ? 'Through this game'
                            : 'Select from here'}
                        </Button>
                      )}
                      <Button
                        component={Link}
                        to={titleSectionPath(selected.id, 'releases')}
                        state={titleState}
                        onClick={(e) => rememberCatalogPosition(returnTo, e)}
                        id="open-game-releases"
                        variant="light"
                      >
                        View releases
                      </Button>
                      <Button
                        component={Link}
                        to={titleSectionPath(selected.id)}
                        state={titleState}
                        onClick={(e) => rememberCatalogPosition(returnTo, e)}
                        id="open-game-title"
                        variant="default"
                      >
                        Open title
                      </Button>
                    </Stack>
                  </InspectorPanel>
                )
              }
            >
              <Stack
                gap="sm"
                style={{
                  '--catalog-toolbar-height': `${toolbar.height}px`,
                }}
              >
                {shelves.isError && (
                  <Alert color="orange">
                    Could not load shelves.{' '}
                    <Anchor
                      component="button"
                      onClick={() => void shelves.refetch()}
                    >
                      Retry
                    </Anchor>
                  </Alert>
                )}
                {shelf && (
                  <ShelfHeading
                    shelf={shelf}
                    titles={titles}
                  />
                )}
                <BrowserFilters browser={browser} />
                {browser.refreshed && !browser.expired && (
                  <Text
                    role="status"
                    size="sm"
                  >
                    The library changed. Showing fresh results from the first page.
                  </Text>
                )}
                <div
                  ref={pageTop}
                  aria-hidden="true"
                  className={classes.pageTop}
                />
                <div
                  className={classes.toolbar}
                  ref={toolbarRef}
                  tabIndex={-1}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <Text
                      size="sm"
                      fw={650}
                      truncate
                    >
                      {scopeLabel}
                    </Text>
                    <Text
                      size="sm"
                      c="dimmed"
                      role="status"
                      className={classes.range}
                    >
                      {start && titles.length
                        ? `${start.toLocaleString()}–${(start + titles.length - 1).toLocaleString()} of `
                        : ''}
                      {total?.toLocaleString() ?? (browser.countFailed ? '—' : '…')}
                    </Text>
                    {browser.countFailed && (
                      <Anchor
                        component="button"
                        size="xs"
                        onClick={() => void browser.recount()}
                      >
                        Retry count
                      </Anchor>
                    )}
                  </Group>
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <NativeSelect
                      aria-label="Sort games"
                      size="xs"
                      value={order}
                      data={[
                        ...(filters.collectionId
                          ? [
                              {
                                value: 'Shelf',
                                label: 'Shelf order',
                              },
                            ]
                          : []),
                        {
                          value: 'Name',
                          label: 'Title A–Z',
                        },
                        {
                          value: 'System',
                          label: 'System',
                        },
                      ]}
                      onChange={(e) =>
                        browser.filter({
                          order: e.currentTarget.value,
                        })
                      }
                    />
                    <GameLayoutControl
                      view={view}
                      setView={setView}
                      label="Game layout"
                    />
                    {pagination}
                  </Group>
                  {actor && (
                    <LiveSelectionTools
                      browser={browser}
                      selection={selection}
                    />
                  )}
                </div>
                {browser.expired || error ? (
                  <Alert
                    color="orange"
                    title={browser.expired ? 'The library changed' : 'Could not load these games'}
                  >
                    <Group>
                      <Button
                        size="xs"
                        variant="light"
                        onClick={browser.refresh}
                      >
                        Refresh games
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        onClick={browser.reset}
                      >
                        Reset to all games
                      </Button>
                    </Group>
                  </Alert>
                ) : (
                  <GameResults
                    library
                    selectable={!!actor}
                    selectedIds={selection.checked}
                    selectionDisabled={!selection.ready}
                    onToggleSelected={selection.toggle}
                    titles={titles}
                    view={view}
                    isLoading={!data}
                    preview={preview}
                    hasFilters={hasFilters}
                    onResetFilters={browser.clear}
                  />
                )}
                {(next || previous) && (
                  <Group justify="flex-end">
                    <Text
                      size="sm"
                      c="dimmed"
                    >
                      {titles.length} games on this page
                    </Text>
                    {pagination}
                  </Group>
                )}
                {actor && <LiveSelectionBar selection={selection} />}
              </Stack>
            </InspectorLayout>
          </div>
        </div>
      )}
    </div>
  );
}

function UnpublishedGames({ libraryId }: { libraryId: string }) {
  const setup = useLibrarySetup(libraryId);
  if (setup.isPending) return <Skeleton h={260} />;
  if (!setup.data?.configuration || setup.isError)
    return (
      <Alert
        color="orange"
        title="Could not load the draft"
      >
        <Button
          variant="subtle"
          onClick={() => void setup.refetch()}
        >
          Retry
        </Button>
      </Alert>
    );
  return (
    <DraftResults
      library={setup.data}
      configuration={setup.data.configuration}
      browse
    />
  );
}
