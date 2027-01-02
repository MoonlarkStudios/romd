import { MantineProvider } from '@mantine/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { Catalog } from '../Catalog';
import { AddTo } from './AddTo';
import { BulkAddTo } from './BulkAddTo';
import { LibraryPicks } from './LibraryPicks';

const api = vi.hoisted(() => ({
  captureCatalogGames: vi.fn(),
  listCollections: vi.fn(),
  listLibraries: vi.fn(),
  listCollectionPicks: vi.fn(),
  listLibraryPicks: vi.fn(),
  previewGameSelection: vi.fn(),
  applyGameSelection: vi.fn(),
  listCatalogTitles: vi.fn(),
  getCatalogStats: vi.fn(),
  listAdminSystems: vi.fn(),
  replaceTitleTracking: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  canManageUsers: true,
  canManageTitles: true,
  hasRole: () => true,
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => permissions,
}));
vi.mock('../../hooks/api/useManagedSystems', () => ({
  useManagedSystems: () => ({
    data: [],
  }),
}));
vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  ...api,
}));

const game = {
  name: 'Midnight Racer',
  id: 'racer',
  systemKey: 'snes',
  isTracked: false,
};
const night = {
  id: 'night',
  name: 'Family Night',
  behavior: 'Curated',
  itemCount: 5,
};
const draft = {
  id: 'family',
  name: 'Family',
  configurationState: 'Valid',
  configuration: {
    titleSelectionMode: 'Builder',
  },
  publishedGameCount: 48,
};
const audience = {
  name: 'Family',
  id: 'family',
  isSource: true,
  isShelf: true,
  shelfAdditions: 1,
  draftGains: 0,
  draftLosses: 0,
  gainsVsLive: 0,
  lossesVsLive: 0,
  outcomes: [
    {
      reason: 'AlreadyIncluded',
      count: 1,
    },
  ],
};
function picks(
  flags: Partial<{
    isSkipped: boolean;
    isAutomatic: boolean;
    isPicked: boolean;
    isExcluded: boolean;
  }> = {},
  behavior = 'Curated',
) {
  return {
    data: {
      revision: 'membership',
      name: night.name,
      collectionBehavior: behavior,
      matchCount: 1,
      availableCount: 1,
      rules: [],
      pickedCount: 5,
      titles: finalPage([
        {
          ...game,
          system: {
            name: 'SNES',
            compactLabel: 'SNES',
          },
          ...flags,
        },
      ]),
    },
  };
}
function preview(key = 'approved') {
  return {
    data: {
      reviewKey: key,
      addCount: 1,
      items: finalPage([
        {
          ...game,
          system: {
            key: 'snes',
            name: 'Super Nintendo',
            compactLabel: 'SNES',
          },
        },
      ]),
      audiences: [
        audience,
      ],
    },
  };
}
function openBulk(canKeepUpdated = true, count = 223, query?: string) {
  const onSaved = vi.fn();
  render(
    <MantineProvider env="test">
      <BulkAddTo
        games={[]}
        scope={{
          systemKey: 'snes',
          genre: 'Racing',
          tracked: canKeepUpdated ? 'all' : 'tracked',
          query,
        }}
        capture={{
          matchKey: 'observed',
          count,
          canKeepUpdated,
          reason: canKeepUpdated
            ? null
            : query
              ? 'Clear the title search to keep this selection updated.'
              : 'Choose All titles to keep this selection updated.',
        }}
        exceptions={[
          game,
        ]}
        onSaved={onSaved}
        onRecapture={vi.fn()}
        onClose={vi.fn()}
      />
    </MantineProvider>,
  );
  return onSaved;
}

function open() {
  const close = vi.fn();
  render(
    <MantineProvider env="test">
      <AddTo
        game={game}
        onClose={close}
      />
    </MantineProvider>,
  );
  return close;
}
function button(name: RegExp | string) {
  return screen.getByRole('button', {
    name,
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  permissions.canManageUsers = true;
  api.listAdminSystems.mockResolvedValue({
    data: finalPage([]),
  });
  api.listCatalogTitles.mockResolvedValue({
    data: finalPage([
      game,
    ]),
  });
  api.getCatalogStats.mockResolvedValue({
    data: {
      totalCount: 1,
    },
  });
  api.listCollections.mockResolvedValue({
    data: finalPage([
      night,
      {
        id: 'system',
        name: 'All systems',
        isSystem: true,
      },
    ]),
  });
  api.listLibraries.mockResolvedValue({
    data: finalPage([
      draft,
    ]),
  });
  api.listCollectionPicks.mockResolvedValue(picks());
  api.listLibraryPicks.mockResolvedValue({
    data: {
      ...picks().data,
      name: 'Family',
    },
  });
  api.previewGameSelection.mockResolvedValue(preview());
  api.applyGameSelection.mockResolvedValue({
    data: {
      pickedCount: 6,
    },
  });
});

it('sends a filter and off-page skips, and retries a Dynamic creation with its original receipt', async () => {
  const onSaved = openBulk();
  expect(screen.getByText('222 selected · 1 skipped')).toBeInTheDocument();
  expect(screen.queryByText(/Make a library exception/)).toBeNull();
  expect(api.listLibraries).not.toHaveBeenCalled();
  fireEvent.click(button('Review skipped'));
  fireEvent.click(button('Restore skipped Midnight Racer'));
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'SNES Racers',
    },
  });
  fireEvent.click(screen.getByLabelText('Dynamic'));
  const base = preview().data;
  api.previewGameSelection.mockResolvedValue({
    data: {
      ...base,
      catalog: {
        destination: 'SNES Racers',
        alreadyPicked: 0,
        automatic: 0,
        blocked: 0,
      },
      audiences: [],
      addCount: 223,
    },
  });
  fireEvent.click(button('Review collection'));
  expect(await screen.findByText('+223 games')).toBeInTheDocument();
  api.previewGameSelection.mockResolvedValue({
    data: {
      ...base,
      catalog: {
        destination: 'SNES Racers',
        alreadyPicked: 0,
        automatic: 0,
        blocked: 0,
      },
      audiences: [],
      addCount: 222,
      reviewKey: 'after-skip',
    },
  });
  fireEvent.click(button('Skip Midnight Racer'));
  expect(await screen.findByText('+222 games')).toBeInTheDocument();
  api.applyGameSelection.mockRejectedValueOnce(new Error('Lost response')).mockResolvedValueOnce({
    data: {
      sourceCollectionId: 'racers',
    },
  });
  fireEvent.click(button('Create collection'));
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Retry save',
    }),
  );
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const first = api.applyGameSelection.mock.calls[0][0];
  expect(first.body).toEqual({
    selection: null,
    reviewKey: 'after-skip',
    catalog: {
      target: 'Collection',
      titles: [],
      except: [
        'racer',
      ],
      scope: {
        systemKey: 'snes',
        genre: 'Racing',
        tracked: 'all',
      },
      matchKey: 'observed',
      create: {
        name: 'SNES Racers',
        behavior: 'Smart',
        keepUpdated: true,
        requestId: expect.any(String),
      },
    },
  });
  expect(api.applyGameSelection.mock.calls[1][0]).toEqual(first);
});

it.each([
  270,
  1200,
])('locks a large save immediately and only shows progress while waiting (%i ms)', async (duration) => {
  const onSaved = openBulk(true, 30001);
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'Racers',
    },
  });
  fireEvent.click(screen.getByLabelText('Dynamic'));
  api.previewGameSelection.mockResolvedValueOnce({
    data: {
      ...preview().data,
      addCount: 30000,
      audiences: [],
      catalog: {
        destination: 'Racers',
        alreadyPicked: 0,
        automatic: 0,
        blocked: 0,
      },
    },
  });
  const response = Promise.withResolvers<unknown>();
  api.applyGameSelection.mockReturnValueOnce(response.promise);
  fireEvent.click(button('Review collection'));
  const count = (30000).toLocaleString();
  await screen.findByText(`+${count} games`);
  const create = button('Create collection');
  const message = `Creating Dynamic collection with ${count} games…`;
  vi.useFakeTimers();
  try {
    fireEvent.click(create);
    expect(create).toBeDisabled();
    expect(create).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(create);
    await act(() => vi.advanceTimersByTimeAsync(270));
    expect(api.applyGameSelection).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveAttribute('data-loading');
    expect(screen.queryByText(message)).toBeNull();
    if (duration > 270) {
      await act(() => vi.advanceTimersByTimeAsync(80));
      expect(create).toHaveAttribute('data-loading');
      expect(screen.queryByText(message)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(duration - 350));
      expect(screen.getByText(message)).toBeVisible();
    }
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => {
      response.resolve({
        data: {
          sourceCollectionId: 'racers',
        },
      });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(create).not.toHaveAttribute('data-loading');
    expect(screen.queryByText(message)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps title searches one-time and lets the curator cancel before writing', () => {
  openBulk(false, 223, 'race');
  fireEvent.click(button('New collection'));
  expect(screen.getByText('Curated · Add once')).toBeVisible();
  expect(screen.getByText('Clear the title search to keep this selection updated.')).toBeVisible();
  expect(screen.queryByRole('radio')).toBeNull();
  fireEvent.click(button('Change destination'));
  expect(api.captureCatalogGames).not.toHaveBeenCalled();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('only expands a tracked selection on explicit Dynamic choice, preserving the exact selection separately', async () => {
  const fresh = Promise.withResolvers<unknown>();
  api.captureCatalogGames.mockReturnValueOnce(fresh.promise);
  openBulk(false);
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'Racing',
    },
  });
  expect(screen.getByLabelText('Curated')).toBeChecked();
  expect(api.captureCatalogGames).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Dynamic'));
  expect(button('Review collection')).toBeDisabled();
  expect(api.previewGameSelection).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(api.captureCatalogGames).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          scope: {
            tracked: 'all',
            systemKey: 'snes',
            genre: 'Racing',
          },
        },
      }),
    ),
  );
  fresh.resolve({
    data: {
      matchKey: 'wider',
      count: 251,
      canKeepUpdated: true,
    },
  });
  expect(await screen.findByText('250 selected · 1 skipped')).toBeVisible();
  expect(screen.getByText('All titles · SNES · Racing')).toBeVisible();
  fireEvent.click(button('Review collection'));
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalled());
  expect(api.previewGameSelection.mock.calls[0][0].body.catalog).toMatchObject({
    create: {
      name: 'Racing',
      behavior: 'Smart',
      keepUpdated: true,
    },
    matchKey: 'wider',
    scope: {
      tracked: 'all',
      systemKey: 'snes',
      genre: 'Racing',
    },
    except: [
      'racer',
    ],
  });
  fireEvent.click(button('Edit collection'));
  fireEvent.click(button('Review skipped'));
  fireEvent.click(button('Restore skipped Midnight Racer'));
  expect(screen.getByText('251 selected')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Curated'));
  expect(screen.getByText('222 selected · 1 skipped')).toBeVisible();
  expect(screen.getByLabelText(/Collection name/)).toHaveValue('Racing');
  fireEvent.click(button('Review collection'));
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalledTimes(2));
  expect(api.previewGameSelection.mock.calls[1][0].body.catalog).toMatchObject({
    create: {
      name: 'Racing',
      behavior: 'Curated',
      keepUpdated: false,
    },
    matchKey: 'observed',
    scope: {
      tracked: 'tracked',
    },
    except: [
      'racer',
    ],
  });
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('does not allow preview or creation after an ineligible All titles recheck', async () => {
  api.captureCatalogGames.mockResolvedValue({
    data: {
      count: 230,
      matchKey: 'restricted',
      canKeepUpdated: false,
      reason: 'This filter is unavailable.',
    },
  });
  openBulk(false);
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'Race',
    },
  });
  fireEvent.click(screen.getByLabelText('Dynamic'));
  expect(await screen.findByText('This filter is unavailable.')).toBeVisible();
  expect(button('Review collection')).toBeDisabled();
  const form = screen.getByLabelText(/Collection name/).closest('form');
  if (!form) throw new Error('Missing collection form');
  fireEvent.submit(form);
  expect(api.previewGameSelection).not.toHaveBeenCalled();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('keeps suggestions an opt-in Curated choice', async () => {
  openBulk();
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'Review later',
    },
  });
  fireEvent.click(screen.getByLabelText('Keep this filter for suggestions'));
  expect(screen.getByLabelText('Curated')).toBeChecked();
  fireEvent.click(button('Review collection'));
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalled());
  expect(api.previewGameSelection.mock.calls[0][0].body.catalog.create).toMatchObject({
    keepUpdated: true,
    behavior: 'Curated',
  });
});

it('starts a fixed collection from one game without opening a second picker', async () => {
  open();
  fireEvent.click(button('New collection'));
  fireEvent.change(screen.getByLabelText(/Collection name/), {
    target: {
      value: 'One racer',
    },
  });
  fireEvent.click(button('Review collection'));
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalled());
  expect(api.previewGameSelection.mock.calls[0][0].body.catalog).toMatchObject({
    titles: [
      'racer',
    ],
    except: [],
    create: {
      behavior: 'Curated',
      keepUpdated: false,
      name: 'One racer',
    },
  });
});

it.each([
  'list',
  'grid',
])('adds one untracked game from Catalog %s without changing tracking selection', async (view) => {
  localStorage.setItem('romd-catalog-view', JSON.stringify(view));
  render(
    <MantineProvider env="test">
      <Catalog />
    </MantineProvider>,
    {
      routerOptions: {
        initialEntries: [
          '/catalog?view=all',
        ],
      },
    },
  );
  const checkbox = await screen.findByLabelText('Select Midnight Racer');
  fireEvent.click(checkbox);
  fireEvent.click(button('Actions for Midnight Racer'));
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Add to…',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('Family Night')).toBeVisible();
  expect(button(/All systems/)).toBeDisabled();
  expect(api.listLibraryPicks).not.toHaveBeenCalled();
  expect(api.listCollectionPicks).not.toHaveBeenCalled();
  expect(api.listLibraries).not.toHaveBeenCalled();
  fireEvent.click(button(/Family Night/));
  expect(await dialog.findByText('Appears on the shelf after publication')).toBeVisible();
  expect(dialog.getByText('Already in draft')).toBeVisible();
  fireEvent.click(button('Add game'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(checkbox).toBeChecked();
  expect(button('Actions for Midnight Racer')).toHaveFocus();
  expect(api.replaceTitleTracking).not.toHaveBeenCalled();
  expect(api.listCollectionPicks.mock.calls[0][0].query).toEqual({
    scope: 'Inspect',
    titleId: 'racer',
    limit: 1,
  });
  expect(api.applyGameSelection).toHaveBeenCalledTimes(1);
  expect(api.applyGameSelection.mock.calls[0][0].body).toEqual({
    selection: api.previewGameSelection.mock.calls[0][0].body.selection,
    reviewKey: 'approved',
  });
});

it('paginates collections, searches collections and can cancel without writing', async () => {
  api.listCollections.mockResolvedValueOnce({
    data: finalPage({
      items: [
        night,
      ],
      nextCursor: 'more',
    }),
  });
  const close = open();
  fireEvent.click(await screen.findByText('More collections'));
  await waitFor(() => expect(api.listCollections.mock.calls[1][0].query.cursor).toBe('more'));
  fireEvent.change(screen.getByLabelText('Search collections'), {
    target: {
      value: 'Night',
    },
  });
  await waitFor(() => expect(api.listCollections.mock.calls.at(-1)?.[0].query.query).toBe('Night'));
  expect(api.listCollections.mock.calls.at(-1)?.[0].query.cursor).toBeUndefined();
  fireEvent.click(await screen.findByText('Family Night'));
  await screen.findByText('Add game');
  fireEvent.click(button('Change destination'));
  expect(screen.getByLabelText('Search collections')).toHaveValue('Night');
  fireEvent.click(button('Cancel'));
  expect(close).toHaveBeenCalled();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('pins a Dynamic match and requires fresh inspection after a stale review', async () => {
  api.listCollectionPicks.mockResolvedValue(
    picks(
      {
        isAutomatic: true,
        isPicked: true,
      },
      'Smart',
    ),
  );
  api.applyGameSelection.mockResolvedValueOnce({
    error: {
      detail: 'Changed',
    },
    response: {
      status: 409,
    },
  });
  open();
  fireEvent.click(await screen.findByText('Family Night'));
  await screen.findByText('Dynamic');
  fireEvent.click(button('Pin to keep'));
  await screen.findByText('Review required');
  expect(api.applyGameSelection.mock.calls[0][0].body.selection).toMatchObject({
    add: [],
    rules: {
      pin: [
        'racer',
      ],
      skip: [],
    },
  });
  api.listCollectionPicks.mockResolvedValue(
    picks(
      {
        isPicked: true,
      },
      'Smart',
    ),
  );
  fireEvent.click(button('Review again'));
  await screen.findByText('Already handpicked');
  expect(screen.queryByText('Pin to keep')).toBeNull();
  expect(api.applyGameSelection).toHaveBeenCalledTimes(1);
  expect(api.previewGameSelection).toHaveBeenCalledTimes(1);
});

it('ignores delayed review after switching to an excluded library game and shows rating impact', async () => {
  let finish: (value: ReturnType<typeof preview>) => void = () => {};
  api.previewGameSelection
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({
      data: {
        ...preview('library').data,
        audiences: [
          {
            ...audience,
            isShelf: false,
            exceptions: [
              {
                id: 'racer',
                name: 'Midnight Racer',
                minimumAge: 12,
                maximumAge: 7,
                reasons: [
                  'ContentRating',
                ],
              },
            ],
            outcomes: [
              {
                reason: 'NewlyIncluded',
                count: 1,
              },
            ],
          },
        ],
      },
    });
  api.listLibraryPicks.mockResolvedValue({
    data: {
      ...picks({
        isExcluded: true,
        isSkipped: true,
      }).data,
      name: 'Family',
    },
  });
  const close = open();
  fireEvent.click(await screen.findByText('Family Night'));
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalledTimes(1));
  fireEvent.click(button('Change destination'));
  fireEvent.click(button('Make a library exception…'));
  fireEvent.click(await screen.findByText('Family'));
  expect(api.listLibraries.mock.calls[0][0].query).toMatchObject({
    setupOnly: true,
    limit: 6,
  });
  await screen.findByText(/Rated 12\+.*limit is 7/);
  finish(preview('stale'));
  fireEvent.click(button('Allow in Family'));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(api.applyGameSelection.mock.calls[0][0].body).toMatchObject({
    reviewKey: 'library',
    selection: {
      target: 'Library',
      targetId: 'family',
      add: [
        'racer',
      ],
      rules: {
        restore: [
          'racer',
        ],
        clearExclusion: [
          'racer',
        ],
      },
    },
  });
});

it('refuses an individual exception that the rating policy cannot override', async () => {
  api.previewGameSelection.mockResolvedValue({
    data: {
      ...preview().data,
      audiences: [
        {
          ...audience,
          isShelf: false,
          exceptions: [
            {
              ...game,
              reasons: [
                'RefusedClassification',
              ],
            },
          ],
          outcomes: [
            {
              reason: 'RefusedClassification',
              count: 1,
            },
          ],
        },
      ],
    },
  });
  open();
  fireEvent.click(button('Make a library exception…'));
  fireEvent.click(await screen.findByText('Family'));
  expect(await screen.findByText(/Cannot allow games with a refused classification/)).toBeVisible();
  expect(button('Allow in Family')).toBeDisabled();
  expect(screen.queryByText('Bypasses audience limits')).toBeNull();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('does not blindly replay an unacknowledged save', async () => {
  api.applyGameSelection.mockRejectedValueOnce(new Error('Disconnected'));
  api.listCollectionPicks
    .mockResolvedValueOnce(
      picks({
        isSkipped: true,
      }),
    )
    .mockResolvedValue(
      picks({
        isPicked: true,
      }),
    );
  open();
  fireEvent.click(await screen.findByText('Family Night'));
  fireEvent.click(await screen.findByText('Restore and add'));
  fireEvent.click(await screen.findByText('Review again'));
  await screen.findByText('Already handpicked');
  expect(api.applyGameSelection.mock.calls[0][0].body.selection).toMatchObject({
    add: [
      'racer',
    ],
    rules: {
      restore: [
        'racer',
      ],
    },
  });
  expect(api.applyGameSelection).toHaveBeenCalledTimes(1);
});

it('reviews one addition inside Collections without requesting a destination list', async () => {
  render(
    <MantineProvider env="test">
      <LibraryPicks
        libraryId="night"
        collection
      />
    </MantineProvider>,
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add Midnight Racer/,
    }),
  );
  fireEvent.click(button('Review changes'));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('Family Night')).toBeVisible();
  expect(api.listCollections).not.toHaveBeenCalled();
  expect(api.listLibraries).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByText('Add game'));
  await waitFor(() => expect(api.applyGameSelection).toHaveBeenCalledTimes(1));
});

it('clears the staged pick and expired cursor after a lost response on page two', async () => {
  const first = picks();
  api.listCollectionPicks.mockImplementation(async ({ query }) => {
    if (query.scope === 'Inspect')
      return picks({
        isPicked: api.applyGameSelection.mock.calls.length > 0,
      });
    if (query.cursor) return picks();
    return {
      data: {
        ...first.data,
        matchCount: 25,
        titles: {
          ...first.data.titles,
          hasNextPage: true,
          nextCursor: 'second',
          items: [
            {
              ...first.data.titles.items[0],
              id: 'first',
              name: 'First game',
            },
          ],
        },
      },
    };
  });
  api.applyGameSelection.mockRejectedValueOnce(new Error('Disconnected'));
  render(
    <MantineProvider env="test">
      <LibraryPicks
        libraryId="night"
        collection
      />
    </MantineProvider>,
  );
  await screen.findByRole('button', {
    name: /Add First game/,
  });
  const buttons = screen.getAllByRole('button', {
    name: 'Next page',
  });
  fireEvent.click(buttons[0]);
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add Midnight Racer/,
    }),
  );
  fireEvent.click(button('Review changes'));
  fireEvent.click(await screen.findByText('Add game'));
  fireEvent.click(await screen.findByText('Review again'));
  await screen.findByText('Already handpicked');
  fireEvent.click(button('Done'));
  await screen.findByRole('button', {
    name: /Add First game/,
  });
  expect(screen.queryByText('Review changes')).toBeNull();
  expect(api.applyGameSelection).toHaveBeenCalledTimes(1);
});

it('reports the actual audience blocking a review and offers no save', async () => {
  api.previewGameSelection.mockResolvedValue({
    error: {
      detail: 'Repair the settings for Family before saving.',
    },
    response: {
      status: 409,
    },
  });
  open();
  fireEvent.click(await screen.findByText('Family Night'));
  await screen.findByText('Repair the settings for Family before saving.');
  expect(screen.queryByText('Add game')).toBeNull();
});

it('keeps audience and destination reads out of non-admin sessions', () => {
  permissions.canManageUsers = false;
  open();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.listLibraries).not.toHaveBeenCalled();
  expect(api.listCollections).not.toHaveBeenCalled();
});
