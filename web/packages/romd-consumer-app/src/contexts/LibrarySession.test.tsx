import type { LibraryChoice } from '@romd/consumer-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { activeLibrary, rememberChoice } from '../api/librarySelection';
import { LibrarySwitcher } from '../components/layout/LibrarySwitcher';
import { render } from '../test/utils/render';
import { LibrarySession } from './LibrarySession';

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
      <LibrarySwitcher />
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
      routerOptions: {
        initialEntries: [
          '/collections',
        ],
      },
    },
  );
}

it('enters the sole library without a switcher and records even an automatic entry', async () => {
  open([
    family,
  ]);
  expect(await screen.findByText('family /collections')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', {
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
  fireEvent.click(
    screen.getByRole('button', {
      name: /Switch library/,
    }),
  );
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'The Vault',
    }),
  );
  expect(await screen.findByText('vault /')).toBeInTheDocument();
  expect(screen.queryByText(/old title/)).toBeNull();
  expect(sessionStorage.getItem('romd.library.server.player')).toBe('vault');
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
