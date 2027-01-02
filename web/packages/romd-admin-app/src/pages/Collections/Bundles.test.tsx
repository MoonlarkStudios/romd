import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { Collections } from './index';

const api = vi.hoisted(() => ({
  listCollections: vi.fn(),
  listAdminSystems: vi.fn(),
  listLibraries: vi.fn(),
  listBundles: vi.fn(),
  getBundle: vi.fn(),
  previewBundle: vi.fn(),
  createBundle: vi.fn(),
  replaceBundle: vi.fn(),
  deleteBundle: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async (original) => ({
  ...(await original<typeof import('@romd/admin-api-client')>()),
  ...api,
}));
const access = vi.hoisted(() => ({
  canUploadRoms: true,
  canManageUsers: true,
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => access,
}));

const first = {
  id: 'a',
  name: 'First Picks',
  behavior: 'Curated',
  gameCount: 10,
};
const family = {
  id: 'b',
  name: 'Family Night',
  behavior: 'Smart',
  gameCount: 10,
};
const direct = {
  id: 'c',
  name: 'Friends',
  behavior: 'Curated',
  gameCount: 4,
};
const detail = {
  id: 'shared',
  name: 'Essentials',
  revision: 'r1',
  gameCount: 17,
  collections: [
    first,
    family,
  ],
  libraries: [
    {
      id: 'main',
      name: 'Essentials',
    },
    {
      id: 'kids',
      name: 'Essentials - Family',
    },
  ],
};
const summary = {
  id: detail.id,
  name: detail.name,
  revision: detail.revision,
  collectionCount: 2,
  gameCount: 17,
  libraryCount: 2,
};
const preview = {
  reviewKey: 'checked',
  gameCount: 14,
  added: [
    direct,
  ],
  removed: [
    family,
  ],
  audiences: [
    {
      id: 'main',
      name: 'Essentials',
      draftGains: 4,
      draftLosses: 7,
      hidden: 0,
      retained: 3,
      displayOnly: [
        family,
      ],
    },
    {
      id: 'kids',
      name: 'Essentials - Family',
      draftGains: 2,
      draftLosses: 2,
      hidden: 3,
      retained: 7,
      displayOnly: [],
    },
  ],
};
function open(path = '/collections?view=bundles') {
  render(<Collections />, {
    routerOptions: {
      initialEntries: [
        path,
      ],
    },
  });
}
function dialog() {
  return within(screen.getByRole('dialog'));
}
beforeEach(() => {
  vi.resetAllMocks();
  access.canManageUsers = true;
  api.listAdminSystems.mockResolvedValue({
    data: finalPage([]),
  });
  api.listLibraries.mockResolvedValue({
    data: finalPage([]),
  });
  api.listCollections.mockResolvedValue({
    data: finalPage(
      [
        first,
        family,
        direct,
      ].map((c) => ({
        ...c,
        itemCount: c.gameCount,
      })),
    ),
  });
  api.listBundles.mockResolvedValue({
    data: finalPage([
      summary,
    ]),
  });
  api.getBundle.mockResolvedValue({
    data: detail,
  });
  api.previewBundle.mockResolvedValue({
    data: preview,
  });
  api.createBundle.mockResolvedValue({
    data: detail,
  });
  api.replaceBundle.mockResolvedValue({
    data: detail,
  });
  api.deleteBundle.mockResolvedValue({
    data: undefined,
  });
});

it('creates a new bundle from selected collections without editing games or libraries', async () => {
  api.previewBundle.mockResolvedValue({
    data: {
      ...preview,
      gameCount: 17,
      added: [
        first,
        family,
      ],
      removed: [],
      audiences: [],
    },
  });
  open('/collections');
  fireEvent.click(await screen.findByLabelText('Select First Picks for a library or bundle'));
  fireEvent.click(screen.getByText('Create bundle'));
  const check = await screen.findByLabelText('First Picks');
  expect(check).toBeChecked();
  fireEvent.change(dialog().getByLabelText(/Bundle name/), {
    target: {
      value: ' Essentials ',
    },
  });
  fireEvent.change(dialog().getByLabelText('Find collections for this bundle'), {
    target: {
      value: 'night',
    },
  });
  expect(dialog().getByText(/Dynamic/)).toBeVisible();
  fireEvent.click(dialog().getByLabelText('Family Night'));
  fireEvent.click(dialog().getByText('Selected (2)'));
  expect(dialog().getByLabelText('First Picks')).toBeChecked();
  fireEvent.click(dialog().getByText('Review bundle'));
  expect(await dialog().findByText(/2 collections · 17 distinct games/)).toBeVisible();
  expect(api.createBundle).not.toHaveBeenCalled();
  fireEvent.click(dialog().getByText('Create bundle'));
  await waitFor(() =>
    expect(api.createBundle).toHaveBeenCalledExactlyOnceWith({
      body: {
        name: 'Essentials',
        collectionIds: [
          'a',
          'b',
        ],
        reviewKey: 'checked',
      },
    }),
  );
  expect(await screen.findByText(/Used by 2 libraries/)).toBeVisible();
  expect(api.replaceBundle).not.toHaveBeenCalled();
});

it('opens a shared bundle, shows equal-count swaps and requires a fresh review after conflict', async () => {
  api.replaceBundle.mockResolvedValueOnce({
    error: {
      detail: 'One source changed',
    },
    response: {
      status: 409,
    },
  });
  open();
  fireEvent.click(await screen.findByText('Essentials'));
  expect(await screen.findByText('Edit bundle for 2 libraries')).toBeVisible();
  expect(dialog().queryByText('Delete bundle')).toBeNull();
  fireEvent.click(dialog().getByLabelText('Family Night'));
  fireEvent.click(dialog().getByLabelText('Friends'));
  fireEvent.click(dialog().getByText('Review bundle'));
  expect(await dialog().findByText('Kept as shelves only · Family Night')).toBeVisible();
  const familyDraft = dialog().getByRole('region', {
    name: 'Essentials - Family draft',
  });
  expect(familyDraft).toHaveTextContent('+2 added');
  expect(familyDraft).toHaveTextContent('−2 removed');
  expect(familyDraft).toHaveTextContent('7 still included · 3 hidden');
  expect(api.previewBundle).toHaveBeenCalledWith({
    body: {
      bundleId: 'shared',
      name: 'Essentials',
      collectionIds: [
        'a',
        'c',
      ],
    },
  });
  fireEvent.click(dialog().getByText('Save bundle'));
  expect(await dialog().findByText('One source changed')).toBeVisible();
  expect(dialog().queryByText('Save bundle')).toBeNull();
  api.previewBundle.mockResolvedValue({
    data: {
      ...preview,
      reviewKey: 'fresh',
    },
  });
  fireEvent.click(dialog().getByText('Review again'));
  fireEvent.click(await dialog().findByText('Save bundle'));
  await waitFor(() =>
    expect(api.replaceBundle).toHaveBeenLastCalledWith({
      path: {
        bundleId: 'shared',
      },
      headers: {
        'If-Match': '"r1"',
      },
      body: {
        name: 'Essentials',
        collectionIds: [
          'a',
          'c',
        ],
        reviewKey: 'fresh',
      },
    }),
  );
  expect(api.replaceBundle).toHaveBeenCalledTimes(2);
  expect(api.deleteBundle).not.toHaveBeenCalled();
});

it('confirms deletion for an unused bundle and reloads a stale revision explicitly', async () => {
  api.getBundle.mockResolvedValue({
    data: {
      ...detail,
      libraries: [],
    },
  });
  api.deleteBundle.mockResolvedValueOnce({
    error: {
      detail: 'Reload bundle',
    },
    response: {
      status: 412,
    },
  });
  open('/collections?view=bundles&bundle=shared');
  fireEvent.click(await screen.findByText('Delete bundle'));
  expect(api.deleteBundle).not.toHaveBeenCalled();
  expect(dialog().getByText(/Its collections and games will stay/)).toBeVisible();
  fireEvent.click(dialog().getByText('Delete bundle'));
  expect(await dialog().findByText(/Reloading discards/)).toBeVisible();
  expect(api.deleteBundle).toHaveBeenCalledExactlyOnceWith({
    path: {
      bundleId: 'shared',
    },
    headers: {
      'If-Match': '"r1"',
    },
  });
  api.getBundle.mockResolvedValue({
    data: {
      ...detail,
      name: 'Retitled',
      revision: 'r2',
    },
  });
  fireEvent.click(dialog().getByText('Reload bundle'));
  expect(await screen.findByDisplayValue('Retitled')).toBeVisible();
  expect(dialog().queryByText('Delete bundle')).toBeNull();
});

it('pages the directory, filters by name and cancels without writing', async () => {
  api.listBundles
    .mockResolvedValueOnce({
      data: finalPage({
        items: [
          summary,
        ],
        nextCursor: 'page2',
      }),
    })
    .mockResolvedValue({
      data: finalPage([
        {
          ...summary,
          id: 'more',
          name: 'Weekend',
        },
      ]),
    });
  open();
  fireEvent.click(await screen.findByText('Load more bundles'));
  expect(await screen.findByText('Weekend')).toBeVisible();
  expect(api.listBundles.mock.calls[1][0].query.cursor).toBe('page2');
  fireEvent.change(screen.getByLabelText('Find a bundle'), {
    target: {
      value: 'Week',
    },
  });
  await waitFor(() => expect(api.listBundles.mock.calls.at(-1)?.[0].query.query).toBe('Week'));
  expect(screen.queryByText('Essentials')).toBeNull();
  fireEvent.click(screen.getByText('New bundle'));
  fireEvent.click(await screen.findByLabelText('Friends'));
  fireEvent.click(dialog().getByText('Cancel'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.createBundle).not.toHaveBeenCalled();
});

it('never loads bundle data for a non-admin opening a shared URL', async () => {
  access.canManageUsers = false;
  open('/collections?view=bundles&bundle=shared');
  expect(await screen.findByText('First Picks')).toBeVisible();
  expect(screen.queryByText('Bundles')).toBeNull();
  expect(api.listBundles).not.toHaveBeenCalled();
  expect(api.getBundle).not.toHaveBeenCalled();
});

it.each([
  [
    'lost response',
    undefined,
  ],
  [
    'server error',
    503,
  ],
] as const)('returns to the directory after a %s without offering to create a second bundle', async (_case, status) => {
  if (status)
    api.createBundle.mockResolvedValueOnce({
      error: {
        detail: 'Unavailable',
      },
      response: {
        status,
      },
    });
  else api.createBundle.mockRejectedValueOnce(new Error('Connection lost'));
  open();
  await screen.findByText('Essentials');
  fireEvent.click(screen.getByText('New bundle'));
  fireEvent.change(await screen.findByLabelText(/Bundle name/), {
    target: {
      value: 'Weekly picks',
    },
  });
  fireEvent.click(dialog().getByLabelText('First Picks'));
  fireEvent.click(dialog().getByText('Review bundle'));
  fireEvent.click(await dialog().findByText('Create bundle'));
  expect(await screen.findByText(/may have created/)).toBeVisible();
  expect(dialog().queryByText('Review again')).toBeNull();
  expect(dialog().queryByText('Create bundle')).toBeNull();
  await waitFor(() => expect(api.listBundles).toHaveBeenCalledTimes(2));
  fireEvent.click(dialog().getByText('Return to bundles'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByText('Essentials')).toBeVisible();
  expect(api.createBundle).toHaveBeenCalledOnce();
});
