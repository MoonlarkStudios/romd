import { Alert, Button, Checkbox, Group, Select, Stack, Text, Title, Tooltip } from '@mantine/core';
import { useElementSize, useLocalStorage } from '@mantine/hooks';
import { IconSparkles } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { EnrichmentLauncher } from '../../components/Enrichment/EnrichmentLauncher';
import { InspectorLayout } from '../../components/Workspace/InspectorLayout';
import {
  useInspectorSelection,
  useInspectorSize,
} from '../../components/Workspace/useInspectorSelection';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  catalogFilterQuery,
  useCatalogCount,
  useCatalogSearch,
} from '../../hooks/api/useCatalogSearch';
import { useSetTitlesTracking } from '../../hooks/api/useTitleActions';
import { usePermissions } from '../../hooks/usePermissions';
import { AddTo, type AddToGame } from '../Libraries/AddTo';
import { BulkAddTo } from '../Libraries/BulkAddTo';
import classes from './Catalog.module.css';
import { ActiveCatalogFilters, CatalogFilters } from './CatalogFilters';
import { CatalogGrid, type CatalogView } from './CatalogGrid';
import { CatalogInspector, catalogInspectorId } from './CatalogInspector';
import { CatalogLinkedTitle } from './CatalogLinkedTitle';
import { CatalogSelectionActions } from './CatalogSelectionActions';
import { UntrackConfirmation } from './CatalogTrackingAction';
import { useRestoreCatalogPosition } from './catalogNavigation';
import { GameLayoutControl, GameSearch } from './GameBrowserControls';
import { type LockedCatalogFilters, useCatalogFilters } from './useCatalogFilters';
import { selectionLimit, useCatalogSelection } from './useCatalogSelection';

export interface LockedCatalogFilterLabels {
  systemKey?: string;
  tracked?: string;
}
interface TitlesLensProps {
  title?: string;
  showHeader?: boolean;
  lockedFilters?: LockedCatalogFilters;
  lockedFilterLabels?: LockedCatalogFilterLabels;
  browseAllHref?: string;
}

export function TitlesLens({
  title = 'Catalog',
  showHeader = true,
  lockedFilters,
  lockedFilterLabels,
  browseAllHref = '/catalog?view=all',
}: TitlesLensProps) {
  const { ref: toolbarRef, height: toolbarHeight } = useElementSize();
  const filters = useCatalogFilters({
    lockedFilters,
  });
  const { canManageTitles, canManageUsers } = usePermissions();
  const { state, pathname, search } = useLocation();
  const [adding, setAdding] = useState<AddToGame>();
  const addTo = canManageUsers ? setAdding : undefined;
  const [launching, setLaunching] = useState(false);
  const [confirmUntrack, setConfirmUntrack] = useState(false);
  const mutation = useSetTitlesTracking();
  const { reset: resetTracking } = mutation;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const linkedTitle = searchParams.get('title');
  const artworkJobId = searchParams.get('artworkJob');
  // Legacy run bookmarks open the corresponding job.
  useEffect(() => {
    if (canManageTitles && artworkJobId)
      navigate(`/jobs/${encodeURIComponent(artworkJobId)}`, {
        replace: true,
      });
  }, [
    artworkJobId,
    canManageTitles,
    navigate,
  ]);
  const [savedView, setView] = useLocalStorage<string>({
    key: 'romd-catalog-view',
    defaultValue: 'list',
  });
  const view: CatalogView = savedView === 'list' ? 'list' : 'grid';
  const catalogParams = {
    query: filters.filters.query || undefined,
    systemKey: filters.filters.systemKey,
    artworkStatus: filters.filters.artworkStatus,
    genre: filters.filters.genre,
    enrichment: filters.filters.enrichment,
    enrichmentStatus: filters.filters.enrichmentStatus,
    releaseReview:
      filters.filters.releaseReview === 'all' ? undefined : filters.filters.releaseReview,
    releaseCompleteness: filters.filters.releaseCompleteness,
    tracked: filters.filters.tracked,
    sortBy: filters.filters.sortBy,
  };
  const query = useCatalogSearch(catalogParams);
  const count = useCatalogCount(catalogParams);
  const titles = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [
      query.data,
    ],
  );
  const size = useInspectorSize();
  const preview = useInspectorSelection({
    param: 'title',
    panelId: catalogInspectorId,
    ids: titles.map((title) => title.id),
    wide: size.wide && pathname === '/catalog',
    allowUnlisted: true,
  });
  const returnPath = `${pathname}${search}`;
  useRestoreCatalogPosition(returnPath, !query.isPending && size.measured);
  const previewIndex = titles.findIndex((title) => title.id === preview.selectedId);
  const inspector = preview.selectedId && (
    <CatalogInspector
      key={preview.selectedId}
      titleId={preview.selectedId}
      onAddTo={addTo}
      returnPath={returnPath}
      close={preview.close}
      onUnknown={preview.close}
      previous={previewIndex > 0 ? () => preview.move(-1) : undefined}
      next={previewIndex < titles.length - 1 ? () => preview.move(1) : undefined}
    />
  );
  const totalCount = count.data;
  const resultLabel =
    totalCount != null
      ? `${titles.length.toLocaleString()} of ${totalCount.toLocaleString()} titles`
      : `${titles.length} shown${count.isPending ? ' · counting…' : ''}`;
  const updating = query.isPlaceholderData || filters.searchInput !== filters.filters.query;
  const bulkBusy = updating || mutation.isPending;
  const selection = useCatalogSelection(
    titles,
    catalogFilterQuery(catalogParams),
    bulkBusy,
    resetTracking,
  );
  const { clear, selected, bulk } = selection;
  const matching = bulk.matching != null;
  const checkedCount = matching ? selection.checkedIds.size : selected.length;
  const filterIdentity = JSON.stringify(filters.filters);
  const previousFilterIdentity = useRef(filterIdentity);
  useEffect(() => {
    if (previousFilterIdentity.current === filterIdentity) return;
    clear();
    setConfirmUntrack(false);
    // Keep the write lock across filter changes, then clear the previous scope's result.
    if (mutation.isPending) return;
    previousFilterIdentity.current = filterIdentity;
    resetTracking();
  }, [
    clear,
    filterIdentity,
    mutation.isPending,
    resetTracking,
  ]);
  const setTracked = (tracked: boolean) => {
    const titleIds = selected.filter((item) => !!item.isTracked !== tracked).map((item) => item.id);
    if (!titleIds.length) return;
    mutation.mutate(
      {
        titleIds,
        tracked,
      },
      {
        onSuccess: () => {
          clear();
          setConfirmUntrack(false);
        },
      },
    );
  };
  const hasFilters =
    filters.filters.releaseReview !== 'all' ||
    !!filters.filters.artworkStatus ||
    !!filters.filters.query ||
    !!filters.filters.genre ||
    filters.filters.enrichment.length > 0 ||
    !!filters.filters.enrichmentStatus ||
    filters.filters.releaseCompleteness !== 'all' ||
    (!lockedFilters?.systemKey && !!filters.filters.systemKey) ||
    (!lockedFilters?.tracked && filters.filters.tracked !== 'all');
  const selectAll = (
    <Tooltip
      label={`Select the ${titles.length.toLocaleString()} loaded titles`}
      disabled={matching || !titles.length}
      openDelay={350}
    >
      <Checkbox
        aria-label="Select loaded titles"
        disabled={selection.disabled || matching || !titles.length}
        checked={titles.length > 0 && checkedCount === titles.length}
        indeterminate={checkedCount > 0 && checkedCount < titles.length}
        onChange={(event) => selection.selectLoaded(event.currentTarget.checked)}
      />
    </Tooltip>
  );
  return (
    <div ref={size.ref}>
      <InspectorLayout
        wide={size.wide}
        inspector={inspector}
        animateList={titles.length < 500}
      >
        <Stack
          gap="sm"
          style={{
            '--catalog-toolbar-height': `${toolbarHeight}px`,
          }}
        >
          {showHeader && (
            <Title
              order={2}
              className={classes.heading}
            >
              {title}
            </Title>
          )}
          {pathname === '/catalog' && size.measured && !size.wide && linkedTitle && (
            <CatalogLinkedTitle
              titleId={linkedTitle}
              returnPath={returnPath}
              knownName={titles.find((item) => item.id === linkedTitle)?.name}
            />
          )}
          <div className={classes.toolbar}>
            <GameSearch
              value={filters.searchInput}
              onChange={filters.setSearchInput}
              busy={(query.isFetching && !query.isFetchingNextPage) || updating}
            />
            <CatalogFilters
              filters={filters}
              lockedFilterLabels={lockedFilterLabels}
            />
          </div>
          <ActiveCatalogFilters filters={filters} />
          <div
            ref={toolbarRef}
            className={classes.stickyToolbar}
          >
            <div className={classes.resultsToolbar}>
              <Group
                gap="sm"
                wrap="nowrap"
              >
                {canManageTitles && view === 'grid' && selectAll}
                <Text
                  className={classes.resultCount}
                  size="xs"
                  c="dimmed"
                  aria-live="polite"
                >
                  {query.isLoading ? 'Loading titles' : updating ? 'Updating titles…' : resultLabel}
                </Text>
                {count.isError && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    onClick={() => void count.refetch()}
                  >
                    Retry count
                  </Button>
                )}
              </Group>
              {canManageTitles && (
                <CatalogSelectionActions
                  selected={selected}
                  trackedOnly={lockedFilters?.tracked === 'tracked'}
                  busy={bulkBusy}
                  bulk={
                    canManageUsers
                      ? {
                          ...bulk,
                          total: totalCount,
                        }
                      : undefined
                  }
                  onTrack={() => setTracked(true)}
                  onUntrack={() => {
                    resetTracking();
                    setConfirmUntrack(true);
                  }}
                  onClear={() => {
                    resetTracking();
                    clear();
                  }}
                />
              )}
              {canManageTitles && mutation.isSuccess && (
                <Text
                  role="status"
                  size="sm"
                >
                  {mutation.variables.titleIds.length.toLocaleString()}{' '}
                  {mutation.variables.titleIds.length === 1 ? 'title' : 'titles'}{' '}
                  {mutation.variables.tracked ? 'tracked' : 'untracked'}.
                </Text>
              )}
              {canManageTitles && mutation.isError && mutation.variables.tracked && (
                <Text
                  role="alert"
                  size="sm"
                  c="red"
                >
                  Could not track titles. Try again.
                </Text>
              )}
              <Group
                gap="xs"
                wrap="nowrap"
                className={classes.viewControls}
              >
                {canManageTitles && pathname === '/catalog' && (
                  <Button
                    {...workspaceActionProps}
                    variant="light"
                    size="xs"
                    leftSection={<IconSparkles size={15} />}
                    disabled={matching || bulk.capturing}
                    onClick={() => setLaunching(true)}
                  >
                    Enrich titles
                  </Button>
                )}
                <Select
                  aria-label="Sort titles"
                  value={filters.filters.sortBy}
                  onChange={(value) => filters.setFilter('sortBy', value)}
                  data={[
                    {
                      value: 'name',
                      label: 'Name (A-Z)',
                    },
                    {
                      value: 'rating',
                      label: 'Rating',
                    },
                    {
                      value: 'relevance',
                      label: 'Relevance',
                      disabled: !filters.filters.query,
                    },
                  ]}
                  className={classes.sortTitles}
                  size="xs"
                />
                <GameLayoutControl
                  view={view}
                  setView={setView}
                />
              </Group>
            </div>
          </div>
          {query.isError ? (
            <Alert
              color="red"
              title="Could not load catalog"
            >
              <Button
                variant="subtle"
                onClick={() => void query.refetch()}
              >
                Retry
              </Button>
            </Alert>
          ) : !query.isLoading &&
            !titles.length &&
            !hasFilters &&
            lockedFilters?.tracked === 'tracked' ? (
            <Stack
              align="center"
              py={60}
              gap="xs"
            >
              <Text fw={600}>No tracked titles yet</Text>
              <Button
                component={Link}
                to={browseAllHref}
                state={state}
                {...workspaceActionProps}
                variant="light"
              >
                Browse all titles
              </Button>
            </Stack>
          ) : (
            <CatalogGrid
              selectAll={selectAll}
              onResetFilters={filters.clearFilters}
              selectionDisabled={selection.disabled}
              skipLimitReached={
                matching && (bulk.skipped >= selectionLimit || bulk.skipped === bulk.matching)
              }
              titles={titles}
              view={view}
              isLoading={query.isLoading}
              hasMore={!updating && query.hasNextPage}
              onLoadMore={() => void query.fetchNextPage()}
              isLoadingMore={query.isFetchingNextPage}
              hasFilters={hasFilters}
              selectable={canManageTitles}
              onAddTo={addTo}
              selectedIds={selection.checkedIds}
              onToggleSelected={selection.toggle}
              preview={size.wide && pathname === '/catalog' ? preview : undefined}
            />
          )}
          {canManageTitles && (
            <EnrichmentLauncher
              opened={launching}
              onClose={() => setLaunching(false)}
              initialMode="Enrich"
              titleIds={selected.map((item) => item.id)}
              filters={hasFilters || lockedFilters?.tracked ? catalogParams : undefined}
              initialScope={selected.length ? 'Selected' : 'Automatic'}
            />
          )}
          {adding && addTo && (
            <AddTo
              game={adding}
              onClose={() => setAdding(undefined)}
            />
          )}
          {canManageUsers && selection.review && (
            <BulkAddTo
              {...selection.review}
              onClose={selection.close}
              onSaved={clear}
              onRecapture={bulk.onCapture}
            />
          )}
          <UntrackConfirmation
            opened={confirmUntrack}
            count={selected.filter((item) => item.isTracked).length}
            busy={mutation.isPending}
            error={mutation.isError ? 'Could not untrack titles. Try again.' : null}
            onClose={() => {
              setConfirmUntrack(false);
              mutation.reset();
            }}
            onConfirm={() => setTracked(false)}
          />
        </Stack>
      </InspectorLayout>
    </div>
  );
}
