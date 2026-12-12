import type { Dat, LibraryStats, PageOfRom, SystemResource } from '@romd/admin-api-client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReferenceCatalog } from '../../test/fixtures/referenceCatalog';
import { completePage } from '../../test/fixtures/referencePages';
import { render } from '../../test/utils/render';
import { Inbox } from './index';

const permissions = vi.hoisted(() => ({
  canUploadRoms: true,
  canManageTitles: true,
  canTriggerEnrichment: true,
  canManageUsers: false,
  role: 'Manager',
  hasRole: () => true,
}));

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => permissions,
}));

vi.mock('@romd/admin-api-client', async () => {
  const actual = await vi.importActual('@romd/admin-api-client');
  return {
    ...actual,
    listDats: vi.fn(),
    listAdminSystems: vi.fn(),
    getRomStats: vi.fn(),
    listRoms: vi.fn(),
    purgeUnidentifiedRoms: vi.fn(),
    updateDatSystem: vi.fn(),
    createSystemAlias: vi.fn(),
    createSystem: vi.fn(),
    getAdminCatalogSnapshot: vi.fn(),
    listAdminCompanies: vi.fn(),
    getMe: vi.fn(),
  };
});

import {
  createSystem,
  createSystemAlias,
  getAdminCatalogSnapshot,
  getMe,
  getRomStats,
  listAdminCompanies,
  listAdminSystems,
  listDats,
  listRoms,
  purgeUnidentifiedRoms,
  updateDatSystem,
} from '@romd/admin-api-client';

const mockListUnroutedDats = listDats as ReturnType<typeof vi.fn>;
const mockListPlatforms = listAdminSystems as ReturnType<typeof vi.fn>;
const mockGetLibraryStats = getRomStats as ReturnType<typeof vi.fn>;
const mockListRoms = listRoms as ReturnType<typeof vi.fn>;
const mockAssignDatPlatform = updateDatSystem as ReturnType<typeof vi.fn>;
const mockAddPlatformAlias = createSystemAlias as ReturnType<typeof vi.fn>;
const mockCreatePlatform = createSystem as ReturnType<typeof vi.fn>;
const mockGetCurrentUser = getMe as ReturnType<typeof vi.fn>;

const platforms: SystemResource[] = [
  {
    key: 'p1',
    name: 'Super Nintendo Entertainment System',
    compactLabel: 'snes',
    ownership: 'Romd',
    revision: 'a'.repeat(64),
    builtInVersion: 1,
    description: null,
    icon: null,
    manufacturers: [],
    retired: false,
  },
  {
    key: 'p2',
    name: 'Sega Genesis',
    compactLabel: 'genesis',
    ownership: 'Romd',
    revision: 'a'.repeat(64),
    builtInVersion: 1,
    description: null,
    icon: null,
    manufacturers: [],
    retired: false,
  },
];

const unroutedDat: Dat = {
  id: 'd1',
  name: 'Nintendo - Super Famicom',
  description: 'Super Famicom DAT',
  type: 'NoIntro',
  systemKey: null,
  version: '20260101',
  gameCount: 1842,
  romCount: 2000,
  importedAt: '2026-06-10T00:00:00Z',
  sourceId: 'source-1',
  catalogSourceId: 'catalog-source-1',
  lifecycle: 'Active',
  sourceStatus: 'Active',
  matchedRomFileCount: 312,
};

const stats: LibraryStats = {
  totalRomFiles: 900,
  catalogedCount: 500,
  unroutedCount: 312,
  unidentifiedCount: 88,
  totalSizeBytes: '1835008',
  totalSizeOnDiskBytes: '1835008',
  compressionRatio: 1,
  bytesSaved: '0',
  platformBreakdown: [],
};

const emptyPage: PageOfRom = {
  items: [],
  nextCursor: null,
  hasNextPage: false,
};

describe('Inbox', () => {
  beforeEach(() => {
    vi.mocked(listAdminCompanies).mockResolvedValue({
      data: completePage([]),
      error: undefined,
    } as never);
    vi.mocked(getAdminCatalogSnapshot).mockResolvedValue(
      installReferenceCatalog({
        systems: [
          {
            key: 'local-super-famicom',
            name: 'Super Famicom',
            compactLabel: 'SFC',
            description: null,
            icon: null,
          },
        ],
      }).root() as Awaited<ReturnType<typeof getAdminCatalogSnapshot>>,
    );
    permissions.canManageTitles = true;
    mockListUnroutedDats.mockResolvedValue({
      data: {
        items: [
          unroutedDat,
        ],
        nextCursor: null,
        hasNextPage: false,
      },
      error: undefined,
    });
    mockListPlatforms.mockResolvedValue({
      data: completePage(platforms),
      error: undefined,
    });
    mockGetLibraryStats.mockResolvedValue({
      data: stats,
      error: undefined,
    });
    mockListRoms.mockResolvedValue({
      data: emptyPage,
      error: undefined,
    });
    mockAssignDatPlatform.mockResolvedValue({
      data: {
        gamesUpdated: 1842,
        newTitlesCreated: 1700,
        existingTitlesMatched: 142,
      },
      error: undefined,
    });
    mockAddPlatformAlias.mockResolvedValue({
      data: {
        id: 'alias-1',
        type: 'name',
        provider: null,
        value: 'Nintendo - Super Famicom',
      },
      error: undefined,
    });
    mockGetCurrentUser.mockResolvedValue({
      data: null,
      error: {
        status: 401,
      },
    });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('renders both zones with counts', async () => {
    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText('Unrouted DATs (1)')).toBeInTheDocument();
    });

    expect(screen.getByText('Nintendo - Super Famicom')).toBeInTheDocument();
    expect(screen.getByText('1,842 games')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Review 312 unrouted files',
      }),
    ).toHaveAttribute('href', '/roms?tab=all&status=unrouted');
    expect(screen.getByText('312 matching stored files')).toBeInTheDocument();
    expect(screen.getByText('Unidentified files (88)')).toBeInTheDocument();
  });

  it('shows catalogs across pages and uses the distinct unrouted file count', async () => {
    mockListUnroutedDats
      .mockResolvedValueOnce({
        data: {
          items: [
            unroutedDat,
          ],
          nextCursor: 'page-2',
          hasNextPage: true,
        },
      })
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              ...unroutedDat,
              id: 'd2',
              name: 'Second catalog',
              matchedRomFileCount: 7,
            },
          ],
          nextCursor: null,
          hasNextPage: false,
        },
      });

    render(<Inbox />);

    expect(await screen.findByText('Unrouted DATs (2)')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Review 312 unrouted files',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('312 matching stored files')).toBeInTheDocument();
    expect(screen.getByText('7 matching stored files')).toBeInTheDocument();
    expect(mockListUnroutedDats).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        query: expect.objectContaining({
          cursor: 'page-2',
          unrouted: true,
        }),
      }),
    );
  });

  it('omits the per-catalog match count when no files match', async () => {
    mockListUnroutedDats.mockResolvedValue({
      data: {
        items: [
          {
            ...unroutedDat,
            matchedRomFileCount: 0,
          },
        ],
        nextCursor: null,
        hasNextPage: false,
      },
    });

    render(<Inbox />);

    expect(await screen.findByText('Nintendo - Super Famicom')).toBeInTheDocument();
    expect(screen.queryByText(/matching stored files/i)).not.toBeInTheDocument();
  });

  it('omits the per-catalog match count when it is unavailable', async () => {
    mockListUnroutedDats.mockResolvedValue({
      data: {
        items: [
          {
            ...unroutedDat,
            matchedRomFileCount: undefined,
          },
        ],
        nextCursor: null,
        hasNextPage: false,
      },
    });

    render(<Inbox />);

    expect(await screen.findByText('Nintendo - Super Famicom')).toBeInTheDocument();
    expect(screen.queryByText(/matching stored files/i)).not.toBeInTheDocument();
  });

  it('shows the caught-up state when both zones are empty', async () => {
    mockListUnroutedDats.mockResolvedValue({
      data: {
        items: [],
        nextCursor: null,
        hasNextPage: false,
      },
      error: undefined,
    });
    mockGetLibraryStats.mockResolvedValue({
      data: {
        ...stats,
        unidentifiedCount: 0,
        unroutedCount: 0,
      },
      error: undefined,
    });

    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText(/you're all caught up/i)).toBeInTheDocument();
    });
  });

  it('assigns a system and remembers the header as an alias by default', async () => {
    const user = userEvent.setup();
    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText('Nintendo - Super Famicom')).toBeInTheDocument();
    });

    await user.click(screen.getByPlaceholderText('Assign to system...'));
    const option = await screen.findByRole('option', {
      name: 'Super Nintendo Entertainment System',
      hidden: true,
    });
    fireEvent.click(option);

    await user.click(
      screen.getByRole('button', {
        name: 'Assign',
      }),
    );

    await waitFor(() => {
      expect(mockAssignDatPlatform).toHaveBeenCalledWith(
        expect.objectContaining({
          path: {
            datId: 'd1',
          },
          body: {
            systemKey: 'p1',
          },
        }),
      );
    });
    await waitFor(() => {
      expect(mockAddPlatformAlias).toHaveBeenCalledWith(
        expect.objectContaining({
          path: {
            systemKey: 'p1',
          },
          body: {
            type: 'name',
            value: 'Nintendo - Super Famicom',
            provider: undefined,
          },
        }),
      );
    });

    expect(await screen.findByText('Catalog assigned')).toBeInTheDocument();
    expect(
      await screen.findByRole('link', {
        name: 'Super Nintendo Entertainment System',
      }),
    ).toHaveAttribute('href', '/systems/p1');
  });

  it('keeps a failed alias actionable after assignment removes the card, without repeating the assignment', async () => {
    const user = userEvent.setup();
    mockAddPlatformAlias.mockResolvedValueOnce({
      error: {
        status: 409,
      },
      response: {
        status: 409,
      },
    });
    render(<Inbox />);
    await user.click(await screen.findByPlaceholderText('Assign to system...'));
    fireEvent.click(
      await screen.findByRole('option', {
        name: 'Sega Genesis',
        hidden: true,
      }),
    );
    mockListUnroutedDats.mockResolvedValue({
      data: emptyPage,
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Assign',
      }),
    );
    expect(await screen.findByText('Catalog assigned, alias not saved')).toBeVisible();
    expect(await screen.findByText('Unrouted DATs (0)')).toBeVisible();
    expect(screen.getByText(/alias .* is already in use/i)).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: 'Retry alias',
      }),
    );
    expect(await screen.findByText('Catalog assigned')).toBeVisible();
    expect(mockAssignDatPlatform).toHaveBeenCalledTimes(1);
    expect(mockAddPlatformAlias).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Retry alias')).not.toBeInTheDocument();
  });

  it('keeps the selected system available when assignment fails', async () => {
    mockAssignDatPlatform.mockResolvedValueOnce({
      error: {
        status: 409,
      },
    });
    const user = userEvent.setup();
    render(<Inbox />);
    await user.click(await screen.findByPlaceholderText('Assign to system...'));
    fireEvent.click(
      await screen.findByRole('option', {
        name: 'Sega Genesis',
        hidden: true,
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Assign',
      }),
    );
    expect(await screen.findByText('Could not assign catalog')).toBeVisible();
    expect(mockAddPlatformAlias).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Assign to system...')).toHaveValue('Sega Genesis');
    await user.click(
      screen.getByRole('button', {
        name: 'Assign',
      }),
    );
    expect(await screen.findByText('Catalog assigned')).toBeVisible();
    expect(mockAssignDatPlatform).toHaveBeenCalledTimes(2);
  });

  it('offers retry of assignment alone when system creation has succeeded', async () => {
    const user = userEvent.setup();
    mockCreatePlatform.mockResolvedValue({
      data: {
        key: 'local-super-famicom',
        name: 'Super Famicom',
      },
    });
    mockAssignDatPlatform.mockResolvedValueOnce({
      error: {
        status: 503,
      },
    });
    render(<Inbox />);
    await user.click(
      await screen.findByRole('button', {
        name: 'New System',
      }),
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Create & Assign',
      }),
    );
    expect(await screen.findByText('Super Famicom was created')).toBeVisible();
    expect(await screen.findByText(/Could not assign Nintendo/)).toBeVisible();
    expect(mockAddPlatformAlias).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole('button', {
        name: 'Retry assignment',
      }),
    );
    expect(await screen.findByText('Catalog assigned')).toBeVisible();
    expect(mockCreatePlatform).toHaveBeenCalledTimes(1);
    expect(mockAssignDatPlatform).toHaveBeenCalledTimes(2);
    expect(mockAddPlatformAlias).toHaveBeenCalledTimes(1);
  });

  it('keeps file counts unavailable on failure and hides the bulk action', async () => {
    mockGetLibraryStats.mockResolvedValueOnce({
      error: {
        status: 500,
      },
    });
    render(<Inbox />);
    expect(await screen.findByText('File counts unavailable')).toBeVisible();
    expect(screen.queryByText('Unidentified files (0)')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Unidentified file actions',
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Retry file counts',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Review 88 unidentified files',
      }),
    ).toHaveAttribute('href', '/roms?tab=all&status=unidentified');
  });

  it('skips the alias when remember is unchecked', async () => {
    const user = userEvent.setup();
    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText('Nintendo - Super Famicom')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('checkbox'));

    await user.click(screen.getByPlaceholderText('Assign to system...'));
    const option = await screen.findByRole('option', {
      name: 'Sega Genesis',
      hidden: true,
    });
    fireEvent.click(option);

    await user.click(
      screen.getByRole('button', {
        name: 'Assign',
      }),
    );

    await waitFor(() => {
      expect(mockAssignDatPlatform).toHaveBeenCalled();
    });
    expect(mockAddPlatformAlias).not.toHaveBeenCalled();
  });

  it('creates a new system seeded from the DAT header and assigns it', async () => {
    mockCreatePlatform.mockResolvedValue({
      data: {
        key: 'local-super-famicom',
        name: 'Super Famicom',
      },
      error: undefined,
    });

    const user = userEvent.setup();
    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText('Nintendo - Super Famicom')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', {
        name: /new system/i,
      }),
    );

    const nameInput = await screen.findByLabelText(/^name/i);
    expect(nameInput).toHaveValue('Nintendo - Super Famicom');
    expect(screen.getByLabelText(/system key/i)).toHaveValue('local-nintendo-super-famicom');

    await user.clear(nameInput);
    await user.type(nameInput, 'Super Famicom');
    expect(screen.getByLabelText(/system key/i)).toHaveValue('local-super-famicom');

    await user.click(
      screen.getByRole('button', {
        name: /create & assign/i,
      }),
    );

    await waitFor(() => {
      expect(mockCreatePlatform).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            name: 'Super Famicom',
            key: 'local-super-famicom',
            compactLabel: 'Super Famicom',
            manufacturerKeys: [],
          },
        }),
      );
    });
    await waitFor(() => {
      expect(mockAssignDatPlatform).toHaveBeenCalledWith(
        expect.objectContaining({
          path: {
            datId: 'd1',
          },
          body: {
            systemKey: 'local-super-famicom',
          },
        }),
      );
    });
    // System name differs from the DAT header — the header is remembered as an alias
    await waitFor(() => {
      expect(mockAddPlatformAlias).toHaveBeenCalledWith(
        expect.objectContaining({
          path: {
            systemKey: 'local-super-famicom',
          },
          body: {
            type: 'name',
            value: 'Nintendo - Super Famicom',
            provider: undefined,
          },
        }),
      );
    });
  });

  it('confirms the server-wide scope and keeps the dialog open when bulk deletion fails', async () => {
    const user = userEvent.setup();
    vi.mocked(purgeUnidentifiedRoms)
      .mockResolvedValueOnce({
        error: {
          status: 503,
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          deletedCount: 88,
          reclaimedFileCount: 3,
        },
      } as never);
    render(<Inbox />);
    await user.click(
      await screen.findByRole('button', {
        name: 'Unidentified file actions',
      }),
    );
    await user.click(
      screen.getByRole('menuitem', {
        name: 'Delete all unidentified files',
      }),
    );
    expect(screen.getByText(/every unidentified file across the server/)).toBeVisible();
    expect(purgeUnidentifiedRoms).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole('button', {
        name: 'Delete all 88 files',
      }),
    );
    expect(await screen.findByText(/could not delete the files/i)).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: 'Delete all 88 files',
      }),
    );
    expect(
      await screen.findByText('Removed 88 unidentified files. Reclaimed 3 stored files.'),
    ).toBeVisible();
    expect(purgeUnidentifiedRoms).toHaveBeenCalledTimes(2);
  });

  it('hides routing controls from non-managers', async () => {
    permissions.canManageTitles = false;

    render(<Inbox />);

    await waitFor(() => {
      expect(screen.getByText('Nintendo - Super Famicom')).toBeInTheDocument();
    });

    expect(screen.getByText(/a manager can route this dat/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Assign to system...')).not.toBeInTheDocument();
  });
});
