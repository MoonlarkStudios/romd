import { readFileSync } from 'node:fs';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { render } from '../../test/utils/render';
import { PosterCard } from './PosterCard';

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
    const { container } = render(
      <PosterCard
        title={title}
        caption="below"
      />,
      {
        withAuth: false,
      },
    );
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
    'below',
  ] as const)('fits the full cover to the bottom of a %s card and labels failed artwork', async (caption) => {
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
      <div>
        <style>{readFileSync(`${import.meta.dirname}/../../styles/app.css`, 'utf8')}</style>
        <PosterCard
          title={title}
          caption={caption}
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
    expect(cover.closest('li')?.style.getPropertyValue('--romd-poster-aspect')).toBe(
      caption === 'shelf' ? '1.5' : '',
    );
    expect(cover).toHaveStyle({
      objectFit: 'contain',
      objectPosition: 'center bottom',
    });
    expect(monogram).not.toBeVisible();
    await act(async () => fireEvent.load(cover));
    expect(monogram).not.toBeVisible();
    expect(card.getByText(title.name)).toBeVisible();
    expect(card.getByText('SNES')).toBeVisible();
    expect(Boolean(cover.parentElement?.querySelector('.romd-poster-mat'))).toBe(
      caption === 'below',
    );
    fireEvent.error(cover);
    expect(document.querySelector('.romd-poster-mat')).toBeNull();
    expect(monogram).toBeVisible();
    expect(card.getByText(title.name)).toBeVisible();
  });

  it('leaves the system out of the caption where every title shares one', () => {
    render(
      <PosterCard
        title={createTitle()}
        caption="below"
        showSystem={false}
      />,
      {
        withAuth: false,
      },
    );
    const card = screen.getByRole('link', {
      name: 'Chrono Trigger',
    });
    expect(within(card).getByText('Chrono Trigger')).toBeVisible();
    expect(within(card).queryByText('SNES')).not.toBeInTheDocument();
    expect(card).not.toHaveAccessibleDescription();
  });

  it('keeps the cover to one title link and the Play Later action outside it', () => {
    render(
      <PosterCard
        title={createTitle()}
        caption="below"
        playLaterAction={<button type="button">Play Later for Chrono Trigger</button>}
      />,
      {
        withAuth: false,
      },
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/titles/title-1');
    expect(screen.getByRole('listitem')).toContainElement(links[0]);
    expect(
      within(links[0]).queryByRole('button', {
        name: 'Play Later for Chrono Trigger',
      }),
    ).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'Play Later for Chrono Trigger',
      }),
    ).toBeInTheDocument();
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
