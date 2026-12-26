import {
  type ConsumerTitleCard,
  listConsumerCatalog,
  listConsumerCollectionTitles,
} from '@romd/consumer-api-client';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { matchingCollections, quickMatches } from './collectionSearch';
import { pickScope, remainingGames } from './gamePicker';
import { Recents } from './SearchResults';
import { SurpriseMe } from './SurpriseMe';
import { useCoverPreview } from './useCoverPreview';
import { useRecentSearches } from './useRecentSearches';

vi.mock('@romd/consumer-api-client', async (original) => ({
  ...(await original<typeof import('@romd/consumer-api-client')>()),
  listConsumerCatalog: vi.fn(),
  listConsumerCollectionTitles: vi.fn(),
}));

function game(name: string): ConsumerTitleCard {
  return {
    name,
    id: name,
    releaseCount: 1,
    system: {
      key: 'nes',
      name: 'Nintendo',
      compactLabel: 'NES',
    },
  };
}
const games = [
  game('First'),
  game('Last'),
];
afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe('discovery', () => {
  it('matches accents, curator notes and alternate titles without changing the source order', () => {
    const collection = {
      id: '1',
      name: 'Café Classics',
      description: 'Hand-picked games',
    };
    expect(
      matchingCollections(
        [
          collection,
        ],
        'cafe picked',
      ),
    ).toEqual([
      collection,
    ]);
    const results = [
      game('Donkey Kong'),
      {
        ...game('Jump'),
        matchedName: 'Mario Land',
      },
      game('Super Mario'),
      game('Mario Kart'),
      game('Mario'),
    ];
    expect(quickMatches(results, 'Mario').map((g) => g.name)).toEqual([
      'Mario',
      'Mario Kart',
      'Super Mario',
      'Jump',
    ]);
    expect(results[0].name).toBe('Donkey Kong');
  });
  it('settles on the last focused game and cancels a fleeting hover', () => {
    vi.useFakeTimers();
    function Covers() {
      const { previewId, events } = useCoverPreview('all');
      return (
        <section {...events}>
          <output>{previewId}</output>
          {games.map((g) => (
            <a
              key={g.id}
              href={`/${g.id}`}
              data-title-card-link={g.id}
            >
              {g.name}
            </a>
          ))}
        </section>
      );
    }
    render(<Covers />);
    const [first, last] = screen.getAllByRole('link');
    fireEvent.focus(first);
    act(() => vi.advanceTimersByTime(120));
    fireEvent.blur(first);
    fireEvent.focus(last);
    act(() => vi.advanceTimersByTime(180));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(150));
    expect(screen.getByRole('status')).toHaveTextContent('Last');
    fireEvent.pointerOver(first);
    fireEvent.pointerOut(first);
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByRole('status')).toHaveTextContent('Last');
  });
  it('previews a cover focused by scroll restoration during mount', () => {
    vi.useFakeTimers();
    function ReturningShelf() {
      const { previewId, events } = useCoverPreview('shelf');
      const link = useRef<HTMLAnchorElement>(null);
      useLayoutEffect(() => {
        link.current?.focus({
          preventScroll: true,
        });
      }, []);
      return (
        <section {...events}>
          <output>{previewId}</output>
          <a
            ref={link}
            href="/last"
            data-title-card-link="last"
          >
            Last
          </a>
        </section>
      );
    }
    render(<ReturningShelf />, {
      reactStrictMode: true,
    });
    act(() => vi.advanceTimersByTime(350));
    expect(screen.getByRole('status')).toHaveTextContent('last');
  });
  it('keeps directional focus during scroll and releases the shelf preview on exit', () => {
    vi.useFakeTimers();
    function Shelf() {
      const { previewId, events } = useCoverPreview('shelf', {
        clearOnLeave: true,
      });
      return (
        <section {...events}>
          <output>{previewId}</output>
          <a
            href="/first"
            data-title-card-link="first"
          >
            First
          </a>
          <a
            href="/last"
            data-title-card-link="last"
          >
            Last
          </a>
        </section>
      );
    }
    render(<Shelf />);
    const [first, last] = screen.getAllByRole('link');
    document.documentElement.dataset.navigationInput = 'controller';
    try {
      fireEvent.focus(first);
      fireEvent.pointerOver(last, {
        pointerType: 'mouse',
      });
      act(() => vi.advanceTimersByTime(350));
      expect(screen.getByRole('status')).toHaveTextContent('first');
      fireEvent.pointerMove(last, {
        pointerType: 'mouse',
        movementX: 8,
      });
      act(() => vi.advanceTimersByTime(350));
      expect(screen.getByRole('status')).toHaveTextContent('last');
    } finally {
      delete document.documentElement.dataset.navigationInput;
    }
    fireEvent.pointerOut(last);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('remembers five distinct committed searches only for their own account and supports clearing', () => {
    function Searches() {
      const history = useRecentSearches();
      return (
        <>
          <button
            type="button"
            onClick={() => history.remember('Mario')}
          >
            Save
          </button>
          <Recents
            history={history}
            select={history.remember}
          />
        </>
      );
    }
    const options = (id: string) => ({
      auth: {
        user: {
          id,
          email: 'example@example.test',
          username: 'test',
          roles: [],
        },
        isAuthenticated: true,
        isLoading: false,
        error: null,
        retry: async () => {},
        login: async () => {},
        logout: async () => {},
      },
    });
    sessionStorage.setItem(
      'romd.search.first',
      JSON.stringify([
        'mario',
        'A',
        'B',
        'C',
        'D',
      ]),
    );
    const first = render(<Searches />, options('first'));
    fireEvent.click(screen.getByText('Save'));
    expect(screen.getByText('Mario')).toBeVisible();
    expect(screen.queryByText('mario')).not.toBeInTheDocument();
    expect(screen.getByText('D')).toBeVisible();
    first.unmount();
    const second = render(<Searches />, options('second'));
    expect(screen.queryByText('Mario')).not.toBeInTheDocument();
    second.unmount();
    render(<Searches />, options('first'));
    fireEvent.click(screen.getByText('Clear recent searches'));
    expect(screen.queryByText('Mario')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('romd.search.first')).toBeNull();
  });
});

describe('Surprise me', () => {
  const series = {
    collectionId: 'series',
  };
  it('never repeats before exhaustion, even when reopened, and starts a new round explicitly', async () => {
    render(
      <SurpriseMe
        label="Favorites"
        games={games}
        source={series}
      />,
    );
    const open = screen.getByRole('button', {
      name: 'Surprise me',
    });
    fireEvent.click(open);
    const dialog = within(await screen.findByRole('dialog'));
    const first = dialog
      .getByRole('link', {
        name: 'View game',
      })
      .getAttribute('href');
    const reroll = dialog.getByRole('button', {
      name: 'Pick another',
    });
    reroll.focus();
    fireEvent.click(reroll);
    expect(
      dialog.getByRole('link', {
        name: 'View game',
      }),
    ).not.toHaveAttribute('href', first);
    expect(
      dialog.getByRole('button', {
        name: 'Start over',
      }),
    ).toHaveFocus();
    fireEvent.click(
      dialog.getByRole('button', {
        name: 'Close suggestion',
      }),
    );
    fireEvent.click(open);
    expect(await screen.findByText(/seen every game/)).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Start over',
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'View game',
      }),
    ).toBeVisible();
    expect(listConsumerCollectionTitles).not.toHaveBeenCalled();
  });
  it('uses the remaining cursor only on request and retries a failed page without falling back to the visible subset', async () => {
    vi.mocked(listConsumerCollectionTitles)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        data: {
          items: [
            games[1],
          ],
          nextCursor: null,
          hasNextPage: false,
        },
        response: new Response(),
        request: new Request('https://example.test'),
      });
    render(
      <SurpriseMe
        games={[
          games[0],
        ]}
        source={series}
        cursor="next"
        label="Series"
      />,
    );
    expect(listConsumerCollectionTitles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Surprise me'));
    expect(await screen.findByText('Could not load all games.')).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: 'View game',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: /retry|try again/i,
      }),
    );
    expect(await screen.findByText('Pick another')).toBeVisible();
    expect(listConsumerCollectionTitles).toHaveBeenCalledWith(
      expect.objectContaining({
        path: series,
        query: {
          limit: 100,
          cursor: 'next',
        },
      }),
    );
  });
  it('preserves filters across pages and does not reset seen titles when only sorting changes', async () => {
    const filters = {
      query: 'red',
      genre: 'Puzzle',
      systemKey: 'nes',
      sortBy: 'rating' as const,
    };
    const signal = new AbortController().signal;
    vi.mocked(listConsumerCatalog).mockResolvedValueOnce({
      data: {
        items: games,
        hasNextPage: false,
        nextCursor: null,
      },
      request: new Request('https://example.test'),
      response: new Response(),
    });
    await expect(
      remainingGames(
        {
          filters,
        },
        'cursor',
        signal,
      ),
    ).resolves.toEqual(games);
    expect(listConsumerCatalog).toHaveBeenCalledWith({
      query: {
        ...filters,
        cursor: 'cursor',
        limit: 100,
      },
      signal,
    });
    expect(
      pickScope({
        filters,
      }),
    ).toEqual(
      pickScope({
        filters: {
          ...filters,
          sortBy: 'name',
        },
      }),
    );
    expect(
      pickScope({
        filters,
      }),
    ).not.toEqual(
      pickScope({
        filters: {
          ...filters,
          genre: 'Action',
        },
      }),
    );
  });
  it('does not offer a second pick when there is only one game', async () => {
    render(
      <SurpriseMe
        games={[
          games[0],
        ]}
        source={series}
        label="Series"
      />,
    );
    fireEvent.click(screen.getByText('Surprise me'));
    expect(
      await screen.findByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/First');
    expect(screen.queryByText('Pick another')).not.toBeInTheDocument();
  });
});
