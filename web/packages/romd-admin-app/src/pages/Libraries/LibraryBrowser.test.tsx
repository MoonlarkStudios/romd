import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { LibraryWorkspace } from './LibraryWorkspace';

const api = vi.hoisted(() => ({
  browseLibraryTitles: vi.fn(),
  countLibraryTitles: vi.fn(),
  getLibrary: vi.fn(),
  listLibraries: vi.fn(),
  listCollections: vi.fn(),
  previewLibraryConfiguration: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async (original) => ({
  ...(await original<typeof import('@romd/admin-api-client')>()),
  ...api,
}));
vi.mock('../../hooks/api/useManagedSystems', () => ({
  useManagedSystems: () => ({
    data: [
      {
        key: 'snes',
        enabled: true,
        name: 'Super Nintendo',
        shortName: 'SNES',
      },
    ],
  }),
}));
vi.mock('../../hooks/api/useLibraryExperience', () => ({
  useLibraryAttachments: () => ({
    data: [
      {
        collectionId: 'night',
        name: 'Family Night',
        visibleCount: 128,
        isFeatured: true,
      },
    ],
  }),
}));
function result(name = 'G00001', nextCursor: string | null = null) {
  return {
    data: {
      name: 'Household',
      publishedAt: '2026-01-01',
      observationId: 'live',
      shelvesByTitle: {
        a: [
          'night',
        ],
      },
      titles: {
        items: [
          {
            name,
            id: 'a',
            platformName: 'SNES',
            isPlayable: true,
            attachedCollectionCount: 1,
          },
        ],
        nextCursor,
        hasNextPage: !!nextCursor,
      },
    },
  };
}
function open(search = '') {
  render(
    <Routes>
      <Route
        path="/libraries/:libraryId"
        element={<LibraryWorkspace />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          `/libraries/home?q=House&status=unpublished${search}`,
        ],
      },
    },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  api.browseLibraryTitles.mockResolvedValue(result());
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 222,
    },
  });
});
it('shows the first Live page before counts and keeps directory filters separate from game search', async () => {
  const count = Promise.withResolvers<unknown>();
  api.countLibraryTitles.mockReturnValue(count.promise);
  open('&systemKey=snes&genre=Racing');
  expect(
    await screen.findByRole('link', {
      name: 'G00001',
    }),
  ).toBeVisible();
  expect(
    screen.getByRole('link', {
      name: 'All libraries',
    }),
  ).toHaveAttribute('href', '/libraries?q=House&status=unpublished');
  expect(
    screen
      .getByRole('link', {
        name: 'Edit game access',
      })
      .getAttribute('href'),
  ).toContain('tab=games');
  const request = api.browseLibraryTitles.mock.calls[0][0];
  expect(request.path.libraryId).toBe('home');
  expect(request.query).toMatchObject({
    systemKey: 'snes',
    genre: 'Racing',
    query: undefined,
    limit: 48,
    order: 'Name',
  });
  expect(api.countLibraryTitles.mock.calls[0][0].query).toMatchObject({
    systemKey: 'snes',
    genre: 'Racing',
  });
  await act(async () =>
    count.resolve({
      data: {
        observationId: 'live',
        count: 222,
      },
    }),
  );
  expect(await screen.findByText('1–1 of 222')).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Preview G00001',
    }),
  );
  expect(
    await screen.findByRole('link', {
      name: 'View releases',
    }),
  ).toHaveAttribute('href', '/titles/a/releases');
  expect(screen.getByRole('complementary')).toHaveTextContent('Family Night');
  fireEvent.keyDown(document, {
    key: 'Escape',
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Remove Racing',
    }),
  );
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query.genre).toBeUndefined(),
  );
  for (const fn of [
    api.getLibrary,
    api.listLibraries,
    api.listCollections,
    api.previewLibraryConfiguration,
  ])
    expect(fn).not.toHaveBeenCalled();
});
it('bounds results to one page and remembers shelf layout independently of Catalog', async () => {
  localStorage.setItem('romd-catalog-view', '"grid"');
  api.browseLibraryTitles
    .mockResolvedValueOnce(result('A', 'second'))
    .mockResolvedValueOnce(result('B'));
  open();
  const table = await screen.findByRole('table', {
    name: 'Library games',
  });
  expect(within(table).getByText('A')).toBeVisible();
  fireEvent.click(
    screen.getAllByRole('button', {
      name: 'Next page',
    })[0],
  );
  expect(await screen.findByText('B')).toBeVisible();
  expect(screen.queryByText('A')).toBeNull();
  expect(api.browseLibraryTitles.mock.calls[1][0].query.cursor).toBe('second');
  fireEvent.click(
    screen.getByRole('button', {
      name: /Family Night/,
    }),
  );
  expect(await screen.findByTestId('catalog-grid')).toBeVisible();
  expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
    cursor: undefined,
    collectionId: 'night',
    order: 'Shelf',
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: 'List view',
    }),
  );
  expect(
    screen.getByRole('table', {
      name: 'Library games',
    }),
  ).toBeVisible();
  expect(localStorage.getItem('romd-catalog-view')).toBe('"grid"');
  fireEvent.click(screen.getByLabelText('Also on other shelves'));
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
      collectionId: 'night',
      coverage: 'Multiple',
      order: 'Shelf',
    }),
  );
  expect(
    screen
      .getByRole('link', {
        name: 'Edit game access',
      })
      .getAttribute('href'),
  ).toContain('layout=list');
});
it('accepts abbreviated systems and ignores results from a superseded game search', async () => {
  const slow = Promise.withResolvers<unknown>();
  api.browseLibraryTitles.mockImplementation(({ query }) =>
    query.query === 'early' ? slow.promise : Promise.resolve(result(query.query ?? 'Original')),
  );
  open('&layout=grid');
  expect(await screen.findByTestId('catalog-grid')).toBeVisible();
  const system = screen.getByRole('combobox', {
    name: 'System',
  });
  fireEvent.change(system, {
    target: {
      value: 'snes',
    },
  });
  fireEvent.click(await screen.findByText('Super Nintendo'));
  const search = screen.getByRole('textbox', {
    name: 'Search games',
  });
  fireEvent.change(search, {
    target: {
      value: 'early',
    },
  });
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
      systemKey: 'snes',
      query: 'early',
    }),
  );
  const signal = api.browseLibraryTitles.mock.calls.at(-1)?.[0].signal;
  fireEvent.change(search, {
    target: {
      value: 'current',
    },
  });
  expect(
    await screen.findByRole('link', {
      name: 'current',
    }),
  ).toBeVisible();
  expect(signal.aborted).toBe(true);
  await act(async () => slow.resolve(result('earlier result')));
  expect(screen.queryByText('earlier result')).toBeNull();
  expect(
    screen.getByRole('link', {
      name: 'current',
    }),
  ).toBeVisible();
});
it('restarts an expired continuation once, hides mismatched counts and offers a manual retry', async () => {
  api.browseLibraryTitles.mockResolvedValueOnce({
    error: {
      errorCode: 'Libraries.BrowseExpired',
    },
  });
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'stale',
      count: 999,
    },
  });
  open('&after=stale&genre=Racing');
  await waitFor(() => expect(api.browseLibraryTitles).toHaveBeenCalledTimes(2));
  expect(api.browseLibraryTitles.mock.calls[1][0].query).toMatchObject({
    cursor: undefined,
    genre: 'Racing',
  });
  const retry = await screen.findByRole('button', {
    name: 'Refresh games',
  });
  expect(screen.queryByText(/999/)).toBeNull();
  expect(screen.queryByText('G00001')).toBeNull();
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 222,
    },
  });
  fireEvent.click(retry);
  expect(await screen.findByText('G00001')).toBeVisible();
  expect(api.browseLibraryTitles).toHaveBeenCalledTimes(3);
});
