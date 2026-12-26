import { useSearchParams } from 'react-router';
import { matchingCollections } from '../components/discovery/collectionSearch';
import { Directory, type DirectoryFilters } from '../components/discovery/Directory';
import directoryClasses from '../components/discovery/Directory.module.css';
import { CollectionCards } from '../components/library/CollectionCards';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { StatusState } from '../components/status/StatusState';
import { useCollections } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

const visibility = {
  label: 'Collection type',
  options: [
    {
      value: '1',
      label: 'Featured',
    },
  ],
};
const sorts = [
  {
    value: 'curator',
    label: 'Curator order',
  },
  {
    value: 'name',
    label: 'Name A–Z',
  },
];

export function Collections() {
  useDocumentTitle('Collections');
  const [params, setParams] = useSearchParams();
  const filters: DirectoryFilters = {
    query: params.get('q') ?? '',
    facet: params.get('featured') === '1' ? '1' : '',
    sort: params.get('sort') === 'name' ? 'name' : 'curator',
  };
  const update = ({ query, facet, sort }: DirectoryFilters) => {
    const next = new URLSearchParams(params);
    if (query) next.set('q', query);
    else next.delete('q');
    if (facet) next.set('featured', facet);
    else next.delete('featured');
    if (sort === 'name') next.set('sort', sort);
    else next.delete('sort');
    setParams(next, {
      replace: true,
    });
  };

  const result = useCollections();
  const all = result.data ?? [];
  const visible = matchingCollections(all, filters.query).filter(
    (c) => !filters.facet || c.isFeatured !== false,
  );
  if (filters.sort === 'name')
    visible.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, {
        numeric: true,
      }),
    );

  return (
    <Directory
      title="Collections"
      filters={filters}
      onApply={update}
      facet={visibility}
      sorts={sorts}
      count={result.isError ? undefined : result.data && visible.length}
      total={result.data?.length}
    >
      {result.isLoading ? (
        <StatusState
          kind="loading"
          label="Loading collections"
          skeleton={<PosterGridSkeleton className={directoryClasses.grid} />}
        />
      ) : result.isError ? (
        <StatusState
          kind="error"
          message="Your collections could not be loaded."
          onRetry={() => void result.refetch()}
          retrying={result.isRefetching}
        />
      ) : !all.length ? (
        <StatusState
          kind="empty"
          title="No collections yet"
          message="Collections will appear here as they’re added to your library."
        />
      ) : (
        <CollectionCards collections={visible} />
      )}
    </Directory>
  );
}
