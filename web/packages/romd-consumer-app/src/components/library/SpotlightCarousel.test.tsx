import type { ConsumerTitleCard, ResolvedArtwork } from '@romd/consumer-api-client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { SpotlightCarousel } from './SpotlightCarousel';

const artwork = (role: string): ResolvedArtwork => ({
  role,
  assetId: `${role}-asset`,
  contentVersion: null,
  url: `/artwork/chrono/${role.toLowerCase()}/960.webp`,
  width: 960,
  height: 310,
  originalWidth: null,
  originalHeight: null,
  fit: 'Cover',
  fallbackReason: 'None',
  variants: [],
});
const system = {
  key: 'snes',
  name: 'Super Nintendo',
  compactLabel: 'SNES',
};

describe('SpotlightCarousel', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('finishes a wheel gesture between screens and ignores stale wheel input after a click', () => {
    const scroll = vi.fn();
    vi.stubGlobal('scrollTo', scroll);
    vi.stubGlobal('scrollY', 90);
    const { container } = render(
      <div className="romd-home">
        <SpotlightCarousel
          titles={[
            {
              id: 'game',
              name: 'Game',
              system,
              releaseCount: 1,
            },
          ]}
        />
        <div data-home-shelves>
          <a
            href="/titles/one"
            data-controller-default
          >
            First game
          </a>
        </div>
      </div>,
    );
    const feature = container.querySelector('[data-controller-spotlight]') as HTMLElement;
    feature.getBoundingClientRect = () =>
      new DOMRect(0, -90, window.innerWidth, window.innerHeight);
    const finish = () => fireEvent(window, new Event('scrollend'));
    fireEvent.wheel(feature, {
      deltaY: 90,
    });
    finish();
    expect(scroll).toHaveBeenLastCalledWith({
      top: window.innerHeight,
      behavior: 'smooth',
    });
    fireEvent.wheel(feature, {
      deltaY: -60,
    });
    finish();
    expect(scroll).toHaveBeenLastCalledWith({
      top: 0,
      behavior: 'smooth',
    });
    fireEvent.wheel(feature, {
      deltaY: -60,
    });
    fireEvent.pointerDown(feature);
    finish();
    fireEvent.wheel(feature, {
      deltaX: 50,
      deltaY: 30,
    });
    finish();
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it.each([
    1,
    2,
  ])('positions the remembered title at index %i when Home remounts', (index) => {
    const featured = {
      id: 'earthbound',
      name: 'EarthBound',
      system,
      releaseCount: 1,
    };
    const titles = [
      {
        ...featured,
        id: 'chrono',
        name: 'Chrono Trigger',
      },
      {
        ...featured,
        id: 'metroid',
        name: 'Super Metroid',
      },
    ];
    titles.splice(index, 0, featured);
    const selectTitle = vi.fn();
    render(
      <Routes>
        <Route
          element={
            <Outlet
              context={[
                featured,
                selectTitle,
              ]}
            />
          }
        >
          <Route
            index
            element={<SpotlightCarousel titles={titles} />}
          />
          <Route
            path="titles/:titleId"
            element={<Link to="/">Home</Link>}
          />
        </Route>
      </Routes>,
    );
    expect(
      screen.getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/earthbound');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'View game',
      }),
    );
    expect(selectTitle).toHaveBeenCalledWith(featured);
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Home',
      }),
    );
    const carousel = screen.getByRole('region', {
      name: 'Featured games',
    });
    expect(carousel).toHaveStyle(`--romd-spotlight-start-index: ${index}`);
    expect(carousel).toHaveAttribute('aria-roledescription', 'carousel');
    expect(document.querySelectorAll('[aria-roledescription="carousel"]')).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'Show EarthBound',
      }),
    ).toHaveAttribute('aria-current', 'true');
    expect(
      screen.getByRole('heading', {
        name: 'EarthBound',
        level: 2,
      }),
    ).toBeVisible();
  });

  it('renders hero artwork behind a logo title on the shared spotlight surface', () => {
    const title: ConsumerTitleCard = {
      id: 'chrono',
      name: 'Chrono Trigger',
      system,
      releaseCount: 1,
      artwork: [
        artwork('Hero'),
        artwork('Logo'),
      ],
    };
    render(
      <SpotlightCarousel
        titles={[
          title,
        ]}
      />,
    );
    const heading = screen.getByRole('heading', {
      level: 2,
      name: 'Chrono Trigger',
    });
    const spotlight = heading.closest('.romd-home-spotlight');
    expect(spotlight).toHaveAttribute('data-has-art', 'true');
    expect(spotlight?.parentElement).toHaveClass('romd-spotlight-surface');
    expect(heading.querySelector('.romd-home-spotlight-logo')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(spotlight?.querySelector('.romd-home-spotlight-art')).not.toBeNull();
    expect(spotlight?.querySelector('.romd-home-spotlight-poster')).toBeNull();
    expect(
      within(spotlight as HTMLElement).getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/chrono');
  });

  it('uses a published backdrop and the text title when hero and logo slots are empty', () => {
    const title: ConsumerTitleCard = {
      id: 'chrono',
      name: 'Chrono Trigger',
      system,
      releaseCount: 1,
      artwork: [
        {
          ...artwork('Hero'),
          url: null,
        },
        artwork('Backdrop'),
        {
          ...artwork('Logo'),
          url: null,
        },
      ],
    };
    const { container } = render(
      <SpotlightCarousel
        titles={[
          title,
        ]}
      />,
    );
    expect(container.querySelector('.romd-home-spotlight-art img')).toHaveAttribute(
      'src',
      expect.stringContaining('backdrop/960.webp'),
    );
    expect(
      screen.getByRole('heading', {
        name: 'Chrono Trigger',
      }),
    ).toHaveTextContent('Chrono Trigger');
    expect(container.querySelector('.romd-home-spotlight-logo')).toBeNull();
  });

  it('tries the backdrop once after a failed hero before falling back to the poster', async () => {
    const title: ConsumerTitleCard = {
      id: 'chrono',
      name: 'Chrono Trigger',
      system,
      releaseCount: 1,
      artwork: [
        artwork('Hero'),
        artwork('Backdrop'),
        artwork('Poster'),
      ],
    };
    const { container } = render(
      <SpotlightCarousel
        titles={[
          title,
        ]}
      />,
    );
    const region = container.querySelector('.romd-home-spotlight-art') as HTMLElement;
    const hero = within(region).getByRole('presentation');
    expect(hero).toHaveAttribute('src', expect.stringContaining('hero/960.webp'));
    fireEvent.error(hero);
    await waitFor(() =>
      expect(region.querySelector('img')).toHaveAttribute(
        'src',
        expect.stringContaining('backdrop/960.webp'),
      ),
    );
    fireEvent.error(within(region).getByRole('presentation'));
    await waitFor(() =>
      expect(container.querySelector('.romd-home-spotlight-poster img')).toBeInTheDocument(),
    );
  });

  it('shows the text title beside the poster when a title has no hero or logo', () => {
    const title: ConsumerTitleCard = {
      id: 'earthbound',
      name: 'EarthBound',
      system,
      releaseCount: 1,
    };
    render(
      <SpotlightCarousel
        titles={[
          title,
        ]}
      />,
    );
    const heading = screen.getByRole('heading', {
      level: 2,
      name: 'EarthBound',
    });
    expect(heading).toHaveTextContent('EarthBound');
    const spotlight = heading.closest('.romd-home-spotlight');
    expect(spotlight).not.toHaveAttribute('data-has-art');
    expect(spotlight?.querySelector('.romd-home-spotlight-poster')).not.toBeNull();
    expect(spotlight?.querySelector('.romd-home-spotlight-art')).toBeNull();
    expect(
      screen.getByRole('link', {
        name: 'View game',
      }),
    ).toHaveAttribute('href', '/titles/earthbound');
  });

  it('prioritizes the active hero and falls back to its poster if no cached hero is available', async () => {
    const title: ConsumerTitleCard = {
      id: 'chrono',
      name: 'Chrono Trigger',
      system,
      releaseCount: 1,
      artwork: [
        artwork('Hero'),
        artwork('Poster'),
      ],
    };
    const { container } = render(
      <SpotlightCarousel
        titles={[
          title,
          {
            ...title,
            id: 'earthbound',
            name: 'EarthBound',
          },
        ]}
      />,
    );
    const [activeHero, nextHero] = container.querySelectorAll('.romd-home-spotlight-art img');
    expect(activeHero).toHaveAttribute('loading', 'eager');
    expect(activeHero).toHaveAttribute('fetchpriority', 'high');
    expect(nextHero).toHaveAttribute('loading', 'lazy');

    fireEvent.error(activeHero);

    const spotlight = screen
      .getByRole('heading', {
        name: 'Chrono Trigger',
      })
      .closest('.romd-home-spotlight');
    await waitFor(() => expect(spotlight).not.toHaveAttribute('data-has-art'));
    expect(spotlight?.querySelector('.romd-home-spotlight-poster img')).toBeInTheDocument();
    expect(spotlight?.querySelector('.romd-home-spotlight-art')).toBeNull();
  });
});
