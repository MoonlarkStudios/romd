import type { ConsumerCollection } from '@romd/consumer-api-client';
import { CollectionDirectory } from '@romd/consumer-ui';
import { Link, useLocation } from 'react-router';

export { gameCount } from '@romd/consumer-ui';

export function CollectionCards({ collections }: { collections: ConsumerCollection[] }) {
  const location = useLocation();
  return (
    <div className="romd-directory-container">
      <CollectionDirectory
        collections={collections}
        renderLink={(collection, content) => (
          <Link
            className="romd-collection-card"
            data-collection-card={collection.id}
            data-controller-default
            data-controller-label={collection.name}
            data-controller-select="Open collection"
            to={`/collections/${collection.id}`}
            state={{
              collectionsSearch: location.search,
              collectionCardReturn: {
                collectionId: collection.id,
                entryKey: location.key,
              },
            }}
          >
            {content}
          </Link>
        )}
      />
    </div>
  );
}
