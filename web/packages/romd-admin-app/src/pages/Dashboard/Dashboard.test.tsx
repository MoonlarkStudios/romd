import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render as renderWithoutProviders, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '../../contexts/AuthContext';
import { enrichmentWorkspaceKeys } from '../../hooks/api/enrichmentWorkspaceCache';
import { render } from '../../test/utils/render';
import { Roms } from '../Roms';
import { Dashboard } from './index';

const access = vi.hoisted(() => ({
  canManageUsers: true,
  canUploadRoms: true,
  canManageTitles: true,
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => access,
}));
vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getServerHealth: vi.fn(),
  getServerDiagnostics: vi.fn(),
  getCatalogStats: vi.fn(),
  getRomStats: vi.fn(),
  listRoms: vi.fn(),
  listDats: vi.fn(),
  listDatSubscriptions: vi.fn(),
  listManagedSystems: vi.fn(),
  listLibraries: vi.fn(),
  getLibrary: vi.fn(),
  listJobs: vi.fn(),
  listTrackedTitles: vi.fn(),
  getEnrichmentStats: vi.fn(),
  getEnrichmentWorkbenchStats: vi.fn(),
  getTrackedCollectionStats: vi.fn(),
  listAuditEvents: vi.fn(),
}));

import {
  getCatalogStats,
  getEnrichmentStats,
  getEnrichmentWorkbenchStats,
  getLibrary,
  getRomStats,
  getServerDiagnostics,
  getServerHealth,
  getTrackedCollectionStats,
  listAuditEvents,
  listDatSubscriptions,
  listDats,
  listJobs,
  listLibraries,
  listManagedSystems,
  listRoms,
  listTrackedTitles,
} from '@romd/admin-api-client';

const adminAuth: AuthContextValue = {
  user: {
    id: 'admin',
    email: 'admin@example.com',
    roles: [
      'Admin',
    ],
    libraryId: 'starter',
    consumerPortalUrl: 'https://play.example.test',
  },
  isAuthenticated: true,
  isLoading: false,
  error: null,
  retry: async () => {},
  login: async () => {},
  logout: async () => {},
};

function returns<T>(fn: T, data: unknown) {
  vi.mocked(fn as ReturnType<typeof vi.fn>).mockResolvedValue({
    data,
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(access, {
    canManageUsers: true,
    canUploadRoms: true,
    canManageTitles: true,
  });
  returns(listManagedSystems, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
  returns(listLibraries, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
  returns(listDatSubscriptions, []);
  returns(listDats, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
  returns(getRomStats, {
    unidentifiedCount: 2,
    unroutedCount: 7,
  });
  returns(getServerHealth, {
    totalRoms: 3,
    unidentifiedCount: 2,
    unroutedCount: 0,
  });
  returns(getLibrary, {
    id: 'starter',
    name: 'All Titles',
    starterSetupComplete: false,
    lastMaterializedAt: null,
  });
  returns(listJobs, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
  returns(getEnrichmentStats, {
    completed: '7',
    failed: '2',
    notFound: '3',
    lowConfidence: '1',
    pending: '0',
  });
  returns(getEnrichmentWorkbenchStats, {
    total: 1204,
    needsReview: 12,
    blocked: 3,
    processing: 1,
    automatic: 40,
  });
  returns(getTrackedCollectionStats, {
    trackedTitleCount: '10',
    satisfiedTitleCount: '8',
    missingTitleCount: '2',
    upgradeTitleCount: '1',
    completionPercent: '80',
    platforms: [],
  });
  returns(listAuditEvents, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
});
afterEach(() => {
  vi.useRealTimers();
});
it('links each attention count to its exact scope and only counts successful enrichment', async () => {
  render(<Dashboard />);
  await screen.findByLabelText('Review unidentified files');
  expect(
    screen.getByRole('link', {
      name: 'Review unidentified files',
    }),
  ).toHaveAttribute('href', '/roms?tab=all&status=unidentified');
  expect(
    screen.queryByRole('link', {
      name: /Review metadata/,
    }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('7').closest('a')).toHaveAttribute(
    'href',
    '/catalog?view=tracked&enrichmentStatus=Completed',
  );
  expect(
    screen.getByText('successfully enriched', {
      exact: false,
    }),
  ).toHaveTextContent('7 successfully enriched');
  expect(screen.getByText('8 / 10')).toBeInTheDocument();
  expect(listTrackedTitles).not.toHaveBeenCalled();
});
it('shows a failed section rather than an empty queue and lets the operator retry', async () => {
  vi.mocked(listJobs).mockResolvedValue({
    error: {
      detail: 'Unavailable',
    },
  } as Awaited<ReturnType<typeof listJobs>>);
  render(<Dashboard />);
  expect(await screen.findByText('Running unavailable')).toBeInTheDocument();
  expect(screen.queryByText('No jobs are running.')).not.toBeInTheDocument();
  expect(screen.queryByText('No outstanding items')).not.toBeInTheDocument();
  expect(screen.getByText('8 / 10')).toBeInTheDocument();
  returns(listJobs, {
    items: [],
    nextCursor: null,
    hasNextPage: false,
  });
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Refresh',
      exact: true,
    }),
  );
  expect(await screen.findByText('No jobs are running.')).toBeInTheDocument();
});
it('uses bounded outcome queries and excludes administrator data for other roles', async () => {
  access.canManageUsers = false;
  render(<Dashboard />);
  await screen.findByText('8 / 10');
  expect(listAuditEvents).not.toHaveBeenCalled();
  expect(listLibraries).not.toHaveBeenCalled();
  expect(listManagedSystems).not.toHaveBeenCalled();
  expect(listDatSubscriptions).not.toHaveBeenCalled();
  expect(screen.queryByText('Recent administrative changes')).not.toBeInTheDocument();
  await waitFor(() => expect(listJobs).toHaveBeenCalledTimes(3));
  for (const outcome of [
    'running',
    'queued',
    'partial',
  ])
    expect(listJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          outcome,
          archive: 'active',
          limit: 5,
        },
      }),
    );
});
it('shows the four current enrichment counts linked to their review queue states, apart from the tracked total', async () => {
  render(<Dashboard />);
  const views = [
    [
      'Needs review',
      'NeedsReview',
      '12',
    ],
    [
      'Blocked',
      'Blocked',
      '3',
    ],
    [
      'Processing',
      'Processing',
      '1',
    ],
    [
      'Automatic',
      'Automatic',
      '40',
    ],
  ];
  for (const [label, view, count] of views) {
    const link = await screen.findByRole('link', {
      name: label,
    });
    expect(link).toHaveAttribute('href', `/catalog?view=review&state=${view}`);
    expect(link).toHaveAccessibleDescription(count);
  }
  expect(screen.getByText('1,204 tracked titles')).toBeInTheDocument();
  expect(screen.getByText('A title can appear in more than one count.')).toBeInTheDocument();
  expect(screen.queryByText('Settled')).not.toBeInTheDocument();
  expect(screen.getByText('7').closest('a')).toHaveAttribute(
    'href',
    '/catalog?view=tracked&enrichmentStatus=Completed',
  );
  expect(getEnrichmentWorkbenchStats).toHaveBeenCalledWith(
    expect.objectContaining({
      query: {
        query: undefined,
      },
    }),
  );
});
it('reads enrichment counts once rather than polling them', async () => {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
  });
  render(<Dashboard />);
  expect(await screen.findByText('1,204 tracked titles')).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(getEnrichmentWorkbenchStats).toHaveBeenCalledTimes(1);
});
it('reads the enrichment workspace counts cache entry instead of a second copy', async () => {
  const cache = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  cache.setQueryData(enrichmentWorkspaceKeys.counts(''), {
    total: 9,
    needsReview: 2,
    blocked: 0,
    processing: 0,
    automatic: 1,
  });
  renderWithoutProviders(
    <MantineProvider env="test">
      <QueryClientProvider client={cache}>
        <MemoryRouter>
          <AuthContext.Provider value={adminAuth}>
            <Dashboard />
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(await screen.findByText('9 tracked titles')).toBeInTheDocument();
  expect(getEnrichmentWorkbenchStats).not.toHaveBeenCalled();
});

it('guides the administrator to system setup, imports and the assigned draft before any files arrive', async () => {
  returns(getServerHealth, {
    totalRoms: 0,
    identifiedCount: 0,
  });
  render(<Dashboard />, {
    auth: adminAuth,
  });

  await screen.findByText('Set up your first library');
  expect(
    screen.getByRole('link', {
      name: 'Import files',
    }),
  ).toHaveAttribute('href', '/roms/import');
  expect(
    screen.getByRole('link', {
      name: 'Set up a system',
    }),
  ).toHaveAttribute('href', '/systems');
  expect(
    screen.getByRole('link', {
      name: 'Review import results',
    }),
  ).toHaveAttribute('href', '/jobs?type=upload');
  expect(
    screen.getByRole('link', {
      name: 'Open All Titles draft',
    }),
  ).toHaveAttribute('href', '/libraries/starter?tab=games');
});

it('keeps import and routing actions available when identified files have no game', async () => {
  returns(getServerHealth, {
    totalRoms: 1,
    identifiedCount: 1,
    routedCount: 0,
    unroutedCount: 1,
  });
  render(<Dashboard />, {
    auth: adminAuth,
  });

  await screen.findByText('Files without a destination');
  expect(
    screen.queryByRole('link', {
      name: 'Review All Titles',
    }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole('link', {
      name: 'Review files without a game',
    }),
  ).toHaveAttribute('href', '/roms?tab=all&status=unrouted');
  expect(
    screen.getByRole('link', {
      name: 'Import files',
    }),
  ).toHaveAttribute('href', '/roms/import');
  expect(
    screen.getByRole('link', {
      name: 'Review import results',
    }),
  ).toHaveAttribute('href', '/jobs?type=upload');
});

it('links routed imports to review and restores the normal Dashboard after publication', async () => {
  returns(getServerHealth, {
    totalRoms: 2,
    identifiedCount: 2,
    routedCount: 1,
    unroutedCount: 1,
  });
  render(<Dashboard />, {
    auth: adminAuth,
  });
  expect(
    await screen.findByRole('link', {
      name: 'Review All Titles',
    }),
  ).toHaveAttribute('href', '/libraries/starter?tab=games');
  expect(
    screen.getByRole('link', {
      name: 'Import files',
    }),
  ).toHaveAttribute('href', '/roms/import');
  expect(
    screen.getByRole('link', {
      name: 'Review files without a game',
    }),
  ).toHaveAttribute('href', '/roms?tab=all&status=unrouted');

  returns(getLibrary, {
    id: 'starter',
    name: 'All Titles',
    starterSetupComplete: true,
    lastMaterializedAt: '2026-11-26T00:00:00Z',
    needsMaterialization: true,
  });
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Refresh',
    }),
  );

  await waitFor(() =>
    expect(screen.queryByText('Set up your first library')).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole('link', {
      name: 'Open consumer portal',
    }),
  ).toHaveAttribute('href', 'https://play.example.test');
});

it('keeps the Dashboard for an established installation with its own assigned draft', async () => {
  returns(getLibrary, {
    id: 'starter',
    name: 'Private audience',
    starterSetupComplete: null,
    lastMaterializedAt: null,
  });
  render(<Dashboard />, {
    auth: adminAuth,
  });
  await screen.findByText('8 / 10');
  expect(screen.queryByText('Set up your first library')).not.toBeInTheDocument();
});
it('omits enrichment counts for roles that cannot manage titles', async () => {
  access.canManageTitles = false;
  render(<Dashboard />);
  await screen.findByText('8 / 10');
  expect(
    screen.queryByRole('heading', {
      name: 'Enrichment',
    }),
  ).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Refresh',
      exact: true,
    }),
  );
  await waitFor(() => expect(getServerHealth).toHaveBeenCalledTimes(2));
  expect(getEnrichmentWorkbenchStats).not.toHaveBeenCalled();
  expect(listDats).not.toHaveBeenCalled();
});
it('shows an honest all-clear for empty summaries and an invitation to track titles', async () => {
  returns(getEnrichmentWorkbenchStats, {
    total: 0,
    needsReview: 0,
    blocked: 0,
    automatic: 0,
    processing: 0,
  });
  returns(getServerHealth, {
    unidentifiedCount: 0,
    unroutedCount: 0,
  });
  returns(getEnrichmentStats, {
    completed: '0',
    failed: '0',
    notFound: '0',
    lowConfidence: '0',
  });
  returns(getTrackedCollectionStats, {
    trackedTitleCount: '0',
  });
  render(<Dashboard />);
  expect(await screen.findByText('No outstanding items')).toBeInTheDocument();
  expect(
    screen.getByText('Track titles in Catalog to define your collection goals.'),
  ).toBeInTheDocument();
});

it.each([
  [
    'unidentified',
    'Review unidentified files',
  ],
  [
    'unrouted',
    'Review files without a destination',
  ],
])('opens the actual %s inventory from a mixed summary', async (status, label) => {
  returns(getServerHealth, {
    unidentifiedCount: 2,
    unroutedCount: 7,
  });
  returns(listRoms, {
    items: [
      {
        id: 'a',
        originalFilename: 'sample.rom',
        status,
        size: 1024,
      },
    ],
    nextCursor: null,
    hasNextPage: false,
  });
  render(
    <Routes>
      <Route
        path="/"
        element={<Dashboard />}
      />
      <Route
        path="/roms"
        element={<Roms />}
      />
    </Routes>,
  );
  await userEvent.click(await screen.findByLabelText(label));
  expect(await screen.findByText('sample.rom')).toBeVisible();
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
});

it('distinguishes a truncated partial queue, source updates and unpublished libraries', async () => {
  vi.mocked(listJobs).mockImplementation(
    async (options) =>
      ({
        data:
          options?.query?.outcome === 'partial'
            ? {
                items: Array(5).fill({}),
                hasNextPage: true,
                nextCursor: 'next',
              }
            : {
                items: [],
                hasNextPage: false,
              },
      }) as Awaited<ReturnType<typeof listJobs>>,
  );
  returns(listManagedSystems, {
    items: [
      {
        key: 'nes',
        enabled: true,
        state: 'Ready',
      },
    ],
    nextCursor: null,
    hasNextPage: false,
  });
  returns(listDatSubscriptions, [
    {
      systemKey: 'nes',
      activeDatId: 'source',
      state: 'UpdateAvailable',
    },
  ]);
  returns(listLibraries, {
    items: [
      {
        configurationState: 'Valid',
        lastMaterializedAt: null,
      },
      {
        configurationState: 'Invalid',
      },
    ],
    nextCursor: null,
    hasNextPage: false,
  });
  render(<Dashboard />);
  const partial = await screen.findByLabelText('Review jobs completed with errors');
  expect(partial).toHaveAccessibleDescription('5+');
  expect(partial).toHaveAttribute('href', '/jobs?outcome=partial');
  expect(screen.getByLabelText('Review systems needing attention')).toHaveAttribute(
    'href',
    '/systems?attention=1',
  );
  expect(
    screen.getByLabelText('Review libraries awaiting publication'),
  ).toHaveAccessibleDescription('1');
  expect(screen.getByLabelText('Review invalid library rules')).toHaveAttribute(
    'href',
    '/libraries?status=invalid',
  );
  expect(screen.queryByText('No outstanding items')).not.toBeInTheDocument();
});

it('keeps system and release review filters together and runs expensive checks on request only', async () => {
  returns(getTrackedCollectionStats, {
    trackedTitleCount: 10,
    satisfiedTitleCount: 7,
    missingTitleCount: 3,
    upgradeTitleCount: 1,
    completionPercent: 70,
    platforms: [
      {
        systemKey: 'snes',
        platformName: 'SNES',
        trackedTitleCount: 10,
        completionPercent: 70,
        missingTitleCount: 3,
        upgradeTitleCount: 1,
      },
    ],
  });
  returns(getCatalogStats, {
    totalCount: 2,
  });
  returns(getServerDiagnostics, {
    generatedAt: '2026-01-10T10:00:00Z',
    storage: {
      dataVolumeAvailability: 'Available',
      dataVolumeFreeBytes: '5368709120',
    },
  });
  render(<Dashboard />);
  const missing = await screen.findByLabelText('SNES — 3 titles without a complete release');
  expect(missing).toHaveAttribute(
    'href',
    '/catalog?view=tracked&releaseReview=missing&systemKey=snes',
  );
  expect(screen.getByLabelText('SNES — 1 title missing a preferred release')).toHaveAttribute(
    'href',
    '/catalog?view=tracked&releaseReview=upgrades&systemKey=snes',
  );
  expect(getCatalogStats).not.toHaveBeenCalled();
  expect(getServerDiagnostics).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('Artwork gaps'));
  expect(await screen.findByText(/Missing dedicated poster/)).toHaveAttribute(
    'href',
    '/catalog?view=tracked&artworkStatus=Poster',
  );
  expect(getCatalogStats).toHaveBeenCalledWith(
    expect.objectContaining({
      query: {
        tracked: 'tracked',
        artworkStatus: 'Poster',
      },
    }),
  );
  await userEvent.click(screen.getByText('Check free space'));
  expect(await screen.findByText(/5 GB free/)).toBeVisible();
});

it('uses the exact scoped failure count, bounded DATs and deferred publications', async () => {
  returns(getServerHealth, {
    failedJobCount: 87,
    unidentifiedCount: 0,
    unroutedCount: 0,
  });
  returns(listDats, {
    items: Array(5).fill({}),
    hasNextPage: true,
    nextCursor: 'more',
  });
  vi.mocked(listJobs).mockImplementation(
    async (options) =>
      ({
        data: {
          items:
            options?.query?.outcome === 'deferred'
              ? [
                  {},
                ]
              : [],
          hasNextPage: false,
          nextCursor: null,
        },
      }) as Awaited<ReturnType<typeof listJobs>>,
  );
  render(<Dashboard />);
  expect(await screen.findByLabelText('Review failed jobs')).toHaveAccessibleDescription('87');
  expect(screen.getByLabelText('Review catalogs without a system')).toHaveAccessibleDescription(
    '5+',
  );
  expect(listDats).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Review deferred publications')).toHaveAttribute(
    'href',
    '/jobs?outcome=deferred&type=materialization',
  );
  expect(listJobs).toHaveBeenCalledWith(
    expect.objectContaining({
      query: {
        outcome: 'deferred',
        jobType: 'materialization',
        limit: 5,
        archive: 'active',
      },
    }),
  );
  expect(listAuditEvents).toHaveBeenCalledWith(
    expect.objectContaining({
      query: {
        limit: 5,
      },
    }),
  );
});

it.each([
  'Processing',
  'NeedsCatalog',
  'NeedsAttention',
])('keeps the source step visible for %s even with an installed DAT', async (state) => {
  returns(listManagedSystems, {
    items: [
      {
        key: 'snes',
        enabled: true,
        state,
        catalogCount: 1,
      },
    ],
    hasNextPage: false,
    nextCursor: null,
  });
  returns(getServerHealth, {
    routedCount: 0,
    unroutedCount: 0,
    totalRoms: 0,
  });
  render(<Dashboard />, {
    auth: adminAuth,
  });
  expect(
    await screen.findByRole('link', {
      name: 'Review catalog sources',
    }),
  ).toHaveAttribute('href', '/systems/snes?tab=sources');
  expect(screen.getByText('Step 2 of 4')).toBeVisible();
});

it('shows only one card when a queued job starts between requests', async () => {
  vi.mocked(listJobs).mockImplementation(
    async (options) =>
      ({
        data: {
          items: [
            'running',
            'queued',
          ].includes(options?.query?.outcome ?? '')
            ? [
                {
                  id: 'same',
                  jobType: 'upload',
                  sourceFilename: 'set.zip',
                  phase: options?.query?.outcome === 'running' ? 'Processing' : 'Pending',
                },
              ]
            : [],
          hasNextPage: false,
          nextCursor: null,
        },
      }) as Awaited<ReturnType<typeof listJobs>>,
  );
  render(<Dashboard />);
  expect(await screen.findByText('Import set.zip')).toBeVisible();
  expect(
    screen.getAllByRole('link', {
      name: /set\.zip/,
    }),
  ).toHaveLength(1);
});
