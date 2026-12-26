import {
  ActionIcon,
  Box,
  Button,
  CloseButton,
  Group,
  Pill,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedCallback, useMediaQuery } from '@mantine/hooks';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { GameMetadata } from '@romd/consumer-ui';
import {
  IconAdjustmentsHorizontal,
  IconLayoutGrid,
  IconList,
  IconSearch,
} from '@tabler/icons-react';
import { memo, useEffect, useId, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import classes from '../components/discovery/Browse.module.css';
import { DiscoveryStrip, systemLabel } from '../components/discovery/DiscoveryStrip';
import { GamePreview } from '../components/discovery/GamePreview';
import { LoadMoreGames } from '../components/discovery/LoadMoreGames';
import { CollectionMatches, Recents } from '../components/discovery/SearchResults';
import { SurpriseMe } from '../components/discovery/SurpriseMe';
import { useCoverPreview } from '../components/discovery/useCoverPreview';
import { useRecentSearches } from '../components/discovery/useRecentSearches';
import { GameBackdrop } from '../components/library/GameBackdrop';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { PosterCard } from '../components/library/PosterCard';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { TitleListRow, TitleListSkeleton } from '../components/library/TitleListRow';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { StatusState } from '../components/status/StatusState';
import {
  type ConsumerCatalogSearchParams,
  useCatalogSearch,
  useCurrentLibrary,
  usePlatforms,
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

interface BrowseGameProps {
  title: ConsumerTitleCard;
  viewMode: 'grid' | 'list';
  saved?: boolean;
  retryPlayLater?: () => void;
}

// Browse renders on every keystroke. Membership arrives as separate props because
// its object is rebuilt each time, which would defeat the memo.
const BrowseGame = memo(function BrowseGame({
  title,
  viewMode,
  saved,
  retryPlayLater,
}: BrowseGameProps) {
  const playLaterAction = (
    <PlayLaterButton
      title={title}
      membership={{
        saved,
        retry: retryPlayLater,
      }}
      compact
    />
  );
  return (
    <TitleCardContext value={title}>
      {viewMode === 'grid' ? (
        <PosterCard
          title={title}
          caption="below"
          matchedName={title.matchedName}
          playLaterAction={playLaterAction}
        />
      ) : (
        <TitleListRow
          title={title}
          matchedName={title.matchedName}
          playLaterAction={playLaterAction}
        />
      )}
    </TitleCardContext>
  );
});

export function Library() {
  const [urlSearchParams, setSearchParams] = useSearchParams();
  useDocumentTitle('Browse games');
  const location = useLocation();
  const urlQuery = urlSearchParams.get('q') ?? '';
  const searchTerm = urlQuery.trim();
  const [query, setQuery] = useState(urlQuery);
  const history = useRecentSearches();
  const [showHistory, setShowHistory] = useState(false);
  const { previewId, events } = useCoverPreview(location.search);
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
  const systems = usePlatforms('name', {
    limit: 100,
    enabled: platforms.length > 0,
  });
  const consoles = new Map(
    systems.data?.pages.flatMap((page) =>
      page.items.map(
        (system) =>
          [
            system.key,
            system,
          ] as const,
      ),
    ),
  );
  const systemOptions = platforms.map((facet) => ({
    value: facet.id,
    label: systemLabel(facet, consoles.get(facet.id)),
    name: facet.name,
  }));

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
  // A failed later page keeps the loaded games and offers its own retry.
  const catalogFailed = catalogQuery.isError && !catalogQuery.isFetchNextPageError;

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

  const preview = titles.find((title) => title.id === previewId) ?? titles[0];
  const cinematic = viewMode === 'grid' && !searchTerm && !!preview && !catalogFailed;
  const discovery = cinematic &&
    library &&
    (library.platforms.length > 0 || library.genres.length > 0) && (
      <DiscoveryStrip
        library={library}
        consoles={consoles}
        games={titles}
        systemKey={systemKey}
        genre={genre}
        onFilter={updateFilter}
      />
    );
  const scopedName =
    [
      searchTerm,
      ...activeFilters.map((f) => f.label),
    ]
      .filter(Boolean)
      .join(' · ') || 'All games';
  const surprise = (
    <SurpriseMe
      source={{
        filters: catalogSearchParams,
      }}
      games={titles}
      cursor={catalogQuery.data?.pages.at(-1)?.nextCursor}
      disabled={draftPending || refreshing || catalogFailed}
      label={scopedName}
      size={compactToolbar ? 'md' : 'sm'}
    />
  );
  function submitSearch(term: string) {
    history.remember(term);
    setShowHistory(false);
    commitQuery.cancel();
    setQuery(term);
    setSearchParams(withSearchQuery(urlSearchParams, term), {
      replace: true,
    });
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
        openOnFocus={false}
        value={systemKey}
        onChange={(value) => updateFilter('systemKey', value)}
        data={systemOptions}
        renderOption={({ option }) =>
          platforms.find((facet) => facet.id === option.value)?.name ?? option.label
        }
        filter={({ search }) =>
          systemOptions.filter((option) =>
            `${option.name} ${option.label}`.toLowerCase().includes(search.trim().toLowerCase()),
          )
        }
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
        openOnFocus={false}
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
    selectionCount > 0 && !draftPending && !refreshing && !catalogFailed && loadedResultCount > 0;
  const loadingResults =
    loadedResultCount === 0 && (catalogQuery.isLoading || draftPending || refreshing);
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
    <Stack
      gap="md"
      className={classes.browse}
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-title-card-link]'))
          history.remember(searchTerm);
      }}
    >
      {cinematic && <GameBackdrop game={preview} />}
      {cinematic && (
        <div
          className={classes.preview}
          aria-hidden
        >
          <GamePreview
            game={preview}
            metadata={<GameMetadata {...preview} />}
            eyebrow={<span className={`romd-eyebrow ${classes.eyebrow}`}>Browse games</span>}
          />
        </div>
      )}
      <Stack
        className={classes.toolbar}
        data-preview={cinematic || undefined}
      >
        {!compactToolbar && discovery}
        <Group
          display={
            cinematic && !compactToolbar && !showCount && selectionCount <= 1 ? 'none' : undefined
          }
          align={compactToolbar ? 'center' : 'baseline'}
          justify={compactToolbar ? 'space-between' : 'flex-start'}
          gap="sm"
        >
          {!cinematic && (
            <Title
              order={1}
              className="romd-page-heading romd-browse-heading"
            >
              Browse games
            </Title>
          )}
          {compactToolbar ? (
            <>
              {cinematic && surprise}
              {viewSwitch}
            </>
          ) : (
            resultSummary
          )}
        </Group>

        {cinematic && <VisuallyHidden component="h1">Browse games</VisuallyHidden>}
        <Stack
          component="search"
          gap="sm"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setShowHistory(false);
          }}
        >
          <Box
            className="romd-browse-toolbar"
            data-compact={compactToolbar || undefined}
          >
            <form
              className="romd-browse-search"
              data-controller-search
              onSubmit={(event) => {
                event.preventDefault();
                submitSearch(query.trim());
              }}
            >
              <TextInput
                size={controlSize}
                ref={searchInput}
                type="search"
                enterKeyHint="search"
                placeholder="Find games and collections"
                onFocus={() => setShowHistory(true)}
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
            </form>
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
            {!compactToolbar && (
              <div className={classes.actions}>
                {surprise}
                {viewSwitch}
              </div>
            )}
          </Box>
          {compactToolbar && !cinematic && titles.length > 0 && <Group>{surprise}</Group>}
          {showHistory && !query.trim() && (
            <Recents
              history={history}
              select={submitSearch}
            />
          )}
          {compactToolbar && (
            <Box
              id={filtersId}
              hidden={!filtersOpen}
            >
              {discovery}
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
          <VisuallyHidden role="status">
            {loadingResults ? 'Loading games' : showCount ? resultCount : ''}
          </VisuallyHidden>
        </Stack>
      </Stack>

      {searchTerm && !draftPending && !activeFilters.length && (
        <CollectionMatches
          showGamesHeading
          term={searchTerm}
          onSelect={() => history.remember(searchTerm)}
        />
      )}
      {catalogFailed ? (
        <StatusState
          kind="error"
          message="Catalog results could not be loaded."
          onRetry={() => void catalogQuery.refetch()}
          retrying={catalogQuery.isRefetching}
        />
      ) : loadingResults ? (
        viewMode === 'grid' ? (
          <PosterGridSkeleton />
        ) : (
          <TitleListSkeleton />
        )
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
          {...events}
          className={`romd-plain-list romd-browse-results ${classes.grid}`}
          aria-busy={refreshing || undefined}
          cols={{
            base: 2,
            xs: 3,
            sm: 4,
            md: 5,
            lg: 6,
            xl: 7,
          }}
          spacing="lg"
        >
          {titles.map((title) => (
            <BrowseGame
              key={title.id}
              title={title}
              viewMode="grid"
              saved={playLater.get(title.id)?.saved}
              retryPlayLater={playLater.get(title.id)?.retry}
            />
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
            <BrowseGame
              key={title.id}
              title={title}
              viewMode="list"
              saved={playLater.get(title.id)?.saved}
              retryPlayLater={playLater.get(title.id)?.retry}
            />
          ))}
        </Stack>
      )}

      {catalogQuery.hasNextPage && !refreshing && (
        <LoadMoreGames
          loadedPages={catalogQuery.data?.pages.length ?? 0}
          fetchNextPage={catalogQuery.fetchNextPage}
          isFetching={catalogQuery.isFetching}
          isFetchingNextPage={catalogQuery.isFetchingNextPage}
          isFetchNextPageError={catalogQuery.isFetchNextPageError}
        />
      )}
    </Stack>
  );
}
