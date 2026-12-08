import {
  ActionIcon,
  Box,
  Button,
  CloseButton,
  Group,
  Pill,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedCallback, useMediaQuery } from '@mantine/hooks';
import {
  IconAdjustmentsHorizontal,
  IconLayoutGrid,
  IconList,
  IconRefresh,
  IconSearch,
} from '@tabler/icons-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { PosterCard } from '../components/library/PosterCard';
import { TitleListRow } from '../components/library/TitleListRow';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { StatusState } from '../components/status/StatusState';
import {
  type ConsumerCatalogSearchParams,
  useCatalogSearch,
  useCurrentLibrary,
} from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRefreshLibrary } from '../hooks/useLibraryRefresh';
import { usePlayLaterMembership } from '../hooks/usePlayLater';
import { ConsumerLibraryUnavailableError } from '../services/libraryErrors';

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
  useDocumentTitle('Browse games');
  const location = useLocation();
  const urlQuery = urlSearchParams.get('q') ?? '';
  const searchTerm = urlQuery.trim();
  const [query, setQuery] = useState(urlQuery);
  const searchInput = useRef<HTMLInputElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const compactToolbar = useMediaQuery('(width < 48em)', undefined, {
    getInitialValueInEffect: false,
  });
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
    sortBy,
  };

  const catalogQuery = useCatalogSearch(catalogSearchParams, {
    limit: 36,
    enabled: !!library,
    keepPreviousResults: true,
  });
  // The previous search's results stay visible, dimmed, until the new ones arrive.
  const refreshing = catalogQuery.isPlaceholderData;

  const titles = catalogQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const playLater = usePlayLaterMembership(catalogQuery.data?.pages);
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
    if (value) {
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
    {
      key: 'systemKey',
      value: systemKey,
      label: platforms.find((platform) => platform.id === systemKey)?.name ?? 'System',
      recoveryLabel: 'Search all systems',
    },
    {
      key: 'genre',
      value: genre,
      label: genre,
      recoveryLabel: 'Search all genres',
    },
  ].filter((filter) => filter.value);
  const selectionCount =
    activeFilters.length +
    Number(Boolean(query.trim())) +
    Number(sortBy !== (searchTerm ? 'relevance' : 'name'));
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

  const controlSize = compactToolbar ? 'md' : 'sm';
  const filterFields = (
    <>
      <Select
        size={controlSize}
        aria-label="Platform"
        placeholder="All systems"
        clearable
        clearButtonProps={{
          'aria-label': 'Clear system',
          'aria-hidden': false,
          tabIndex: 0,
        }}
        searchable
        value={systemKey}
        onChange={(value) => updateFilter('systemKey', value)}
        data={platforms.map((platform) => ({
          value: platform.id,
          label: platform.name,
        }))}
      />
      <Select
        size={controlSize}
        aria-label="Genre"
        placeholder="All genres"
        clearable
        clearButtonProps={{
          'aria-label': 'Clear genre',
          'aria-hidden': false,
          tabIndex: 0,
        }}
        searchable
        value={genre}
        onChange={(value) => updateFilter('genre', value)}
        data={genres.map((facet) => ({
          value: facet.name,
          label: facet.name,
        }))}
      />
    </>
  );

  const viewSwitch = (
    <ActionIcon.Group
      role="group"
      aria-label="Game layout"
    >
      <ActionIcon
        variant={viewMode === 'grid' ? 'filled' : 'default'}
        aria-label="Grid view"
        aria-pressed={viewMode === 'grid'}
        onClick={() => changeViewMode('grid')}
        size={compactToolbar ? 'xl' : 'lg'}
      >
        <IconLayoutGrid size={18} />
      </ActionIcon>
      <ActionIcon
        variant={viewMode === 'list' ? 'filled' : 'default'}
        aria-label="List view"
        aria-pressed={viewMode === 'list'}
        onClick={() => changeViewMode('list')}
        size={compactToolbar ? 'xl' : 'lg'}
      >
        <IconList size={18} />
      </ActionIcon>
    </ActionIcon.Group>
  );
  const showCount =
    selectionCount > 0 &&
    !draftPending &&
    !refreshing &&
    !catalogQuery.isError &&
    loadedResultCount > 0;
  const resultCount = `${loadedResultCount} ${loadedResultCount === 1 ? 'game' : 'games'}${
    catalogQuery.hasNextPage ? ' shown' : ''
  }`;
  const resultSummary = (
    <>
      {showCount && (
        // The visible count moves with the layout; the status region below announces it.
        <Text
          size="sm"
          c="dimmed"
          aria-hidden
        >
          {resultCount}
        </Text>
      )}
      {selectionCount > 1 && (
        <Button
          ml="auto"
          variant="subtle"
          color="gray"
          size="compact-sm"
          onClick={clearFilters}
        >
          Clear all
        </Button>
      )}
    </>
  );

  return (
    <Stack gap="var(--romd-page-gap)">
      <Stack gap={compactToolbar ? 'sm' : 'var(--romd-page-gap)'}>
        <Group
          align={compactToolbar ? 'center' : 'baseline'}
          justify={compactToolbar ? 'space-between' : 'flex-start'}
          gap="sm"
        >
          <Title
            order={1}
            className="romd-page-heading romd-browse-heading"
          >
            Browse games
          </Title>
          {compactToolbar ? viewSwitch : resultSummary}
        </Group>

        <Stack
          component="search"
          gap="sm"
        >
          <Box
            className="romd-browse-toolbar"
            data-compact={compactToolbar || undefined}
          >
            <TextInput
              size={controlSize}
              ref={searchInput}
              className="romd-browse-search"
              type="search"
              enterKeyHint="search"
              placeholder="Find games"
              aria-label="Search"
              leftSection={<IconSearch size={16} />}
              rightSectionPointerEvents="all"
              rightSection={
                query && (
                  <CloseButton
                    size="sm"
                    aria-label="Clear search"
                    onClick={() => {
                      changeQuery('');
                      searchInput.current?.focus();
                    }}
                  />
                )
              }
              value={query}
              onChange={(event) => changeQuery(event.currentTarget.value)}
            />
            {compactToolbar ? (
              <Button
                size={controlSize}
                variant={filtersOpen ? 'light' : 'default'}
                leftSection={<IconAdjustmentsHorizontal size={16} />}
                aria-controls={filtersId}
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((open) => !open)}
              >
                Filters{activeFilters.length > 0 ? ` (${activeFilters.length})` : ''}
              </Button>
            ) : (
              filterFields
            )}
            <Select
              size={controlSize}
              aria-label="Sort"
              value={sortBy}
              onChange={(value) =>
                updateFilter(
                  'sortBy',
                  value === (query.trim() ? 'relevance' : 'name') ? null : value,
                )
              }
              data={searchTerm ? searchSortOptions : sortOptions}
              allowDeselect={false}
            />
            {!compactToolbar && viewSwitch}
          </Box>
          {compactToolbar && (
            <Box
              id={filtersId}
              hidden={!filtersOpen}
            >
              <SimpleGrid
                cols={2}
                spacing="xs"
              >
                {filterFields}
              </SimpleGrid>
            </Box>
          )}
          {compactToolbar && !filtersOpen && activeFilters.length > 0 && (
            <Group gap="xs">
              {activeFilters.map(({ key, label }) => (
                <Pill
                  key={key}
                  withRemoveButton
                  removeButtonProps={{
                    'aria-label': `Remove ${label} filter`,
                    'aria-hidden': false,
                    tabIndex: 0,
                  }}
                  onRemove={() => updateFilter(key, null)}
                >
                  {label}
                </Pill>
              ))}
            </Group>
          )}
          {compactToolbar && (showCount || selectionCount > 1) && (
            <Group gap="sm">{resultSummary}</Group>
          )}
          <VisuallyHidden role="status">{showCount ? resultCount : ''}</VisuallyHidden>
        </Stack>
      </Stack>

      {catalogQuery.isError ? (
        <StatusState
          kind="error"
          message="Catalog results could not be loaded."
          onRetry={() => void catalogQuery.refetch()}
          retrying={catalogQuery.isRefetching}
        />
      ) : loadedResultCount === 0 && (catalogQuery.isLoading || draftPending || refreshing) ? (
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
              : activeFilters.length > 0
                ? 'Remove a filter to broaden your search.'
                : 'Try a different name or a shorter search.'
          }
          action={
            !emptyLibrary && activeFilters.length > 0 ? (
              <Group justify="center">
                {activeFilters.map(({ key, recoveryLabel }) => (
                  <Button
                    key={key}
                    variant="light"
                    onClick={() => updateFilter(key, null)}
                  >
                    {recoveryLabel}
                  </Button>
                ))}
              </Group>
            ) : undefined
          }
        />
      ) : viewMode === 'grid' ? (
        <SimpleGrid
          component="ul"
          className="romd-plain-list romd-browse-results"
          aria-busy={refreshing || undefined}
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
                caption="below"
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
        <Stack
          component="ul"
          className="romd-plain-list romd-browse-results"
          aria-busy={refreshing || undefined}
          gap="sm"
        >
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

      {catalogQuery.hasNextPage && !refreshing && (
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
