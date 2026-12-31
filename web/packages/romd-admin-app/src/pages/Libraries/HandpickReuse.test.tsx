import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { SelectionWorkspace } from './SelectionWorkspace';

const api = vi.hoisted(() => ({
  listLibraryPicks: vi.fn(),
  applyGameSelection: vi.fn(),
  previewGameSelection: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async (original) => ({
  ...(await original<typeof import('@romd/admin-api-client')>()),
  ...api,
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    canManageUsers: true,
  }),
}));
vi.mock('../../hooks/api/useManagedSystems', () => ({
  useManagedSystems: () => ({
    data: [],
  }),
}));

const game = {
  id: 'a',
  name: 'Alpine Circuit',
  isPicked: true,
  isTracked: true,
  system: {
    name: 'Super Nintendo',
    compactLabel: 'SNES',
  },
};
const second = {
  ...game,
  id: 'b',
  name: 'Bramble Run',
};
const page = {
  name: 'Essentials',
  revision: 'current',
  selectionMode: 'Builder',
  pickedCount: 30000,
  automaticCount: 0,
  skippedCount: 0,
  rules: [],
  matchCount: 30000,
  summary: {
    collections: [],
    selectedCount: 30000,
    handpickedCount: 30000,
    excludedCount: 0,
  },
  titles: finalPage({
    items: [
      game,
    ],
    nextCursor: 'page-2',
  }),
};
function open(params = '') {
  render(<SelectionWorkspace targetId="family" />, {
    routerOptions: {
      initialEntries: [
        `/libraries/family?tab=sources&choice=Handpicked${params}`,
      ],
    },
  });
}
const modal = () => within(screen.getByRole('dialog'));
async function start(params = '') {
  open(params);
  fireEvent.click(await screen.findByText('Create collection from handpicks'));
  fireEvent.change(modal().getByLabelText(/Collection name/), {
    target: {
      value: 'Arcade classics',
    },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.listLibraryPicks.mockResolvedValue({
    data: page,
  });
  api.previewGameSelection.mockImplementation(({ body: { catalog, cursor, outcome } }) => {
    const selected = cursor ? second : game;
    const skipped = catalog.except.includes(selected.id);
    return Promise.resolve({
      data: {
        audiences: [
          {
            id: 'family',
            outcomes: [
              {
                reason: 'AlreadyIncluded',
                count: 29999,
              },
              {
                reason: 'ContentRating',
                count: 1,
              },
            ],
          },
        ],
        addCount: (catalog.titles.length || 30000) - catalog.except.length,
        reviewKey: `checked-${catalog.except.length}`,
        items: finalPage({
          items: [
            {
              ...selected,
              reason: cursor ? null : 'ContentRating',
              ruleAction: skipped ? 'Omit' : null,
            },
          ],
          nextCursor: cursor || catalog.titles.length || outcome ? null : 'next',
        }),
      },
    });
  });
  api.applyGameSelection.mockResolvedValue({
    data: {
      sourceCollectionId: 'new',
    },
  });
});

it('copies all handpicks by default, reviews hidden picks and permits cancellation without a write', async () => {
  await start();
  fireEvent.click(modal().getByText('Review handpicks'));
  expect(await modal().findByText('SNES · Above rating limit')).toBeVisible();
  expect(api.previewGameSelection.mock.calls[0][0].body).toMatchObject({
    selection: null,
    review: true,
    catalog: {
      target: 'Collection',
      titles: [],
      except: [],
      create: {
        name: 'Arcade classics',
        behavior: 'Curated',
        keepUpdated: false,
      },
      handpicks: {
        libraryId: 'family',
        version: 'current',
        replace: false,
      },
    },
  });
  fireEvent.click(modal().getByText('Next games'));
  fireEvent.click(await modal().findByLabelText('Skip Bramble Run'));
  await waitFor(() =>
    expect(api.previewGameSelection.mock.calls.at(-1)?.[0].body.catalog.except).toEqual([
      'b',
    ]),
  );
  expect(await modal().findByText(/29,999 games/)).toBeVisible();
  fireEvent.click(modal().getByText('Cancel'));
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  expect(api.listLibraryPicks).toHaveBeenCalledOnce();
});

it('filters hidden handpicks across all pages without narrowing the requested collection', async () => {
  await start();
  fireEvent.click(modal().getByText('Review handpicks'));
  fireEvent.click(await modal().findByText('Above rating limit · 1'));
  expect(await modal().findByText('See all games')).toBeVisible();
  expect(api.previewGameSelection.mock.calls.at(-1)?.[0].body).toMatchObject({
    audienceId: 'family',
    outcome: 'ContentRating',
    catalog: {
      titles: [],
      except: [],
    },
  });
  expect(modal().getByText('30,000 games')).toBeVisible();
  expect(modal().queryByText('Next games')).toBeNull();
  fireEvent.click(modal().getByText('See all games'));
  expect(await modal().findByText('Next games')).toBeVisible();
  expect(api.previewGameSelection.mock.calls.at(-1)?.[0].body.outcome).toBeUndefined();
});

it('requires explicit replacement and retries an uncertain save with the same reviewed request', async () => {
  await start();
  fireEvent.click(modal().getByLabelText('Replace these picks with the collection'));
  fireEvent.click(modal().getByText('Review handpicks'));
  expect(await modal().findByText(/Future collection edits/)).toBeVisible();
  api.applyGameSelection.mockRejectedValueOnce(new Error('Connection lost'));
  fireEvent.click(await modal().findByText('Create and replace'));
  fireEvent.click(await modal().findByText('Retry save'));
  await waitFor(() => expect(api.applyGameSelection).toHaveBeenCalledTimes(2));
  const original = api.applyGameSelection.mock.calls[0][0];
  expect(original.body).toMatchObject({
    reviewKey: 'checked-0',
    catalog: {
      handpicks: {
        libraryId: 'family',
        version: 'current',
        replace: true,
      },
      create: {
        requestId: expect.any(String),
      },
    },
  });
  expect(api.applyGameSelection.mock.calls[1][0]).toEqual(original);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('defaults filtered views to the visible page, keeps copy-only mode for non-builder sources and rejects stale saves', async () => {
  api.listLibraryPicks.mockResolvedValue({
    data: {
      ...page,
      selectionMode: 'IncludeOnly',
    },
  });
  await start('&choiceFind=Alpine');
  expect(modal().queryByLabelText('Replace these picks with the collection')).toBeNull();
  fireEvent.click(modal().getByText('Review handpicks'));
  await modal().findByText('SNES · Above rating limit');
  expect(api.previewGameSelection.mock.calls[0][0].body.catalog.titles).toEqual([
    'a',
  ]);
  api.applyGameSelection.mockResolvedValueOnce({
    error: {
      detail: 'Library changed.',
    },
    response: {
      status: 409,
    },
  });
  fireEvent.click(modal().getByText('Create collection'));
  fireEvent.click(await modal().findByText('Reload handpicks'));
  await waitFor(() => expect(api.listLibraryPicks).toHaveBeenCalledTimes(2));
  expect(api.applyGameSelection).toHaveBeenCalledOnce();
});
