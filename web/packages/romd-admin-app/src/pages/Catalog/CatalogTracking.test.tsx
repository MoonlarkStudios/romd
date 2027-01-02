import { MantineProvider } from '@mantine/core';
import type { CatalogTitle, PageOfCatalogTitle, SystemResource } from '@romd/admin-api-client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { completePage } from '../../test/fixtures/referencePages';
import { render } from '../../test/utils/render';
import { Catalog } from './index';

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    canUploadRoms: true,
    canManageTitles: true,
    canTriggerEnrichment: true,
    canManageUsers: false,
    role: 'Manager',
    hasRole: (role: string) =>
      [
        'User',
        'Contributor',
        'Manager',
      ].includes(role),
  }),
}));

vi.mock('@romd/admin-api-client', async () => {
  const actual = await vi.importActual('@romd/admin-api-client');
  return {
    ...actual,
    getMe: vi.fn(),
    listAdminSystems: vi.fn(),
    listCatalogTitles: vi.fn(),
    getCatalogStats: vi.fn().mockResolvedValue({
      data: {
        totalCount: 1,
      },
    }),
    replaceTitleTracking: vi.fn(),
    batchSetTitleTracking: vi.fn(),
  };
});

import {
  batchSetTitleTracking,
  getMe,
  listAdminSystems,
  listCatalogTitles,
  replaceTitleTracking,
} from '@romd/admin-api-client';

const mockGetCurrentUser = getMe as ReturnType<typeof vi.fn>;
const mockListPlatforms = listAdminSystems as ReturnType<typeof vi.fn>;
const mockSearchCatalog = listCatalogTitles as ReturnType<typeof vi.fn>;
const mockSetTitleTracking = replaceTitleTracking as ReturnType<typeof vi.fn>;
const mockBatchSetTitleTracking = batchSetTitleTracking as ReturnType<typeof vi.fn>;

const platforms: SystemResource[] = [
  {
    key: 'plat-1',
    name: 'Super Nintendo Entertainment System',
    compactLabel: 'SNES',
    ownership: 'Romd',
    revision: 'a'.repeat(64),
    builtInVersion: 1,
    description: null,
    icon: null,
    manufacturers: [],
    retired: false,
  },
];

const catalogTitle: CatalogTitle = {
  id: 'title-1',
  systemKey: 'plat-1',
  name: 'Super Mario World',
  localPayloadVersionCount: '1',
  totalVersionCount: '1',
  coverUrl: null,
  isTracked: false,
};

const catalogPage: PageOfCatalogTitle = {
  items: [
    catalogTitle,
  ],
  nextCursor: null,
  hasNextPage: false,
};

function renderCatalog(initialEntry = '/catalog') {
  return render(
    <Routes>
      <Route
        path="/catalog"
        element={
          <MantineProvider env="test">
            <Catalog />
          </MantineProvider>
        }
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          initialEntry,
        ],
      },
    },
  );
}

describe('Catalog tracking affordance', () => {
  beforeEach(() => {
    localStorage.clear();
    mockGetCurrentUser.mockResolvedValue({
      data: null,
      error: {
        status: 401,
      },
    });
    mockListPlatforms.mockResolvedValue({
      data: completePage(platforms),
      error: undefined,
    });
    mockSearchCatalog.mockResolvedValue({
      data: catalogPage,
      error: undefined,
    });
    mockSetTitleTracking.mockResolvedValue({
      data: undefined,
      error: undefined,
    });
    mockBatchSetTitleTracking.mockResolvedValue({
      data: undefined,
      error: undefined,
    });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('reserves selection actions and shows only untrack in the tracked view', async () => {
    mockSearchCatalog.mockResolvedValue({
      data: {
        ...catalogPage,
        items: [
          {
            ...catalogTitle,
            isTracked: true,
          },
        ],
      },
    });
    const user = userEvent.setup();
    renderCatalog();
    await screen.findByText('Super Mario World');
    expect(
      screen.queryByRole('region', {
        name: 'Selection actions',
      }),
    ).not.toBeInTheDocument();
    const selectAll = screen.getByRole('checkbox', {
      name: 'Select loaded titles',
    });
    expect(selectAll.closest('thead')).not.toBeNull();
    await user.click(selectAll);
    const toolbar = screen.getByRole('region', {
      name: 'Selection actions',
    });
    expect(within(toolbar).queryByText(/Select all .*match/)).toBeNull();
    expect(within(toolbar).queryByText('Add to…')).toBeNull();
    expect(
      within(toolbar).queryByRole('button', {
        name: 'Track',
        exact: true,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(toolbar).getByRole('button', {
        name: 'Untrack',
        exact: true,
      }),
    ).toBeEnabled();
    expect(screen.getByText('1 of 1 titles')).toBeInTheDocument();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(
      within(toolbar).getByRole('button', {
        name: 'Clear selection',
      }),
    );
    expect(toolbar).toBeInTheDocument();
    expect(toolbar).toHaveAttribute('aria-hidden', 'true');
    expect(selectAll).not.toBeChecked();
  });

  it('offers enrichment for the selected titles and their current filters', async () => {
    renderCatalog('/catalog?genre=platformer');
    await screen.findByText('Super Mario World');
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'Select Super Mario World',
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Enrich titles',
      }),
    );
    const launcher = await screen.findByRole('dialog');
    expect(launcher).toHaveTextContent('Selected titles (1)');
  });

  it('tracks a single title from the catalog card toggle', async () => {
    const user = userEvent.setup();
    renderCatalog();

    await screen.findByText('Super Mario World');
    await user.click(
      screen.getByRole('button', {
        name: 'Track Super Mario World',
      }),
    );

    await waitFor(() => {
      expect(mockSetTitleTracking).toHaveBeenCalledWith({
        path: {
          titleId: 'title-1',
        },
        body: {
          tracked: true,
        },
      });
    });
  });

  it('bulk-tracks selected titles', async () => {
    const user = userEvent.setup();
    renderCatalog('/catalog?view=all');

    await screen.findByText('Super Mario World');
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Select Super Mario World',
      }),
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Track',
      }),
    );

    await waitFor(() => {
      expect(mockBatchSetTitleTracking).toHaveBeenCalledWith({
        body: {
          titleIds: [
            'title-1',
          ],
          tracked: true,
        },
      });
    });
    expect(await screen.findByText('1 title tracked.')).toHaveAttribute('role', 'status');
    expect(screen.getByText('0 selected')).toBeInTheDocument();
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Select loaded titles',
      }),
    );
    expect(screen.queryByText('1 title tracked.')).not.toBeInTheDocument();
  });

  it('keeps a failed batch selected for retry and reports the actual number changed', async () => {
    mockSearchCatalog.mockResolvedValue({
      data: {
        ...catalogPage,
        items: [
          catalogTitle,
          {
            ...catalogTitle,
            id: 'title-2',
            name: 'Another game',
          },
          {
            ...catalogTitle,
            id: 'title-3',
            name: 'Already tracked',
            isTracked: true,
          },
        ],
      },
    });
    mockBatchSetTitleTracking.mockResolvedValueOnce({
      error: {
        status: 500,
      },
    });
    const user = userEvent.setup();
    renderCatalog('/catalog?view=all');
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Select loaded titles',
      }),
    );
    const track = screen.getByRole('button', {
      name: 'Track',
    });
    await user.click(track);
    expect(await screen.findByText('Could not track titles. Try again.')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.getByText('3 selected')).toBeVisible();
    await user.click(track);
    expect(await screen.findByText('2 titles tracked.')).toBeVisible();
    expect(screen.queryByText('Could not track titles. Try again.')).not.toBeInTheDocument();
    expect(mockBatchSetTitleTracking).toHaveBeenCalledTimes(2);
    expect(mockBatchSetTitleTracking).toHaveBeenLastCalledWith({
      body: {
        titleIds: [
          'title-1',
          'title-2',
        ],
        tracked: true,
      },
    });
  });

  it('forwards the tracked filter to catalog search', async () => {
    renderCatalog('/catalog?tracked=tracked');

    await waitFor(() => {
      expect(mockSearchCatalog).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            tracked: 'tracked',
          }),
        }),
      );
    });
  });

  it('requires confirmation to untrack and preserves the title when canceled', async () => {
    mockSearchCatalog.mockResolvedValue({
      data: {
        ...catalogPage,
        items: [
          {
            ...catalogTitle,
            isTracked: true,
          },
        ],
      },
    });
    const user = userEvent.setup();
    renderCatalog();
    await screen.findByLabelText('Actions for Super Mario World');
    await user.click(
      screen.getByRole('button', {
        name: 'Actions for Super Mario World',
      }),
    );
    await user.click(
      await screen.findByRole('menuitem', {
        name: 'Untrack Super Mario World',
      }),
    );
    expect(mockSetTitleTracking).not.toHaveBeenCalled();
    expect(
      await screen.findByText('Existing library membership is not changed by untracking yet.'),
    ).toBeInTheDocument();
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockSetTitleTracking).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole('button', {
        name: 'Actions for Super Mario World',
      }),
    );
    await user.click(
      await screen.findByRole('menuitem', {
        name: 'Untrack Super Mario World',
      }),
    );
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Untrack',
        exact: true,
      }),
    );
    await waitFor(() =>
      expect(mockSetTitleTracking).toHaveBeenCalledWith({
        path: {
          titleId: 'title-1',
        },
        body: {
          tracked: false,
        },
      }),
    );
  });

  it('confirms bulk untracking and retains the selection on failure', async () => {
    mockSearchCatalog.mockResolvedValue({
      data: {
        ...catalogPage,
        items: [
          {
            ...catalogTitle,
            isTracked: true,
          },
        ],
      },
    });
    mockBatchSetTitleTracking.mockResolvedValueOnce({
      error: {
        status: 500,
      },
    });
    const user = userEvent.setup();
    renderCatalog();
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Select loaded titles',
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Untrack',
        exact: true,
      }),
    );
    expect(mockBatchSetTitleTracking).not.toHaveBeenCalled();
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Untrack',
        exact: true,
      }),
    );
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('Could not untrack titles. Try again.')).toBeVisible();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Untrack',
      }),
    );
    expect(await screen.findByText('1 title untracked.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockBatchSetTitleTracking).toHaveBeenCalledTimes(2);
  });

  it('clears selection when changing catalog scope', async () => {
    const user = userEvent.setup();
    renderCatalog();
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Select loaded titles',
      }),
    );
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(
      screen.getByRole('link', {
        name: 'All titles',
      }),
    );
    await waitFor(() =>
      expect(mockSearchCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            tracked: 'all',
          }),
        }),
      ),
    );
    expect(screen.getByText('0 selected')).toBeInTheDocument();
  });
});
