import { getRomStats, listDats, listRoms } from '@romd/admin-api-client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { LegacyRomRedirect, Roms } from './index';

vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getRomStats: vi.fn(),
  listRoms: vi.fn(),
  listDats: vi.fn(),
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    canUploadRoms: true,
  }),
}));
vi.mock('../Inbox', () => ({
  Inbox: () => <div>Attention queue</div>,
}));
vi.mock('../Import', () => ({
  ImportPage: () => <div>Import session</div>,
}));
const result = (data: unknown) =>
  ({
    data,
  }) as never;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getRomStats).mockResolvedValue(
    result({
      unidentifiedCount: 2,
      unroutedCount: 5,
    }),
  );
  vi.mocked(listDats).mockResolvedValue(
    result({
      items: [],
      nextCursor: null,
      hasNextPage: false,
    }),
  );
  vi.mocked(listRoms).mockImplementation(async (options) =>
    result({
      items: [
        {
          id: options?.query?.cursor ? 'two' : 'one',
          originalFilename: options?.query?.query ? 'Mario.sfc' : 'Game.sfc',
          size: '100',
          status: 'Cataloged',
          sha1: 'hash',
        },
      ],
      hasNextPage: !options?.query?.cursor && !options?.query?.query,
      nextCursor: 'next',
    }),
  );
});
it('starts with attention and opens inventory only on demand', async () => {
  render(<Roms />);
  expect(screen.getByText('Attention queue')).toBeInTheDocument();
  expect(listRoms).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('tab', {
      name: 'All files',
    }),
  );
  expect(
    await screen.findByRole('link', {
      name: 'Game.sfc',
    }),
  ).toHaveAttribute('href', '/roms/one?tab=all');
  expect(
    screen.getByRole('link', {
      name: 'Import ROMs',
    }),
  ).toHaveAttribute('href', '/roms/import?tab=all');
});
it.each([
  'unidentified',
  'unrouted',
])('opens deep links for %s files directly and counts only affected files', async (status) => {
  render(<Roms />, {
    routerOptions: {
      initialEntries: [
        `/roms?status=${status}`,
      ],
    },
  });
  expect(await screen.findByLabelText('7 files need attention')).toBeVisible();
  expect(
    screen.getByRole('tab', {
      name: 'All files',
    }),
  ).toHaveAttribute('aria-selected', 'true');
  expect(listRoms).toHaveBeenCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({
        status,
      }),
    }),
  );
  expect(screen.queryByText('Attention queue')).not.toBeInTheDocument();
});

it('keeps All files active when clearing a direct filter', async () => {
  render(<Roms />, {
    routerOptions: {
      initialEntries: [
        '/roms?status=unrouted',
      ],
    },
  });
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Clear filters',
    }),
  );
  expect(
    screen.getByRole('tab', {
      name: 'All files',
    }),
  ).toHaveAttribute('aria-selected', 'true');
  expect(listRoms).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({
        status: undefined,
      }),
    }),
  );
});
it('returns to the file that prompted a DAT upload and preserves its list filters', () => {
  render(<Roms importing />, {
    routerOptions: {
      initialEntries: [
        '/roms/import?tab=all&status=unidentified&q=game&fromFile=one&job=123',
      ],
    },
  });
  expect(
    screen.getByRole('link', {
      name: 'Back to file',
    }),
  ).toHaveAttribute('href', '/roms/one?tab=all&status=unidentified&q=game');
});

it('returns to the original system tab without leaking upload parameters', async () => {
  render(<Roms importing />, {
    routerOptions: {
      initialEntries: [
        '/roms/import?systemKey=snes&systemTab=sources&job=old',
      ],
    },
  });
  expect(
    screen.getByRole('link', {
      name: 'Back to system',
    }),
  ).toHaveAttribute('href', '/systems/snes?tab=sources');
});

it('shows lowercase API statuses correctly in file details', async () => {
  vi.mocked(listRoms).mockResolvedValue(
    result({
      items: [
        {
          id: 'one',
          originalFilename: 'Game.sfc',
          size: '100',
          status: 'cataloged',
          sha1: 'hash',
        },
      ],
      hasNextPage: false,
    }),
  );
  render(<Roms />, {
    routerOptions: {
      initialEntries: [
        '/roms?tab=all',
      ],
    },
  });
  expect(
    await screen.findByRole('link', {
      name: 'Game.sfc',
    }),
  ).toHaveAttribute('href', '/roms/one?tab=all');
  expect(
    within(
      screen.getByRole('table', {
        name: 'ROM files',
      }),
    ).getByText('Cataloged'),
  ).toBeInTheDocument();
});
it('searches on the server and resets pagination when the filename changes', async () => {
  render(<Roms />, {
    routerOptions: {
      initialEntries: [
        '/roms?tab=all',
      ],
    },
  });
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Load more files',
    }),
  );
  await waitFor(() =>
    expect(listRoms).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          cursor: 'next',
        }),
      }),
    ),
  );
  await userEvent.type(
    screen.getByRole('textbox', {
      name: 'Search ROM filenames',
    }),
    'Mario',
  );
  expect(
    await screen.findByRole('link', {
      name: 'Mario.sfc',
    }),
  ).toBeInTheDocument();
  expect(listRoms).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({
        cursor: undefined,
        query: 'Mario',
      }),
      signal: expect.any(AbortSignal),
    }),
  );
});
function Location() {
  const location = useLocation();
  return (
    <div>
      {location.pathname}
      {location.search}
    </div>
  );
}
it.each([
  [
    '/import?q=test',
    '/roms/import?q=test',
    true,
  ],
  [
    '/inbox?q=test',
    '/roms?q=test&tab=attention',
    false,
  ],
])('redirects %s while preserving query context', (from, to, importing) => {
  render(
    <Routes>
      <Route
        path={importing ? '/import' : '/inbox'}
        element={<LegacyRomRedirect importing={Boolean(importing)} />}
      />
      <Route
        path="/roms/*"
        element={<Location />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          String(from),
        ],
      },
    },
  );
  expect(screen.getByText(String(to))).toBeInTheDocument();
});
