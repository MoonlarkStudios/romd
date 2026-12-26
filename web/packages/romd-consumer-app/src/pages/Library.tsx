import {
  ActionIcon,
  Button,
  Drawer,
  Group,
  SimpleGrid,
  Stack,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { romdMotion } from '@romd/foundation';
import {
  IconAdjustmentsHorizontal,
  IconChevronDown,
  IconLayoutGrid,
  IconList,
  IconX,
} from '@tabler/icons-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router';
import classes from '../components/discovery/Browse.module.css';
import {
  BrowseFilters,
  type BrowseOptions,
  sortLabels,
} from '../components/discovery/BrowseFilters';
import filterClasses from '../components/discovery/BrowseFilters.module.css';
import { BrowseSelection } from '../components/discovery/BrowseSelection';
import { LoadMoreGames } from '../components/discovery/LoadMoreGames';
import { CollectionMatches } from '../components/discovery/SearchResults';
import { SurpriseMe } from '../components/discovery/SurpriseMe';
import { useCoverPreview } from '../components/discovery/useCoverPreview';
import { useRecentSearches } from '../components/discovery/useRecentSearches';
import { GameBackdrop } from '../components/library/GameBackdrop';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { PosterCard } from '../components/library/PosterCard';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { TitleListRow, TitleListSkeleton } from '../components/library/TitleListRow';
import { control } from '../components/navigation/navigationActions';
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
import { formatCount } from '../utils/format';

interface BrowseGameProps {
  title: ConsumerTitleCard;
  viewMode: 'grid' | 'list';
  saved?: boolean;
  retryPlayLater?: () => void;
}

// Moving the selection should not re-render every other game.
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
  const [params, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const searchTerm = params.get('q')?.trim() ?? '';
  const history = useRecentSearches();
  const { previewId, events } = useCoverPreview(location.search, {
    immediateFocus: true,
  });
  const [backgroundId] = useDebouncedValue(previewId, romdMotion.durationMs.focus);
  const browse = useRef<HTMLDivElement>(null);
  const [drawer, setDrawer] = useState<'filters' | 'sort'>();
  const applied = useRef(false);
  const [focusResults, setFocusResults] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() =>
    window.localStorage.getItem('romd.library.viewMode') === 'list' ? 'list' : 'grid',
  );
  const systemKey = params.get('systemKey') || undefined;
  const genre = params.get('genre') || undefined;
  const sortParam = params.get('sortBy');
  const defaultSort = searchTerm ? 'relevance' : 'name';
  const sortBy = sortParam === 'name' || sortParam === 'rating' ? sortParam : defaultSort;

  const libraryQuery = useCurrentLibrary();
  const refresh = useRefreshLibrary();
  const library = libraryQuery.data;
  const platforms = library?.platforms ?? [];
  const genres = library?.genres ?? [];
  const catalogSearchParams: ConsumerCatalogSearchParams = {
    query: searchTerm || undefined,
    systemKey,
    genre,
    sortBy,
  };

  const catalogQuery = useCatalogSearch(catalogSearchParams, {
    limit: 36,
    enabled: !!library,
    keepPreviousResults: true,
  });
  const refreshing = catalogQuery.isPlaceholderData;
  // A failed later page keeps the loaded games and offers its own retry.
  const catalogFailed = catalogQuery.isError && !catalogQuery.isFetchNextPageError;
  const titles = catalogQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const playLater = usePlayLaterMembership(catalogQuery.data?.pages);
  const loadedResultCount = titles.length;
  const loadingResults = loadedResultCount === 0 && (catalogQuery.isLoading || refreshing);

  // Searches are new history entries. Returning to a previous one restores its
  // saved cover instead of restarting at the first result.
  useEffect(() => {
    if (navigationType === 'PUSH' && location.state?.catalogSearch) setFocusResults(true);
  }, [
    location,
    navigationType,
  ]);

  useEffect(() => {
    if (!focusResults || !library || refreshing || loadingResults) return;
    setFocusResults(false);
    const target = browse.current?.querySelector<HTMLElement>(
      '.romd-browse-results [data-controller-default]',
    );
    (target ?? control('filters'))?.focus({
      preventScroll: true,
    });
    if (window.scrollY) window.scrollTo(0, 0);
  }, [
    focusResults,
    library,
    refreshing,
    loadingResults,
  ]);

  function update(next: URLSearchParams) {
    setSearchParams(next, {
      replace: true,
      state: location.state?.catalogSearch ? location.state : null,
    });
  }

  function remove(key: string) {
    const next = new URLSearchParams(params);
    next.delete(key);
    if (key === 'q' && sortBy === 'relevance') next.delete('sortBy');
    update(next);
    setFocusResults(true);
  }

  function apply(next: BrowseOptions) {
    setDrawer(undefined);
    if (next.systemKey === systemKey && next.genre === genre && next.sortBy === sortBy) return;
    const values = new URLSearchParams(params);
    for (const [key, value] of Object.entries({
      systemKey: next.systemKey,
      genre: next.genre,
      sortBy: next.sortBy === defaultSort ? undefined : next.sortBy,
    })) {
      if (value) values.set(key, value);
      else values.delete(key);
    }
    applied.current = true;
    update(values);
  }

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
    activeFilters.length + Number(Boolean(searchTerm)) + Number(sortBy !== defaultSort);
  const heading = searchTerm || activeFilters.length ? 'Results' : 'All games';
  useDocumentTitle(heading);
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

  const selected = titles.find((title) => title.id === previewId) ?? titles[0];
  const background = titles.find((title) => title.id === backgroundId) ?? titles[0];
  const scopedName =
    [
      searchTerm,
      ...activeFilters.map((f) => f.label),
    ]
      .filter(Boolean)
      .join(' · ') || 'All games';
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
        size="input-md"
      >
        <IconLayoutGrid size={18} />
      </ActionIcon>
      <ActionIcon
        variant={viewMode === 'list' ? 'filled' : 'default'}
        aria-label="List view"
        aria-pressed={viewMode === 'list'}
        onClick={() => changeViewMode('list')}
        size="input-md"
      >
        <IconList size={18} />
      </ActionIcon>
    </ActionIcon.Group>
  );
  const showCount = selectionCount > 0 && !refreshing && !catalogFailed && loadedResultCount > 0;
  const resultCount = `${loadedResultCount} ${loadedResultCount === 1 ? 'game' : 'games'}${
    catalogQuery.hasNextPage ? ' shown' : ''
  }`;
  const total =
    !searchTerm && !activeFilters.length ? library?.counts.availableTitleCount : undefined;
  const count = total ?? loadedResultCount;
  const filterLabel = activeFilters.length ? `Filters (${activeFilters.length})` : 'Filters';
  const openFilters = () => setDrawer('filters');
  const hasGames = !catalogFailed && !!selected;
  const matchCollections = searchTerm && !activeFilters.length;
  return (
    <div
      ref={browse}
      className={classes.browse}
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('[data-title-card-link]'))
          history.remember(searchTerm);
      }}
    >
      {hasGames && <GameBackdrop game={background} />}
      <div className={classes.toolbar}>
        <div className={classes.heading}>
          <h1 className="romd-page-heading">{heading}</h1>
          {!refreshing && !catalogFailed && (total != null || loadedResultCount > 0) && (
            <span className={classes.count}>
              {formatCount(count)}
              {total == null && catalogQuery.hasNextPage && '+'}
            </span>
          )}
          {matchCollections && hasGames && (
            <CollectionMatches
              compact
              term={searchTerm}
              onSelect={() => history.remember(searchTerm)}
            />
          )}
        </div>
        {(searchTerm || activeFilters.length > 0) && (
          <div className={classes.chips}>
            {searchTerm && (
              <button
                type="button"
                aria-label={`Clear search for ${searchTerm}`}
                title={searchTerm}
                onClick={() => remove('q')}
              >
                <span>“{searchTerm}”</span>
                <IconX
                  size={15}
                  aria-hidden
                />
              </button>
            )}
            {activeFilters.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                aria-label={`Remove ${label}`}
                title={label}
                onClick={() => remove(key)}
              >
                <span>{label}</span>
                <IconX
                  size={15}
                  aria-hidden
                />
              </button>
            ))}
            {selectionCount > 1 && (
              <button
                type="button"
                className={classes.clear}
                onClick={() => {
                  update(new URLSearchParams());
                  setFocusResults(true);
                }}
              >
                Clear all
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className={classes.sort}
          aria-haspopup="dialog"
          aria-expanded={drawer === 'sort'}
          onClick={() => setDrawer('sort')}
        >
          <span>Sort by</span> {sortLabels[sortBy]}{' '}
          <IconChevronDown
            size={16}
            aria-hidden
          />
        </button>
        <div className={classes.views}>
          <SurpriseMe
            compact
            source={{
              filters: catalogSearchParams,
            }}
            games={titles}
            cursor={catalogQuery.data?.pages.at(-1)?.nextCursor}
            disabled={refreshing || catalogFailed}
            label={scopedName}
          />
          {viewSwitch}
        </div>
        <VisuallyHidden role="status">
          {loadingResults ? 'Loading games' : showCount ? resultCount : ''}
        </VisuallyHidden>
      </div>
      <button
        type="button"
        className={classes.filters}
        aria-label={filterLabel}
        title={activeFilters.length ? activeFilters.map((f) => f.label).join(' · ') : 'Filters'}
        aria-haspopup="dialog"
        aria-expanded={drawer === 'filters'}
        aria-keyshortcuts="F"
        data-controller-action="filters"
        onClick={openFilters}
      >
        <span className={classes.disc}>
          <IconAdjustmentsHorizontal
            size={24}
            aria-hidden
          />
          {activeFilters.length > 0 && (
            <span className={classes.badge}>{activeFilters.length}</span>
          )}
        </span>
        Filters
      </button>
      <Drawer
        opened={!!drawer}
        onClose={() => setDrawer(undefined)}
        onExitTransitionEnd={() => {
          if (applied.current) setFocusResults(true);
          applied.current = false;
        }}
        title={
          <span className={`romd-section-heading ${filterClasses.title}`}>
            <IconAdjustmentsHorizontal
              size={24}
              aria-hidden
            />
            Filter &amp; sort
          </span>
        }
        position="left"
        size="min(24.25rem, 100vw)"
        classNames={{
          content: filterClasses.drawer,
          header: filterClasses.header,
          body: filterClasses.body,
        }}
        closeButtonProps={{
          'aria-label': 'Close filters',
        }}
        overlayProps={{
          backgroundOpacity: 0.5,
          blur: 2,
        }}
        transitionProps={{
          duration: romdMotion.durationMs.screen,
          timingFunction: romdMotion.easing.emphasized,
        }}
      >
        <BrowseFilters
          platforms={platforms}
          genres={genres}
          total={library?.counts.availableTitleCount}
          query={catalogSearchParams.query}
          focusSort={drawer === 'sort'}
          applied={{
            systemKey,
            genre,
            sortBy,
          }}
          onApply={apply}
        />
      </Drawer>
      <Stack
        className={classes.content}
        gap="md"
      >
        {matchCollections && !hasGames && (
          <CollectionMatches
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
            <PosterGridSkeleton className={classes.grid} />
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
                      onClick={() => remove(key)}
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
            {...events}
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

        {hasGames && (
          <BrowseSelection
            game={selected}
            membership={playLater.get(selected.id)}
            onSearch={() => control('search')?.click()}
            onFilters={openFilters}
          />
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
    </div>
  );
}
