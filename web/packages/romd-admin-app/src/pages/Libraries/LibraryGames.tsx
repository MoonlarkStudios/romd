import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  NativeSelect,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import {
  type Library,
  type LibraryConfiguration,
  type LibraryEvaluation,
  previewLibraryConfiguration,
} from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { libraryManagementKeys, useLibraries } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { type GameOverride, LibraryRules } from './LibraryRules';
import { requiresSource } from './LibrarySource';
import { exclusionReasons } from './libraryEvaluation';

export function LibraryGames({
  library,
  onDirtyChange,
  section = 'games',
  onReload,
  onAddGames,
  onPreview,
}: {
  library: Library;
  onDirtyChange: (dirty: boolean) => void;
  section?: 'games' | 'sources' | 'limits';
  onReload?: () => void;
  onAddGames?: (scope: 'Available' | 'Picked') => void;
  onPreview?: () => void;
}) {
  const [panel, setPanel] = useState('rules');
  const [evaluation, setEvaluation] = useState<LibraryEvaluation>();
  // A switch between editor tabs should always reveal the requested controls.
  useLayoutEffect(() => {
    if (section !== 'games') setPanel('rules');
  }, [
    section,
  ]);
  return (
    <div>
      <SegmentedControl
        className={classes.mobilePanels}
        fullWidth
        value={panel}
        onChange={setPanel}
        data={[
          {
            value: 'rules',
            label:
              section === 'games'
                ? 'Game selection'
                : section === 'sources'
                  ? 'Sources'
                  : 'Audience limits',
          },
          {
            value: 'results',
            label: evaluation
              ? `Results · ${evaluation.matchingCount.toLocaleString()}`
              : 'Results',
          },
        ]}
        mb="lg"
      />
      <LibraryRules
        library={library}
        section={section}
        onReload={onReload}
        evaluation={evaluation}
        onAddGames={onAddGames}
        onDirtyChange={onDirtyChange}
        onPreview={onPreview}
        layout={(editor, configuration, override, saving) => (
          <div className={classes.gamesWorkspace}>
            <div className={panel === 'results' ? classes.mobileHidden : undefined}>{editor}</div>
            <div className={panel === 'rules' ? classes.mobileHidden : undefined}>
              {requiresSource(configuration) ? (
                <Alert color="orange">
                  This older library has a missing dependency. Rebuild it with collections or
                  bundles in a new draft.
                </Alert>
              ) : (
                <DraftResults
                  library={library}
                  configuration={configuration}
                  override={override}
                  saving={saving}
                  onEvaluation={section === 'games' ? undefined : setEvaluation}
                />
              )}
            </div>
          </div>
        )}
      />
    </div>
  );
}

function DraftResults({
  library,
  configuration,
  override,
  saving,
  onEvaluation,
}: {
  onEvaluation?: (current: LibraryEvaluation | undefined) => void;
  override: GameOverride;
  saving: boolean;
  library: Library;
  configuration: LibraryConfiguration;
}) {
  const sources = useCollections(undefined, configuration.titleSelectionMode === 'Builder');
  const compact = !!library.revision;
  const libraries = useLibraries(
    configuration.titleSelectionMode === 'Builder' &&
      (!compact || !!configuration.sourceLibraryId || !!configuration.libraryInputs?.length),
    compact,
  );
  const libraryName = (id: string) => libraries.data?.find((l) => l.id === id)?.name ?? 'Library';
  const names = new Map(
    sources.data?.map((c) => [
      c.id,
      c.name,
    ]),
  );
  const [search, setSearch] = useState('');
  const [view, setView] = useState('matching');
  const [cursor, setCursor] = useState<string | undefined>();
  const [pageStart, setPageStart] = useState<string>();
  const [resume, setResume] = useState<string>();
  const focus = useRef<{
    id: string;
    index: number;
    top: number;
  } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const serialized = JSON.stringify(configuration);
  const [debounced] = useDebouncedValue(serialized, 600);
  const [debouncedSearch] = useDebouncedValue(search, 400);
  const waiting = serialized !== debounced || search !== debouncedSearch;
  // Associate the cursor with the exact draft and filters that produced it.
  const filterKey = JSON.stringify([
    library.revision,
    serialized,
    search,
    view,
  ]);
  const [cursorKey, setCursorKey] = useState('');
  const activeCursor = cursorKey === filterKey ? cursor : undefined;
  const scope = JSON.stringify([
    {
      ...configuration,
      includeTitleIds: undefined,
      excludeTitleIds: undefined,
    },
    search,
    view,
  ]);
  const [pageScope, setPageScope] = useState('');
  const resumeAfterTitleId = activeCursor || scope !== pageScope ? undefined : resume;
  const firstPage = () => {
    setCursor(undefined);
    setResume(undefined);
    setPageStart(undefined);
    setPageScope('');
  };
  const query = useQuery({
    queryKey: [
      ...libraryManagementKeys.evaluations(),
      library.id,
      library.configuration,
      library.revision,
      debounced,
      view,
      debouncedSearch,
      activeCursor,
      resumeAfterTitleId,
    ],
    enabled: !waiting,
    // A preview key contains the editable configuration, including every explicit ID.
    // Do not retain a copy for each past search and cursor.
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await previewLibraryConfiguration({
        path: {
          libraryId: library.id,
        },
        body: {
          configuration: JSON.parse(debounced) as LibraryConfiguration,
          ...(compact
            ? {
                useSavedChoices: true,
                limit: 24,
              }
            : {}),
          view,
          query: debouncedSearch,
          cursor: activeCursor,
          ...(resumeAfterTitleId
            ? {
                resumeAfterTitleId,
              }
            : {}),
        },
        signal,
      });
      if (response.error || !response.data)
        throw new Error(
          response.error &&
            typeof response.error === 'object' &&
            'detail' in response.error &&
            typeof response.error.detail === 'string'
            ? response.error.detail
            : 'Could not evaluate these rules.',
        );
      if (compact && response.data.setupRevision !== library.revision)
        throw new Error('This draft changed. Reload saved setup to see the latest games.');
      return response.data;
    },
  });
  const refreshing = waiting || query.isFetching;
  const data = refreshing || query.isError ? undefined : query.data;
  useLayoutEffect(() => {
    onEvaluation?.(data);
  }, [
    onEvaluation,
    data,
  ]);
  const previous = useRef<typeof data>(undefined);
  const rows = data ?? (focus.current && !query.isError ? previous.current : undefined);
  useLayoutEffect(() => {
    if (!data) return;
    previous.current = data;
    const anchor = focus.current;
    if (!anchor) return;
    focus.current = null;
    const node = panel.current;
    const inputs = Array.from(node?.querySelectorAll<HTMLSelectElement>('select[data-game]') ?? []);
    const target =
      inputs.find((i) => i.dataset.game === anchor.id) ??
      inputs[Math.min(anchor.index, inputs.length - 1)];
    if (!target) {
      node?.focus({
        preventScroll: true,
      });
      return;
    }
    if (document.activeElement === document.body || document.activeElement === target) {
      target.focus({
        preventScroll: true,
      });
      const shift = target.getBoundingClientRect().top - anchor.top;
      if (shift) window.scrollBy(0, shift);
    }
  }, [
    data,
  ]);
  return (
    <Stack
      gap="lg"
      className={classes.resultsPanel}
      ref={panel}
      tabIndex={-1}
    >
      <Title
        order={2}
        className={classes.sectionHeading}
      >
        Game results
      </Title>
      <Text
        size="sm"
        c="dimmed"
      >
        {configuration.titleSelectionMode === 'Builder'
          ? 'Distinct games compared with saved settings'
          : 'Compared with saved rules'}
      </Text>
      <div
        className={classes.changeSummary}
        aria-live="polite"
        aria-busy={!data && !query.isError}
      >
        {query.isError ? (
          <Alert
            color="red"
            title="Evaluation unavailable"
          >
            {query.error.message}
            <Button
              variant="subtle"
              onClick={() =>
                activeCursor || resumeAfterTitleId ? firstPage() : void query.refetch()
              }
            >
              {activeCursor || resumeAfterTitleId ? 'Restart results' : 'Try again'}
            </Button>
          </Alert>
        ) : !data ? (
          <Group>
            <Loader size="sm" />
            <Text size="sm">Checking game eligibility…</Text>
          </Group>
        ) : (
          <Stack gap="sm">
            <Text
              fw={650}
              size="lg"
            >
              {data.matchingCount.toLocaleString()} eligible games
            </Text>
            {compact && (
              <Group
                gap="md"
                mt={4}
              >
                <Text size="sm">{data.visibleOwnedCount?.toLocaleString()} visible owned</Text>
                <Text size="sm">{data.playableCount?.toLocaleString()} playable</Text>
              </Group>
            )}
            <Group gap="sm">
              <Button
                size="compact-sm"
                variant="light"
                onClick={() => {
                  firstPage();
                  setView('added');
                }}
              >
                {data.addedCount} added
              </Button>
              <Button
                size="compact-sm"
                variant="light"
                color={data.removedCount ? 'orange' : 'gray'}
                onClick={() => {
                  firstPage();
                  setView('removed');
                }}
              >
                {data.removedCount} removed
              </Button>
            </Group>
            {data.removalReasons.map((reason) => (
              <Text
                key={reason.reason}
                size="sm"
              >
                {reason.count} · {exclusionReasons[reason.reason] ?? reason.reason}
              </Text>
            ))}
            <Text
              size="xs"
              c="dimmed"
            >
              {data.savedCount.toLocaleString()} eligible in saved settings
              {(configuration.sourceMode === 'LiveRules' ||
                configuration.libraryInputs?.some((i) => i.mode === 'LiveRules')) &&
                '. Review publication to compare with what players see.'}
            </Text>
          </Stack>
        )}
      </div>
      <TextInput
        label="Find a game in the catalog"
        value={search}
        onChange={(e) => {
          firstPage();
          setSearch(e.currentTarget.value);
          setView('all');
        }}
      />
      <Select
        label="Show results"
        value={view}
        allowDeselect={false}
        onChange={(v) => {
          if (v) {
            firstPage();
            setView(v);
          }
        }}
        data={[
          {
            value: 'matching',
            label: 'Matching games',
          },
          {
            value: 'added',
            label: 'Added by this draft',
          },
          {
            value: 'removed',
            label: 'Removed by this draft',
          },
          {
            value: 'excluded',
            label: 'Excluded games',
          },
          {
            value: 'all',
            label: 'All catalog games',
          },
        ]}
      />
      {rows && (
        <>
          {rows.page.items.length === 0 ? (
            <Text c="dimmed">No games match this view and search.</Text>
          ) : (
            <ul
              className={classes.evaluationList}
              aria-label="Game results"
            >
              {rows.page.items.map((game, index) => (
                <li
                  key={game.id}
                  className={classes.evaluationRow}
                >
                  <GameCover
                    url={game.coverUrl}
                    className={classes.evaluationCover}
                  />
                  <Stack
                    gap={5}
                    style={{
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    <Group
                      justify="space-between"
                      gap="xs"
                    >
                      <Text fw={600}>{game.name}</Text>
                      <Badge color={game.isEligible ? 'teal' : 'gray'}>
                        {game.isEligible ? 'Eligible' : 'Excluded'}
                      </Badge>
                    </Group>
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {game.platformName}
                    </Text>
                    <Text size="sm">
                      {game.reason
                        ? (exclusionReasons[game.reason] ?? game.reason)
                        : game.isPlayable
                          ? 'Owned and playable'
                          : game.isOwned
                            ? 'Missing required files'
                            : 'No owned release'}
                    </Text>
                    {game.ratingCategory && (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        Selected rating: {game.ratingBoard?.toUpperCase()} · {game.ratingCategory}
                        {game.ratingAge != null ? ` · age ${game.ratingAge}` : ''}
                      </Text>
                    )}
                    {configuration.titleSelectionMode === 'Builder' && (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        {[
                          ...(game.sourceCollectionIds ?? []).map(
                            (id) =>
                              (configuration.excludedCollectionIds?.includes(id)
                                ? 'Excluded by '
                                : configuration.requiredCollectionIds?.includes(id)
                                  ? 'Required · '
                                  : '') + (names.get(id) ?? 'Selected collection'),
                          ),
                          ...(game.fromAllTrackedGames
                            ? [
                                'All tracked games',
                              ]
                            : []),
                          ...(game.ruleMatched
                            ? [
                                'Matching rule',
                              ]
                            : []),
                          ...(configuration.sourceLibraryId
                            ? [
                                (game.audienceBlocks?.includes('OutsideSourceLibrary')
                                  ? 'Missing '
                                  : 'Required · ') +
                                  libraryName(configuration.sourceLibraryId) +
                                  (configuration.sourceMode === 'LiveRules'
                                    ? ' (Live rules)'
                                    : ' (Published)'),
                              ]
                            : []),
                          ...(game.matchedInputs ?? []).map(
                            (i) =>
                              (i.role === 'Exclude'
                                ? 'Excluded by '
                                : i.role === 'Require'
                                  ? 'Required · '
                                  : '') +
                              libraryName(i.libraryId) +
                              (i.mode === 'LiveRules' ? ' (Live rules)' : ' (Published)'),
                          ),
                          ...(configuration.requiredCollectionIds ?? [])
                            .filter((id) => !game.sourceCollectionIds?.includes(id))
                            .map((id) => `Missing ${names.get(id) ?? 'required collection'}`),
                          ...(configuration.libraryInputs ?? [])
                            .filter(
                              (i) =>
                                i.role === 'Require' &&
                                !game.matchedInputs?.some(
                                  (m) => m.libraryId === i.libraryId && m.mode === i.mode,
                                ),
                            )
                            .map((i) => `Missing ${libraryName(i.libraryId)}`),
                          ...(game.audienceBlocks ?? [])
                            .filter((b) => b !== game.reason && b !== 'OutsideSourceLibrary')
                            .map((b) => exclusionReasons[b] ?? b),
                          ...(configuration.excludeTitleIds?.includes(game.id) &&
                          game.reason !== 'ManualExclude'
                            ? [
                                'Individual exclusion',
                              ]
                            : []),
                          ...(configuration.includeTitleIds?.includes(game.id)
                            ? [
                                'Individual addition',
                              ]
                            : []),
                        ].join(' · ')}
                      </Text>
                    )}
                    {compact && (
                      <Button
                        component={Link}
                        variant="subtle"
                        size="compact-xs"
                        w="fit-content"
                        to={`?tab=sources&choiceGame=${game.id}`}
                      >
                        Manage local choice
                      </Button>
                    )}
                    {!compact && configuration.titleSelectionMode === 'Builder' && (
                      <NativeSelect
                        size="xs"
                        aria-label={`Selection for ${game.name}`}
                        value={
                          configuration.excludeTitleIds?.includes(game.id)
                            ? 'Exclude'
                            : configuration.includeTitleIds?.includes(game.id)
                              ? 'Include'
                              : 'Automatic'
                        }
                        data-game={game.id}
                        disabled={saving}
                        onChange={(event) => {
                          const action = event.currentTarget.value;
                          if (
                            action === 'Automatic' ||
                            action === 'Include' ||
                            action === 'Exclude'
                          ) {
                            focus.current = {
                              id: game.id,
                              index,
                              top: event.currentTarget.getBoundingClientRect().top,
                            };
                            setResume(activeCursor || resumeAfterTitleId ? pageStart : undefined);
                            setCursor(undefined);
                            override(game.id, action);
                          }
                        }}
                        data={[
                          {
                            value: 'Automatic',
                            label: 'Automatic · follow sources',
                          },
                          {
                            value: 'Include',
                            label: 'Include individually',
                          },
                          {
                            value: 'Exclude',
                            label: 'Exclude from this library',
                          },
                        ]}
                      />
                    )}
                    {game.attachedCollectionCount > 0 && (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        In {game.attachedCollectionCount} attached collection
                        {game.attachedCollectionCount === 1 ? '' : 's'}
                      </Text>
                    )}
                    <Button
                      component={Link}
                      to={`/titles/${game.id}`}
                      size="compact-xs"
                      variant="subtle"
                      w="fit-content"
                    >
                      Title details
                    </Button>
                  </Stack>
                </li>
              ))}
            </ul>
          )}
          <Group justify="space-between">
            <Button
              variant="subtle"
              disabled={!activeCursor && !resumeAfterTitleId}
              onClick={firstPage}
            >
              First page
            </Button>
            <Button
              variant="light"
              disabled={!rows.page.nextCursor || refreshing}
              onClick={() => {
                setPageScope(scope);
                setPageStart(rows.page.items.at(-1)?.id);
                setResume(undefined);
                setCursorKey(filterKey);
                setCursor(rows.page.nextCursor ?? undefined);
              }}
            >
              Next games
            </Button>
          </Group>
          <Text
            size="xs"
            c="dimmed"
          >
            Evaluated {new Date(rows.evaluatedAt).toLocaleTimeString()}. Each page refreshes the
            comparison. Destination compatibility is not evaluated here.
          </Text>
        </>
      )}
    </Stack>
  );
}
