import type { PageOfJobItem } from '@romd/admin-api-client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RomDetail } from '../../pages/Roms/RomDetail';
import { authFixtures } from '../../test/msw/fixtures/auth';
import { render } from '../../test/utils/render';
import { authenticatedDownload } from '../../utils/download';
import { importHistoryState } from './importReceiptLinks';
import { ProvenanceLedger } from './ProvenanceLedger';

vi.mock('../../utils/download', () => ({
  authenticatedDownload: vi.fn(),
}));

vi.mock('@romd/admin-api-client', async () => {
  const actual = await vi.importActual('@romd/admin-api-client');
  return {
    ...actual,
    getMe: vi.fn(),
    getRom: vi.fn(),
    listJobItems: vi.fn(),
    deleteRom: vi.fn(),
  };
});

import { deleteRom, getMe, getRom, listJobItems } from '@romd/admin-api-client';

const mockGetCurrentUser = getMe as ReturnType<typeof vi.fn>;
const mockGetJobItems = listJobItems as ReturnType<typeof vi.fn>;
const mockDeleteRom = deleteRom as ReturnType<typeof vi.fn>;

const page: PageOfJobItem = {
  hasNextPage: false,
  items: [
    {
      id: '1',
      kind: 'rom',
      fileName: 'nhl94.bin',
      sizeBytes: '1024',
      outcome: 'ingested',
      matchedTitles: [
        {
          id: 't1',
          name: 'NHL 94 (USA)',
        },
      ],
      platformName: 'Genesis',
      systemKey: 'genesis',
      romFileId: 'rom-1',
      archiveOnly: false,
    },
    {
      id: '2',
      kind: 'rom',
      fileName: 'mystery.bin',
      sizeBytes: '512',
      outcome: 'rejected',
      reason: 'NoCatalogMatch',
      matchedTitles: [],
      archiveOnly: true,
    },
    {
      id: '3',
      kind: 'rom',
      fileName: 'scph5500.bin',
      sizeBytes: '524288',
      outcome: 'ingested',
      matchedTitles: [],
      platformName: 'psx',
      romFileId: 'rom-2',
    },
  ],
};

describe('ProvenanceLedger', () => {
  beforeEach(() => {
    mockGetCurrentUser.mockResolvedValue({
      data: null,
      error: {
        status: 401,
      },
    });
    mockGetJobItems.mockResolvedValue({
      data: page,
      error: undefined,
    });
    mockDeleteRom.mockResolvedValue({
      data: undefined,
      error: undefined,
    });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('toggles a total while keeping the search and returning to the first page', async () => {
    const user = userEvent.setup();
    render(
      <ProvenanceLedger
        jobId="job-1"
        addressable
        totals={{
          romsIngested: 2,
          romsRejected: 1,
          romsDeduplicated: 0,
        }}
      />,
      {
        routerOptions: {
          initialEntries: [
            '/jobs/job-1?fileQuery=bin&fileCursor=next#import-results',
          ],
        },
      },
    );
    const rejected = await screen.findByRole('button', {
      name: '1 not stored',
    });
    expect(
      screen.queryByRole('button', {
        name: /already stored/i,
      }),
    ).not.toBeInTheDocument();
    await user.click(rejected);
    await waitFor(() =>
      expect(mockGetJobItems).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            outcome: 'rejected',
            cursor: undefined,
            query: 'bin',
          }),
        }),
      ),
    );
    expect(rejected).toHaveAttribute('aria-pressed', 'true');
    await user.click(rejected);
    await waitFor(() =>
      expect(mockGetJobItems).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            outcome: undefined,
            cursor: undefined,
            query: 'bin',
          }),
        }),
      ),
    );
    expect(rejected).toHaveAttribute('aria-pressed', 'false');
  });

  it('carries the selected total from a batch to the full receipt', async () => {
    const user = userEvent.setup();
    render(
      <ProvenanceLedger
        jobId="job-1"
        historyUrl="/roms/import"
        totals={{
          romsRejected: 1,
          trackedOnly: true,
        }}
      />,
    );
    await user.click(
      await screen.findByRole('button', {
        name: '1 skipped',
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'Full receipt',
      }),
    ).toHaveAttribute('href', '/jobs/job-1?fileOutcome=rejected#import-results');
  });

  it('keeps totals and guidance without offering filters when no outcomes were recorded', async () => {
    mockGetJobItems.mockResolvedValue({
      data: {
        items: [],
        hasNextPage: false,
      },
    });
    render(
      <ProvenanceLedger
        jobId="job-1"
        totals={{
          romsRejected: 1,
          trackedOnly: true,
        }}
      />,
    );
    expect(await screen.findByText('No file outcomes were recorded.')).toBeVisible();
    expect(screen.getByText('1 skipped')).toBeVisible();
    expect(screen.getByText(/Check which titles are tracked/)).toBeVisible();
    expect(
      screen.queryByRole('button', {
        name: '1 skipped',
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Search imported files')).not.toBeInTheDocument();
  });

  it('labels a cached deduplication as an unchanged source', async () => {
    mockGetJobItems.mockResolvedValue({
      data: {
        ...page,
        items: [
          {
            ...page.items[0],
            outcome: 'deduplicated',
            reason: 'UnchangedSource',
          },
        ],
      },
      error: undefined,
    });

    render(<ProvenanceLedger jobId="job-1" />);

    expect(await screen.findByText('Unchanged source')).toBeVisible();
  });

  it('links managers to the exact matched title and preserves the receipt filters', async () => {
    render(
      <ProvenanceLedger
        jobId="job-1"
        addressable
      />,
      {
        auth: {
          user: {
            ...authFixtures.currentUser,
            roles: [
              'Manager',
            ],
          },
          isAuthenticated: true,
          isLoading: false,
          error: null,
          retry: async () => {},
          login: async () => {},
          logout: async () => {},
        },
        routerOptions: {
          initialEntries: [
            '/jobs/job-1?fileOutcome=ingested&fileQuery=nhl94',
          ],
        },
      },
    );
    const link = await screen.findByRole('link', {
      name: 'NHL 94 (USA)',
    });
    expect(link).toHaveAttribute(
      'href',
      '/catalog?view=review&title=t1&systemKey=genesis&importJob=job-1&fileOutcome=ingested&fileQuery=nhl94&fileItem=1',
    );
  });

  it('returns to the requested receipt cursor and row and can restart at the first page', async () => {
    render(
      <ProvenanceLedger
        jobId="job-1"
        addressable
      />,
      {
        routerOptions: {
          initialEntries: [
            '/jobs/job-1?fileCursor=next%2Bpage&fileItem=1#import-results',
          ],
        },
      },
    );
    const link = await screen.findByRole('link', {
      name: 'nhl94.bin',
    });
    expect(link).toHaveAttribute(
      'href',
      '/roms/rom-1?tab=all&importJob=job-1&fileCursor=next%2Bpage&fileItem=1',
    );
    expect(link.closest('tr')).toHaveFocus();
    expect(mockGetJobItems).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          cursor: 'next+page',
        }),
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'First page',
      }),
    );
    await waitFor(() =>
      expect(mockGetJobItems).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            cursor: undefined,
          }),
        }),
      ),
    );
    expect(
      screen.queryByRole('button', {
        name: 'First page',
      }),
    ).not.toBeInTheDocument();
  });

  it('ignores non-list history URLs when returning from import results', () => {
    expect(
      importHistoryState({
        historyUrl: '//jobs?type=upload',
      }),
    ).toBeUndefined();
    expect(
      importHistoryState({
        historyUrl: '/jobs/job-1',
      }),
    ).toBeUndefined();
    expect(
      importHistoryState({
        historyUrl: '/jobs?type=upload',
        unrelated: 'other',
      }),
    ).toEqual({
      historyUrl: '/jobs?type=upload',
    });
  });

  it('opens a file from page two and returns to its exact result, even if the file disappeared', async () => {
    const user = userEvent.setup();
    const historyUrl = '/jobs?type=upload&archive=all&q=second';
    function Receipt() {
      const { state } = useLocation();
      return (
        <>
          <span>{state?.historyUrl}</span>
          <ProvenanceLedger
            addressable
            jobId="job-1"
          />
        </>
      );
    }
    vi.mocked(getRom).mockResolvedValue({
      response: {
        status: 404,
      },
    } as never);
    mockGetJobItems
      .mockResolvedValueOnce({
        data: {
          ...page,
          hasNextPage: true,
          nextCursor: 'two',
        },
      })
      .mockResolvedValue({
        data: {
          ...page,
          items: [
            {
              ...page.items[0],
              fileName: 'second.bin',
            },
          ],
        },
      });
    render(
      <Routes>
        <Route
          path="/jobs/:jobId"
          element={<Receipt />}
        />
        <Route
          path="/roms/:romId"
          element={<RomDetail />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/jobs/job-1',
              search: '?fileOutcome=ingested&fileQuery=bin',
              state: {
                historyUrl,
              },
            },
          ],
        },
      },
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Next',
      }),
    );
    await user.click(
      await screen.findByRole('link', {
        name: 'second.bin',
      }),
    );
    await screen.findByText('ROM file not found');
    await user.click(
      screen.getByRole('link', {
        name: 'Back to import results',
      }),
    );
    const link = await screen.findByRole('link', {
      name: 'second.bin',
    });
    expect(screen.getByText(historyUrl)).toBeVisible();
    expect(link.closest('tr')).toHaveFocus();
    expect(mockGetJobItems).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          cursor: 'two',
          query: 'bin',
          outcome: 'ingested',
        }),
      }),
    );
  });

  it('keeps the attempted result export available for retry', async () => {
    vi.mocked(authenticatedDownload).mockRejectedValueOnce(new Error('Failed'));
    render(<ProvenanceLedger jobId="job-1" />);
    await screen.findByText('nhl94.bin');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Export details',
      }),
    );
    await userEvent.click(
      screen.getByRole('menuitem', {
        name: 'Download CSV',
      }),
    );
    expect(await screen.findByText('Could not download CSV')).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Retry download',
      }),
    );
    expect(authenticatedDownload).toHaveBeenCalledTimes(2);
    expect(authenticatedDownload).toHaveBeenLastCalledWith(
      '/api/jobs/job-1/item-export?format=csv',
      'import.csv',
    );
    expect(screen.queryByText('Could not download CSV')).not.toBeInTheDocument();
  });

  it('renders each file with its resolved destination', async () => {
    render(<ProvenanceLedger jobId="job-1" />);

    expect(await screen.findByText('nhl94.bin')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'NHL 94 (USA)',
      }),
    ).toHaveAttribute('href', '/titles/t1');
    expect(
      screen.getByRole('link', {
        name: 'nhl94.bin',
      }),
    ).toHaveAttribute('href', '/roms/rom-1?tab=all&importJob=job-1&fileItem=1');
    expect(screen.getByText('mystery.bin')).toBeInTheDocument();
    expect(screen.getByText('Check that the matching DAT is installed.')).toBeInTheDocument();
    expect(screen.getByText('scph5500.bin')).toBeInTheDocument();
    expect(screen.getByText('psx')).toBeInTheDocument();
  });

  it('re-queries with the chosen outcome filter', async () => {
    const user = userEvent.setup();
    render(<ProvenanceLedger jobId="job-1" />);

    await screen.findByText('nhl94.bin');
    await user.click(
      screen.getByRole('combobox', {
        name: 'Filter outcomes',
      }),
    );
    await user.click(
      await screen.findByRole('option', {
        name: 'Not stored',
        hidden: true,
      }),
    );

    await waitFor(() => {
      expect(mockGetJobItems).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            outcome: 'rejected',
          }),
        }),
      );
    });
  });

  it('paginates results and resets the cursor when searching paths', async () => {
    const user = userEvent.setup();
    mockGetJobItems.mockResolvedValue({
      data: {
        ...page,
        hasNextPage: true,
        nextCursor: 'cursor-1',
      },
    });
    render(<ProvenanceLedger jobId="job-1" />);

    await screen.findByText('nhl94.bin');
    await user.click(
      screen.getByRole('button', {
        name: 'Next',
      }),
    );

    await waitFor(() => {
      expect(mockGetJobItems).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            cursor: 'cursor-1',
          }),
        }),
      );
    });
    await user.type(
      screen.getByRole('textbox', {
        name: 'Search imported files',
      }),
      'folder',
    );
    await waitFor(() =>
      expect(mockGetJobItems).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            query: 'folder',
            cursor: undefined,
          }),
        }),
      ),
    );
  });

  it.each([
    'csv',
    'json',
  ] as const)('downloads complete %s item exports from the canonical job artifact route', async (format) => {
    render(
      <ProvenanceLedger
        jobId="job-1"
        addressable
      />,
      {
        routerOptions: {
          initialEntries: [
            '/jobs/job-1?fileOutcome=rejected',
          ],
        },
      },
    );
    await screen.findByText('mystery.bin');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Export details',
      }),
    );
    expect(screen.getByText('All files in this import')).toBeVisible();
    await userEvent.click(
      screen.getByRole('menuitem', {
        name: `Download ${format.toUpperCase()}`,
      }),
    );
    expect(authenticatedDownload).toHaveBeenCalledExactlyOnceWith(
      `/api/jobs/job-1/item-export?format=${format}`,
      `import.${format}`,
    );
  });
});
