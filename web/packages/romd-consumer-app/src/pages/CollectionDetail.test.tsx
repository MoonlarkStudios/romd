import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useCollectionDetail, useCollectionTitles } from '../hooks/useConsumerLibrary';
import { render } from '../test/utils/render';
import { CollectionDetail } from './CollectionDetail';

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCollectionDetail: vi.fn(),
  useCollectionTitles: vi.fn(),
}));

describe('CollectionDetail', () => {
  it('returns to the filtered directory and selected card even after visiting a game', () => {
    vi.mocked(useCollectionDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCollectionDetail>);
    vi.mocked(useCollectionTitles).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCollectionTitles>);
    const card = {
      collectionId: 'series',
      entryKey: 'directory',
    };
    function ReturnState() {
      return <output aria-label="Return state">{JSON.stringify(useLocation().state)}</output>;
    }
    render(
      <>
        <CollectionDetail />
        <ReturnState />
      </>,
      {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/collections/series',
              state: {
                restoreTitleReturn: {
                  collectionsSearch: '?featured=1&q=quest',
                  collectionCardReturn: card,
                },
              },
            },
          ],
        },
      },
    );
    const back = screen.getByRole('link', {
      name: 'Collections',
    });
    expect(back).toHaveAttribute('href', '/collections?featured=1&q=quest');
    expect(back).toHaveAttribute('data-controller-back');
    fireEvent.click(back);
    expect(JSON.parse(screen.getByLabelText('Return state').textContent ?? '')).toMatchObject({
      restoreCollectionList: true,
      restoreCollectionCard: card,
    });
  });

  it('preserves the curator introduction and play order across pages even without art', () => {
    vi.mocked(useCollectionDetail).mockReturnValue({
      data: {
        id: 'series',
        name: 'Quest',
        description: 'Take the left path.',
        itemCount: 2,
      },
    } as ReturnType<typeof useCollectionDetail>);
    const game = {
      system: {
        key: 'nes',
        name: 'NES',
        compactLabel: 'NES',
      },
      releaseCount: 1,
    };
    vi.mocked(useCollectionTitles).mockReturnValue({
      data: {
        pages: [
          {
            items: [
              {
                ...game,
                name: 'Z game',
                id: 'z',
              },
            ],
          },
          {
            items: [
              {
                ...game,
                name: 'A game',
                id: 'a',
              },
            ],
          },
        ],
      },
    } as unknown as ReturnType<typeof useCollectionTitles>);
    render(<CollectionDetail />);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(screen.getByText('Take the left path.')).toBeVisible();
    expect(rows[0]).toHaveTextContent(/01.*Z game/);
    expect(rows[1]).toHaveTextContent(/02.*A game/);
    expect(
      screen.getByRole('link', {
        name: 'View first game',
      }),
    ).toHaveAttribute('href', '/titles/z');
    expect(
      screen.getByRole('link', {
        name: 'Collections',
      }),
    ).toHaveAttribute('href', '/collections');
  });

  it('keeps the Home link and draws the shelf shape while the shelf loads', async () => {
    vi.mocked(useCollectionDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCollectionDetail>);
    vi.mocked(useCollectionTitles).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useCollectionTitles>);
    const { container, rerender } = render(<CollectionDetail />);

    expect(
      screen.getByRole('link', {
        name: 'Home',
      }),
    ).toHaveAttribute('href', '/');
    expect(await screen.findByText('Loading shelf')).toHaveAttribute('role', 'status');
    expect(container.querySelectorAll('.mantine-Skeleton-root').length).toBeGreaterThan(3);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    const back = screen.getByRole('link', {
      name: 'Home',
    });
    back.focus();
    const grid = container.querySelector('.mantine-SimpleGrid-root');
    vi.mocked(useCollectionDetail).mockReturnValue({
      data: {
        name: 'SNES Favorites',
      },
    } as ReturnType<typeof useCollectionDetail>);
    rerender(<CollectionDetail />);
    expect(back).toHaveFocus();
    expect(container.querySelector('.mantine-SimpleGrid-root')).toBe(grid);
    expect(await screen.findByText('Loading games')).toHaveAttribute('role', 'status');
  });

  it('keeps the Home link when the shelf fails to load', () => {
    vi.mocked(useCollectionDetail).mockReturnValue({
      isError: true,
      isLoading: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useCollectionDetail>);
    vi.mocked(useCollectionTitles).mockReturnValue({
      isLoading: false,
    } as ReturnType<typeof useCollectionTitles>);
    render(<CollectionDetail />);

    expect(screen.getByText('This collection could not be loaded.')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Home',
      }),
    ).toHaveAttribute('href', '/');
  });

  it('draws a poster grid under the shelf heading while its games load', async () => {
    vi.mocked(useCollectionDetail).mockReturnValue({
      data: {
        id: 'collection-1',
        name: 'SNES Favorites',
        description: 'Top shelf',
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useCollectionDetail>);
    vi.mocked(useCollectionTitles).mockReturnValue({
      isLoading: true,
      isError: false,
    } as ReturnType<typeof useCollectionTitles>);
    const { container } = render(<CollectionDetail />);

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'SNES Favorites',
      }),
    ).toBeVisible();
    expect(await screen.findByText('Loading games')).toHaveAttribute('role', 'status');
    expect(container.querySelectorAll('.mantine-Skeleton-root').length).toBeGreaterThan(0);
  });
});
