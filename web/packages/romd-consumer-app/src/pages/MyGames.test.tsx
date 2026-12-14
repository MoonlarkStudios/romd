import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../test/utils/render';
import { seriesPosition } from '../utils/series';
import { CollectionDetail } from './CollectionDetail';
import { MyGames } from './MyGames';

const quest = {
  id: 'quest',
  name: 'Quest',
  system: {
    name: 'Nintendo',
    key: 'nes',
    compactLabel: 'NES',
  },
  releaseCount: 1,
};
const second = {
  ...quest,
  id: 'second',
  name: 'Second Quest',
};
const finale = {
  ...quest,
  id: 'finale',
  name: 'Final Quest',
};
const games = [
  quest,
  second,
  finale,
];
const played = (game: typeof quest) => ({
  ...game,
  lastPlayedAt: new Date().toISOString(),
  playCount: 2,
});
const data = vi.hoisted(() => ({
  recent: vi.fn(),
  saved: vi.fn(),
  members: vi.fn(),
  collections: vi.fn(),
}));
vi.mock('../hooks/usePlayActivity', () => ({
  useRecentlyPlayed: data.recent,
}));
vi.mock('../hooks/usePlayLater', () => ({
  usePlayLaterTitles: data.saved,
  usePlayLaterMembership: () => new Map(),
  useChangePlayLater: () => ({
    available: true,
  }),
}));
vi.mock('../hooks/useConsumerLibrary', () => ({
  useCurrentLibrary: () => ({
    data: {},
  }),
  useCollectionDetail: () => ({
    data: {
      id: 'saga',
      name: 'The Saga',
    },
  }),
  useCollectionTitles: data.members,
  useCollections: data.collections,
  consumerQueryKeys: {
    collectionTitles: (id: string) => [
      'consumer',
      'collectionTitles',
      id,
    ],
  },
}));
function Origin() {
  return <output>{JSON.stringify(useLocation().state.titleReturn)}</output>;
}
function personal() {
  render(
    <Routes>
      <Route
        path="/my-games"
        element={<MyGames />}
      />
      <Route
        path="/titles/:id"
        element={<Origin />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          '/my-games',
        ],
      },
    },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  data.recent.mockReturnValue({
    data: [],
  });
  data.saved.mockReturnValue({
    data: {
      pages: [
        {
          items: [],
        },
      ],
    },
  });
  data.collections.mockReturnValue({
    data: [
      {
        id: 'saga',
        name: 'The Saga',
        isFeatured: true,
        itemCount: 3,
      },
    ],
  });
  data.members.mockReturnValue({
    data: {
      pages: [
        {
          items: games,
        },
      ],
    },
  });
});
describe('My Games', () => {
  it('gives a first-time player a route to Browse without fetching any collection titles', () => {
    personal();
    expect(
      screen.getByRole('link', {
        name: 'Browse games',
      }),
    ).toHaveAttribute('href', '/library');
    expect(data.members).not.toHaveBeenCalled();
    expect(screen.queryByText('Recently Played')).not.toBeInTheDocument();
  });
  it('shows a saved-only library without inventing any sessions', () => {
    data.saved.mockReturnValue({
      data: {
        pages: [
          {
            items: [
              quest,
            ],
          },
        ],
      },
    });
    personal();
    expect(
      screen.getByRole('link', {
        name: 'Quest',
      }),
    ).toHaveAttribute('href', '/titles/quest');
    expect(
      screen.getByRole('link', {
        name: 'See all in Play Later',
      }),
    ).toHaveAttribute('href', '/play-later');
    expect(screen.queryByText('Recently Played')).not.toBeInTheDocument();
  });
  it('shows the confirmed last and following games, and goes to the title from the correct shelf', () => {
    data.recent.mockReturnValue({
      data: [
        played(second),
        played(quest),
      ],
    });
    data.saved.mockReturnValue({
      data: {
        pages: [
          {
            items: [
              second,
            ],
          },
        ],
      },
    });
    personal();
    expect(screen.getByText('Last played · Second Quest')).toBeVisible();
    expect(screen.getByText('Next in order · Final Quest')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: /The Saga/,
      }),
    ).toHaveAttribute('href', '/collections/saga');
    expect(
      screen.getByRole('link', {
        name: 'Play history',
      }),
    ).toHaveAttribute('href', '/activity');
    expect(screen.queryByText('Resume')).not.toBeInTheDocument();
    const links = screen.getAllByRole('link', {
      name: 'Second Quest',
    });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    expect(JSON.parse(screen.getByRole('status').textContent ?? '')).toMatchObject({
      href: '/my-games',
      section: 'personal',
      titleCard: {
        railKey: 'Recently Played',
        titleId: 'second',
      },
    });
  });
  it('keeps errors retryable, bounds featured reads and omits unrelated series', () => {
    const refetch = vi.fn();
    data.saved.mockReturnValue({
      isError: true,
      refetch,
    });
    data.recent.mockReturnValue({
      data: [
        played({
          ...quest,
          id: 'other',
        }),
      ],
    });
    data.collections.mockReturnValue({
      data: Array.from(
        {
          length: 20,
        },
        (_, i) => ({
          id: String(i),
          isFeatured: true,
        }),
      ),
    });
    personal();
    expect(new Set(data.members.mock.calls.map(([id]) => id)).size).toBe(5);
    expect(screen.queryByText(/Last played/)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: /retry|try again/i,
      }),
    );
    expect(refetch).toHaveBeenCalledOnce();
  });
  it('does not infer completion, wrap the finale, or guess past incomplete membership', () => {
    expect(
      seriesPosition(games, [
        played(finale),
        played(quest),
      ]),
    ).toEqual({
      last: finale,
      next: undefined,
    });
    expect(
      seriesPosition(
        [
          quest,
        ],
        [
          played(second),
          played(quest),
        ],
        true,
      ),
    ).toBeUndefined();
  });
  it('leaves the curator order untouched and makes the last and next games directly reachable', () => {
    data.recent.mockReturnValue({
      data: [
        played(second),
      ],
    });
    render(<CollectionDetail />);
    expect(
      screen.getByRole('link', {
        name: 'Last played Second Quest',
      }),
    ).toHaveAttribute('href', '/titles/second');
    expect(
      screen.getByRole('link', {
        name: 'Next in order Final Quest',
      }),
    ).toHaveAttribute('href', '/titles/finale');
    expect(
      screen.getAllByRole('listitem').map((row) => row.querySelector('a')?.getAttribute('href')),
    ).toEqual([
      '/titles/quest',
      '/titles/second',
      '/titles/finale',
    ]);
  });
  it('loads the successor just over a page boundary', () => {
    const fetchNextPage = vi.fn();
    data.recent.mockReturnValue({
      data: [
        played(second),
      ],
    });
    data.members.mockReturnValue({
      data: {
        pages: [
          {
            items: [
              quest,
              second,
            ],
          },
        ],
      },
      hasNextPage: true,
      fetchNextPage,
    });
    render(<CollectionDetail />);
    expect(fetchNextPage).toHaveBeenCalledOnce();
  });
});
