import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  NativeSelect,
  Skeleton,
  Stack,
  Tabs,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import type { LibraryPickPage, LibraryPickScope } from '@romd/admin-api-client';
import {
  IconArrowLeft,
  IconBan,
  IconBolt,
  IconBooks,
  IconChevronLeft,
  IconChevronRight,
  IconDeviceGamepad2,
  IconFilter,
  IconListCheck,
  IconPin,
  IconPlayerSkipForward,
  IconPlus,
  IconRefresh,
} from '@tabler/icons-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useDraftGuard } from '../../components/Administration/DraftGuard';
import workspace from '../../components/Workspace/Workspace.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useManagedSystems } from '../../hooks/api/useManagedSystems';
import { usePermissions } from '../../hooks/usePermissions';
import { rememberCatalogPosition, useRestoreCatalogPosition } from '../Catalog/catalogNavigation';
import { GameSearch, GameSystemFilter } from '../Catalog/GameBrowserControls';
import { CollectionRuleEditor } from '../Collections/CollectionRuleEditor';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import { collectionDirectory } from '../Collections/collectionNavigation';
import { ChangeTray } from './GameSelectionReview';
import { HandpickReuse } from './HandpickReuse';
import rail from './LibraryBrowser.module.css';
import { LibrarySections } from './LibrarySections';
import { libraryDirectory } from './libraryNavigation';
import { SelectionRow } from './SelectionRow';
import { ruleLabel } from './SelectionRules';
import classes from './SelectionWorkspace.module.css';
import {
  type LibraryPicksState,
  type PickFilters,
  pickLimit,
  pickPageSize,
  useLibraryPicks,
} from './useLibraryPicks';

type Section = {
  scope: LibraryPickScope;
  key?: string;
  name: string;
  count: number;
  icon: typeof IconBooks;
  group?: string;
};
const sections = (browser: LibraryPicksState) => {
  const { collection, page } = browser;
  const summary = page?.summary;
  const groups: Section[] = [
    {
      scope: 'Selected',
      name: 'All selected',
      icon: IconDeviceGamepad2,
      count: summary?.selectedCount ?? 0,
    },
    {
      scope: 'Handpicked',
      name: 'Handpicked',
      icon: IconPin,
      count: summary?.handpickedCount ?? 0,
    },
    {
      scope: 'Exceptions',
      name: 'Exceptions',
      icon: IconPlayerSkipForward,
      count: page?.skippedCount ?? 0,
    },
  ];
  if (!collection)
    groups.push({
      scope: 'Excluded',
      name: 'Excluded here',
      icon: IconBan,
      count: summary?.excludedCount ?? 0,
    });
  const updates = (page?.pendingAddCount ?? 0) + (page?.pendingRemoveCount ?? 0);
  if (collection && (updates || browser.filters.scope === 'Updates'))
    groups.push({
      scope: 'Updates',
      name: 'Pending updates',
      icon: IconRefresh,
      count: updates,
    });
  if (browser.filters.titleId)
    groups.push({
      scope: 'Inspect',
      name: 'This game',
      icon: IconDeviceGamepad2,
      count: page?.matchCount ?? 0,
    });
  for (const rule of browser.rules)
    groups.push({
      scope: 'Rule',
      key: rule.key,
      name: ruleLabel(rule),
      icon: IconFilter,
      count: rule.matchCount,
      group: 'Ongoing rules',
    });
  for (const source of summary?.collections ?? [])
    groups.push({
      scope: 'Source',
      key: source.id,
      name: source.role === 'Include' ? source.name : `${source.name} · ${source.role}`,
      icon: IconBooks,
      count: source.count,
      group: 'From collections',
    });
  return groups;
};
const idOf = (section: Section) => section.key ?? section.scope;
function SelectionRail({
  browser,
  options,
  active,
}: {
  browser: LibraryPicksState;
  options: Section[];
  active: Section;
}) {
  const change = (section: Section) => {
    if (section === active) return;
    browser.filter({
      scope: section.scope,
      ruleKey: section.scope === 'Rule' ? section.key : undefined,
      sourceId: section.scope === 'Source' ? section.key : undefined,
      titleId: undefined,
      search: '',
      systemKey: undefined,
    });
  };
  return (
    <>
      <nav
        className={rail.rail}
        aria-label={browser.collection ? 'Selection views' : 'Source views'}
      >
        {options.map((option, i) => (
          <div key={idOf(option)}>
            {option.group && options[i - 1]?.group !== option.group && (
              <Text
                className={classes.section}
                size="xs"
                fw={650}
                c="dimmed"
              >
                {option.group}
              </Text>
            )}
            <UnstyledButton
              className={rail.scope}
              aria-label={`${option.name} ${option.count.toLocaleString()} ${option.scope === 'Rule' ? (option.count === 1 ? 'match' : 'matches') : option.count === 1 ? 'game' : 'games'}`}
              aria-current={option === active ? 'page' : undefined}
              onClick={() => change(option)}
            >
              <option.icon size={16} />
              <span>{option.name}</span>
              <span className={classes.tally}>{option.count.toLocaleString()}</span>
            </UnstyledButton>
          </div>
        ))}
      </nav>
      <div className={rail.mobile}>
        <NativeSelect
          label={browser.collection ? 'Selection view' : 'Source view'}
          w="100%"
          value={idOf(active)}
          onChange={(e) => {
            const item = options.find((o) => idOf(o) === e.currentTarget.value);
            if (item) change(item);
          }}
          data={options.map((o) => ({
            value: idOf(o),
            label: `${o.group ? (o.scope === 'Rule' ? 'Rule · ' : 'Collection · ') : ''}${o.name} (${o.count.toLocaleString()})`,
          }))}
        />
      </div>
    </>
  );
}

function readFilters(params: URLSearchParams): PickFilters {
  const group = params.get('choice');
  const scope =
    group === 'Handpicked' || group === 'Exceptions' || group === 'Excluded' || group === 'Updates'
      ? group
      : 'Selected';
  const ruleKey = params.get('choiceRule') || undefined;
  const sourceId = params.get('choiceSource') || undefined;
  const titleId = params.get('choiceGame') || undefined;
  return {
    scope: titleId ? 'Inspect' : ruleKey ? 'Rule' : sourceId ? 'Source' : scope,
    ruleKey,
    sourceId,
    titleId,
    localFilesOnly: false,
    search: params.get('choiceFind') ?? '',
    systemKey: params.get('choiceSystem') || undefined,
  };
}

function useSavedSelection(targetId: string, collection: boolean) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const guard = useDraftGuard();
  const browser = useLibraryPicks(targetId, params, collection, {
    filters: readFilters(params),
    pages: Array.isArray(state?.selectionPages) ? state.selectionPages : [],
  });
  const { filters, pages } = browser;
  // Replace only this editor's filters. The Live search and browser position travel back unchanged.
  const persist = useEffectEvent((filters: PickFilters, pages: string[]) => {
    const next = new URLSearchParams(params);
    const group = [
      'Handpicked',
      'Exceptions',
      'Excluded',
      'Updates',
    ].includes(filters.scope)
      ? filters.scope
      : undefined;
    for (const [key, value] of Object.entries({
      choice: group ?? (collection ? undefined : 'Selected'),
      choiceGame: filters.titleId,
      choiceRule: filters.ruleKey,
      choiceSource: filters.sourceId,
      choiceFind: filters.search,
      choiceSystem: filters.systemKey,
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (next.toString() === params.toString() && pages.at(-1) === state?.selectionPages?.at(-1))
      return;
    guard.navigateWithinEditor(() =>
      setParams(next, {
        replace: true,
        preventScrollReset: true,
        state: {
          ...state,
          selectionPages: pages,
        },
      }),
    );
  });
  useEffect(() => {
    persist(filters, pages);
  }, [
    filters,
    pages,
  ]);
  return browser;
}

function SelectionHeader({ browser, targetId }: { browser: LibraryPicksState; targetId: string }) {
  const { collection, page } = browser;
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const directory = collection ? collectionDirectory(params) : libraryDirectory(params);
  const tabs = [
    [
      'build',
      'Build',
    ],
    [
      'selection',
      'Selection',
    ],
    [
      'audiences',
      'Audiences',
    ],
    [
      'preview',
      'Preview',
    ],
  ];
  const path = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    for (const key of Array.from(next.keys())) if (key.startsWith('choice')) next.delete(key);
    return next;
  };
  const add = path('picks');
  add.set('from', collection ? 'selection' : 'sources');
  const tabState = {
    ...state,
    selectionPages: undefined,
    selectionOrigin: undefined,
  };
  const backProps = {
    color: 'gray',
    variant: 'subtle',
    p: 0,
    leftSection: <IconArrowLeft size={15} />,
  };
  const badge = (
    <Badge
      color="teal"
      variant="light"
    >
      {collection ? (browser.smart ? 'Dynamic' : 'Curated') : 'Draft'}
    </Badge>
  );
  return (
    <>
      <Group
        justify="space-between"
        gap="xs"
      >
        {state?.selectionOrigin ? (
          <Button
            {...backProps}
            onClick={() => navigate(-1)}
          >
            Back to {state.selectionOrigin}
          </Button>
        ) : (
          <Button
            component={Link}
            {...backProps}
            to={collection ? directory.directoryPath : `?${path('sources')}`}
            state={
              collection
                ? {
                    collectionId: targetId,
                  }
                : undefined
            }
          >
            {collection ? 'All collections' : 'Back to sources'}
          </Button>
        )}
        <div className={classes.mobileBadge}>{badge}</div>
      </Group>
      <Group
        className={classes.hero}
        justify="space-between"
        gap="xs"
      >
        <Group gap="xs">
          <Title
            className={workspace.heading}
            order={1}
          >
            {page?.name ?? state?.pickLibraryName ?? (collection ? 'Collection' : 'Library')}
          </Title>
          <div className={classes.desktopBadge}>{badge}</div>
        </Group>
        <Button
          {...workspaceActionProps}
          component={Link}
          to={`?${add}`}
          state={{
            ...tabState,
            pickLibraryName: page?.name,
          }}
          leftSection={<IconPlus size={16} />}
        >
          {collection ? 'Add games' : 'Add individual games'}
        </Button>
      </Group>
      {collection ? (
        <Tabs
          className={classes.tabs}
          classNames={{
            list: workspace.tabsList,
            tab: workspace.tab,
          }}
          value="selection"
          onChange={(tab) => {
            if (tab)
              setParams(path(tab), {
                state: tabState,
              });
          }}
        >
          <Tabs.List>
            {tabs.map(([key, label]) => (
              <Tabs.Tab
                key={key}
                value={key}
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
      ) : (
        <LibrarySections
          active="selection"
          onChange={(tab) =>
            setParams(path(tab), {
              state: tabState,
            })
          }
        />
      )}
    </>
  );
}

function PageControls({
  browser,
  go,
}: {
  browser: LibraryPicksState;
  go: (action: () => void) => void;
}) {
  const first = browser.pages.length * pickPageSize + 1;
  const count = browser.page?.matchCount ?? 0;
  return (
    <Group
      wrap="nowrap"
      gap="xs"
    >
      <Text
        size="sm"
        c="dimmed"
        role="status"
      >
        {browser.busy
          ? 'Loading…'
          : count
            ? `${first.toLocaleString()}–${(first + browser.games.length - 1).toLocaleString()} of ${count.toLocaleString()}`
            : '0 games'}
      </Text>
      <ActionIcon
        variant="default"
        aria-label="Previous page"
        disabled={!browser.pages.length || browser.busy}
        onClick={() => go(browser.previous)}
      >
        <IconChevronLeft size={16} />
      </ActionIcon>
      <ActionIcon
        variant="default"
        aria-label="Next page"
        disabled={!browser.page?.titles.nextCursor || browser.busy}
        onClick={() => go(browser.next)}
      >
        <IconChevronRight size={16} />
      </ActionIcon>
    </Group>
  );
}

function description(browser: LibraryPicksState, active: Section) {
  const { collection, page } = browser;
  const count = active.count.toLocaleString();
  const games = active.count === 1 ? 'game' : 'games';
  switch (active.scope) {
    case 'Selected':
      return collection
        ? `${count} unique ${games} · ${page?.automaticCount.toLocaleString()} automatic · ${page?.summary?.handpickedCount.toLocaleString()} handpicked`
        : `${count} unique ${games} before audience limits. Publish to change Live access.`;
    case 'Handpicked':
      return 'Individual additions and pinned games stay when rules change.';
    case 'Exceptions':
      return 'Skipped across all ongoing rules. Restore a game to let rules include it again.';
    case 'Excluded':
      return 'Blocked across every source in this library. Clear an exclusion to let the sources decide.';
    case 'Source':
      return 'All members of this collection. Exclude here affects this library only.';
    case 'Rule':
      return `${count} ${active.count === 1 ? 'match' : 'matches'} before exceptions. Each game counts once across all rules.`;
    case 'Updates':
      return 'Pin games to keep them when they stop matching.';
    default:
      return collection
        ? 'Manage this game for everyone using this collection.'
        : 'Changes here affect this library only.';
  }
}

export function SelectionWorkspace({
  targetId,
  collection = false,
}: {
  targetId: string;
  collection?: boolean;
}) {
  const browser = useSavedSelection(targetId, collection);
  const [editing, setEditing] = useState(false);
  const { canManageUsers } = usePermissions();
  const [reusing, setReusing] = useState<LibraryPickPage>();
  const [editReview, setEditReview] = useState(0);
  const { page, filters, filter, selection, stale, matchError, error, busy } = browser;
  const location = useLocation();
  const options = sections(browser);
  const active =
    options.find((o) => idOf(o) === (filters.ruleKey ?? filters.sourceId ?? filters.scope)) ??
    options[0];
  const rule = browser.rules.find((r) => r.key === filters.ruleKey);
  const source = page?.summary?.collections.find((c) => c.id === filters.sourceId);
  const systems = useManagedSystems();
  const input = useRef<HTMLInputElement>(null);
  useHotkeys([
    [
      '/',
      () => input.current?.focus(),
    ],
  ]);
  const start = useRef<HTMLDivElement>(null);
  const path = location.pathname + location.search;
  useRestoreCatalogPosition(path, !!page && !busy);
  const pager = (
    <PageControls
      browser={browser}
      go={(action) => {
        action();
        start.current?.scrollIntoView?.({
          block: 'start',
        });
        start.current?.focus({
          preventScroll: true,
        });
      }}
    />
  );
  const filtered = filters.search || filters.systemKey;
  const locked = !!selection || busy || !!error;
  return (
    <div className={workspace.page}>
      <SelectionHeader
        browser={browser}
        targetId={targetId}
      />
      {error ? (
        <Alert
          color="red"
          title="Could not load selection"
        >
          {error.message}{' '}
          <Button
            variant="subtle"
            onClick={browser.retry}
          >
            {browser.pages.length ? 'First page' : 'Retry'}
          </Button>
          {filters.scope !== 'Selected' && (
            <Button
              variant="subtle"
              onClick={() =>
                filter({
                  scope: 'Selected',
                  ruleKey: undefined,
                  sourceId: undefined,
                  titleId: undefined,
                })
              }
            >
              All selected
            </Button>
          )}
        </Alert>
      ) : !page ? (
        <Skeleton h={240} />
      ) : (
        <div className={classes.workspace}>
          <SelectionRail
            browser={browser}
            options={options}
            active={active}
          />
          <section
            aria-label={active.name}
            className={classes.main}
          >
            <Group
              gap="xs"
              align="center"
              justify="space-between"
            >
              <Title
                order={2}
                className={rule || source ? workspace.sectionHeading : classes.viewTitle}
              >
                {active.name}
              </Title>
              {collection && (
                <Group gap="xs">
                  <Button
                    variant="light"
                    {...workspaceActionProps}
                    leftSection={<IconFilter size={15} />}
                    onClick={() => setEditing(true)}
                    disabled={busy || browser.save.isPending || (!!selection && !browser.groups)}
                  >
                    {rule ? 'Edit rule' : browser.rules.length ? 'Edit rules' : 'Add rule'}
                  </Button>
                  {!!browser.rules.length && (
                    <Button
                      {...workspaceActionProps}
                      variant="default"
                      leftSection={
                        browser.smart ? <IconListCheck size={15} /> : <IconBolt size={15} />
                      }
                      onClick={() =>
                        browser.beginRuleReview(undefined, browser.smart ? 'Curated' : 'Smart')
                      }
                      disabled={locked}
                    >
                      {browser.smart ? 'Switch to Curated' : 'Make Dynamic'}
                    </Button>
                  )}
                  {rule && (
                    <Button
                      {...workspaceActionProps}
                      variant="subtle"
                      color="red"
                      disabled={locked}
                      onClick={() => browser.beginRuleReview(rule)}
                    >
                      Stop following
                    </Button>
                  )}
                </Group>
              )}
              {!collection &&
                canManageUsers &&
                active.scope === 'Handpicked' &&
                active.count > 0 && (
                  <Button
                    {...workspaceActionProps}
                    variant="light"
                    disabled={locked}
                    onClick={() => setReusing(page)}
                  >
                    Create collection from handpicks
                  </Button>
                )}
              {rule && !collection && (
                <Button
                  variant="default"
                  {...workspaceActionProps}
                  disabled={locked}
                  onClick={() => browser.beginRuleReview(rule)}
                >
                  Stop following
                </Button>
              )}
              {source && !source.isSystem && (
                <Button
                  {...workspaceActionProps}
                  id="open-source"
                  component={Link}
                  state={{
                    selectionOrigin: page.name,
                  }}
                  onClick={(event) => rememberCatalogPosition(path, event)}
                  to={`/collections/${source.id}?tab=selection`}
                  variant="light"
                >
                  Open shared Selection
                </Button>
              )}
              {!collection && !rule && !source && (
                <Anchor
                  component={Link}
                  size="sm"
                  to="?tab=sources"
                >
                  Edit sources
                </Anchor>
              )}
            </Group>
            <Text
              c="dimmed"
              size="sm"
              mt={4}
            >
              {description(browser, active)}
            </Text>
            {collection &&
              (browser.smart ? (
                <div
                  className={classes.pending}
                  data-smart={page.refreshState}
                >
                  <Group
                    justify="space-between"
                    gap="xs"
                  >
                    <Group gap={6}>
                      <IconBolt size={17} />
                      <Text
                        fw={600}
                        size="sm"
                      >
                        {page.refreshState === 'Failed'
                          ? 'Refresh failed'
                          : page.refreshState === 'Pending'
                            ? 'Waiting for refresh'
                            : 'Automatic updates on'}
                      </Text>
                    </Group>
                    {page.lastRefreshedAt && (
                      <Text
                        component="time"
                        dateTime={page.lastRefreshedAt}
                        size="xs"
                        c="dimmed"
                        title={new Date(page.lastRefreshedAt).toLocaleString()}
                      >
                        Checked{' '}
                        {new Date(page.lastRefreshedAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </Text>
                    )}
                  </Group>
                  <Text
                    size="xs"
                    mt={4}
                  >
                    {page.refreshState === 'Failed'
                      ? 'The last complete list is still available. Automatic retries are on. Review the changes to retry now.'
                      : page.refreshState === 'Pending'
                        ? 'Showing the last complete list. Drafts using this collection for games must wait to publish.'
                        : 'Matching games join automatically. Pins stay and skips stay out. Shared shelves update immediately for games people can already access.'}
                  </Text>
                  {(page.refreshState !== 'Current' ||
                    !!(page.pendingAddCount || page.pendingRemoveCount)) && (
                    <Group
                      mt="xs"
                      justify="space-between"
                      gap="xs"
                    >
                      <Text size="sm">
                        {page.pendingAddCount.toLocaleString()} arriving ·{' '}
                        {page.pendingRemoveCount.toLocaleString()} leaving
                      </Text>
                      <Button
                        variant="light"
                        size="compact-sm"
                        disabled={locked}
                        onClick={() => browser.beginRuleReview()}
                      >
                        {page.refreshState === 'Failed' ? 'Review and retry' : 'Review now'}
                      </Button>
                    </Group>
                  )}
                </div>
              ) : (
                <Text
                  size="xs"
                  c="dimmed"
                  mt={4}
                >
                  {browser.rules.length ? 'You approve rule updates. ' : ''}Shared shelves update on
                  save. Access changes on publication.
                  {browser.rules.length > 0 &&
                    !page.pendingAddCount &&
                    !page.pendingRemoveCount &&
                    ' No pending updates.'}
                </Text>
              ))}
            {collection &&
              !browser.smart &&
              !!(page.pendingAddCount || page.pendingRemoveCount) && (
                <Group
                  className={classes.pending}
                  justify="space-between"
                >
                  <Text
                    size="sm"
                    fw={600}
                  >
                    {page.pendingAddCount.toLocaleString()} arriving ·{' '}
                    {page.pendingRemoveCount.toLocaleString()} leaving
                  </Text>
                  <Button
                    {...workspaceActionProps}
                    variant="light"
                    size="xs"
                    onClick={() => browser.beginRuleReview()}
                    disabled={locked}
                  >
                    Review updates
                  </Button>
                </Group>
              )}
            {browser.saved && (
              <Text
                mt="sm"
                size="sm"
                c="teal"
                role="status"
              >
                {browser.saved}
              </Text>
            )}
            {selection && browser.updating && (
              <Text
                mt="sm"
                size="sm"
                role="status"
              >
                {browser.behavior
                  ? `Switch to ${collectionBehaviorLabel(browser.behavior)}`
                  : browser.stop
                    ? `Stop following ${ruleLabel(browser.stop)}`
                    : 'Update from rules'}{' '}
                · Review or clear to continue editing.
              </Text>
            )}
            {filters.scope !== 'Inspect' && (
              <div className={classes.filters}>
                <GameSearch
                  inputRef={input}
                  label="Search games"
                  value={filters.search}
                  busy={busy}
                  onChange={(search) =>
                    filter({
                      search: search.slice(0, 200),
                    })
                  }
                />
                <GameSystemFilter
                  choices={
                    systems.data?.filter((s) => s.enabled || s.key === filters.systemKey) ?? []
                  }
                  loading={systems.isLoading}
                  failed={systems.isError}
                  value={filters.systemKey}
                  onChange={(key) =>
                    filter({
                      systemKey: key ?? undefined,
                    })
                  }
                />
              </div>
            )}
            <div
              ref={start}
              className={classes.toolbar}
              tabIndex={-1}
            >
              <Text
                size="sm"
                fw={600}
              >
                Games
              </Text>
              <Text
                className={classes.sourceColumn}
                size="sm"
                fw={600}
              >
                Source & status
              </Text>
              {pager}
            </div>
            {busy ? (
              <Skeleton
                h={200}
                mt="md"
              />
            ) : browser.games.length ? (
              <>
                <ul className={classes.list}>
                  {browser.games.map((game) => (
                    <SelectionRow
                      key={game.id}
                      game={game}
                      browser={browser}
                      targetId={targetId}
                    />
                  ))}
                </ul>
                {(browser.pages.length > 0 || page.titles.nextCursor) && (
                  <Group
                    justify="flex-end"
                    mt="sm"
                  >
                    {pager}
                  </Group>
                )}
              </>
            ) : (
              <Stack
                align="center"
                gap="xs"
                py="xl"
              >
                <IconDeviceGamepad2
                  size={34}
                  stroke={1.5}
                />
                <Text fw={600}>
                  {filtered
                    ? 'No games match these filters'
                    : rule
                      ? 'No matches yet'
                      : filters.scope === 'Exceptions'
                        ? 'No games skipped'
                        : filters.scope === 'Excluded'
                          ? 'No exclusions'
                          : 'No games here yet'}
                </Text>
                {rule && !filtered && (
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    This rule is still active. Future matches will appear here.
                  </Text>
                )}
                {filtered && (
                  <Button
                    variant="light"
                    onClick={() =>
                      filter({
                        search: '',
                        systemKey: undefined,
                      })
                    }
                  >
                    Clear filters
                  </Button>
                )}
              </Stack>
            )}
          </section>
        </div>
      )}
      {(stale || matchError) && (
        <Alert color="orange">
          {stale
            ? browser.groups
              ? 'The selection changed. Open Edit rules to check the latest version.'
              : 'The saved selection changed. Discard and reload before editing.'
            : matchError?.message}
        </Alert>
      )}
      {browser.choices.size + browser.changes.length + browser.pins.length >= pickLimit && (
        <Alert>Review these changes before editing more games.</Alert>
      )}
      {reusing && canManageUsers && (
        <HandpickReuse
          libraryId={targetId}
          page={reusing}
          filtered={!!filtered}
          onClose={() => setReusing(undefined)}
          onReload={() => {
            setReusing(undefined);
            browser.retry();
          }}
          onSaved={(replace) => {
            setReusing(undefined);
            if (replace) browser.filter({});
          }}
        />
      )}
      {editing && page && (
        <CollectionRuleEditor
          targetId={targetId}
          focusKey={rule?.key}
          browser={browser}
          onClose={() => setEditing(false)}
          onReview={(groups, skipped, activate) => {
            browser.reviewGroups(groups, skipped, activate);
            setEditReview((n) => n + 1);
            setEditing(false);
          }}
        />
      )}
      {selection && !editing && (
        <ChangeTray
          key={editReview}
          editRules={browser.groups ? () => setEditing(true) : undefined}
          browser={browser}
          libraryName={page?.name ?? 'Selection'}
        />
      )}
    </div>
  );
}
