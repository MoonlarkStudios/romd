import { CuratedHome, DeviceFrame } from '@romd/consumer-ui';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readReturnContext } from '../components/navigation/titleNavigation';
import { render } from '../test/utils/render';
import { Shelves } from './Shelves';

vi.mock('../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackAvailability: vi.fn(() => ({
    available: true,
    reason: null,
    loading: false,
  })),
}));

vi.mock('../hooks/usePlayActivity', () => ({
  useRecentlyPlayed: vi.fn(() => ({
    data: [],
    isError: false,
  })),
}));

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCurrentLibrary: vi.fn(),
  useCollections: vi.fn(),
  useCatalogSearch: vi.fn(),
  useCollectionTitles: vi.fn(),
}));

import {
  useCatalogSearch,
  useCollections,
  useCollectionTitles,
  useCurrentLibrary,
} from '../hooks/useConsumerLibrary';
import { useRecentlyPlayed } from '../hooks/usePlayActivity';
import { usePlayLaterTitles } from '../hooks/usePlayLater';

vi.mock('../hooks/usePlayLater', () => ({
  usePlayLaterTitles: vi.fn(() => ({})),
}));

describe('Shelves', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.mocked(useRecentlyPlayed).mockReturnValue({
      data: [],
      isError: false,
    } as unknown as ReturnType<typeof useRecentlyPlayed>);
    vi.mocked(useCurrentLibrary).mockReturnValue({
      data: {
        name: 'Player Library',
        counts: {
          ownedTitleCount: '42',
        },
        platforms: [
          {
            id: 'platform-1',
            name: 'Super Nintendo',
            count: '8',
          },
        ],
        genres: [
          {
            id: 'genre-1',
            name: 'Adventure',
            count: '12',
          },
        ],
        featuredCollections: [],
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useCurrentLibrary>);

    vi.mocked(useCollections).mockReturnValue({
      data: [
        {
          id: 'collection-1',
          name: 'SNES Favorites',
          description: 'Top shelf',
          itemCount: 12,
        },
      ],
    } as ReturnType<typeof useCollections>);

    vi.mocked(useCatalogSearch).mockImplementation((params) => {
      const itemName = params.completeness === 'complete' ? 'Super Metroid' : 'Chrono Trigger';

      return {
        data: {
          pages: [
            {
              items: [
                {
                  id: params.completeness === 'complete' ? 'title-ready' : 'title-rated',
                  system: {
                    key: 'snes',
                    name: 'SNES',
                    compactLabel: 'SNES',
                  },
                  name: itemName,
                  coverUrl: null,
                  genre: 'RPG',
                  releaseDate: '1995-01-01',
                  rating: '9.6',
                  releaseCount: '1',
                  defaultReleaseId: 'release-1',
                },
              ],
              nextCursor: null,
              hasNextPage: false,
            },
          ],
        },
        isLoading: false,
      } as ReturnType<typeof useCatalogSearch>;
    });

    vi.mocked(useCollectionTitles).mockReturnValue({
      data: {
        pages: [],
      },
    } as unknown as ReturnType<typeof useCollectionTitles>);
  });

  it.each([
    'View game',
    'EarthBound',
  ])('keeps the Home return target and shelf identity from %s', (name) => {
    function Destination() {
      const origin = readReturnContext(useLocation().state);
      return (
        <output>
          {origin.href} {origin.collectionId}
        </output>
      );
    }
    vi.mocked(useCollectionTitles).mockReturnValue({
      data: {
        pages: [
          {
            items: [
              {
                id: 'earthbound',
                name: 'EarthBound',
                system: {
                  key: 'snes',
                  name: 'SNES',
                  compactLabel: 'SNES',
                },
                releaseCount: 1,
              },
            ],
          },
        ],
      },
    } as unknown as ReturnType<typeof useCollectionTitles>);
    render(
      <Routes>
        <Route
          index
          element={<Shelves />}
        />
        <Route
          path="/titles/:titleId"
          element={<Destination />}
        />
      </Routes>,
    );
    fireEvent.click(
      screen.getByRole('link', {
        name,
      }),
    );
    expect(screen.getByText('/ collection-1')).toBeVisible();
  });

  it('features the game and collection introduction without repeating the shelf name', () => {
    vi.mocked(useCollectionTitles).mockReturnValue({
      data: {
        pages: [
          {
            items: [
              {
                id: 'title-collection',
                system: {
                  key: 'snes',
                  name: 'SNES',
                  compactLabel: 'SNES',
                },
                name: 'EarthBound',
                coverUrl: null,
                genre: 'RPG',
                releaseDate: '1995-06-05',
                rating: '9.1',
                releaseCount: '1',
                defaultReleaseId: 'release-2',
              },
            ],
            nextCursor: null,
            hasNextPage: false,
          },
        ],
      },
    } as ReturnType<typeof useCollectionTitles>);
    render(<Shelves />);
    const featured = within(
      screen.getByRole('region', {
        name: 'Featured games',
      }),
    );
    expect(
      featured.getByRole('heading', {
        name: 'EarthBound',
      }),
    ).toBeVisible();
    expect(featured.queryByText('SNES Favorites')).not.toBeInTheDocument();
    expect(featured.getByText('Top shelf')).toBeVisible();
    expect(
      screen.getByRole('heading', {
        name: 'SNES Favorites',
      }),
    ).toBeVisible();
    expect(
      featured.getByRole('link', {
        name: 'Open collection',
      }),
    ).toHaveAttribute('href', '/collections/collection-1');
    expect(
      featured.getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/title-collection');
  });

  it('falls back to rated games when the lead shelf has no playable entries', () => {
    render(<Shelves />);

    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'Chrono Trigger',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: 'SNES Favorites',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: 'Shelves',
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('See all')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: /explore your games/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: /top rated/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: /browse by genre/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', {
        name: /browse by system/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /play/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/your next great game/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/title-rated');
    expect(
      screen.getByRole('link', {
        name: 'All collections',
      }),
    ).toHaveAttribute('href', '/collections');
  });

  it('matches Essentials on Home and in the inert preview, including spotlight and shelf order', () => {
    const collections = Array.from('ABCDEFGH', (id) => ({
      id,
      name: id === 'A' ? 'First Picks' : id === 'B' ? 'Family Night' : id,
      itemCount: 10,
      isFeatured: 'ABDFH'.includes(id),
    }));
    const featured = collections
      .filter((c) => c.isFeatured)
      .map((collection, index) => {
        const start = [
          1,
          8,
          24,
          40,
          58,
        ][index];
        const games = Array.from(
          {
            length: 10,
          },
          (_, offset) => {
            const n = collection.id === 'B' ? (offset === 0 ? 17 : 7 + offset) : start + offset;
            const id = `T${String(n).padStart(2, '0')}`;
            return {
              id,
              name: id,
              system: {
                key: 'nes',
                name: 'NES',
                compactLabel: 'NES',
              },
              releaseCount: 1,
            };
          },
        );
        return {
          collection,
          games,
        };
      });
    vi.mocked(useCollections).mockReturnValue({
      data: collections,
    } as ReturnType<typeof useCollections>);
    vi.mocked(useCollectionTitles).mockImplementation(
      (id) =>
        ({
          data: {
            pages: [
              {
                items: featured.find((shelf) => shelf.collection.id === id)?.games ?? [],
              },
            ],
          },
        }) as ReturnType<typeof useCollectionTitles>,
    );
    vi.mocked(useCatalogSearch).mockReturnValue({
      data: {
        pages: [],
      },
    } as unknown as ReturnType<typeof useCatalogSearch>);

    const home = render(<Shelves />);
    expect(
      Array.from(home.container.querySelectorAll('[aria-label^="Show T"]'), (el) =>
        el.getAttribute('aria-label'),
      ),
    ).toEqual([
      'Show T01',
      'Show T17',
      'Show T24',
    ]);
    const rails = (root: HTMLElement) =>
      Array.from(root.querySelectorAll('.romd-art-shelf'), (shelf) => ({
        name: shelf.querySelector('h2')?.textContent,
        titles: Array.from(shelf.querySelectorAll('.romd-card-title'), (el) => el.textContent),
      }));
    const actual = rails(home.container);
    expect(actual.map((row) => row.name)).toEqual([
      'Family Night',
      'D',
      'F',
      'H',
      'First Picks',
    ]);
    expect(actual[0].titles).toEqual([
      'T17',
      'T08',
      'T09',
      'T10',
      'T11',
      'T12',
      'T13',
      'T14',
      'T15',
      'T16',
    ]);
    home.unmount();

    const preview = render(
      <DeviceFrame device="mobile">
        <CuratedHome
          shelves={featured}
          spotlightIndex={1}
        />
      </DeviceFrame>,
    );
    expect(rails(preview.container)).toEqual(actual);
    expect(preview.container.querySelector('.romd-hero')).toHaveAttribute('aria-label', 'T17');
    expect(preview.container.querySelector('[inert] .romd-art-shelf')).not.toBeNull();
    expect(preview.container.querySelector('a, button')).toBeNull();
  });

  it('links to all collections but only highlights up to five featured ones', () => {
    const collections = Array.from(
      {
        length: 7,
      },
      (_, i) => ({
        id: String(i),
        name: `Library pick ${i}`,
        isFeatured: i > 0,
        itemCount: 1,
      }),
    );
    vi.mocked(useCollections).mockReturnValue({
      data: collections,
    } as ReturnType<typeof useCollections>);
    vi.mocked(useCollectionTitles).mockImplementation(
      (id) =>
        ({
          data: {
            pages: [
              {
                items: [
                  {
                    id: `game-${id}`,
                    name: `Game ${id}`,
                    system: {
                      key: 'snes',
                      name: 'SNES',
                      compactLabel: 'SNES',
                    },
                  },
                ],
              },
            ],
          },
        }) as unknown as ReturnType<typeof useCollectionTitles>,
    );
    render(<Shelves />);
    expect(
      screen.getAllByRole('link', {
        name: /Library pick/,
      }),
    ).toHaveLength(5);
    expect(
      screen.getByRole('button', {
        name: 'Show Game 1',
      }),
    ).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('button', {
        name: 'Show Game 2',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Show Game 3',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole('heading', {
        level: 2,
      })[1],
    ).toHaveTextContent('Library pick 2');
    expect(
      screen.getByRole('link', {
        name: 'Library pick 2',
      }),
    ).toHaveAttribute('href', '/collections/2');
    expect(vi.mocked(useCollectionTitles).mock.calls.flatMap(([id]) => id)).not.toContain('6');
    expect(screen.queryByText('Library pick 0')).not.toBeInTheDocument();
    expect(screen.queryByText('Library pick 6')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'All 7 collections',
      }),
    ).toHaveAttribute('href', '/collections');
  });

  it('keeps the other shelves when a request fails and deduplicates overlapping spotlights', () => {
    vi.mocked(useCollections).mockReturnValue({
      data: [
        {
          id: 'offline',
          name: 'Unreachable',
        },
        {
          id: 'one',
          name: 'Family Night',
        },
        {
          id: 'two',
          name: 'Adventures',
        },
      ],
    } as ReturnType<typeof useCollections>);
    const system = {
      key: 'nes',
      name: 'NES',
      compactLabel: 'NES',
    };
    const shared = {
      id: 'shared',
      name: 'One',
      system,
      releaseCount: 1,
    };
    vi.mocked(useCollectionTitles).mockImplementation(
      (id) =>
        (id === 'offline'
          ? {
              isError: true,
              refetch: vi.fn(),
            }
          : {
              data: {
                pages: [
                  {
                    items: [
                      shared,
                      {
                        ...shared,
                        id: `second-${id}`,
                        name: `More from ${id}`,
                      },
                    ],
                  },
                ],
              },
            }) as unknown as ReturnType<typeof useCollectionTitles>,
    );
    render(<Shelves />);
    expect(screen.getByText('Games in Unreachable could not be loaded.')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Open collection',
      }),
    ).toHaveAttribute('href', '/collections/one');
    expect(
      screen.getByRole('button', {
        name: 'Show One',
      }),
    ).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('button', {
        name: 'Show More from one',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Show More from two',
      }),
    ).toBeVisible();
    expect(
      screen.getAllByRole('link', {
        name: 'One',
      }),
    ).toHaveLength(2);
  });

  it('keeps the directory accessible without promoting an unfeatured collection', () => {
    vi.mocked(useCollections).mockReturnValue({
      data: [
        {
          id: 'bonus',
          name: 'Bonus games',
          isFeatured: false,
          itemCount: 3,
        },
      ],
    } as ReturnType<typeof useCollections>);
    render(<Shelves />);
    expect(useCollectionTitles).toHaveBeenCalledWith(undefined);
    expect(screen.queryByText('Bonus games')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'All collections',
      }),
    ).toHaveAttribute('href', '/collections');
  });

  it('shows Play Later before Recently Played', () => {
    const system = {
      key: 'snes',
      name: 'SNES',
      compactLabel: 'SNES',
    };
    vi.mocked(usePlayLaterTitles).mockReturnValueOnce({
      data: {
        pages: [
          {
            items: [
              {
                id: 'title-saved',
                name: 'F-Zero',
                system,
              },
            ],
          },
        ],
      },
    } as unknown as ReturnType<typeof usePlayLaterTitles>);
    vi.mocked(useRecentlyPlayed).mockReturnValue({
      data: [
        {
          id: 'title-played',
          name: 'Pilotwings',
          system,
        },
      ],
      isError: false,
    } as unknown as ReturnType<typeof useRecentlyPlayed>);
    render(<Shelves />);

    expect(
      screen.queryByRole('button', {
        name: 'Refresh library',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Your games',
      }),
    ).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('heading', {
          level: 2,
        })
        .slice(0, 5)
        .map((heading) => heading.textContent),
    ).toEqual([
      'Chrono Trigger',
      'Play Later',
      'Recently Played',
      'Explore your games',
    ]);
    expect(
      screen.getByRole('link', {
        name: 'See all in Play Later',
      }),
    ).toHaveAttribute('href', '/play-later');
    expect(
      screen.getByRole('link', {
        name: 'F-Zero',
      }),
    ).toHaveAttribute('href', '/titles/title-saved');
  });

  it('omits the Play Later shelf when there are no saved games', () => {
    vi.mocked(usePlayLaterTitles).mockReturnValueOnce({
      data: {
        pages: [
          {
            items: [],
          },
        ],
      },
    } as unknown as ReturnType<typeof usePlayLaterTitles>);
    render(<Shelves />);

    expect(
      screen.queryByRole('heading', {
        name: 'Play Later',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: 'See all in Play Later',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole('heading', {
          level: 2,
        })
        .slice(0, 3)
        .map((heading) => heading.textContent),
    ).toEqual([
      'Chrono Trigger',
      'Explore your games',
    ]);
  });

  it('shows Recently Played below the featured game and avoids repeating games in discovery', () => {
    const title = {
      id: 'title-ready',
      name: 'Super Metroid',
      system: {
        key: 'snes',
        name: 'SNES',
        compactLabel: 'SNES',
      },
      defaultReleaseId: 'release-1',
    };
    vi.mocked(useRecentlyPlayed).mockReturnValue({
      data: [
        title,
      ],
      isError: false,
    } as unknown as ReturnType<typeof useRecentlyPlayed>);
    render(<Shelves />);
    expect(
      screen
        .getAllByRole('heading', {
          level: 2,
        })
        .slice(0, 3)
        .map((heading) => heading.textContent),
    ).toEqual([
      'Chrono Trigger',
      'Recently Played',
    ]);
    expect(
      screen.queryByRole('heading', {
        name: 'Explore your games',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: 'Play Super Metroid',
      }),
    ).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link', {
      name: 'Super Metroid',
    })) {
      expect(link).toHaveAttribute('href', '/titles/title-ready');
    }
  });

  it('keeps a featured game when all top rated games have been played', () => {
    vi.mocked(useRecentlyPlayed).mockReturnValue({
      data: [
        {
          id: 'title-rated',
          name: 'Chrono Trigger',
          system: {
            key: 'snes',
            name: 'SNES',
            compactLabel: 'SNES',
          },
        },
      ],
      isError: false,
    } as unknown as ReturnType<typeof useRecentlyPlayed>);
    render(<Shelves />);
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: 'Chrono Trigger',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/title-rated');
  });

  it('features the three highest reviewed games even when recently played', () => {
    vi.mocked(useCatalogSearch).mockImplementation(
      (params) =>
        ({
          data: {
            pages: [
              {
                items:
                  params.sortBy === 'rating'
                    ? [
                        {
                          id: 'first',
                          name: 'First',
                          system: {
                            key: 'snes',
                            name: 'SNES',
                            compactLabel: 'SNES',
                          },
                          rating: 99,
                        },
                        {
                          id: 'second',
                          name: 'Second',
                          system: {
                            key: 'snes',
                            name: 'SNES',
                            compactLabel: 'SNES',
                          },
                          rating: 98,
                        },
                        {
                          id: 'third',
                          name: 'Third',
                          system: {
                            key: 'snes',
                            name: 'SNES',
                            compactLabel: 'SNES',
                          },
                          rating: 97,
                        },
                        {
                          id: 'fourth',
                          name: 'Fourth',
                          system: {
                            key: 'snes',
                            name: 'SNES',
                            compactLabel: 'SNES',
                          },
                          rating: 96,
                        },
                      ]
                    : [],
              },
            ],
          },
          isLoading: false,
        }) as unknown as ReturnType<typeof useCatalogSearch>,
    );
    vi.mocked(useRecentlyPlayed).mockReturnValue({
      data: [
        {
          id: 'first',
          name: 'First',
          system: {
            key: 'snes',
            name: 'SNES',
            compactLabel: 'SNES',
          },
        },
      ],
      isError: false,
    } as unknown as ReturnType<typeof useRecentlyPlayed>);
    render(<Shelves />);
    expect(
      screen.getByRole('button', {
        name: 'Show First',
      }),
    ).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('button', {
        name: 'Show Second',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Show Third',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Show Fourth',
      }),
    ).toBeNull();
    expect(
      screen.getAllByRole('link', {
        name: 'View game',
      }),
    ).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'Next featured game',
      }),
    ).toBeInTheDocument();
  });

  it('does not render placeholder shelves or future-only badges', () => {
    render(<Shelves />);

    expect(screen.queryByText(/nothing in progress yet/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Soon')).not.toBeInTheDocument();
    expect(screen.queryByText(/unplayed/i)).not.toBeInTheDocument();
  });

  it('shows the featured game and holds both rails while the ready-to-play request is pending', async () => {
    const loadedCatalog = vi.mocked(useCatalogSearch).getMockImplementation();
    vi.mocked(useCatalogSearch).mockImplementation((params, options) =>
      params.completeness === 'complete'
        ? ({
            isLoading: true,
          } as ReturnType<typeof useCatalogSearch>)
        : (loadedCatalog?.(params, options) as ReturnType<typeof useCatalogSearch>),
    );
    const { container } = render(<Shelves />);
    expect(
      screen.getByRole('heading', {
        name: 'Chrono Trigger',
      }),
    ).toBeVisible();
    // Top Rated leaves out the Explore titles, so it waits for them in place.
    expect(container.querySelectorAll('.romd-loading-placeholder .romd-rail')).toHaveLength(2);
    expect(await screen.findByText('Loading your games')).toHaveAttribute('role', 'status');
  });

  it('skips discovery placeholders once the library is known to be empty', () => {
    vi.mocked(useCurrentLibrary).mockReturnValue({
      data: {
        counts: {
          ownedTitleCount: 0,
        },
      },
    } as ReturnType<typeof useCurrentLibrary>);
    vi.mocked(useCatalogSearch).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCatalogSearch>);
    const { container } = render(<Shelves />);
    expect(screen.getByText('No games in your library yet')).toBeVisible();
    expect(container.querySelector('.romd-loading-placeholder')).not.toBeInTheDocument();
  });

  it('draws the featured block and two rails while the library loads', async () => {
    vi.mocked(useCurrentLibrary).mockReturnValue({
      isLoading: true,
      isError: false,
    } as ReturnType<typeof useCurrentLibrary>);
    const { container } = render(<Shelves />);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Loading your games'));
    expect(
      container.querySelector('.romd-spotlight-carousel .romd-spotlight-surface'),
    ).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelectorAll('.romd-rail')).toHaveLength(2);
    expect(
      screen.getByRole('heading', {
        level: 1,
      }),
    ).toHaveTextContent('Your games');
  });
});
