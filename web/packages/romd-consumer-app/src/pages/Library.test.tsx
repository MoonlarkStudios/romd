import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../test/utils/render';
import { Library } from './Library';

vi.mock('../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackAvailability: vi.fn(() => ({
    available: true,
    reason: null,
    loading: false,
  })),
}));

vi.mock('../hooks/useConsumerLibrary', () => ({
  usePlatforms: vi.fn(() => ({})),
  useCollections: vi.fn(() => ({
    data: [],
  })),
  useCurrentLibrary: vi.fn(),
  useCatalogSearch: vi.fn(),
}));

import { useCatalogSearch, useCollections, useCurrentLibrary } from '../hooks/useConsumerLibrary';

function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current location">{location.search}</output>
      <button
        type="button"
        onClick={() => navigate(-1)}
      >
        Previous search
      </button>
    </>
  );
}

describe('Library', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.mocked(useCurrentLibrary).mockReturnValue({
      data: {
        name: 'Player Library',
        counts: {
          ownedTitleCount: '12',
          availableTitleCount: '10',
          collectionCount: '1',
        },
        platforms: [
          {
            id: 'platform-1',
            name: 'Nintendo Entertainment System',
            count: '4',
          },
        ],
        genres: [
          {
            id: 'genre-1',
            name: 'Platformer',
            count: '7',
          },
        ],
        featuredCollections: [
          {
            id: 'collection-1',
            name: 'Favorites',
            description: 'Top shelf',
            system: null,
            coverUrl: null,
            heroUrl: null,
            itemCount: '3',
          },
        ],
      },
      isError: false,
      isLoading: false,
    } as ReturnType<typeof useCurrentLibrary>);
    vi.mocked(useCatalogSearch).mockReturnValue({
      data: {
        pages: [
          {
            items: [
              {
                id: 'title-1',
                system: {
                  key: 'nes',
                  name: 'Nintendo Entertainment System',
                  compactLabel: 'NES',
                },
                name: 'Super Mario Bros.',
                coverUrl: null,
                genre: 'Platformer',
                releaseDate: null,
                rating: null,
                releaseCount: '1',
                defaultReleaseId: 'release-1',
              },
            ],
            nextCursor: null,
            hasNextPage: false,
          },
        ],
      },
      isFetching: false,
      isError: false,
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    } as ReturnType<typeof useCatalogSearch>);
  });

  it('keeps matching collections reachable when no game matches the query', () => {
    vi.mocked(useCollections).mockReturnValue({
      data: [
        {
          id: 'one',
          name: 'Couch classics',
          description: 'Family night',
          itemCount: 8,
        },
      ],
    } as ReturnType<typeof useCollections>);
    vi.mocked(useCatalogSearch).mockReturnValue({
      data: {
        pages: [
          {
            items: [],
            hasNextPage: false,
          },
        ],
        pageParams: [
          undefined,
        ],
      },
    } as unknown as ReturnType<typeof useCatalogSearch>);
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=family',
        ],
      },
    });
    expect(
      screen.getByRole('link', {
        name: /Couch classics/,
      }),
    ).toHaveAttribute('href', '/collections/one');
    expect(
      screen.getByRole('button', {
        name: 'Surprise me',
      }),
    ).toBeDisabled();
    vi.mocked(useCollections).mockReturnValue({
      data: [],
    } as unknown as ReturnType<typeof useCollections>);
  });

  it('applies the system and genre together without changing the query or sort', async () => {
    const user = userEvent.setup();
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario&sortBy=rating',
        ],
      },
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Filters',
      }),
    );
    const panel = within(
      screen.getByRole('dialog', {
        name: 'Filter & sort',
      }),
    );
    await user.click(
      panel.getByRole('button', {
        name: 'Nintendo Entertainment System',
      }),
    );
    await user.click(
      panel.getByRole('button', {
        name: 'Platformer',
      }),
    );
    const liveRequests = () =>
      vi.mocked(useCatalogSearch).mock.calls.filter(([, options]) => options?.keepPreviousResults);
    expect(liveRequests().at(-1)?.[0]).toEqual({
      query: 'mario',
      sortBy: 'rating',
    });
    await user.click(
      panel.getByRole('button', {
        name: /Show .*game/,
      }),
    );
    expect(liveRequests().at(-1)?.[0]).toEqual({
      systemKey: 'platform-1',
      genre: 'Platformer',
      query: 'mario',
      sortBy: 'rating',
    });
    expect(
      await screen.findByRole('button', {
        name: 'Remove Platformer',
      }),
    ).toBeVisible();
  });

  it('keeps Browse usable when the browser blocks view preferences', () => {
    const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    try {
      render(<Library />);
      expect(
        screen.getByRole('button', {
          name: 'Grid view',
        }),
      ).toHaveAttribute('aria-pressed', 'true');
      const list = screen.getByRole('button', {
        name: 'List view',
      });
      fireEvent.click(list);
      expect(list).toHaveAttribute('aria-pressed', 'true');
    } finally {
      storage.mockRestore();
    }
  });

  it('uses rows and announces progress when the saved list layout loads', () => {
    localStorage.setItem('romd.library.viewMode', 'list');
    vi.mocked(useCatalogSearch).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCatalogSearch>);
    const { container } = render(<Library />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading games');
    expect(
      container.querySelector('.romd-loading-placeholder .mantine-Paper-root'),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Grid view',
      }),
    );
    expect(
      container.querySelector('.romd-loading-placeholder.mantine-SimpleGrid-root'),
    ).toBeInTheDocument();
  });

  it('provides Filters, sort and both layouts without an inline search field', () => {
    render(<Library />);
    expect(
      screen.getByRole('button', {
        name: 'Filters',
      }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('combobox', {
        name: 'System',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', {
        name: 'Genre',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Systems',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: /Sort by/,
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Grid view',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    const listView = screen.getByRole('button', {
      name: 'List view',
    });
    fireEvent.click(listView);
    expect(listView).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('romd.library.viewMode')).toBe('list');
    expect(screen.queryByLabelText('Release completeness')).not.toBeInTheDocument();
  });

  it('discards an unconfirmed reset and allows clearing just one applied filter', async () => {
    const user = userEvent.setup();
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario&systemKey=platform-1&genre=Platformer&sortBy=rating',
        ],
      },
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Filter games',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Reset',
      }),
    );
    await user.keyboard('{Escape}');
    expect(vi.mocked(useCatalogSearch).mock.lastCall?.[0]).toMatchObject({
      systemKey: 'platform-1',
      genre: 'Platformer',
    });
    await user.click(
      await screen.findByRole('button', {
        name: 'Filters (2)',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Platformer',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    await user.click(
      screen.getByRole('button', {
        name: 'All systems',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: /Show .*game/,
      }),
    );
    expect(
      vi
        .mocked(useCatalogSearch)
        .mock.calls.filter(([, options]) => options?.keepPreviousResults)
        .at(-1)?.[0],
    ).toEqual({
      query: 'mario',
      sortBy: 'rating',
      systemKey: undefined,
      genre: 'Platformer',
    });
  });

  it('keeps matched collections accessible without placing a row above matching games', async () => {
    vi.mocked(useCollections).mockReturnValue({
      data: [
        {
          id: 'one',
          name: 'Family games',
          itemCount: 3,
        },
      ],
    } as ReturnType<typeof useCollections>);
    try {
      render(<Library />, {
        routerOptions: {
          initialEntries: [
            '/library?q=family',
          ],
        },
      });
      expect(
        screen.queryByRole('link', {
          name: /Family games/,
        }),
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', {
          name: '1 matching collection',
        }),
      );
      expect(
        await screen.findByRole('link', {
          name: /Family games/,
        }),
      ).toHaveAttribute('href', '/collections/one');
    } finally {
      vi.mocked(useCollections).mockReturnValue({
        data: [],
      } as unknown as ReturnType<typeof useCollections>);
    }
  });

  it.each([
    'grid',
    'list',
  ])('tracks the selected game and actions in %s view without a preview above the games', (mode) => {
    localStorage.setItem('romd.library.viewMode', mode);
    const catalog = vi.mocked(useCatalogSearch)(
      {},
      {
        limit: 36,
      },
    );
    const first = catalog.data?.pages[0].items[0];
    if (!first || !catalog.data) throw new Error('Missing game');
    const second = {
      ...first,
      id: 'title-2',
      name: 'Metroid',
      genre: 'Adventure',
      rating: 91,
      players: 1,
    };
    vi.mocked(useCatalogSearch).mockReturnValue({
      ...catalog,
      data: {
        ...catalog.data,
        pages: [
          {
            ...catalog.data.pages[0],
            items: [
              first,
              second,
            ],
          },
        ],
      },
    } as ReturnType<typeof useCatalogSearch>);
    const { container } = render(<Library />);
    const selection = screen.getByRole('region', {
      name: 'Selected game',
    });
    expect(selection).toHaveTextContent('Super Mario Bros.');
    expect(container.querySelector('[data-variant="browse"]')).toBeNull();
    act(() =>
      screen
        .getByRole('link', {
          name: 'Metroid',
        })
        .focus(),
    );
    expect(selection).toHaveTextContent('Metroid');
    expect(selection).toHaveTextContent('91');
    expect(selection).toHaveTextContent('Adventure');
    expect(selection).toHaveTextContent('1 player');
    expect(
      within(selection).getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/title-2');
    vi.useFakeTimers();
    const firstLink = screen.getByRole('link', {
      name: first.name,
    });
    fireEvent.pointerOver(firstLink, {
      pointerType: 'mouse',
    });
    act(() => vi.advanceTimersByTime(320));
    expect(selection).toHaveTextContent('Metroid');
    fireEvent.pointerMove(firstLink, {
      pointerType: 'mouse',
    });
    expect(selection).toHaveTextContent('Metroid');
    act(() => vi.advanceTimersByTime(320));
    expect(firstLink).toHaveFocus();
    expect(selection).toHaveTextContent(first.name);
    const search = vi.fn();
    const trigger = document.createElement('button');
    trigger.dataset.controllerAction = 'search';
    trigger.onclick = search;
    container.append(trigger);
    fireEvent.click(
      within(selection).getByRole('button', {
        name: 'Find a game',
      }),
    );
    expect(search).toHaveBeenCalledOnce();
    act(() => trigger.focus());
    fireEvent.pointerMove(
      screen.getByRole('link', {
        name: 'Metroid',
      }),
      {
        pointerType: 'mouse',
      },
    );
    act(() => vi.advanceTimersByTime(320));
    expect(trigger).toHaveFocus();
    localStorage.removeItem('romd.library.viewMode');
  });

  it('renders the library context, filters, and title links without play overlays', () => {
    render(<Library />);

    expect(
      screen.queryByRole('button', {
        name: 'Refresh library',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        name: 'All games',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Owned')).not.toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByText('10')).toBeVisible();
    const card = screen.getByRole('link', {
      name: 'Super Mario Bros.',
    });
    expect(card).toHaveAttribute('href', '/titles/title-1');
    expect(within(card).getByText('Super Mario Bros.')).toBeVisible();
    expect(within(card).getByText('NES')).toBeVisible();
    expect(card).toHaveAccessibleDescription('Nintendo Entertainment System');
    expect(
      screen.queryByRole('link', {
        name: 'Play Super Mario Bros.',
      }),
    ).not.toBeInTheDocument();
  });

  it('labels the query in the grid and announces the result count', () => {
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario',
        ],
      },
    });
    expect(
      screen.getByRole('button', {
        name: 'Clear search for mario',
      }),
    ).toHaveTextContent('“mario”');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 game');
  });

  it('keeps the previous results visible but busy while a changed search loads', () => {
    vi.mocked(useCatalogSearch).mockReturnValue({
      ...vi.mocked(useCatalogSearch)(
        {},
        {
          limit: 36,
        },
      ),
      isPlaceholderData: true,
      hasNextPage: true,
    } as ReturnType<typeof useCatalogSearch>);
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario',
        ],
      },
    });
    const card = screen.getByRole('link', {
      name: 'Super Mario Bros.',
    });
    expect(card.closest('ul')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(
      screen.queryByRole('button', {
        name: 'Load more',
      }),
    ).not.toBeInTheDocument();
  });

  it('shows the loading grid instead of an earlier empty result while a changed search loads', () => {
    vi.mocked(useCatalogSearch).mockReturnValue({
      data: {
        pages: [
          {
            items: [],
            nextCursor: null,
            hasNextPage: false,
          },
        ],
      },
      isPlaceholderData: true,
      isError: false,
      isLoading: false,
      hasNextPage: false,
    } as ReturnType<typeof useCatalogSearch>);
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=zelda',
        ],
      },
    });
    expect(screen.queryByText(/No results for/)).not.toBeInTheDocument();
    expect(document.querySelector('.mantine-Skeleton-root')).toBeInTheDocument();
  });

  it('keeps the result status present but silent before anything is searched', () => {
    render(<Library />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('applies current Browse filters and ignores completeness on older links', () => {
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario&systemKey=platform-1&genre=Platformer&completeness=complete&sortBy=rating',
        ],
      },
    });

    expect(useCatalogSearch).toHaveBeenCalledWith(
      {
        query: 'mario',
        systemKey: 'platform-1',
        genre: 'Platformer',
        sortBy: 'rating',
      },
      {
        limit: 36,
        enabled: true,
        keepPreviousResults: true,
      },
    );
    expect(
      screen.getByRole('button', {
        name: /Sort by/,
      }),
    ).toHaveTextContent('Rating');
    expect(
      screen.getByRole('button', {
        name: 'Clear search for mario',
      }),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Filters (2)',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Platformer',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    {
      url: '/library',
      sortBy: 'name',
      label: 'Title (A-Z)',
    },
    {
      url: '/library?q=mario',
      sortBy: 'relevance',
      label: 'Best match',
    },
    {
      url: '/library?q=mario&sortBy=name',
      sortBy: 'name',
      label: 'Title (A-Z)',
    },
  ])('uses $label with $url', ({ url, sortBy, label }) => {
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          url,
        ],
      },
    });

    expect(
      screen.getByRole('button', {
        name: /Sort by/,
      }),
    ).toHaveTextContent(label);
    expect(screen.queryByText('Top rated first')).not.toBeInTheDocument();
    expect(vi.mocked(useCatalogSearch).mock.calls.at(-1)?.[0]).toMatchObject({
      sortBy,
    });
  });

  it.each([
    {
      filter: 'systemKey',
      action: 'Search all systems',
    },
    {
      filter: 'genre',
      action: 'Search all genres',
    },
  ])('removes only $filter when a filtered search returns no results', ({ filter, action }) => {
    vi.mocked(useCatalogSearch).mockReturnValue({
      data: {
        pages: [
          {
            items: [],
            nextCursor: null,
            hasNextPage: false,
          },
        ],
        pageParams: [
          undefined,
        ],
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useCatalogSearch>);
    const search = '?q=mario&systemKey=platform-1&genre=Platformer&sortBy=name';
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            `/library${search}`,
          ],
        },
      },
    );

    expect(screen.getByText('No results for “mario”')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: action,
      }),
    );

    const expected = new URLSearchParams(search);
    expected.delete(filter);
    expect(screen.getByLabelText('Current location')).toHaveTextContent(`?${expected}`);
    expect(
      screen.getByRole('button', {
        name: 'Clear search for mario',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', {
        name: action,
      }),
    ).not.toBeInTheDocument();
  });

  it('clears all filters and the query together', () => {
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?q=mario&systemKey=platform-1&sortBy=rating',
          ],
        },
      },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear all',
      }),
    );
    expect(screen.getByLabelText('Current location')).toHaveTextContent(/^$/);
    expect(
      screen.queryByRole('button', {
        name: /Clear search/,
      }),
    ).not.toBeInTheDocument();
    expect(vi.mocked(useCatalogSearch).mock.lastCall?.[0]).toMatchObject({
      query: undefined,
      systemKey: undefined,
      sortBy: 'name',
    });
  });
  it('updates the query chip on browser history navigation', () => {
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?q=zelda',
            '/library?q=mario',
          ],
          initialIndex: 1,
        },
      },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Previous search',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Clear search for zelda',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', {
        name: 'Clear search for mario',
      }),
    ).not.toBeInTheDocument();
  });
  it('clears a search without discarding the active system', () => {
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?q=mario&systemKey=platform-1',
          ],
        },
      },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear search for mario',
      }),
    );
    expect(screen.getByLabelText('Current location')).toHaveTextContent(/^\?systemKey=platform-1$/);
    expect(
      screen.getByRole('button', {
        name: 'Remove Nintendo Entertainment System',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', {
        name: 'Clear all',
      }),
    ).not.toBeInTheDocument();
  });

  it('previews a lower bound for a paginated draft without changing the URL', async () => {
    const catalog = vi.mocked(useCatalogSearch)({});
    vi.mocked(useCatalogSearch).mockReturnValue({
      ...catalog,
      hasNextPage: true,
    } as ReturnType<typeof useCatalogSearch>);
    const user = userEvent.setup();
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library',
          ],
        },
      },
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Filters',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Platformer',
      }),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Show 1+ games',
      }),
    ).toBeVisible();
    expect(screen.getByLabelText('Current location')).toHaveTextContent(/^$/);
    await user.keyboard('{Escape}');
    expect(
      await screen.findByRole('button', {
        name: 'Filters',
      }),
    ).toHaveAttribute('aria-expanded', 'false');
  });
  it('opens sort at the active choice and stages the new order until applied', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?q=mario&genre=Platformer',
          ],
        },
      },
    );
    await user.click(
      screen.getByRole('button', {
        name: /Sort by/,
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Best match',
      }),
    ).toHaveAttribute('data-autofocus');
    await user.click(
      screen.getByRole('button', {
        name: 'Rating',
      }),
    );
    expect(screen.getByLabelText('Current location')).not.toHaveTextContent('sortBy');
    await user.click(
      screen.getByRole('button', {
        name: /Show .*game/,
      }),
    );
    expect(screen.getByLabelText('Current location')).toHaveTextContent(
      '?q=mario&genre=Platformer&sortBy=rating',
    );
  });
});
