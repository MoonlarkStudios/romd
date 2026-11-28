import { MantineProvider } from '@mantine/core';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { useCatalogSearch, usePlatformDetail } from '../../hooks/useConsumerLibrary';
import { ConsoleDetail } from '../../pages/ConsoleDetail';
import { TitleRail } from '../library/TitleRail';
import { TitleCardTransitionScope, useTitleCoverCapture } from './TitleCardTransition';
import { readReturnContext } from './titleNavigation';

vi.mock('../../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackAvailability: () => ({
    available: false,
  }),
}));
vi.mock('../../hooks/useConsumerLibrary', () => ({
  useCatalogSearch: vi.fn(),
  usePlatformDetail: vi.fn(),
}));

const game: ConsumerTitleCard = {
  id: 'game',
  name: 'A game',
  system: {
    key: 'snes',
    name: 'Super Nintendo',
    compactLabel: 'SNES',
  },
  releaseCount: 1,
  artwork: [
    {
      role: 'Poster',
      assetId: null,
      contentVersion: 'box',
      url: '/media/box',
      width: null,
      height: null,
      originalWidth: null,
      originalHeight: null,
      fit: 'Contain',
      fallbackReason: 'LegacyCover',
      variants: [],
    },
  ],
};

function CaptureLayout() {
  useTitleCoverCapture();
  return <Outlet />;
}

it.each([
  {
    source: '/',
    cover: 'visible',
  },
  {
    source: '/systems/snes',
    cover: 'visible',
  },
  {
    source: '/systems/snes',
    cover: 'no destination',
  },
  {
    source: '/',
    cover: 'clipped',
  },
  {
    source: '/systems/snes',
    cover: 'unloaded',
  },
  {
    source: '/',
    cover: 'visible',
    reduced: true,
  },
  {
    source: '/systems/snes',
    cover: 'visible',
    reduced: true,
  },
])('captures the clicked cover from $source with $cover artwork (reduced: $reduced)', async ({
  source,
  cover,
  reduced,
}) => {
  vi.mocked(usePlatformDetail).mockReturnValue({
    data: {
      key: 'snes',
      name: 'Super Nintendo',
      shortName: 'SNES',
      titleCount: 1,
    },
  } as ReturnType<typeof usePlatformDetail>);
  vi.mocked(useCatalogSearch).mockReturnValue({
    data: {
      pages: [
        {
          items: [
            game,
          ],
        },
      ],
    },
  } as ReturnType<typeof useCatalogSearch>);

  const matchMedia = window.matchMedia;
  window.matchMedia = (query) => ({
    ...matchMedia(query),
    matches: Boolean(reduced) && query === '(prefers-reduced-motion: reduce)',
  });
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(
    cover === 'unloaded' ? 0 : 150,
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.navigationRail) return new DOMRect(0, 0, 500, 250);
    const clipped = cover === 'clipped' && this.closest('[data-navigation-rail="Favorites"]');
    const hiddenDestination = cover === 'no destination' && this.closest('h1');
    return new DOMRect(clipped ? 520 : 10, 10, hiddenDestination ? 0 : 150, 200);
  });
  const snapshots: string[][] = [];
  const capture = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-title-cover="game"]'),
      (element) => element.style.viewTransitionName,
    );
  const start = vi.fn((update: () => Promise<void>) => {
    snapshots.push(capture());
    return {
      finished: update().then(() => {
        snapshots.push(capture());
      }),
      skipTransition: vi.fn(),
    };
  });
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: start,
  });
  const router = createMemoryRouter(
    [
      {
        element: (
          <TitleCardTransitionScope>
            <CaptureLayout />
          </TitleCardTransitionScope>
        ),
        children: [
          {
            path: '/',
            element: (
              <>
                <TitleRail
                  title="Recently Played"
                  titles={[
                    game,
                  ]}
                />
                <TitleRail
                  title="Favorites"
                  titles={[
                    game,
                  ]}
                />
              </>
            ),
          },
          {
            path: '/systems/:systemKey',
            element: <ConsoleDetail />,
          },
          {
            path: '/titles/:titleId',
            element: (
              <h1>
                <span data-title-cover="game">
                  <img
                    src="/media/box"
                    alt=""
                    style={{
                      opacity: 1,
                    }}
                  />
                </span>
                Title details
              </h1>
            ),
          },
        ],
      },
    ],
    {
      initialEntries: [
        source,
      ],
    },
  );
  try {
    const { container } = render(
      <MantineProvider env="test">
        <RouterProvider router={router} />
      </MantineProvider>,
    );
    await act(async () => {
      for (const image of container.querySelectorAll('img')) fireEvent.load(image);
    });
    const links = screen.getAllByRole('link', {
      name: game.name,
    });
    fireEvent.click(links[source === '/' ? 1 : 0]);
    await screen.findByRole('heading', {
      name: 'Title details',
    });
    const returnTo = readReturnContext(router.state.location.state);
    expect(returnTo.href).toBe(source);
    expect(returnTo.titleCard?.railKey).toBe(source === '/' ? 'Favorites' : undefined);
    if (reduced) {
      expect(start).not.toHaveBeenCalled();
    } else {
      const namedCover =
        cover === 'visible' || cover === 'no destination' ? 'romd-title-cover' : '';
      await waitFor(() => expect(snapshots).toHaveLength(2));
      expect(snapshots[0]).toEqual(
        source === '/'
          ? [
              '',
              namedCover,
            ]
          : [
              namedCover,
            ],
      );
      expect(snapshots[1]).toEqual([
        cover === 'no destination' ? '' : namedCover,
      ]);
      await waitFor(() =>
        expect(capture()).toEqual([
          '',
        ]),
      );
    }
  } finally {
    router.dispose();
    window.matchMedia = matchMedia;
    Reflect.deleteProperty(document, 'startViewTransition');
  }
});
