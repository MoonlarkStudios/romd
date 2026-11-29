import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import { type ReactNode, Suspense } from 'react';
import { createBrowserRouter, createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { routes } from './routes';

vi.mock('./components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: ReactNode }) => children,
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
vi.mock('./pages/Shelves', () => ({
  Shelves: () => <h1>Your games</h1>,
}));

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
