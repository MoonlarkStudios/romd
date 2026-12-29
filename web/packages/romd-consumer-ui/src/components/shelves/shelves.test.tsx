import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ConsumerPresentation } from '../../ConsumerPresentation';
import { CollectionDirectory } from './CollectionDirectory';
import { CuratedHome } from './CuratedHome';
import { OrderedShelf } from './OrderedShelf';
import { GamesGrid } from './PosterItem';
import { featuredCollections, type ShelfGame, spotlightGames } from './shelves';

const collection = {
  id: 'B',
  name: 'Family Night',
  itemCount: 10,
  coverUrl: '/media/family',
  description: 'Games for everyone.',
};
const game: ShelfGame = {
  id: 'T17',
  name: 'Favorite Seventeen',
  platformName: 'NES',
  releaseDate: '1995-01-01',
  coverUrl: '/media/legacy',
  artwork: [
    'Hero',
    'Backdrop',
    'Poster',
    'Logo',
  ].map((role) => ({
    role,
    url: `/artwork/T17/${role}/v1`,
    contentVersion: 'v1',
    width: 600,
    height: 400,
    originalWidth: null,
    originalHeight: null,
    fit: 'Cover',
    focalX: 35,
    focalY: 60,
    variants: [],
  })),
};
const noArt = {
  id: 'T11',
  name: 'Eleven Adventures',
  artwork: [],
};

describe('curated shelf presentation', () => {
  it('promotes five nonempty featured collections and deduplicates the first three picks', () => {
    const picks = featuredCollections(
      Array.from('ABCDEFGH', (id) => ({
        id,
        name: id,
        isFeatured: id !== 'E',
        itemCount: id === 'A' ? 0 : 10,
      })),
    );
    expect(picks.map((c) => c.id)).toEqual([
      'B',
      'C',
      'D',
      'F',
      'G',
    ]);
    const shelves = picks.map((c) => ({
      collection: c,
      games: [
        game,
        {
          id: c.id,
          name: c.name,
        },
      ],
    }));
    expect(spotlightGames(shelves).map((g) => g.id)).toEqual([
      'T17',
      'C',
      'D',
    ]);
    expect(spotlightGames(shelves.slice(0, 1)).map((g) => g.id)).toEqual([
      'T17',
      'B',
    ]);
  });

  it('honours poster selection and crop, falling back from hero to backdrop to poster', () => {
    const { container } = render(
      <ConsumerPresentation>
        <CuratedHome
          shelves={[
            {
              collection,
              games: [
                game,
              ],
            },
          ]}
        />
      </ConsumerPresentation>,
    );
    expect(container.innerHTML).not.toContain('/media/legacy');
    const hero = container.querySelector<HTMLImageElement>('.romd-home-spotlight-art img');
    expect(hero).toHaveAttribute('src', `${location.origin}/artwork/T17/Hero/v1`);
    expect(hero).toHaveStyle({
      objectPosition: '35% 60%',
    });
    const logo = container.querySelector('.romd-home-spotlight-logo img');
    expect(logo).toHaveAttribute('src', `${location.origin}/artwork/T17/Logo/v1`);
    expect(logo).toHaveStyle({
      objectFit: 'contain',
    });
    expect(container.querySelector('.romd-game-poster-surface img')).toHaveStyle({
      objectFit: 'contain',
      objectPosition: 'center bottom',
    });
    if (!hero) throw new Error('Missing hero');
    fireEvent.error(hero);
    const backdrop = container.querySelector('.romd-home-spotlight-art img');
    expect(backdrop).toHaveAttribute('src', `${location.origin}/artwork/T17/Backdrop/v1`);
    if (!backdrop) throw new Error('Missing backdrop');
    fireEvent.error(backdrop);
    expect(container.querySelector('.romd-home-spotlight-poster img')).toHaveAttribute(
      'src',
      `${location.origin}/artwork/T17/Poster/v1`,
    );
  });

  it('falls back without loading an external hero or a source original', () => {
    const artwork = game.artwork?.map((asset) => {
      if (asset.role === 'Hero')
        return {
          ...asset,
          url: 'https://example.invalid/media/hero',
        };
      if (asset.role === 'Backdrop')
        return {
          ...asset,
          url: '/artwork/T17/original/v1',
        };
      return asset;
    });
    const shelves = [
      {
        collection,
        games: [
          {
            ...game,
            artwork,
          },
        ],
      },
    ];
    const { container } = render(
      <ConsumerPresentation>
        <CuratedHome shelves={shelves} />
      </ConsumerPresentation>,
    );
    expect(container.querySelector('.romd-home-spotlight-poster img')).toHaveAttribute(
      'src',
      `${location.origin}/artwork/T17/Poster/v1`,
    );
    expect(container.innerHTML).not.toContain('example.invalid');
    expect(container.innerHTML).not.toContain('/original/');
  });

  it('keeps directory art distinct from the ordered games, private notes and actions', () => {
    const { container, rerender } = render(
      <ConsumerPresentation>
        <CollectionDirectory
          collections={[
            collection,
          ]}
        />
      </ConsumerPresentation>,
    );
    expect(container.querySelector('.romd-collection-cover')).toHaveAttribute(
      'src',
      `${location.origin}/media/family`,
    );
    const annotated = {
      ...game,
      note: 'Private note',
    };
    rerender(
      <ConsumerPresentation>
        <OrderedShelf
          collection={collection}
          games={[
            annotated,
            noArt,
          ]}
        />
      </ConsumerPresentation>,
    );
    expect(screen.getByText('Games for everyone.')).toBeInTheDocument();
    expect(screen.getByText('10 games')).toBeInTheDocument();
    expect(
      Array.from(container.querySelectorAll('ol .romd-card-title'), (el) => el.textContent),
    ).toEqual([
      game.name,
      noArt.name,
    ]);
    expect(container.querySelector('ol img')).toHaveAttribute(
      'src',
      `${location.origin}/artwork/T17/Poster/v1`,
    );
    expect(screen.getByText('EA')).toBeInTheDocument();
    expect(container.querySelector('a,button')).toBeNull();
    expect(container.textContent).not.toContain('Private note');
    rerender(
      <ConsumerPresentation>
        <GamesGrid
          games={[
            noArt,
            annotated,
          ]}
        />
      </ConsumerPresentation>,
    );
    expect(
      Array.from(container.querySelectorAll('.romd-card-title'), (el) => el.textContent),
    ).toEqual([
      noArt.name,
      game.name,
    ]);
    expect(container.textContent).not.toContain('Private note');
  });
});
