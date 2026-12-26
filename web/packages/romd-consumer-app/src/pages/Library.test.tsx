import { act, fireEvent, screen, within } from '@testing-library/react';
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

  it('filters in place from the visual system and genre strip', () => {
    render(<Library />);
    fireEvent.click(
      screen.getByRole('button', {
        name: /Nintendo Entertainment System 4 games/,
      }),
    );
    expect(vi.mocked(useCatalogSearch).mock.lastCall?.[0].systemKey).toBe('platform-1');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Genres',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Platformer',
      }),
    );
    expect(vi.mocked(useCatalogSearch).mock.lastCall?.[0]).toMatchObject({
      systemKey: 'platform-1',
      genre: 'Platformer',
    });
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

  it('shows system, genre, sort, and both views directly on desktop', () => {
    render(<Library />);
    expect(
      screen.queryByRole('button', {
        name: /Filters/,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('combobox', {
        name: 'Platform',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('combobox', {
        name: 'Genre',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('combobox', {
        name: 'Sort',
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

  it('keeps the visual strip inside Filters on narrow grids', () => {
    const matchMedia = window.matchMedia;
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...matchMedia(query),
      matches: query === '(width < 48em)',
    }));
    render(<Library />);
    expect(
      screen.queryByRole('button', {
        name: 'Genres',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Filters',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Genres',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: /Nintendo Entertainment System 4 games/,
      }),
    ).toBeVisible();
  });

  it('groups system and genre on mobile and keeps applied filters removable when closed', () => {
    const matchMedia = window.matchMedia;
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...matchMedia(query),
      matches: query === '(width < 48em)',
    }));
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario&systemKey=platform-1&genre=Platformer&sortBy=rating',
        ],
      },
    });
    const toggle = screen.getByRole('button', {
      name: 'Filters (2)',
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.getByRole('combobox', {
        name: 'Sort',
      }),
    ).toHaveValue('Rating');
    expect(
      screen.getByRole('button', {
        name: 'List view',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('combobox', {
        name: 'Platform',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', {
        name: 'Genre',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(panel).toContainElement(
      screen.getByRole('combobox', {
        name: 'Platform',
      }),
    );
    expect(
      screen.getByRole('combobox', {
        name: 'Genre',
      }),
    ).toHaveValue('Platformer');
    expect(
      screen.queryByRole('button', {
        name: 'Remove Platformer filter',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(toggle);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove Nintendo Entertainment System filter',
      }),
    );
    expect(toggle).toHaveAccessibleName('Filters (1)');
    expect(
      screen.getByRole('button', {
        name: 'Remove Platformer filter',
      }),
    ).toBeVisible();
    expect(vi.mocked(useCatalogSearch).mock.calls.at(-1)?.[0]).toEqual({
      systemKey: undefined,
      genre: 'Platformer',
      query: 'mario',
      sortBy: 'rating',
    });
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
        name: /browse games/i,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Owned')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/search/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('All systems')).toBeInTheDocument();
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

  it('keeps search controls in a search landmark and announces the result count', () => {
    render(<Library />, {
      routerOptions: {
        initialEntries: [
          '/library?q=mario',
        ],
      },
    });
    // Testing Library's role table predates <search>, so find the landmark by its element.
    const landmark = document.querySelector('search');
    if (!landmark) throw new Error('Missing search landmark');
    const search = within(landmark);
    expect(
      search.getByRole('searchbox', {
        name: 'Search',
      }),
    ).toHaveAttribute('enterkeyhint', 'search');
    expect(
      search.getByRole('combobox', {
        name: 'Sort',
      }),
    ).toBeInTheDocument();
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
      screen.getByRole('combobox', {
        name: 'Sort',
      }),
    ).toHaveValue('Rating');
    expect(
      screen.getByRole('searchbox', {
        name: 'Search',
      }),
    ).toHaveValue('mario');
    expect(screen.queryByText('"mario"')).not.toBeInTheDocument();
    expect(
      screen.getByRole('combobox', {
        name: 'Genre',
      }),
    ).toHaveValue('Platformer');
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
      screen.getByRole('combobox', {
        name: 'Sort',
      }),
    ).toHaveValue(label);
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
    expect(screen.getByLabelText('Search')).toHaveValue('mario');
    expect(
      screen.queryByRole('button', {
        name: action,
      }),
    ).not.toBeInTheDocument();
  });

  it.each([
    false,
    true,
  ])('clears the URL and input without restoring a search (pending edit: %s)', async (pending) => {
    vi.useFakeTimers();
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
    if (pending)
      fireEvent.change(screen.getByLabelText('Search'), {
        target: {
          value: 'samus',
        },
      });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear all',
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(screen.getByLabelText('Search')).toHaveValue('');
    expect(screen.getByLabelText('Current location')).toHaveTextContent(/^$/);
    expect(vi.mocked(useCatalogSearch).mock.calls.at(-1)?.[0]).toMatchObject({
      query: undefined,
      systemKey: undefined,
    });
  });

  it.each([
    'zelda',
    'mario',
  ])('cancels a pending draft when browser history restores %s', async (previousQuery) => {
    vi.useFakeTimers();
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            `/library?q=${previousQuery}`,
            '/library?q=mario',
          ],
          initialIndex: 1,
        },
      },
    );
    fireEvent.change(screen.getByLabelText('Search'), {
      target: {
        value: 'samus',
      },
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Previous search',
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(screen.getByLabelText('Search')).toHaveValue(previousQuery);
    expect(screen.getByLabelText('Current location')).toHaveTextContent(`?q=${previousQuery}`);
    expect(vi.mocked(useCatalogSearch).mock.calls.at(-1)?.[0]).toMatchObject({
      query: previousQuery,
    });
  });

  it('commits typed search after debounce while preserving URL filters', async () => {
    vi.useFakeTimers();
    render(
      <>
        <Library />
        <NavigationProbe />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?systemKey=platform-1',
          ],
        },
      },
    );
    fireEvent.change(screen.getByLabelText('Search'), {
      target: {
        value: '  mario  ',
      },
    });
    expect(screen.getByLabelText('Current location')).not.toHaveTextContent('q=');
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByLabelText('Current location')).toHaveTextContent(
      'systemKey=platform-1&q=mario',
    );
    expect(vi.mocked(useCatalogSearch).mock.calls.at(-1)?.[0]).toMatchObject({
      query: 'mario',
      systemKey: 'platform-1',
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear search',
      }),
    );
    expect(
      screen.getByRole('searchbox', {
        name: 'Search',
      }),
    ).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByLabelText('Current location')).toHaveTextContent(/^\?systemKey=platform-1$/);
    expect(
      screen.queryByRole('button', {
        name: 'Clear all',
      }),
    ).not.toBeInTheDocument();
  });
});
