import type { LibraryChoice } from '@romd/consumer-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { activeLibrary, rememberChoice } from '../api/librarySelection';
import { AppLayout } from '../components/layout/AppLayout';
import { render } from '../test/utils/render';
import { LibrarySession } from './LibrarySession';

vi.mock('@romd/consumer-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@romd/consumer-api-client')>()),
  getConsumerProfile: async () => ({}),
  getConsumerLibraryPublication: async () => ({
    data: {
      version: 'current',
    },
  }),
}));
vi.mock('../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackCapability: vi.fn(),
}));

const family = {
  id: 'family',
  name: 'Family',
  isStarting: true,
};
const vault = {
  id: 'vault',
  name: 'The Vault',
  isStarting: false,
};

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function View() {
  const location = useLocation();
  const cache = useQueryClient();
  return (
    <>
      <AppLayout />
      <button
        type="button"
        onClick={() =>
          cache.setQueryData(
            [
              'private',
            ],
            'old title',
          )
        }
      >
        Remember
      </button>
      <output>
        {activeLibrary()?.id} {location.pathname}{' '}
        {cache.getQueryData<string>([
          'private',
        ])}
      </output>
    </>
  );
}

function open(items: LibraryChoice[], hasMembership = items.length > 0, firstPage?: Response) {
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        serverInstanceId: 'server',
        hasMembership,
        choices: {
          items,
          hasNextPage: false,
        },
      }),
    ),
  );
  if (firstPage) vi.mocked(fetch).mockResolvedValueOnce(firstPage);
  render(
    <LibrarySession accountId="player">
      <View />
    </LibrarySession>,
    {
      auth: {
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
      },
      routerOptions: {
        initialEntries: [
          '/collections',
        ],
      },
    },
  );
}

function openAccount() {
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Account',
    }),
  );
}

async function openSwitcher() {
  openAccount();
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Switch library, current library Family',
    }),
  );
}

it('enters the sole library without a switcher and records even an automatic entry', async () => {
  open([
    family,
  ]);
  expect(await screen.findByText('family /collections')).toBeInTheDocument();
  expect(
    screen.getByRole('button', {
      name: 'Search games',
    }),
  ).toBeInTheDocument();
  openAccount();
  expect(
    await screen.findByRole('menuitem', {
      name: 'Play history',
    }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('menuitem', {
      name: /Switch library/,
    }),
  ).toBeNull();
  expect(sessionStorage.getItem('romd.library.server.player')).toBe('family');
});

it('switches at Home with a separate query cache and remembers the choice', async () => {
  open([
    family,
    vault,
  ]);
  fireEvent.click(await screen.findByText('Remember'));
  expect(
    screen.queryByRole('button', {
      name: /Switch library/,
    }),
  ).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Search Family',
    }),
  ).toBeInTheDocument();
  await openSwitcher();
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'The Vault',
    }),
  );
  expect(await screen.findByText('vault /')).toBeInTheDocument();
  expect(screen.queryByText(/old title/)).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Search The Vault',
    }),
  ).toBeInTheDocument();
  expect(sessionStorage.getItem('romd.library.server.player')).toBe('vault');
});

it('focuses the current library and goes back to the same account row without navigating', async () => {
  open([
    family,
    vault,
  ]);
  await screen.findByText('family /collections');
  await openSwitcher();
  const current = await screen.findByRole('menuitem', {
    name: 'Family',
    current: true,
  });
  expect(current).toHaveFocus();
  expect(
    screen.queryByRole('menuitem', {
      name: 'Play history',
    }),
  ).toBeNull();
  fireEvent.keyDown(current, {
    key: 'Escape',
  });
  const row = await screen.findByRole('menuitem', {
    name: /Switch library, current library Family/,
  });
  expect(row).toHaveFocus();
  fireEvent.keyDown(row, {
    key: 'ArrowRight',
  });
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Back to account',
    }),
  );
  expect(
    screen.getByRole('menuitem', {
      name: /Switch library/,
    }),
  ).toHaveFocus();
  expect(screen.getByText('family /collections')).toBeInTheDocument();
});

it('keeps focus in the chooser when more libraries arrive', async () => {
  const firstPage = () =>
    Response.json({
      serverInstanceId: 'server',
      hasMembership: true,
      choices: {
        items: [
          family,
          vault,
        ],
        hasNextPage: true,
        nextCursor: 'next',
      },
    });
  open(
    [
      {
        ...vault,
        id: 'third',
        name: 'Household',
      },
    ],
    true,
    firstPage(),
  );
  await screen.findByText('family /collections');
  vi.mocked(fetch).mockResolvedValueOnce(firstPage());
  await openSwitcher();
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'More libraries',
    }),
  );
  expect(
    await screen.findByRole('menuitem', {
      name: 'Household',
    }),
  ).toHaveFocus();
  expect(screen.getByText('family /collections')).toBeInTheDocument();
});

it('requires explicit entry after loss of access even when only one broader library remains', async () => {
  rememberChoice('romd.library.server.player', 'family');
  open([
    vault,
  ]);
  const confirm = await screen.findByRole('button', {
    name: 'Open The Vault',
  });
  expect(screen.queryByText('Remember')).toBeNull();
  fireEvent.click(confirm);
  expect(await screen.findByText('vault /')).toBeInTheDocument();
});

it.each([
  [
    false,
    'No library access',
  ],
  [
    true,
    'Waiting for publication',
  ],
] as const)('explains an empty directory (membership %s)', async (membership, label) => {
  open([], membership);
  expect(
    await screen.findByRole('heading', {
      name: label,
    }),
  ).toBeInTheDocument();
  expect(screen.queryByText('Remember')).toBeNull();
  expect(
    screen.getByRole('link', {
      name: 'Password & sessions',
    }),
  ).toHaveAttribute('href', '/account');
  expect(
    screen.getByRole('link', {
      name: 'Connections',
    }),
  ).toHaveAttribute('href', '/connections');
  expect(
    screen.getByRole('button', {
      name: 'Sign out',
    }),
  ).toBeInTheDocument();
});

it('checks subsequent membership pages before deciding a saved library was withdrawn', async () => {
  rememberChoice('romd.library.server.player', 'vault');
  open(
    [
      vault,
    ],
    true,
    Response.json({
      serverInstanceId: 'server',
      hasMembership: true,
      choices: {
        items: [
          family,
        ],
        hasNextPage: true,
        nextCursor: 'next',
      },
    }),
  );
  expect(await screen.findByText('vault /collections')).toBeInTheDocument();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(
        ([request]) => request instanceof Request && request.url.includes('cursor=next'),
      ),
  ).toBe(true);
  expect(screen.queryByText('Your previous library is no longer available.')).toBeNull();
});
