import type { ConsumerCollection } from '@romd/consumer-api-client';
import { IconStack2 } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { consumerServerOrigin } from '../../api/server';
import { artworkDeliveryUrl } from '../../utils/artwork';
import { ArtworkFallback } from './ArtworkFallback';
import classes from './CollectionCards.module.css';

export function gameCount(count: number) {
  return count === 1 ? '1 game' : `${count} games`;
}

function CollectionCover({ collection }: { collection: ConsumerCollection }) {
  const [failed, setFailed] = useState<string>();
  const src = artworkDeliveryUrl(collection.coverUrl, consumerServerOrigin());
  if (!src || failed === src) return <ArtworkFallback name={collection.name} />;
  return (
    <>
      <img
        className={classes.glow}
        src={src}
        alt=""
        loading="lazy"
      />
      <img
        className={classes.cover}
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(src)}
      />
    </>
  );
}

export function CollectionCards({ collections }: { collections: ConsumerCollection[] }) {
  const location = useLocation();
  return (
    <ul className={`romd-plain-list ${classes.grid}`}>
      {collections.map((collection) => (
        <li key={collection.id}>
          <Link
            className={classes.card}
            data-controller-default
            data-controller-label={collection.name}
            data-controller-select="Open collection"
            to={`/collections/${collection.id}`}
            state={{
              collectionsSearch: location.search,
            }}
          >
            <div
              className={classes.art}
              aria-hidden
            >
              <CollectionCover collection={collection} />
            </div>
            <div className={classes.label}>
              <div className={classes.count}>
                <IconStack2
                  size={16}
                  aria-hidden
                />
                <span className="romd-metadata">{gameCount(collection.itemCount ?? 0)}</span>
              </div>
              <span className="romd-card-title">{collection.name}</span>
              {collection.description && (
                <span className={`romd-body ${classes.description}`}>{collection.description}</span>
              )}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
