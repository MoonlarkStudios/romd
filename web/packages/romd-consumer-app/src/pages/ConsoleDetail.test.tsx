import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useCatalogSearch, usePlatformDetail } from '../hooks/useConsumerLibrary';
import { render } from '../test/utils/render';
import { ConsoleDetail } from './ConsoleDetail';

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCatalogSearch: vi.fn(),
  usePlatformDetail: vi.fn(),
}));

describe('ConsoleDetail', () => {
  it('keeps the Consoles link and draws the console header shape while it loads', async () => {
    vi.mocked(usePlatformDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof usePlatformDetail>);
    vi.mocked(useCatalogSearch).mockReturnValue({
      isLoading: false,
    } as ReturnType<typeof useCatalogSearch>);
    const { container } = render(<ConsoleDetail />);

    expect(
      screen.getByRole('link', {
        name: 'Consoles',
      }),
    ).toHaveAttribute('href', '/systems');
    expect(await screen.findByText('Loading console')).toHaveAttribute('role', 'status');
    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelectorAll('.mantine-Skeleton-root').length).toBeGreaterThan(3);
    expect(
      screen.getByRole('heading', {
        name: 'Games',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('heading', {
        level: 1,
      }),
    ).not.toBeInTheDocument();
  });

  it('draws a poster grid under the console header while its games load', async () => {
    vi.mocked(usePlatformDetail).mockReturnValue({
      data: {
        key: 'snes',
        name: 'Super Nintendo',
        shortName: 'SNES',
        titleCount: 1,
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof usePlatformDetail>);
    vi.mocked(useCatalogSearch).mockReturnValue({
      isLoading: true,
      isError: false,
    } as ReturnType<typeof useCatalogSearch>);
    const { container } = render(<ConsoleDetail />);

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Super Nintendo',
      }),
    ).toBeVisible();
    expect(await screen.findByText('Loading games')).toHaveAttribute('role', 'status');
    expect(container.querySelectorAll('.mantine-Skeleton-root').length).toBeGreaterThan(0);
  });
});
