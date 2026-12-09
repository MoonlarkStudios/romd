import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useBrowserPlaybackAvailability } from '../../hooks/useBrowserPlaybackCapability';
import { render } from '../../test/utils/render';
import { TitleListRow, TitleListSkeleton } from './TitleListRow';

vi.mock('../../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackAvailability: vi.fn(),
}));

const title: ConsumerTitleCard = {
  id: 'title-1',
  system: {
    key: 'snes',
    name: 'Super Nintendo Entertainment System',
    compactLabel: 'SNES',
  },
  name: 'Super Metroid',
  coverUrl: null,
  genre: 'Adventure',
  releaseDate: '1994-03-19',
  rating: '9.5',
  releaseCount: '1',
  defaultReleaseId: 'release-1',
};

describe('TitleListRow', () => {
  beforeEach(() => {
    vi.mocked(useBrowserPlaybackAvailability).mockReturnValue({
      available: true,
      reason: null,
      loading: false,
    });
  });

  it('shows Play only when the player capability supports the platform', () => {
    const { rerender } = render(<TitleListRow title={title} />, {
      withAuth: false,
    });
    expect(
      screen.getByRole('link', {
        name: 'Play',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-1/play');

    vi.mocked(useBrowserPlaybackAvailability).mockReturnValue({
      available: false,
      reason: 'Browser playback is unavailable.',
      loading: false,
    });
    rerender(<TitleListRow title={title} />);

    expect(
      screen.queryByRole('link', {
        name: 'Play',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Details',
      }),
    ).toHaveAttribute('href', '/titles/title-1');
  });

  it('is one list item whose name link is the only way in for keyboards and screen readers', () => {
    render(
      <ul>
        <TitleListRow title={title} />
      </ul>,
      {
        withAuth: false,
      },
    );
    const item = within(screen.getByRole('listitem'));
    expect(
      item.getAllByRole('link', {
        name: 'Super Metroid',
      }),
    ).toHaveLength(1);
    const cover = screen
      .getAllByRole('link', {
        hidden: true,
      })
      .find((link) => link.getAttribute('aria-hidden') === 'true');
    expect(cover).toHaveAttribute('href', '/titles/title-1');
    expect(cover).toHaveAttribute('tabindex', '-1');
  });

  it('pluralizes the release badge', () => {
    render(<TitleListRow title={title} />, {
      withAuth: false,
    });
    expect(screen.getByText('1 Release')).toBeInTheDocument();
  });

  it('reserves the badge and action columns while results load', () => {
    const { container } = render(<TitleListSkeleton />);
    const rows = container.querySelectorAll('.mantine-Paper-root');
    expect(rows).toHaveLength(6);
    expect(rows[0]?.closest('[aria-hidden="true"]')).not.toBeNull();
    // Cover, name, four badges and the primary action: phones stack the badges beside the actions.
    expect(rows[0]?.querySelectorAll('.mantine-Skeleton-root')).toHaveLength(7);
  });
});
