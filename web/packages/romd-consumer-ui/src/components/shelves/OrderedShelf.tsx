import { Title } from '@mantine/core';
import { IconStack2 } from '@tabler/icons-react';
import { type HTMLAttributes, type ReactNode, useId } from 'react';
import { ArtworkFallback } from './ArtworkFallback';
import { gameCount } from './CollectionDirectory';
import { type PosterProps, ShelfImage } from './ShelfImage';
import type { ShelfCollection, ShelfGame } from './shelves';

/** First or highlighted title, separate from the collection art used on directory cards. */
export function SeriesCover({
  game,
  renderLandscape,
  poster,
  logo,
  metadata,
}: {
  game: ShelfGame;
  renderLandscape?: (className: string) => ReactNode;
  poster?: ReactNode;
  logo?: ReactNode;
  metadata?: ReactNode;
}) {
  const name = <span className="romd-section-heading">{game.name}</span>;
  const background = game.artwork?.some((a) => a.role === 'Backdrop' && a.url)
    ? 'Backdrop'
    : 'Hero';
  return (
    <div
      className="romd-series-stage"
      aria-hidden
    >
      {renderLandscape ? (
        renderLandscape('romd-series-landscape')
      ) : (
        <div className="romd-series-landscape">
          <ShelfImage
            game={game}
            artworkRole={background}
            style={{
              height: '100%',
            }}
          />
        </div>
      )}
      <div
        key={game.id}
        className="romd-series-scene"
      >
        <div className="romd-series-cover">
          {poster ?? (
            <ShelfImage
              game={game}
              fullImagePosition="center"
              style={{
                height: '100%',
              }}
            />
          )}
        </div>
        <div className="romd-series-info">
          <div className="romd-series-name">
            {logo ??
              (game.artwork?.some((a) => a.role === 'Logo' && a.url) ? (
                <ShelfImage
                  game={game}
                  artworkRole="Logo"
                  style={{
                    height: '100%',
                    aspectRatio: 'auto',
                  }}
                  fallback={name}
                />
              ) : (
                name
              ))}
          </div>
          <div className="romd-body romd-series-facts">
            {metadata ??
              [
                game.system?.compactLabel ?? game.platformName,
                game.releaseDate?.slice(0, 4),
              ]
                .filter(Boolean)
                .join('  ·  ')}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ShelfIntro({
  collection,
  count,
  preview,
  children,
}: {
  collection: ShelfCollection;
  count: number;
  preview?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className="romd-order-intro"
      aria-labelledby={id}
    >
      {preview}
      <div className="romd-order-copy">
        <div className="romd-eyebrow romd-order-count">
          <IconStack2
            size={18}
            aria-hidden
          />
          {gameCount(collection.itemCount ?? count)}
          {collection.system && ` · ${collection.system.compactLabel}`}
        </div>
        <Title
          id={id}
          order={1}
          className="romd-page-heading"
        >
          {collection.name}
        </Title>
        {collection.description && <p className="romd-body">{collection.description}</p>}
        {children}
      </div>
    </section>
  );
}

export function PlayOrder<T extends ShelfGame>({
  games,
  events,
  renderRow,
  renderPoster,
  lastId,
}: {
  games: readonly T[];
  events?: HTMLAttributes<HTMLOListElement>;
  renderRow?: (game: T, index: number, content: ReactNode) => ReactNode;
  renderPoster?: (game: T, props: PosterProps) => ReactNode;
  lastId?: string;
}) {
  return (
    <>
      <Title
        className="romd-section-heading"
        order={2}
      >
        Play order
      </Title>
      <ol
        {...events}
        className="romd-plain-list romd-order-list"
      >
        {games.map((game, index) => {
          const posterProps: PosterProps = {
            fullImagePosition: 'center',
            fallback: (
              <ArtworkFallback
                name={game.name}
                fontSize={24}
              />
            ),
            style: {
              height: '100%',
              width: '100%',
            },
          };
          const content = (
            <>
              <span
                className="romd-eyebrow romd-order-number"
                aria-hidden
              >
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="romd-order-poster">
                {renderPoster ? (
                  renderPoster(game, posterProps)
                ) : (
                  <ShelfImage
                    game={game}
                    {...posterProps}
                  />
                )}
              </div>
              <div className="romd-order-text">
                <span className="romd-metadata">
                  {game.id === lastId && (
                    <strong className="romd-order-last">Last played · </strong>
                  )}
                  {game.system?.compactLabel ?? game.platformName}
                  {game.releaseDate && ` · ${game.releaseDate.slice(0, 4)}`}
                </span>
                <span className="romd-card-title">{game.name}</span>
              </div>
            </>
          );
          return (
            <li
              key={game.id}
              className="romd-order-row"
            >
              {renderRow ? (
                renderRow(game, index, content)
              ) : (
                <div className="romd-order-game">{content}</div>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function OrderedShelf({
  collection,
  games,
}: {
  collection: ShelfCollection;
  games: readonly ShelfGame[];
}) {
  return (
    <div className="romd-shelf-preview romd-order-layout">
      <ShelfIntro
        collection={collection}
        count={games.length}
        preview={games[0] && <SeriesCover game={games[0]} />}
      />
      <div className="romd-order-games">
        <PlayOrder games={games} />
      </div>
    </div>
  );
}
