import { Stack } from '@mantine/core';
import { useState } from 'react';
import { GameMetadata } from '../metadata/GameMetadata';
import { GameSpotlight } from '../spotlight/GameSpotlight';
import { PosterItem } from './PosterItem';
import { ShelfImage } from './ShelfImage';
import { ShelfRail } from './ShelfRail';
import { type HomeShelf, homeRails, type ShelfGame, spotlightGames } from './shelves';

export function useSpotlightArtwork(game: ShelfGame) {
  const [failed, setFailed] = useState<string[]>([]);
  const available = (role: string) =>
    game.artwork?.find((item) => item.role === role && item.url && !failed.includes(item.url));
  const hero = available('Hero') ?? available('Backdrop');
  const url = hero?.url;
  return {
    hero,
    logo: available('Logo'),
    onError: () => {
      if (url)
        setFailed((previous) => [
          ...previous,
          url,
        ]);
    },
  };
}

function Spotlight({ game }: { game: ShelfGame & Pick<HomeShelf, 'collection'> }) {
  const { hero, logo, onError } = useSpotlightArtwork(game);
  const width = hero?.originalWidth ?? hero?.width;
  return (
    <div className="romd-spotlight-carousel">
      <GameSpotlight
        name={game.name}
        headingOrder={2}
        art={
          hero && (
            <ShelfImage
              key={hero.url}
              game={game}
              artworkRole={hero.role === 'Backdrop' ? 'Backdrop' : 'Hero'}
              style={{
                height: '100%',
                imageRendering: width && width <= 480 ? 'pixelated' : undefined,
              }}
              onError={onError}
            />
          )
        }
        logo={
          logo && (
            <ShelfImage
              game={game}
              artworkRole="Logo"
              style={{
                minHeight: 'inherit',
                aspectRatio: 'auto',
              }}
              fallback={<span>{game.name}</span>}
            />
          )
        }
        poster={<ShelfImage game={game} />}
        metadata={
          <>
            {game.system ? (
              <GameMetadata
                system={game.system}
                releaseDate={game.releaseDate}
              />
            ) : (
              game.platformName
            )}
            {game.collection.description && (
              <p className="romd-body romd-feature-intro">{game.collection.description}</p>
            )}
          </>
        }
      />
    </div>
  );
}

/** Curated portion of Home. The host controls slide selection outside the inert viewport. */
export function CuratedHome({
  shelves,
  spotlightIndex = 0,
}: {
  shelves: readonly HomeShelf[];
  spotlightIndex?: number;
}) {
  const picks = spotlightGames(shelves);
  const game = picks[spotlightIndex] ?? picks[0];
  return (
    <div className="romd-shelf-preview romd-home">
      {game && (
        <Spotlight
          key={game.id}
          game={game}
        />
      )}
      <Stack gap="var(--romd-page-gap)">
        {homeRails(shelves).map(({ collection, games }) => (
          <ShelfRail
            key={collection.id}
            title={collection.name}
            subtitle={collection.description}
          >
            <ul className="romd-rail romd-plain-list">
              {games.map((title) => (
                <PosterItem
                  key={title.id}
                  title={title}
                  caption="shelf"
                />
              ))}
            </ul>
          </ShelfRail>
        ))}
      </Stack>
    </div>
  );
}
