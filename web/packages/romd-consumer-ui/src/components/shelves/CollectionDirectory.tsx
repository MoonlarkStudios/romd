import { IconStack2 } from '@tabler/icons-react';
import { type ReactNode, useContext, useState } from 'react';
import { artworkDeliveryUrl } from '../../artwork/delivery';
import { AssetOriginContext } from '../../assetOrigin';
import { ArtworkFallback } from './ArtworkFallback';
import type { ShelfCollection } from './shelves';

export function gameCount(count: number) {
  return count === 1 ? '1 game' : `${count} games`;
}

function CollectionCover({ collection }: { collection: ShelfCollection }) {
  const [failed, setFailed] = useState<string>();
  const origin = useContext(AssetOriginContext) ?? window.location.origin;
  const src = artworkDeliveryUrl(collection.coverUrl, origin);
  if (!src || failed === src) return <ArtworkFallback name={collection.name} />;
  return (
    <>
      <img
        className="romd-collection-glow"
        src={src}
        alt=""
        loading="lazy"
      />
      <img
        className="romd-collection-cover"
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(src)}
      />
    </>
  );
}

export function CollectionDirectory({
  collections,
  renderLink,
}: {
  collections: readonly ShelfCollection[];
  renderLink?: (collection: ShelfCollection, content: ReactNode) => ReactNode;
}) {
  return (
    <ul
      className={`romd-plain-list romd-collection-grid${renderLink ? '' : ' romd-shelf-preview'}`}
    >
      {collections.map((collection) => {
        const content = (
          <>
            <div className="romd-collection-art">
              <CollectionCover collection={collection} />
              <span className="romd-metadata romd-collection-count">
                <IconStack2
                  size={16}
                  aria-hidden
                />
                {gameCount(collection.itemCount ?? 0)}
              </span>
            </div>
            <h2 className="romd-card-title romd-collection-name">{collection.name}</h2>
            {(collection.system || collection.description) && (
              <span className="romd-metadata romd-collection-description">
                {[
                  collection.system?.compactLabel,
                  collection.description,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </>
        );
        return (
          <li key={collection.id}>
            {renderLink ? (
              renderLink(collection, content)
            ) : (
              <div className="romd-collection-card">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
