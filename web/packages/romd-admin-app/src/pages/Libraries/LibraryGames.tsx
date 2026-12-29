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
  previewLibraryConfiguration,
} from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { libraryManagementKeys } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { type GameOverride, LibraryRules } from './LibraryRules';
import { requiresSource } from './LibrarySource';
import { exclusionReasons } from './libraryEvaluation';

export function LibraryGames({
  library,
  onDirtyChange,
  onPreview,
}: {
  library: Library;
  onDirtyChange: (dirty: boolean) => void;
  onPreview?: () => void;
}) {
  const [panel, setPanel] = useState('rules');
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
            label: 'Game selection',
          },
          {
            value: 'results',
            label: 'Results',
          },
        ]}
        mb="lg"
      />
      <LibraryRules
        library={library}
        section="games"
        onDirtyChange={onDirtyChange}
        onPreview={onPreview}
        layout={(editor, configuration, override, saving) => (
          <div className={classes.gamesWorkspace}>
            <div className={panel === 'results' ? classes.mobileHidden : undefined}>{editor}</div>
            <div className={panel === 'rules' ? classes.mobileHidden : undefined}>
              {requiresSource(configuration) ? (
                <Alert>Choose a source library to see which games qualify.</Alert>
              ) : (
                <DraftResults
                  library={library}
                  configuration={configuration}
                  override={override}
                  saving={saving}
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
}: {
  override: GameOverride;
  saving: boolean;
  library: Library;
  configuration: LibraryConfiguration;
}) {
  const sources = useCollections(undefined, configuration.titleSelectionMode === 'Collections');
  const names = new Map(
    sources.data?.map((c) => [
      c.id,
      c.name,
    ]),
  );
  const [search, setSearch] = useState('');
  const [view, setView] = useState('matching');
  const [cursor, setCursor] = useState<string | undefined>();
  const serialized = JSON.stringify(configuration);
  const [debounced] = useDebouncedValue(serialized, 600);
  const [debouncedSearch] = useDebouncedValue(search, 400);
  const waiting = serialized !== debounced || search !== debouncedSearch;
  // Associate the cursor with the exact draft and filters that produced it.
  const filterKey = JSON.stringify([
    serialized,
    search,
    view,
  ]);
  const [cursorKey, setCursorKey] = useState('');
  const activeCursor = cursorKey === filterKey ? cursor : undefined;
  const query = useQuery({
    queryKey: [
      ...libraryManagementKeys.evaluations(),
      library.id,
      library.configuration,
      debounced,
      view,
      debouncedSearch,
      activeCursor,
    ],
    enabled: !waiting,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await previewLibraryConfiguration({
        path: {
          libraryId: library.id,
        },
        body: {
          configuration: JSON.parse(debounced) as LibraryConfiguration,
          view,
          query: debouncedSearch,
          cursor: activeCursor,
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
      return response.data;
    },
  });
  const data = waiting || query.isFetching || query.isError ? undefined : query.data;
  return (
    <Stack
      gap="lg"
      className={classes.resultsPanel}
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
        {configuration.titleSelectionMode === 'Collections'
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
              onClick={() => (activeCursor ? setCursor(undefined) : void query.refetch())}
            >
              {activeCursor ? 'Restart results' : 'Try again'}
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
            <Group gap="sm">
              <Button
                size="compact-sm"
                variant="light"
                onClick={() => setView('added')}
              >
                {data.addedCount} added
              </Button>
              <Button
                size="compact-sm"
                variant="light"
                color={data.removedCount ? 'orange' : 'gray'}
                onClick={() => setView('removed')}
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
              {configuration.sourceMode === 'LiveRules' &&
                '. Review publication to compare with what players see.'}
            </Text>
          </Stack>
        )}
      </div>
      <TextInput
        label="Find a game in the catalog"
        value={search}
        onChange={(e) => {
          setSearch(e.currentTarget.value);
          setView('all');
        }}
      />
      <Select
        label="Show results"
        value={view}
        allowDeselect={false}
        onChange={(v) => {
          if (v) setView(v);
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
      {data && (
        <>
          {data.page.items.length === 0 ? (
            <Text c="dimmed">No games match this view and search.</Text>
          ) : (
            <ul
              className={classes.evaluationList}
              aria-label="Game results"
            >
              {data.page.items.map((game) => (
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
                    {configuration.titleSelectionMode === 'Collections' && (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        {[
                          ...(game.sourceCollectionIds ?? []).map(
                            (id) => names.get(id) ?? 'Selected collection',
                          ),
                          ...(configuration.includeTitleIds?.includes(game.id)
                            ? [
                                'Individual addition',
                              ]
                            : []),
                        ].join(' · ')}
                      </Text>
                    )}
                    {configuration.titleSelectionMode === 'Collections' && (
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
                        disabled={saving}
                        onChange={(event) => {
                          const action = event.currentTarget.value;
                          if (
                            action === 'Automatic' ||
                            action === 'Include' ||
                            action === 'Exclude'
                          )
                            override(game.id, action);
                        }}
                        data={[
                          {
                            value: 'Automatic',
                            label: 'Automatic · follow collections',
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
              disabled={!activeCursor}
              onClick={() => setCursor(undefined)}
            >
              First page
            </Button>
            <Button
              variant="light"
              disabled={!data.page.nextCursor}
              onClick={() => {
                setCursorKey(filterKey);
                setCursor(data.page.nextCursor ?? undefined);
              }}
            >
              Next games
            </Button>
          </Group>
          <Text
            size="xs"
            c="dimmed"
          >
            Evaluated {new Date(data.evaluatedAt).toLocaleTimeString()}. Each page refreshes the
            comparison. Destination compatibility is not evaluated here.
          </Text>
        </>
      )}
    </Stack>
  );
}
