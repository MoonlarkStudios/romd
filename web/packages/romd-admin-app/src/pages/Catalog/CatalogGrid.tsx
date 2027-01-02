import { Box, Button, Group, Skeleton, Stack, VisuallyHidden } from '@mantine/core';
import type { CatalogTitle, LibraryPreviewTitle } from '@romd/admin-api-client';
import { type MouseEvent, type ReactNode, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import type { AddToGame } from '../Libraries/AddTo';
import classes from './Catalog.module.css';
import { CatalogCard } from './CatalogCard';
import { type CatalogPreview, CatalogRow } from './CatalogRow';
import { rememberCatalogPosition } from './catalogNavigation';

export type CatalogView = 'list' | 'grid';

interface CatalogGridProps {
  titles: CatalogTitle[];
  onAddTo?: (title: AddToGame) => void;
  selectAll?: ReactNode;
  selectionDisabled?: boolean;
  skipLimitReached?: boolean;
  onResetFilters?: () => void;
  view: CatalogView;
  isLoading?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  isLoadingMore?: boolean;
  hasFilters?: boolean;
  selectable?: boolean;
  selectedIds?: Set<string>;
  onToggleSelected?: (id: string, shift?: boolean) => void;
  preview?: CatalogPreview;
}

function CatalogSkeleton({ view }: { view: CatalogView }) {
  if (view === 'list') {
    return (
      <Stack gap="xs">
        {Array.from(
          {
            length: 12,
          },
          (_, index) => `placeholder-${index}`,
        ).map((placeholderId) => (
          <Skeleton
            key={placeholderId}
            h={56}
            radius="sm"
          />
        ))}
      </Stack>
    );
  }
  return (
    <Box className={classes.grid}>
      {Array.from(
        {
          length: 18,
        },
        (_, index) => `placeholder-${index}`,
      ).map((placeholderId) => (
        <Skeleton
          key={placeholderId}
          h={300}
          radius="md"
        />
      ))}
    </Box>
  );
}

export function CatalogGrid(props: CatalogGridProps) {
  const { data: platforms } = usePlatforms();
  const systemNames = useMemo(
    () =>
      new Map(
        platforms?.map((item) => [
          item.key,
          item.compactLabel || item.name,
        ]),
      ),
    [
      platforms,
    ],
  );

  return (
    <GameResults
      {...props}
      systemNames={systemNames}
    />
  );
}

type GameResultsProps =
  | (CatalogGridProps & {
      systemNames: Map<string, string>;
      library?: false;
    })
  | (Pick<
      CatalogGridProps,
      | 'view'
      | 'isLoading'
      | 'hasFilters'
      | 'onResetFilters'
      | 'preview'
      | 'selectionDisabled'
      | 'selectedIds'
      | 'selectable'
      | 'onToggleSelected'
    > & {
      library: true;
      titles: LibraryPreviewTitle[];
      systemNames?: never;
      selectAll?: never;
      skipLimitReached?: never;
      hasMore?: never;
      onLoadMore?: never;
      isLoadingMore?: never;
      onAddTo?: never;
    });

export function GameResults({
  library,
  systemNames,
  titles,
  selectAll,
  selectionDisabled,
  skipLimitReached,
  onResetFilters,
  view,
  isLoading = false,
  hasMore = false,
  onLoadMore,
  isLoadingMore = false,
  hasFilters = false,
  selectable = false,
  selectedIds,
  onToggleSelected,
  onAddTo,
  preview,
}: GameResultsProps) {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  // Keep memoized result rows independent of URL changes. The anchors still support normal
  // browser link actions; this handler adds SPA navigation context to an ordinary activation.
  const activateResult = (event: MouseEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    const anchor = event.target.closest<HTMLAnchorElement>('a[data-catalog-title-link]');
    if (anchor) {
      const returnTo = `${pathname}${search}`;
      if (!rememberCatalogPosition(returnTo, event)) return;
      const href = anchor.getAttribute('href');
      if (!href) return;
      event.preventDefault();
      void navigate(href, {
        state: library
          ? {
              libraryReturnTo: returnTo,
              libraryHistory: state?.libraryHistory,
            }
          : {
              catalogReturnTo: returnTo,
            },
      });
      return;
    }
    const trigger = event.target.closest<HTMLElement>('[data-inspector-trigger]');
    const id = trigger?.closest<HTMLElement>('[data-inspector-row]')?.dataset.inspectorRow;
    if (!id || !preview) return;
    if (preview.selectedId === id) preview.close();
    else preview.select(id, trigger ?? undefined);
  };

  if (isLoading) {
    return <CatalogSkeleton view={view} />;
  }

  if (titles.length === 0) {
    return (
      <EmptyState
        title={
          library
            ? hasFilters
              ? 'No matching games'
              : 'No games here yet'
            : hasFilters
              ? 'No titles found'
              : 'No titles'
        }
        description={
          hasFilters
            ? 'Try adjusting your search terms or filters.'
            : library
              ? 'Check your published game access and shelf placement.'
              : 'Import a DAT file to populate your catalog.'
        }
      >
        {hasFilters && onResetFilters && (
          <Button
            {...workspaceActionProps}
            variant="light"
            onClick={onResetFilters}
          >
            Reset search and filters
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <Stack
      gap="xl"
      onKeyDown={preview?.onListKeyDown}
      onClick={activateResult}
    >
      {view === 'list' ? (
        <table
          className={classes.table}
          data-testid="catalog-list"
          aria-label={library ? 'Library games' : 'Catalog titles'}
        >
          <thead>
            <tr>
              {selectable && (
                <th className={classes.selection}>
                  {selectAll ?? <VisuallyHidden>Selection</VisuallyHidden>}
                </th>
              )}
              <th>Title</th>
              <th className={classes.platform}>System</th>
              <th className={classes.year}>Year</th>
              <th className={classes.availability}>Availability</th>
              {library ? (
                <th className={classes.shelfCount}>Shelves</th>
              ) : (
                <>
                  <th className={classes.status}>Enrichment</th>
                  <th className={classes.artwork}>Artwork</th>
                </>
              )}
              {!library && selectable && <th className={classes.actions}>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {titles.map((title) => (
              <CatalogRow
                key={title.id}
                title={title}
                selectable={selectable}
                selectionDisabled={
                  selectionDisabled || (skipLimitReached && selectedIds?.has(title.id))
                }
                selected={selectedIds?.has(title.id) ?? false}
                onToggleSelected={onToggleSelected}
                onAddTo={onAddTo}
                showPreview={!!preview}
                previewed={preview?.selectedId === title.id}
                systemName={
                  'systemKey' in title
                    ? systemNames?.get(title.systemKey)
                    : title.system?.compactLabel || title.platformName
                }
              />
            ))}
          </tbody>
        </table>
      ) : (
        <Box
          className={classes.grid}
          data-testid="catalog-grid"
        >
          {titles.map((title) => (
            <CatalogCard
              key={title.id}
              title={title}
              selectable={selectable}
              selectionDisabled={
                selectionDisabled || (skipLimitReached && selectedIds?.has(title.id))
              }
              selected={selectedIds?.has(title.id) ?? false}
              onToggleSelected={onToggleSelected}
              onAddTo={onAddTo}
              showPreview={!!preview}
              previewed={preview?.selectedId === title.id}
              systemName={
                'systemKey' in title
                  ? systemNames?.get(title.systemKey)
                  : title.system?.compactLabel || title.platformName
              }
            />
          ))}
        </Box>
      )}

      {hasMore && (
        <Group justify="center">
          <Button
            variant="light"
            onClick={onLoadMore}
            loading={isLoadingMore}
          >
            Load More
          </Button>
        </Group>
      )}
    </Stack>
  );
}
