import { listConsumerLibraries } from '@romd/consumer-api-client';
import { screen } from '@testing-library/react';
import { Suspense } from 'react';
import { Outlet, useRoutes } from 'react-router';
import { expect, it, vi } from 'vitest';
import { routes } from './routes';
import { render } from './test/utils/render';

vi.mock('@romd/consumer-api-client', async (original) => ({
  ...(await original<typeof import('@romd/consumer-api-client')>()),
  listConsumerLibraries: vi.fn(async () => ({
    data: {
      serverInstanceId: 'server',
      hasMembership: false,
      choices: {
        items: [],
        hasNextPage: false,
      },
    },
  })),
  listConsumerSignInSessions: async () => ({
    data: {
      items: [],
      hasNextPage: false,
    },
  }),
  listConsumerConnections: async () => ({
    data: {
      items: [],
      hasNextPage: false,
    },
  }),
}));
vi.mock('./components/layout/AppLayout', () => ({
  AppLayout: () => (
    <Suspense fallback={null}>
      <Outlet />
    </Suspense>
  ),
}));
vi.mock('./pages/Login', () => ({
  Login: () => <h1>Sign in</h1>,
}));

function ApplicationRoutes() {
  return useRoutes(routes);
}

function open(path: string, authenticated = true) {
  render(<ApplicationRoutes />, {
    routerOptions: {
      initialEntries: [
        path,
      ],
    },
    auth: authenticated
      ? {
          user: {
            id: 'player',
            username: 'Mira',
            email: 'mira@example.test',
            roles: [],
          },
          isAuthenticated: true,
          isLoading: false,
          error: null,
          login: vi.fn(),
          logout: vi.fn(),
          retry: vi.fn(),
        }
      : undefined,
  });
}

it.each([
  [
    '/account',
    'Password & sessions',
  ],
  [
    '/sessions',
    'Sign-in sessions',
  ],
  [
    '/connections',
    'Connections',
  ],
])('allows authenticated account access at %s without consulting the library directory', async (path, name) => {
  open(path);
  expect(
    await screen.findByRole('heading', {
      name,
      level: 1,
    }),
  ).toBeVisible();
  expect(listConsumerLibraries).not.toHaveBeenCalled();
});

it('still requires authentication for account management', async () => {
  open('/account', false);
  expect(
    await screen.findByRole('heading', {
      name: 'Sign in',
    }),
  ).toBeVisible();
});

it('still requires library access for the catalog', async () => {
  open('/library');
  expect(
    await screen.findByRole('heading', {
      name: 'No library access',
    }),
  ).toBeVisible();
});
