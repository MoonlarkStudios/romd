import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import { type ReactNode, Suspense } from 'react';
import { createBrowserRouter, createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { routes } from './routes';

vi.mock('./components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('./contexts/LibrarySession', () => ({
  LibraryRoute: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('./components/layout/AppLayout', () => ({
  AppLayout: () => (
    <>
      <nav>Application navigation</nav>
      <Suspense fallback={<p>Loading page</p>}>
        <Outlet />
      </Suspense>
    </>
  ),
}));
vi.mock('./pages/Connections', () => ({
  Connections: () => <h1>Connections page</h1>,
}));
vi.mock('./pages/Collections', () => ({
  Collections: () => {
    throw new Error('Unexpected collection data');
  },
}));
vi.mock('./pages/Consoles', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
vi.mock('./pages/MyGames', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
vi.mock('./pages/TitleDetail', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
vi.mock('./pages/BrowserPlayer', () => ({
  BrowserPlayer: () => {
    throw new Error('Unexpected player state');
  },
}));
vi.mock('./pages/Shelves', () => ({
  Shelves: () => <h1>Your games</h1>,
}));

afterEach(() => vi.restoreAllMocks());

function openRoute(path: string) {
  // React and the router both log the failures these tests cause.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const router = createMemoryRouter(routes, {
    initialEntries: [
      path,
    ],
  });
  render(
    <MantineProvider env="test">
      <RouterProvider router={router} />
    </MantineProvider>,
  );
  return router;
}

it.each([
  [
    'throws while rendering',
    '/collections',
  ],
  [
    'cannot download its component',
    '/systems',
  ],
  [
    'cannot download its route',
    '/my-games',
  ],
  [
    'cannot download its game details',
    '/titles/mario',
  ],
])('keeps navigation and recovers on the next page when a page %s', async (_failure, path) => {
  const router = openRoute(path);

  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be shown.');
  expect(
    screen.getByRole('button', {
      name: 'Try again',
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole('navigation')).toBeInTheDocument();

  await act(() => router.navigate('/connections'));

  expect(
    await screen.findByRole('heading', {
      name: 'Connections page',
    }),
  ).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('shows the error message for a page outside the application layout', async () => {
  openRoute('/titles/mario/releases/usa/play');

  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be shown.');
});

it('loads a page on direct navigation through its lazy route', async () => {
  const router = createMemoryRouter(routes, {
    initialEntries: [
      '/connections',
    ],
  });
  render(<RouterProvider router={router} />);

  expect(screen.getByRole('navigation')).toHaveTextContent('Application navigation');
  expect(
    await screen.findByRole('heading', {
      name: 'Connections page',
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole('navigation')).toBeInTheDocument();
});

it('commits the Home return after the native popstate listener has run', async () => {
  const previousUrl = window.location.href;
  const previousState = window.history.state;
  window.history.replaceState(null, '', '/');
  const router = createBrowserRouter(routes);
  try {
    render(
      <MantineProvider env="test">
        <RouterProvider router={router} />
      </MantineProvider>,
    );
    await screen.findByRole('heading', {
      name: 'Your games',
    });
    await act(() => router.navigate('/connections'));
    await screen.findByRole('heading', {
      name: 'Connections page',
    });

    const pathDuringPop = new Promise<string>((resolve) => {
      window.addEventListener('popstate', () => resolve(router.state.location.pathname), {
        once: true,
      });
    });
    await act(async () => {
      window.history.back();
      expect(await pathDuringPop).toBe('/connections');
    });
    expect(
      await screen.findByRole('heading', {
        name: 'Your games',
      }),
    ).toBeVisible();
    expect(router.state.historyAction).toBe('POP');
  } finally {
    router.dispose();
    window.history.replaceState(previousState, '', previousUrl);
  }
});
