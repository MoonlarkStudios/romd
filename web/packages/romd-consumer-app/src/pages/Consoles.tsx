import { ActionIcon, Stack } from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { IconLayoutGrid, IconTimelineEvent } from '@tabler/icons-react';
import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { fold } from '../components/discovery/collectionSearch';
import { Directory, type DirectoryFilters } from '../components/discovery/Directory';
import directoryClasses from '../components/discovery/Directory.module.css';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { StatusState } from '../components/status/StatusState';
import { usePlatforms } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ConsumerLibraryUnavailableError } from '../services/libraryErrors';
import { ConsoleCard } from './ConsoleCard';
import classes from './Consoles.module.css';
import { ConsoleTimeline } from './ConsoleTimeline';

const sorts = [
  {
    value: 'releaseYear',
    label: 'Release order',
  },
  {
    value: 'titleCount',
    label: 'Most games',
  },
  {
    value: 'name',
    label: 'Name (A–Z)',
  },
];

export function Consoles() {
  const { key, search } = useLocation();
  const [params, setParams] = useSearchParams();
  useDocumentTitle('Consoles');
  const [savedSort, setSavedSort] = useLocalStorage({
    key: 'romd.consumer.consoles.sort',
    defaultValue: 'releaseYear',
    getInitialValueInEffect: false,
  });
  const sortBy = savedSort === 'name' || savedSort === 'titleCount' ? savedSort : 'releaseYear';
  const [releaseView, setReleaseView] = useLocalStorage({
    key: 'romd.consumer.consoles.releaseView',
    defaultValue: 'grid',
    getInitialValueInEffect: false,
  });
  const timeline = sortBy === 'releaseYear' && releaseView === 'timeline';
  const query = params.get('q') ?? '';
  const manufacturer = params.get('manufacturer') ?? '';
  const update = (next: DirectoryFilters) => {
    if (next.sort !== sortBy) setSavedSort(next.sort);
    if (next.query === query && next.facet === manufacturer) return;
    const updated = new URLSearchParams(params);
    if (next.query) updated.set('q', next.query);
    else updated.delete('q');
    if (next.facet) updated.set('manufacturer', next.facet);
    else updated.delete('manufacturer');
    setParams(updated, {
      replace: true,
    });
  };

  // Local search and manufacturer choices must include every console, even on a
  // server that returns fewer systems per page than requested.
  const systems = usePlatforms(sortBy, {
    limit: 100,
  });
  const { data, hasNextPage, isFetching, isError, fetchNextPage } = systems;
  const nextCursor = data?.pages.at(-1)?.nextCursor;
  useEffect(() => {
    if (hasNextPage && nextCursor != null && !isFetching && !isError)
      void fetchNextPage({
        cancelRefetch: false,
      });
  }, [
    hasNextPage,
    nextCursor,
    isFetching,
    isError,
    fetchNextPage,
  ]);

  const items = data?.pages.flatMap((page) => page.items) ?? [];
  const manufacturers = Array.from(
    new Set(items.map((item) => item.manufacturer).filter((name): name is string => !!name)),
  ).sort((a, b) => a.localeCompare(b));
  const terms = fold(query).split(' ');
  const visible = items.filter((item) => {
    if (manufacturer && item.manufacturer !== manufacturer) return false;
    const text = fold(
      [
        item.name,
        item.shortName,
        item.manufacturer,
      ].join(' '),
    );
    return terms.every((term) => text.includes(term));
  });
  const unavailable = systems.error instanceof ConsumerLibraryUnavailableError;
  const showCount = data && !isError && (visible.length > 0 || !hasNextPage);

  return (
    <Directory
      title="Consoles"
      filters={{
        query,
        facet: manufacturer,
        sort: sortBy,
      }}
      onApply={update}
      facet={{
        label: 'Manufacturer',
        options: manufacturers.map((name) => ({
          value: name,
          label: name,
        })),
      }}
      sorts={sorts}
      count={showCount ? visible.length : undefined}
      total={showCount ? items.length : undefined}
      hasMore={hasNextPage}
      views={
        <ActionIcon.Group
          role="group"
          aria-label="Console layout"
        >
          <ActionIcon
            variant={timeline ? 'default' : 'filled'}
            aria-label="Grid view"
            title="Grid view"
            aria-pressed={!timeline}
            onClick={() => setReleaseView('grid')}
            size="input-md"
          >
            <IconLayoutGrid size={18} />
          </ActionIcon>
          <ActionIcon
            variant={timeline ? 'filled' : 'default'}
            aria-label="Timeline view"
            title="Timeline view · Release order"
            aria-pressed={timeline}
            onClick={() => {
              setSavedSort('releaseYear');
              setReleaseView('timeline');
            }}
            size="input-md"
          >
            <IconTimelineEvent size={18} />
          </ActionIcon>
        </ActionIcon.Group>
      }
    >
      {unavailable ? (
        <LibraryUnavailable />
      ) : (
        <Stack gap="lg">
          {visible.length > 0 &&
            (timeline ? (
              <ConsoleTimeline systems={visible} />
            ) : (
              <ul className={`romd-plain-list ${directoryClasses.grid}`}>
                {visible.map((system) => (
                  <ConsoleCard
                    key={system.key}
                    system={system}
                    listEntryKey={key}
                    listSearch={search}
                  />
                ))}
              </ul>
            ))}
          {(systems.isLoading || (hasNextPage && !isError)) && (
            <StatusState
              kind="loading"
              label="Loading consoles"
              skeleton={
                <PosterGridSkeleton className={`${directoryClasses.grid} ${classes.loading}`} />
              }
            />
          )}
          {isError && (
            <StatusState
              kind="error"
              message={
                systems.isFetchNextPageError
                  ? 'More consoles could not be loaded.'
                  : 'Your consoles could not be loaded.'
              }
              onRetry={() =>
                void (systems.isFetchNextPageError ? fetchNextPage() : systems.refetch())
              }
              retrying={isFetching}
            />
          )}
          {systems.isSuccess && !hasNextPage && items.length === 0 && (
            <StatusState
              kind="empty"
              title="No consoles yet"
              message="Consoles appear here when your library has games for them."
            />
          )}
        </Stack>
      )}
    </Directory>
  );
}
