import { MantineProvider } from '@mantine/core';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { fireEvent, render, screen } from '@testing-library/react';
import { useContext } from 'react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useCatalogSearch, usePlatformDetail } from '../../hooks/useConsumerLibrary';
import { ConsoleDetail } from '../../pages/ConsoleDetail';
import { TitleRail } from '../library/TitleRail';
import { TitlePreviewContext, TitlePreviewScope } from './TitleCardContext';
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
};

function PreviewedTitle() {
  const preview = useContext(TitlePreviewContext);
  return <h1>{preview?.title?.name ?? 'No preview'}</h1>;
}

afterEach(() => {
  Reflect.deleteProperty(document, 'startViewTransition');
});

it.each([
  {
    source: '/',
    railKey: 'Favorites',
  },
  {
    source: '/systems/snes',
    railKey: undefined,
  },
])('keeps the card opened from $source for its title page without a page transition', ({
  source,
  railKey,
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
  const startViewTransition = vi.fn();
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: startViewTransition,
  });
  const router = createMemoryRouter(
    [
      {
        element: (
          <TitlePreviewScope>
            <Outlet />
          </TitlePreviewScope>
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
            element: <PreviewedTitle />,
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
    render(
      <MantineProvider env="test">
        <RouterProvider router={router} />
      </MantineProvider>,
    );
    const links = screen.getAllByRole('link', {
      name: game.name,
    });
    fireEvent.click(links[source === '/' ? 1 : 0]);
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: game.name,
      }),
    ).toBeInTheDocument();
    const returnTo = readReturnContext(router.state.location.state);
    expect(returnTo.href).toBe(source);
    expect(returnTo.titleCard?.railKey).toBe(railKey);
    expect(startViewTransition).not.toHaveBeenCalled();
  } finally {
    router.dispose();
  }
});
