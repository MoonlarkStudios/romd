import { readFileSync } from 'node:fs';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { PosterCard } from './PosterCard';

vi.mock('../../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackAvailability: vi.fn(() => ({
    available: true,
    reason: null,
    loading: false,
  })),
}));

describe('PosterCard', () => {
  it('renders server-resolved contained artwork instead of the compatibility cover URL', () => {
    const title = createTitle();
    title.coverUrl = '/media/old-cover';
    title.artwork = [
      {
        role: 'Poster',
        assetId: null,
        contentVersion: 'media-selected',
        url: '/media/selected',
        width: null,
        height: null,
        originalWidth: null,
        originalHeight: null,
        fit: 'Contain',
        fallbackReason: 'LegacyCover',
        variants: [],
      },
    ];
    const { container } = render(<PosterCard title={title} />, {
      withAuth: false,
    });
    expect(container.querySelector('img')).toHaveAttribute(
      'src',
      `${window.location.origin}/media/selected`,
    );
    expect(container.querySelector('img')).toHaveStyle({
      objectFit: 'contain',
    });
    expect(container.innerHTML).not.toContain('/media/old-cover');
  });

  it.each([
    'shelf',
    'browse',
  ] as const)('fits the full %s cover and labels failed artwork', async (variant) => {
    const title = createTitle();
    title.artwork = [
      {
        role: 'Poster',
        url: '/media/landscape-box',
        assetId: null,
        fallbackReason: 'LegacyCover',
        fit: 'Cover',
        focalX: 0,
        focalY: 0,
        variants: [],
        contentVersion: 'landscape-box',
        width: 600,
        height: 400,
        originalWidth: 600,
        originalHeight: 400,
      },
    ];
    render(
      <div className={variant === 'shelf' ? 'romd-rail' : 'romd-browse-grid'}>
        <style>{readFileSync(`${import.meta.dirname}/../../styles/app.css`, 'utf8')}</style>
        <PosterCard
          title={title}
          variant={variant}
        />
      </div>,
      {
        withAuth: false,
      },
    );
    const card = within(
      screen.getByRole('link', {
        name: title.name,
      }),
    );
    const cover = card.getByRole('presentation');
    const monogram = card.getByText('CT');
    expect(cover).toHaveStyle({
      objectFit: 'contain',
      objectPosition: variant === 'browse' ? 'center bottom' : 'center',
    });
    await act(async () => fireEvent.load(cover));
    expect(monogram).not.toBeVisible();
    if (variant === 'browse') {
      expect(card.getByText(title.name)).toBeVisible();
      expect(card.getByText(title.name)).toHaveStyle({
        minBlockSize: '2lh',
      });
      expect(card.getByText('SNES')).toBeVisible();
    } else {
      expect(card.getByText(title.name)).not.toBeVisible();
    }
    fireEvent.error(cover);
    expect(monogram).toBeVisible();
    expect(card.getByText(title.name)).toBeVisible();
  });

  it('renders a detail link and a play link as siblings, not nested anchors', () => {
    render(<PosterCard title={createTitle()} />, {
      withAuth: false,
    });

    const detailLinks = screen.getAllByRole('link', {
      name: 'Chrono Trigger',
    });
    expect(detailLinks.length).toBeGreaterThanOrEqual(1);
    expect(detailLinks.every((link) => link.getAttribute('href') === '/titles/title-1')).toBe(true);

    const playLink = screen.getByRole('link', {
      name: 'Play Chrono Trigger',
    });
    expect(playLink).toHaveAttribute('href', '/titles/title-1/releases/release-1/play');

    // The play link must not be a descendant of any detail link (nested <a> is invalid).
    for (const detailLink of detailLinks) {
      expect(
        within(detailLink).queryByRole('link', {
          name: 'Play Chrono Trigger',
        }),
      ).toBeNull();
    }
  });

  it('omits the play link when no default Release is available', () => {
    render(
      <PosterCard
        title={{
          ...createTitle(),
          defaultReleaseId: null,
        }}
      />,
      {
        withAuth: false,
      },
    );

    expect(
      screen.queryByRole('link', {
        name: 'Play Chrono Trigger',
      }),
    ).toBeNull();
  });
});

function createTitle(): ConsumerTitleCard {
  return {
    id: 'title-1',
    system: {
      key: 'snes',
      name: 'Super Nintendo Entertainment System',
      compactLabel: 'SNES',
    },
    name: 'Chrono Trigger',
    coverUrl: null,
    genre: 'RPG',
    releaseDate: '1995-03-11',
    rating: '9.6',
    releaseCount: '1',
    defaultReleaseId: 'release-1',
  };
}
