import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCollectionDetail, useCollectionTitles } from '../hooks/useConsumerLibrary';
import { render } from '../test/utils/render';
import { CollectionDetail } from './CollectionDetail';

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCollectionDetail: vi.fn(),
  useCollectionTitles: vi.fn(),
}));

describe('CollectionDetail', () => {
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
