import { Alert, Badge, Button, Group, Loader, Select, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import {
  type Library,
  type LibraryConfiguration,
  type LibraryEvaluation,
  previewLibraryConfiguration,
} from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { libraryManagementKeys } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { exclusionReasons } from './libraryEvaluation';

export function useDraftPreview(
  library: Library,
  configuration: LibraryConfiguration,
  enabled = true,
  view = 'matching',
  search = '',
  cursor?: string,
) {
  const serialized = JSON.stringify(configuration);
  const key = JSON.stringify([
    library.revision,
    serialized,
    view,
    search,
    cursor,
  ]);
  const [debounced] = useDebouncedValue(key, 240);
  const query = useQuery({
    queryKey: [
      ...libraryManagementKeys.evaluations(),
      library.id,
      key,
    ],
    enabled: enabled && key === debounced,
    staleTime: 15_000,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await previewLibraryConfiguration({
        path: {
          libraryId: library.id,
        },
        body: {
          configuration,
          useSavedChoices: true,
          limit: 24,
          view,
          query: search,
          cursor,
        },
        signal,
      });
      if (response.error || !response.data)
        throw new Error(response.error?.detail || 'Could not check the games for this draft.');
      if (response.data.setupRevision !== library.revision)
        throw new Error('This draft changed. Reload saved setup to see the latest games.');
      return response.data;
    },
  });
  return {
    ...query,
    data:
      enabled && key === debounced && query.isSuccess && !query.isFetching ? query.data : undefined,
  };
}

export function draftDelta(data: LibraryEvaluation) {
  return (
    [
      data.addedCount && `${data.addedCount.toLocaleString()} added`,
      data.removedCount && `${data.removedCount.toLocaleString()} removed`,
    ]
      .filter(Boolean)
      .join(' · ') || 'No change to game access'
  );
}

export function DraftResults({
  library,
  configuration,
  browse = false,
}: {
  library: Library;
  configuration: LibraryConfiguration;
  browse?: boolean;
}) {
  const sources = useCollections();
  const names = new Map(
    sources.data?.map((c) => [
      c.id,
      c.name,
    ]),
  );
  const [search, setSearch] = useState('');
  const [view, setView] = useState('matching');
  const [cursor, setCursor] = useState<string | undefined>();
  const firstPage = () => setCursor(undefined);
  const query = useDraftPreview(library, configuration, true, view, search, cursor);
  const rows = query.data;
  return (
    <Stack gap="md">
      <div aria-live="polite">
        {query.isError ? (
          <Alert
            color="red"
            title="Evaluation unavailable"
          >
            {query.error.message}
            <Button
              variant="subtle"
              onClick={() => (cursor ? firstPage() : void query.refetch())}
            >
              {cursor ? 'Restart results' : 'Try again'}
            </Button>
          </Alert>
        ) : !rows ? (
          <Loader
            size="sm"
            aria-label="Checking game eligibility"
          />
        ) : (
          <Group
            gap="sm"
            className={browse ? classes.draftCounts : undefined}
          >
            <Text size="sm">
              {rows.matchingCount.toLocaleString()} {browse ? 'eligible' : 'eligible games'}
            </Text>
            {rows.visibleOwnedCount != null && (
              <Text size="sm">
                {rows.visibleOwnedCount.toLocaleString()} {browse ? 'owned' : 'visible owned'}
              </Text>
            )}
            {rows.playableCount != null && (
              <Text size="sm">{rows.playableCount.toLocaleString()} playable</Text>
            )}
            {rows.visibleOwnedCount != null &&
              rows.playableCount != null &&
              rows.visibleOwnedCount > rows.playableCount && (
                <Text size="sm">
                  {(rows.visibleOwnedCount - rows.playableCount).toLocaleString()} missing required
                  files
                </Text>
              )}
          </Group>
        )}
      </div>
      <div className={browse ? classes.draftFilters : undefined}>
        <TextInput
          label={browse ? 'Search games' : 'Find a game in the catalog'}
          value={search}
          onChange={(e) => {
            firstPage();
            setSearch(e.currentTarget.value);
            if (!browse) setView('all');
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
              value: 'excluded',
              label: 'Excluded games',
            },
            {
              value: 'all',
              label: 'All catalog games',
            },
          ]}
        />
      </div>
      {rows && (
        <>
          {rows.page.items.length === 0 ? (
            <Text c="dimmed">No games match this view and search.</Text>
          ) : (
            <ul
              className={classes.evaluationList}
              aria-label="Game results"
            >
              {rows.page.items.map((game) =>
                browse ? (
                  <li
                    key={game.id}
                    className={classes.draftGame}
                  >
                    <GameCover
                      url={game.coverUrl}
                      className={classes.evaluationCover}
                    />
                    <div>
                      <Link to={`/titles/${game.id}`}>{game.name}</Link>
                      <Text
                        size="sm"
                        c="dimmed"
                      >
                        {game.platformName}
                      </Text>
                    </div>
                    <Text
                      size="sm"
                      c={game.isEligible ? 'dimmed' : 'orange'}
                    >
                      {game.reason
                        ? (exclusionReasons[game.reason] ?? game.reason)
                        : game.audienceBlocks?.length
                          ? 'Allowed by exception'
                          : game.isPlayable
                            ? 'Playable'
                            : game.isOwned
                              ? 'Missing required files'
                              : 'No owned release'}
                    </Text>
                    <Button
                      component={Link}
                      variant="subtle"
                      size="compact-sm"
                      to={`?tab=exceptions&choiceGame=${game.id}`}
                    >
                      Manage exception
                    </Button>
                  </li>
                ) : (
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
                          {game.isEligible
                            ? game.audienceBlocks?.length
                              ? 'Allowed by exception'
                              : 'Eligible'
                            : 'Excluded'}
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
                            ...(configuration.includeAllTitles
                              ? [
                                  'All titles',
                                ]
                              : []),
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
                            ...(game.isEligible ? [] : (game.audienceBlocks ?? []))
                              .filter((b) => b !== game.reason && b !== 'OutsideSourceLibrary')
                              .map((b) => exclusionReasons[b] ?? b),
                          ].join(' · ')}
                        </Text>
                      )}
                      {game.isEligible && !!game.audienceBlocks?.length && (
                        <Text
                          size="xs"
                          c="dimmed"
                        >
                          Bypasses{' '}
                          {game.audienceBlocks
                            .map(
                              (limit) =>
                                ({
                                  ContentRating: 'the rating age limit',
                                  RefusedClassification: 'the refused classification limit',
                                  UnknownRatingHidden: 'the unrated game limit',
                                  UnknownRatingNeedsReview: 'unrated review',
                                  Genre: 'the genre limit',
                                  UnknownGenreHidden: 'the unknown genre limit',
                                  UnknownGenreNeedsReview: 'unknown genre review',
                                  SystemScope: 'the system limit',
                                  Untracked: 'the tracking requirement',
                                })[limit] ?? limit,
                            )
                            .join(', ')}
                        </Text>
                      )}
                      <Button
                        component={Link}
                        variant="subtle"
                        size="compact-xs"
                        w="fit-content"
                        to={`?tab=exceptions&choiceGame=${game.id}`}
                      >
                        Manage exception
                      </Button>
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
                ),
              )}
            </ul>
          )}
          <Group justify="space-between">
            <Button
              variant="subtle"
              disabled={!cursor}
              onClick={firstPage}
            >
              First page
            </Button>
            <Button
              variant="light"
              disabled={!rows.page.nextCursor}
              onClick={() => {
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
