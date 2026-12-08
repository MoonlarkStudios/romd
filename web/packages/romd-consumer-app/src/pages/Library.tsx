import {
  ActionIcon,
  Box,
  Button,
  Group,
  Pill,
  SegmentedControl,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import {
  IconAdjustmentsHorizontal,
  IconLayoutGrid,
  IconList,
  IconRefresh,
  IconSearch,
} from '@tabler/icons-react';
import { useEffect, useId, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { PosterCard } from '../components/library/PosterCard';
import { TitleListRow } from '../components/library/TitleListRow';
import { TitleCardContext } from '../components/navigation/TitleCardTransition';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { StatusState } from '../components/status/StatusState';
import {
  type ConsumerCatalogSearchParams,
  useCatalogSearch,
  useCurrentLibrary,
} from '../hooks/useConsumerLibrary';
import { useRefreshLibrary } from '../hooks/useLibraryRefresh';
import { usePlayLaterMembership } from '../hooks/usePlayLater';
import { ConsumerLibraryUnavailableError } from '../services/libraryErrors';

const completenessOptions = [
  {
    value: 'all',
    label: 'All',
  },
  {
    value: 'complete',
    label: 'Complete',
  },
  {
    value: 'partial',
    label: 'Partial',
  },
];

const sortOptions = [
  {
    value: 'name',
    label: 'Title (A-Z)',
  },
  {
    value: 'rating',
    label: 'Rating',
  },
];

const searchSortOptions = [
  {
    value: 'relevance',
    label: 'Best match',
  },
  ...sortOptions,
];

function withSearchQuery(params: URLSearchParams, value: string) {
  const next = new URLSearchParams(params);
  const query = value.trim();
  if (query) next.set('q', query);
  else next.delete('q');
  return next;
}

export function Library() {
  const [urlSearchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const urlQuery = urlSearchParams.get('q') ?? '';
  const searchTerm = urlQuery.trim();
  const [query, setQuery] = useState(urlQuery);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() =>
    window.localStorage.getItem('romd.library.viewMode') === 'list' ? 'list' : 'grid',
  );
  const commitQuery = useDebouncedCallback((value: string) => {
    setSearchParams((current) => withSearchQuery(current, value), {
      replace: true,
    });
  }, 250);
  const systemKey = urlSearchParams.get('systemKey');
  const genre = urlSearchParams.get('genre');
  const completenessParam = urlSearchParams.get('completeness');
  const completeness =
    completenessParam === 'complete' || completenessParam === 'partial' ? completenessParam : 'all';
  const sortParam = urlSearchParams.get('sortBy');
  const sortBy =
    sortParam === 'name' || sortParam === 'rating' ? sortParam : searchTerm ? 'relevance' : 'name';

  const libraryQuery = useCurrentLibrary();
  const refresh = useRefreshLibrary();
  const library = libraryQuery.data;
  const platforms = library?.platforms ?? [];
  const genres = library?.genres ?? [];

  const catalogSearchParams: ConsumerCatalogSearchParams = {
    query: searchTerm || undefined,
    systemKey: systemKey ?? undefined,
    genre: genre ?? undefined,
    completeness: completeness === 'all' ? undefined : (completeness as 'complete' | 'partial'),
    sortBy,
  };

  const catalogQuery = useCatalogSearch(catalogSearchParams, {
    limit: 36,
    enabled: !!library,
  });

  const titles = catalogQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const playLater = usePlayLaterMembership(catalogQuery.data?.pages);
  const selectedPlatformName = platforms.find((platform) => platform.id === systemKey)?.name;
  const loadedResultCount = titles.length;
  const draftPending = query.trim() !== searchTerm;

  // URL navigation owns the committed query. Cancel drafts instead of writing an old
  // debounced value back over Clear all or a browser-history entry.
  useEffect(() => {
    commitQuery.cancel();
    setQuery(new URLSearchParams(location.search).get('q') ?? '');
  }, [
    location,
    commitQuery,
  ]);

  const changeQuery = (value: string) => {
    setQuery(value);
    commitQuery(value);
  };

  const updateFilter = (name: string, value: string | null) => {
    commitQuery.cancel();
    const next = withSearchQuery(urlSearchParams, query);
    if (value && value !== 'all') {
      next.set(name, value);
    } else {
      next.delete(name);
    }

    setSearchParams(next, {
      replace: true,
    });
  };

  const clearFilters = () => {
    commitQuery.cancel();
    setQuery('');
    setSearchParams(
      {},
      {
        replace: true,
      },
    );
  };

  const changeViewMode = (mode: 'grid' | 'list') => {
    setViewMode(mode);
    window.localStorage.setItem('romd.library.viewMode', mode);
  };

  const activeFilters = [
    systemKey && selectedPlatformName
      ? {
          key: 'systemKey',
          label: selectedPlatformName,
          clear: () => updateFilter('systemKey', null),
        }
      : null,
    genre
      ? {
          key: 'genre',
          label: genre,
          clear: () => updateFilter('genre', null),
        }
      : null,
    completeness !== 'all'
      ? {
          key: 'completeness',
          label: completeness === 'complete' ? 'Complete' : 'Partial',
          clear: () => updateFilter('completeness', null),
        }
      : null,
    query.trim()
      ? {
          key: 'q',
          label: `"${query.trim()}"`,
          clear: () => changeQuery(''),
        }
      : null,
    sortBy === 'rating'
      ? {
          key: 'sortBy',
          label: 'Top rated first',
          clear: () => updateFilter('sortBy', null),
        }
      : null,
  ].filter(
    (
      entry,
    ): entry is {
      key: string;
      label: string;
      clear: () => void;
    } => entry !== null,
  );

  const filterRecovery = [
    {
      key: 'systemKey',
      label: 'Search all systems',
      active: Boolean(systemKey),
    },
    {
      key: 'genre',
      label: 'Search all genres',
      active: Boolean(genre),
    },
    {
      key: 'completeness',
      label: 'Clear release availability filter',
      active: completeness !== 'all',
    },
  ].filter((filter) => filter.active);
  const emptyLibrary = library?.counts.availableTitleCount === 0;

  if (libraryQuery.isLoading && !library) {
    return <StatusState kind="loading" />;
  }

  if (libraryQuery.isError) {
    if (libraryQuery.error instanceof ConsumerLibraryUnavailableError)
      return <LibraryUnavailable />;
    return (
      <StatusState
        kind="error"
        message="Your library could not be loaded."
        onRetry={() => void refresh()}
        retrying={libraryQuery.isRefetching}
      />
    );
  }

  return (
    <Stack gap="var(--romd-page-gap)">
      <Title
        order={1}
        className="romd-page-heading"
      >
        Browse games
      </Title>

      <Stack gap="sm">
        <Group gap="sm">
          <TextInput
            className="romd-browse-search"
            placeholder="Find games"
            aria-label="Search"
            leftSection={<IconSearch size={16} />}
            value={query}
            onChange={(event) => changeQuery(event.currentTarget.value)}
          />
          <Select
            className="romd-browse-sort"
            aria-label="Sort"
            value={sortBy}
            onChange={(value) =>
              updateFilter('sortBy', value === (query.trim() ? 'relevance' : 'name') ? null : value)
            }
            data={searchTerm ? searchSortOptions : sortOptions}
            allowDeselect={false}
          />
          <Button
            variant={filtersOpen ? 'light' : 'default'}
            leftSection={<IconAdjustmentsHorizontal size={16} />}
            aria-controls={filtersId}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            Filters & view{activeFilters.length > 0 ? ` (${activeFilters.length})` : ''}
          </Button>
        </Group>
        <Box
          id={filtersId}
          hidden={!filtersOpen}
        >
          <Group
            gap="sm"
            align="center"
          >
            <Select
              aria-label="Platform"
              placeholder="All systems"
              clearable
              searchable
              value={systemKey}
              onChange={(value) => updateFilter('systemKey', value)}
              data={platforms.map((platform) => ({
                value: platform.id,
                label: platform.name,
              }))}
              style={{
                flex: '1 1 160px',
              }}
            />
            <Select
              aria-label="Genre"
              placeholder="All genres"
              clearable
              searchable
              value={genre}
              onChange={(value) => updateFilter('genre', value)}
              data={genres.map((facet) => ({
                value: facet.name,
                label: facet.name,
              }))}
              style={{
                flex: '1 1 160px',
              }}
            />
            <SegmentedControl
              aria-label="Release completeness"
              value={completeness}
              onChange={(value) => updateFilter('completeness', value)}
              data={completenessOptions}
            />
            <ActionIcon.Group>
              <ActionIcon
                variant={viewMode === 'grid' ? 'filled' : 'default'}
                aria-label="Grid view"
                aria-pressed={viewMode === 'grid'}
                onClick={() => changeViewMode('grid')}
                size="lg"
              >
                <IconLayoutGrid size={18} />
              </ActionIcon>
              <ActionIcon
                variant={viewMode === 'list' ? 'filled' : 'default'}
                aria-label="List view"
                aria-pressed={viewMode === 'list'}
                onClick={() => changeViewMode('list')}
                size="lg"
              >
                <IconList size={18} />
              </ActionIcon>
            </ActionIcon.Group>
          </Group>
        </Box>
      </Stack>

      {activeFilters.length > 0 && (
        <Group
          gap="xs"
          align="center"
        >
          <Text
            size="sm"
            c="dimmed"
          >
            {loadedResultCount} loaded
          </Text>
          {activeFilters.map((filter) => (
            <Pill
              key={filter.key}
              withRemoveButton
              onRemove={filter.clear}
            >
              {filter.label}
            </Pill>
          ))}
          <Button
            variant="subtle"
            color="gray"
            size="compact-sm"
            onClick={clearFilters}
          >
            Clear all
          </Button>
        </Group>
      )}

      {catalogQuery.isError ? (
        <StatusState
          kind="error"
          message="Catalog results could not be loaded."
          onRetry={() => void catalogQuery.refetch()}
          retrying={catalogQuery.isRefetching}
        />
      ) : loadedResultCount === 0 && (catalogQuery.isLoading || draftPending) ? (
        <PosterGridSkeleton />
      ) : loadedResultCount === 0 ? (
        <StatusState
          kind="empty"
          title={
            emptyLibrary
              ? 'No games in your library yet'
              : searchTerm
                ? `No results for “${searchTerm}”`
                : 'No games match your filters'
          }
          message={
            emptyLibrary
              ? 'Games will appear after they are published to your library.'
              : filterRecovery.length > 0
                ? 'Remove a filter to broaden your search.'
                : 'Try a different name or a shorter search.'
          }
          action={
            !emptyLibrary && filterRecovery.length > 0 ? (
              <Group justify="center">
                {filterRecovery.map(({ key, label }) => (
                  <Button
                    key={key}
                    variant="light"
                    onClick={() => updateFilter(key, null)}
                  >
                    {label}
                  </Button>
                ))}
              </Group>
            ) : undefined
          }
        />
      ) : viewMode === 'grid' ? (
        <SimpleGrid
          className="romd-browse-grid"
          cols={{
            base: 2,
            xs: 3,
            md: 4,
            xl: 6,
          }}
          spacing="lg"
        >
          {titles.map((title) => (
            <TitleCardContext
              key={title.id}
              value={title}
            >
              <PosterCard
                title={title}
                variant="browse"
                showPlayAction={false}
                matchedName={title.matchedName}
                playLaterAction={
                  <PlayLaterButton
                    title={title}
                    membership={playLater.get(title.id)}
                    compact
                  />
                }
              />
            </TitleCardContext>
          ))}
        </SimpleGrid>
      ) : (
        <Stack gap="sm">
          {titles.map((title) => (
            <TitleCardContext
              key={title.id}
              value={title}
            >
              <TitleListRow
                title={title}
                matchedName={title.matchedName}
                playLaterAction={
                  <PlayLaterButton
                    title={title}
                    membership={playLater.get(title.id)}
                    compact
                  />
                }
              />
            </TitleCardContext>
          ))}
        </Stack>
      )}

      {catalogQuery.hasNextPage && (
        <Group justify="center">
          <Button
            leftSection={<IconRefresh size={16} />}
            onClick={() => catalogQuery.fetchNextPage()}
            loading={catalogQuery.isFetchingNextPage}
            variant="light"
          >
            Load more
          </Button>
        </Group>
      )}
    </Stack>
  );
}

const SKELETON_PLACEHOLDERS = [
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
];

function PosterGridSkeleton() {
  return (
    <SimpleGrid
      className="romd-browse-grid"
      cols={{
        base: 2,
        xs: 3,
        md: 4,
        xl: 6,
      }}
      spacing="lg"
      aria-hidden
    >
      {SKELETON_PLACEHOLDERS.map((placeholder) => (
        <Stack
          key={placeholder}
          gap={10}
        >
          <Skeleton
            radius="lg"
            style={{
              aspectRatio: 'var(--romd-poster-aspect)',
            }}
          />
          <Skeleton
            height={10}
            width="70%"
            radius="sm"
          />
          <Skeleton
            height={8}
            width="45%"
            radius="sm"
          />
        </Stack>
      ))}
    </SimpleGrid>
  );
}
