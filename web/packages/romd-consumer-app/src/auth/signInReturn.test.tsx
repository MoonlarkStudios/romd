import { client, getConsumerCurrentUser } from '@romd/consumer-api-client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../api/client';
import { ProtectedRoute } from '../components/auth/ProtectedRoute';
import { AuthProvider } from '../contexts/AuthContext';
import { AuthCallback } from '../pages/AuthCallback';
import { Login } from '../pages/Login';
import { render } from '../test/utils/render';
import { userManager } from './userManager';

vi.mock('./userManager', () => ({
  userManager: {
    signinRedirect: vi.fn(),
    signinRedirectCallback: vi.fn(),
    getUser: vi.fn(),
    removeUser: vi.fn(),
    events: {
      addUserLoaded: vi.fn(),
      addUserUnloaded: vi.fn(),
      removeUserLoaded: vi.fn(),
      removeUserUnloaded: vi.fn(),
    },
  },
  getAccessToken: () => null,
}));

function CurrentPath() {
  const { pathname, search, hash } = useLocation();
  return <output>{`${pathname}${search}${hash}`}</output>;
}

function openApp(path: string) {
  render(
    <AuthProvider>
      <Routes>
        <Route
          path="/login"
          element={<Login />}
        />
        <Route
          path="/auth/callback"
          element={<AuthCallback />}
        />
        <Route
          path="*"
          element={
            <ProtectedRoute>
              <CurrentPath />
            </ProtectedRoute>
          }
        />
      </Routes>
    </AuthProvider>,
    {
      withAuth: false,
      routerOptions: {
        initialEntries: [
          path,
        ],
      },
    },
  );
}

async function signIn() {
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Sign in',
    }),
  );
  await waitFor(() => expect(userManager.signinRedirect).toHaveBeenCalledOnce());
  return vi.mocked(userManager.signinRedirect).mock.calls[0]?.[0]?.state;
}

async function rejectRequestAt(path: string) {
  // Keep the real session storage across the simulated page load. Capture
  // the interceptor's redirect without asking jsdom to navigate.
  const { pathname, search, hash, href } = new URL(path, window.location.origin);
  const location = {
    pathname,
    search,
    hash,
    href,
  };
  vi.stubGlobal('window', {
    location,
    sessionStorage: window.sessionStorage,
  });
  try {
    await getConsumerCurrentUser({
      fetch: async () =>
        new Response(null, {
          status: 401,
        }),
    });
    expect(location.href).toBe('/login');
  } finally {
    vi.unstubAllGlobals();
  }
}

beforeEach(() => {
  vi.mocked(userManager.signinRedirect).mockReset().mockResolvedValue(undefined);
  vi.mocked(userManager.getUser).mockReset().mockResolvedValue(null);
  client.setConfig({
    baseUrl: 'http://localhost',
  });
});

afterEach(() => {
  window.sessionStorage.clear();
});

it.each([
  [
    '/library?q=mario&genre=Platformer#results',
    '/library?q=mario&genre=Platformer#results',
  ],
  [
    '//other.example/library',
    '/other.example/library',
  ],
  [
    '/login',
    '/',
  ],
])('starts sign-in from %s with %s as the return path', async (path, returnTo) => {
  openApp(path);

  expect(await signIn()).toEqual({
    returnTo,
  });
});

it('returns to the page whose request was rejected after the login page reloads', async () => {
  await rejectRequestAt('/titles/mario?tab=releases');
  openApp('/login');

  expect(await signIn()).toEqual({
    returnTo: '/titles/mario?tab=releases',
  });
});

it('opens the requested page and forgets the rejected one once sign-in completes', async () => {
  await rejectRequestAt('/activity');
  vi.mocked(userManager.signinRedirectCallback).mockResolvedValue({
    state: {
      returnTo: '/library?q=mario',
    },
  } as never);
  openApp('/auth/callback');

  // Still signed out here, so the protected page asks for sign-in with its own path.
  expect(await signIn()).toEqual({
    returnTo: '/library?q=mario',
  });
  expect(window.sessionStorage).toHaveLength(0);
});
