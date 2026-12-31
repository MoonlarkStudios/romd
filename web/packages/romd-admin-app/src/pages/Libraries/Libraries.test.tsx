import { MantineProvider } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { getCollection, getLibrary, updateCollection } from '@romd/admin-api-client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, Route, RouterProvider, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftGuardProvider } from '../../components/Administration/DraftGuard';
import { AudiencePreview } from '../../components/AudiencePreview/AudiencePreview';
import { useUpdateCollection } from '../../hooks/api/useCollectionManagement';
import { libraryPublicationKey } from '../../hooks/api/useLibraryPublication';
import {
  type EssentialsStage,
  essentialsPage,
  essentialsStats,
} from '../../test/fixtures/essentials';
import { completePage } from '../../test/fixtures/referencePages';
import { render } from '../../test/utils/render';
import { evaluationPage, finalPage } from '../../test/workspacePages';
import { affectedDrafts, CollectionImpact } from '../Collections/CollectionImpact';
import { Libraries } from './index';
import { LibraryCollections } from './LibraryCollections';
import { LibraryGames } from './LibraryGames';
import { LibraryRules } from './LibraryRules';
import { LibraryRelationships } from './LibrarySource';
import { LibraryWorkspace } from './LibraryWorkspace';

vi.mock('../../hooks/api/useJobs', async (original) => ({
  ...(await original<typeof import('../../hooks/api/useJobs')>()),
  useJobs: () => ({
    data: [],
  }),
}));

import { TitleOverridePicker, toConfiguration, toFormState } from './libraryForm';
import { defaultLibraryConfiguration } from './libraryOptions';

vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getLibrary: vi.fn(),
  getLibrarySetup: vi.fn(),
  updateLibrarySetup: vi.fn(),
  getCollection: vi.fn(),
  getLibraryPreviewStats: vi.fn(),
  getLibraryTitleVisibility: vi.fn(),
  listLibraryTitleReleaseDiagnostics: vi.fn(),
  getJob: vi.fn(),
  listLibraries: vi.fn(),
  listBundles: vi.fn(),
  getBundle: vi.fn(),
  materializeLibrary: vi.fn(),
  getLibraryPublicationStatus: vi.fn(),
  reviewLibraryPublication: vi.fn(),
  createLibrary: vi.fn(),
  previewLibraryConfiguration: vi.fn(),
  updateLibrary: vi.fn(),
  updateCollection: vi.fn(),
  listLibraryAttachments: vi.fn(),
  replaceLibraryAttachments: vi.fn(),
  listLibraryPreviewTitles: vi.fn(),
  listCollections: vi.fn(),
  listAdminSystems: vi.fn(),
  listDats: vi.fn(),
  getCatalogFilters: vi.fn(),
  getMe: vi.fn(),
  getTitle: vi.fn(),
  listCatalogTitles: vi.fn(),
  exportLibrary: vi.fn(),
}));

import {
  createLibrary,
  exportLibrary,
  getBundle,
  getCatalogFilters,
  getJob,
  getLibraryPreviewStats,
  getLibraryPublicationStatus,
  getLibrarySetup,
  getLibraryTitleVisibility,
  getTitle,
  listAdminSystems,
  listBundles,
  listCatalogTitles,
  listCollections,
  listDats,
  listLibraries,
  listLibraryAttachments,
  listLibraryPreviewTitles,
  listLibraryTitleReleaseDiagnostics,
  materializeLibrary,
  previewLibraryConfiguration,
  replaceLibraryAttachments,
  reviewLibraryPublication,
  updateLibrary,
  updateLibrarySetup,
} from '@romd/admin-api-client';

const library: Library = {
  id: 'kids',
  name: 'Kids',
  collectionIds: [
    'coop',
  ],
  configuration: defaultLibraryConfiguration,
  configurationState: 'Valid',
  isDefault: false,
  needsMaterialization: false,
  itemCount: 12,
  publishedGameCount: 3,
  exportFormats: [
    {
      format: 'original',
      label: 'Original',
    },
    {
      format: 'rvz',
      label: 'RVZ',
    },
    {
      format: 'chd',
      label: 'CHD',
    },
  ],
  createdAt: '2026-09-01T00:00:00Z',
  lastMaterializedAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
};
const attachment = {
  collectionId: 'coop',
  name: 'Couch Co-op',
  description: 'Play together',
  coverUrl: null,
  sortOrder: 0,
  isFeatured: true,
  visibleCount: 12,
  totalCount: 20,
  libraryCount: 2,
};
const posterUrl = '/artwork/zelda/card/current';
const poster = {
  role: 'Poster',
  url: posterUrl,
};

it('hands the assigned starter library off to the consumer portal and People after publication', async () => {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      id: 'starter',
      starterSetupComplete: true,
      name: 'All Titles',
    },
  } as never);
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
          '/libraries/starter?tab=games',
        ],
      },
      auth: {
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
      },
    },
  );
  expect(
    await screen.findByRole('link', {
      name: 'Open consumer portal',
    }),
  ).toHaveAttribute('href', 'https://play.example.test');
  expect(
    screen.getByRole('link', {
      name: 'Go to People',
    }),
  ).toHaveAttribute('href', '/libraries/starter?tab=access');
});

it('creates an ordinary All Titles draft with broad owned-game rules when the preset is chosen', async () => {
  vi.mocked(createLibrary).mockResolvedValue({
    data: {
      ...library,
      id: 'all-titles',
      name: 'All Titles',
    },
  } as never);
  render(<Libraries />);

  await userEvent.click(
    screen.getByRole('button', {
      name: 'New library',
    }),
  );
  await userEvent.click(
    screen.getByRole('radio', {
      name: /All Titles/,
    }),
  );
  expect(
    screen.getByRole('textbox', {
      name: 'Library name',
    }),
  ).toHaveValue('All Titles');
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Create draft',
    }),
  );

  await waitFor(() =>
    expect(createLibrary).toHaveBeenCalledWith({
      body: {
        name: 'All Titles',
        configuration: {
          ...defaultLibraryConfiguration,
          includeUntrackedTitles: true,
          showMissingGames: false,
          contentRatingPolicy: {
            ...defaultLibraryConfiguration.contentRatingPolicy,
            maxMinimumAge: null,
            allowRefusedClassification: true,
            unknownRatingPolicy: 'Allow',
          },
        },
      },
    }),
  );
});

beforeEach(() => {
  vi.mocked(getLibraryPublicationStatus).mockResolvedValue({
    data: {
      latestAttempt: null,
    },
  } as never);
  vi.mocked(reviewLibraryPublication).mockResolvedValue({
    data: {
      revision: 'review-revision',
      checkedAt: library.updatedAt,
      publishedAt: library.lastMaterializedAt,
      publishedGames: 4,
      projectedGames: 1,
      assignedAccounts: 1,
      addedGames: 0,
      removedGames: 3,
      addedExamples: [],
      removedExamples: [
        {
          id: 'chrono',
          name: 'Chrono Trigger',
          reason: 'UnknownRatingNeedsReview',
        },
      ],
      shelvesEmptied: 0,
      shelvesEmptiedExamples: [],
    },
  } as never);
  vi.clearAllMocks();
  vi.mocked(previewLibraryConfiguration).mockResolvedValue({
    data: evaluationPage({
      evaluatedAt: '2026-09-07T00:00:00Z',
      savedCount: 12,
      matchingCount: 12,
      addedCount: 0,
      removedCount: 0,
      removalReasons: [],
      items: [],
      nextCursor: null,
      hasNextPage: false,
    }),
  } as never);
  vi.mocked(getLibrary).mockResolvedValue({
    data: library,
  } as never);
  vi.mocked(getLibraryPreviewStats).mockResolvedValue({
    data: {
      ...essentialsStats('published'),
      collections: [
        {
          ...attachment,
          liveCount: 12,
          draftCount: 15,
        },
      ],
    },
  } as never);
  vi.mocked(listLibraryPreviewTitles).mockResolvedValue({
    data: {
      items: [],
      nextCursor: null,
      hasNextPage: false,
    },
  } as never);
  vi.mocked(listLibraries).mockResolvedValue({
    data: finalPage([
      library,
    ]),
  } as never);
  vi.mocked(listLibraryAttachments).mockResolvedValue({
    data: [
      attachment,
    ],
  } as never);
  vi.mocked(replaceLibraryAttachments).mockResolvedValue({
    data: undefined,
  } as never);
  vi.mocked(listCollections).mockResolvedValue({
    data: finalPage([
      {
        id: 'coop',
        name: 'Couch Co-op',
      },
      {
        id: 'arcade',
        name: 'Arcade Essentials',
      },
    ]),
  } as never);
  vi.mocked(listAdminSystems).mockResolvedValue({
    data: completePage([]),
  } as never);
  vi.mocked(listDats).mockResolvedValue({
    data: finalPage([]),
  } as never);
  vi.mocked(getCatalogFilters).mockResolvedValue({
    data: {
      genres: [],
    },
  } as never);
  vi.mocked(getTitle).mockResolvedValue({
    data: {
      id: 'game',
      name: 'Mario',
    },
  } as never);
});

describe('Library sources and audience limits', () => {
  function setup(
    handpickedCount = 0,
    configuration: Library['configuration'] = {
      ...defaultLibraryConfiguration,
      titleSelectionMode: 'Builder',
      sourceCollectionIds: [
        'arcade',
      ],
    },
  ) {
    let current: Library = {
      ...library,
      revision: 'revision-1',
      handpickedCount,
      excludedCount: 3,
      configuration,
    };
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage([
        {
          id: 'arcade',
          name: 'Arcade Essentials',
          behavior: 'Smart',
          itemCount: 222,
        },
        {
          id: 'coop',
          name: 'Couch Co-op',
          behavior: 'Curated',
          itemCount: 18,
        },
      ]),
    } as never);
    vi.mocked(getLibrarySetup).mockImplementation(
      async () =>
        ({
          data: current,
        }) as never,
    );
    vi.mocked(updateLibrarySetup).mockImplementation(async ({ body }) => {
      current = {
        ...current,
        configuration: body,
        revision: 'revision-2',
      };
      return {
        data: current,
      } as never;
    });
    vi.mocked(previewLibraryConfiguration).mockImplementation(
      async () =>
        ({
          data: evaluationPage({
            setupRevision: current.revision,
            eligibleByCollection: {
              arcade: 10,
            },
            visibleOwnedCount: 9,
            playableCount: 8,
            evaluatedAt: library.updatedAt,
            savedCount: 12,
            matchingCount: 10,
            addedCount: 0,
            removedCount: 2,
            removalReasons: [],
            items: [],
          }),
        }) as never,
    );
    const router = createMemoryRouter(
      [
        {
          path: '/libraries/:libraryId',
          element: <LibraryWorkspace />,
        },
      ],
      {
        initialEntries: [
          '/libraries/kids?tab=sources',
        ],
      },
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
    renderBare(
      <MantineProvider env="test">
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    return router;
  }
  it('combines source and limit edits without fetching 30,000 picks, updating shelves or publishing', async () => {
    const router = setup(30000);
    const user = userEvent.setup();
    expect(await screen.findByText('10 eligible games')).toBeVisible();
    const destinations = within(
      screen.getByRole('tablist', {
        name: 'Library',
      }),
    ).getAllByRole('tab');
    expect(destinations.map((tab) => tab.textContent)).toEqual([
      'Games',
      'Composition',
      'People',
      'Settings',
    ]);
    expect(destinations[1]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('9 visible owned')).toBeVisible();
    expect(screen.getByText('10 of 222 eligible')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'View selection in Arcade Essentials',
      }),
    ).toHaveAttribute('href', '/collections/arcade?tab=selection');
    expect(screen.getByText('8 playable')).toBeVisible();
    expect(screen.getByText('30,000 handpicked').closest('a')).toHaveAttribute(
      'href',
      '/libraries/kids?tab=sources&choice=Handpicked',
    );
    expect(screen.getByText('3 excluded here').closest('a')).toHaveAttribute(
      'href',
      '/libraries/kids?tab=sources&choice=Excluded',
    );
    expect(previewLibraryConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          useSavedChoices: true,
          limit: 24,
        }),
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Add collection',
      }),
    );
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    expect(screen.getByLabelText('Display Couch Co-op')).toBeDisabled();
    expect(
      screen.getByRole('button', {
        name: 'Create collection',
      }),
    ).toBeDisabled();
    await user.click(
      screen.getByRole('tab', {
        name: 'Audience limits',
      }),
    );
    await user.click(
      await screen.findByLabelText('Maximum content-rating age', {
        selector: 'input',
      }),
    );
    await user.click(
      await screen.findByRole('option', {
        name: '10+',
        hidden: true,
      }),
    );
    await user.click(
      screen.getByRole('tab', {
        name: 'Sources',
      }),
    );
    expect(screen.getByText('Couch Co-op')).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: 'Save draft',
      }),
    );
    await waitFor(() =>
      expect(updateLibrarySetup).toHaveBeenCalledWith({
        path: {
          libraryId: 'kids',
        },
        headers: {
          'If-Match': '"revision-1"',
        },
        body: expect.objectContaining({
          sourceCollectionIds: [
            'arcade',
            'coop',
          ],
          includeTitleIds: [],
          excludeTitleIds: [],
          contentRatingPolicy: expect.objectContaining({
            maxMinimumAge: 10,
          }),
        }),
      }),
    );
    expect(router.state.location.search).toBe('?tab=sources');
    expect(getLibrary).not.toHaveBeenCalled();
    expect(updateLibrary).not.toHaveBeenCalled();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
  it('unpacks only the requested bundle, deduplicates overlapping links and reviews the draft without touching shelves', async () => {
    const starter = {
      id: 'starter',
      name: 'Starter',
      version: 'starter-1',
      collectionIds: [
        'arcade',
        'coop',
      ],
    };
    const shared = {
      id: 'shared',
      name: 'Shared',
      version: 'shared-1',
      collectionIds: [
        'coop',
      ],
    };
    vi.mocked(getBundle).mockImplementation(async ({ path }) => {
      const bundle = path.bundleId === 'starter' ? starter : shared;
      return {
        data: {
          ...bundle,
          revision: bundle.version,
          gameCount: 222,
          libraries: [],
          collections: bundle.collectionIds.map((id) => ({
            id,
            name: id,
            behavior: 'Curated',
            gameCount: 18,
          })),
        },
      } as never;
    });
    setup(30000, {
      ...defaultLibraryConfiguration,
      titleSelectionMode: 'Builder',
      sourceCollectionIds: [
        'arcade',
      ],
      bundles: [
        starter,
        shared,
      ],
    });
    const user = userEvent.setup();
    const starterRow = within(
      await screen.findByRole('region', {
        name: 'Starter bundle',
      }),
    );
    await user.click(
      starterRow.getByRole('button', {
        name: /Starter/,
      }),
    );
    const unpack = await starterRow.findByRole('button', {
      name: 'Unpack',
    });
    await waitFor(() => expect(unpack).toBeEnabled());
    await user.click(unpack);
    const next = {
      bundles: [
        shared,
      ],
      sourceCollectionIds: [
        'arcade',
        'coop',
      ],
      includeTitleIds: [],
      excludeTitleIds: [],
    };
    await waitFor(() =>
      expect(
        vi.mocked(previewLibraryConfiguration).mock.calls.at(-1)?.[0].body.configuration,
      ).toMatchObject(next),
    );
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    expect(
      screen.getByRole('region', {
        name: 'Shared bundle',
      }),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: 'Save draft',
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(updateLibrarySetup).mock.calls.at(-1)?.[0].body).toMatchObject(next),
    );
    expect(getLibrary).not.toHaveBeenCalled();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
  it('warns on the last source and keeps the edit until a stale setup is explicitly reloaded', async () => {
    setup();
    const user = userEvent.setup();
    vi.mocked(updateLibrarySetup).mockResolvedValueOnce({
      error: {
        detail: 'Draft changed',
      },
      response: {
        status: 412,
      },
    } as never);
    await user.click(await screen.findByLabelText('Remove Arcade Essentials as a game source'));
    expect(screen.getByText('No games will be supplied')).toBeVisible();
    await user.click(
      screen.getByRole('switch', {
        name: /All tracked games/,
      }),
    );
    expect(screen.queryByText('No games will be supplied')).toBeNull();
    await user.click(
      screen.getByRole('button', {
        name: 'Save draft',
      }),
    );
    const reload = await screen.findByRole('button', {
      name: 'Reload saved setup',
    });
    expect(
      screen.getByRole('switch', {
        name: /All tracked games/,
      }),
    ).toBeChecked();
    expect(
      screen.getByRole('button', {
        name: 'Save draft',
      }),
    ).toBeDisabled();
    await user.click(reload);
    expect(await screen.findByLabelText('Remove Arcade Essentials as a game source')).toBeVisible();
    expect(
      screen.getByRole('switch', {
        name: /All tracked games/,
      }),
    ).not.toBeChecked();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });
  it('keeps large legacy handpicked libraries intact until explicit conversion', async () => {
    setup(30000, {
      ...defaultLibraryConfiguration,
      titleSelectionMode: 'IncludeOnly',
    });
    const user = userEvent.setup();
    expect(
      await screen.findByRole('link', {
        name: 'Review conversion',
      }),
    ).toHaveAttribute('href', '/libraries/kids?tab=games');
    expect(
      screen.queryByRole('switch', {
        name: /All tracked games/,
      }),
    ).toBeNull();
    expect(screen.getByText('30,000 handpicked')).toBeVisible();
    await user.click(
      screen.getByRole('tab', {
        name: 'Audience limits',
      }),
    );
    await user.click(
      await screen.findByRole('switch', {
        name: /Include untracked titles/,
      }),
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Save draft',
      }),
    );
    await waitFor(() =>
      expect(updateLibrarySetup).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [],
            excludeTitleIds: [],
            includeUntrackedTitles: true,
          }),
        }),
      ),
    );
    expect(getLibrary).not.toHaveBeenCalled();
    expect(updateLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
  it('confirms a Dynamic shelf separately, preserves order and highlights and leaves access alone', async () => {
    setup(0, {
      ...defaultLibraryConfiguration,
      titleSelectionMode: 'Builder',
      sourceCollectionIds: [
        'arcade',
      ],
      sourceLibraryId: 'parent',
      inheritCollections: true,
    });
    const user = userEvent.setup();
    const select = await screen.findByRole('combobox', {
      name: 'Display Arcade Essentials',
    });
    await waitFor(() => expect(select).toHaveValue('games'));
    await user.selectOptions(select, 'shelf');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Dynamic shelf updates automatically/)).toBeVisible();
    expect(dialog.getByText(/sets the shelf order locally/)).toBeVisible();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    await user.click(
      dialog.getByRole('button', {
        name: 'Change shelf now',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith({
        path: {
          libraryId: 'kids',
        },
        body: {
          collections: [
            {
              collectionId: 'coop',
              isFeatured: true,
            },
            {
              collectionId: 'arcade',
              isFeatured: false,
              confirmSmart: true,
            },
          ],
        },
      }),
    );
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
});

it('queues an explicit library ZIP with the selected format and links its progress', async () => {
  vi.mocked(exportLibrary).mockResolvedValue({
    data: {
      jobId: 'export-job',
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  const user = userEvent.setup();
  await user.selectOptions(
    await screen.findByRole('combobox', {
      name: 'Library export format',
    }),
    'rvz',
  );
  await user.click(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  expect(exportLibrary).toHaveBeenCalledWith({
    body: {
      libraryId: 'kids',
      format: 'rvz',
    },
  });
  expect(
    await screen.findByRole('link', {
      name: 'View export progress',
    }),
  ).toHaveAttribute('href', '/jobs/export-job');
  expect(screen.getByRole('alert')).toHaveTextContent('RVZ where available');
});

it('defaults library ZIPs to original and surfaces queue failures without a progress link', async () => {
  vi.mocked(exportLibrary).mockResolvedValue({
    error: {
      status: 409,
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  const button = await screen.findByRole('button', {
    name: 'Export library ZIP',
  });
  await userEvent.click(button);
  expect(exportLibrary).toHaveBeenCalledWith({
    body: {
      libraryId: 'kids',
      format: 'original',
    },
  });
  expect(await screen.findByText('Failed to start export')).toBeInTheDocument();
  expect(
    screen.queryByRole('link', {
      name: 'View export progress',
    }),
  ).not.toBeInTheDocument();
});

it.each([
  'queued',
  'failed',
] as const)('keeps the explicit CHD library request and shows honest %s progress', async (outcome) => {
  vi.mocked(exportLibrary).mockResolvedValue(
    (outcome === 'queued'
      ? {
          data: {
            jobId: 'chd-export-job',
          },
        }
      : {
          error: {
            status: 403,
          },
        }) as never,
  );
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  const user = userEvent.setup();
  const selection = await screen.findByRole('combobox', {
    name: 'Library export format',
  });
  expect(selection).toHaveValue('original');
  await user.selectOptions(selection, 'chd');
  await user.click(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  expect(exportLibrary).toHaveBeenCalledExactlyOnceWith({
    body: {
      libraryId: 'kids',
      format: 'chd',
    },
  });
  if (outcome === 'queued') {
    expect(
      await screen.findByRole('link', {
        name: 'View export progress',
      }),
    ).toHaveAttribute('href', '/jobs/chd-export-job');
    expect(screen.getByRole('alert')).toHaveTextContent('CHD where available');
  } else {
    expect(await screen.findByText('Failed to start export')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: 'View export progress',
      }),
    ).not.toBeInTheDocument();
  }
  await waitFor(() => expect(selection).toBeEnabled());
  expect(selection).toHaveValue('chd');
});

function renderExportWorkspace(exportFormats: Library['exportFormats']) {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      exportFormats,
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: {
              queries: {
                retry: false,
              },
            },
          })
        }
      >
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
}

it('lists only the export formats the server offers for the library, with its labels', async () => {
  vi.mocked(exportLibrary).mockResolvedValue({
    data: {
      jobId: 'disc-export-job',
    },
  } as never);
  renderExportWorkspace([
    {
      format: 'original',
      label: 'Original',
    },
    {
      format: 'rvz',
      label: 'Disc image',
    },
  ]);
  const user = userEvent.setup();
  const selection = await screen.findByRole('combobox', {
    name: 'Library export format',
  });
  expect(
    Array.from(selection.querySelectorAll('option')).map((option) => option.textContent),
  ).toEqual([
    'Original',
    'Disc image where available',
  ]);
  await user.selectOptions(selection, 'rvz');
  await user.click(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  expect(exportLibrary).toHaveBeenCalledExactlyOnceWith({
    body: {
      libraryId: 'kids',
      format: 'rvz',
    },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('Disc image where available');
});

it('exports an original-only library without a format choice', async () => {
  vi.mocked(exportLibrary).mockResolvedValue({
    data: {
      jobId: 'original-export-job',
    },
  } as never);
  renderExportWorkspace([
    {
      format: 'original',
      label: 'Original',
    },
  ]);
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  expect(
    screen.queryByRole('combobox', {
      name: 'Library export format',
    }),
  ).not.toBeInTheDocument();
  expect(exportLibrary).toHaveBeenCalledExactlyOnceWith({
    body: {
      libraryId: 'kids',
      format: 'original',
    },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('Original');
});

function renderNavigableExportWorkspace() {
  vi.mocked(getLibrary)
    .mockResolvedValueOnce({
      data: library,
    } as never)
    .mockResolvedValueOnce({
      data: {
        ...library,
        id: 'family',
        name: 'Family',
      },
    } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return {
    router,
    client,
  };
}

it.each([
  'queued',
  'failed',
] as const)('clears the previous library ZIP %s state when navigating to another library', async (outcome) => {
  vi.mocked(exportLibrary).mockResolvedValue(
    (outcome === 'queued'
      ? {
          data: {
            jobId: 'kids-export',
          },
        }
      : {
          error: {
            status: 409,
          },
        }) as never,
  );
  const { router } = renderNavigableExportWorkspace();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  if (outcome === 'queued')
    await screen.findByRole('link', {
      name: 'View export progress',
    });
  else await screen.findByText('Export unavailable');
  await act(async () => {
    await router.navigate('/libraries/family?tab=overview');
  });
  await screen.findByRole('heading', {
    name: 'Family',
  });
  expect(
    screen.queryByRole('link', {
      name: 'View export progress',
    }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText('Export unavailable')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  ).toBeEnabled();
});

it.each([
  'queued',
  'failed',
] as const)('keeps a delayed previous-library ZIP %s response out of the current library', async (outcome) => {
  let complete!: (result: unknown) => void;
  vi.mocked(exportLibrary).mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }) as never,
  );
  const { router, client } = renderNavigableExportWorkspace();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', {
      name: 'Export library ZIP',
    }),
  );
  expect(exportLibrary).toHaveBeenCalledWith({
    body: {
      libraryId: 'kids',
      format: 'original',
    },
  });
  expect(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  ).toBeDisabled();
  await act(async () => {
    await router.navigate('/libraries/family?tab=overview');
  });
  await screen.findByRole('heading', {
    name: 'Family',
  });
  expect
    .soft(
      screen.getByRole('button', {
        name: 'Export library ZIP',
      }),
    )
    .toBeEnabled();
  await act(async () => {
    complete(
      outcome === 'queued'
        ? {
            data: {
              jobId: 'kids-export',
            },
          }
        : {
            error: {
              status: 409,
            },
          },
    );
  });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(
    screen.queryByRole('link', {
      name: 'View export progress',
    }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText('Export unavailable')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', {
      name: 'Export library ZIP',
    }),
  ).toBeEnabled();
  expect(exportLibrary).toHaveBeenCalledTimes(1);
});

describe('audience libraries', () => {
  it('shows collection counts and keeps definitions on demand', async () => {
    render(
      <MantineProvider env="test">
        <Libraries />
      </MantineProvider>,
    );
    expect(await screen.findByText('1 library')).toBeInTheDocument();
    expect(screen.getByText('3 owned games · 12 releases')).toBeInTheDocument();
    expect(screen.getByText('1 shelf')).toBeInTheDocument();
    expect(screen.queryByText(/A library defines/)).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'About libraries',
      }),
    );
    await waitFor(() => expect(screen.getByText(/A library defines/)).toBeVisible());
  });

  it('opens a draft from selected collections and submits the edited sources without attaching shelves', async () => {
    vi.mocked(createLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <Routes>
        <Route
          path="/libraries"
          element={<Libraries />}
        />
        <Route
          path="/libraries/:libraryId"
          element={<div>Draft created</div>}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/libraries',
              state: {
                buildFromCollections: [
                  'coop',
                  'arcade',
                ],
              },
            },
          ],
        },
      },
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByRole('radio', {
        name: /Choose collections and bundles/,
      }),
    ).toBeChecked();
    await userEvent.type(
      dialog.getByRole('textbox', {
        name: 'Library name',
      }),
      'My Library',
    );
    await userEvent.click(
      await dialog.findByRole('button', {
        name: 'Remove Couch Co-op as a game source',
      }),
    );
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Choose collections',
      }),
    );
    expect(
      dialog.getByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    ).not.toBeChecked();
    expect(
      dialog.getByRole('checkbox', {
        name: 'Arcade Essentials',
      }),
    ).toBeChecked();
    await userEvent.click(
      dialog.getByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Create draft',
      }),
    );
    expect(await screen.findByText('Draft created')).toBeInTheDocument();
    expect(createLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          name: 'My Library',
          configuration: expect.objectContaining({
            titleSelectionMode: 'Builder',
            sourceCollectionIds: [
              'arcade',
              'coop',
            ],
            includeUntrackedTitles: false,
            includeTitleIds: [],
          }),
        }),
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('combines direct collections, an overlapping bundle and an age limit in a draft', async () => {
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage([
        {
          id: 'gc',
          name: 'GameCube Essentials',
        },
        {
          id: 'n64',
          name: 'Nintendo Top 50',
        },
        {
          id: 'ps',
          name: 'PS1 Essentials',
        },
      ]),
    } as never);
    const bundle = {
      id: 'lineup',
      name: 'Essentials',
      revision: 'lineup-version',
      gameCount: 120,
      collectionCount: 2,
      libraryCount: 1,
    };
    vi.mocked(listBundles).mockResolvedValue({
      data: finalPage([
        bundle,
      ]),
    } as never);
    vi.mocked(getBundle).mockResolvedValue({
      data: {
        ...bundle,
        collections: [
          {
            id: 'gc',
            name: 'GameCube Essentials',
          },
          {
            id: 'extra',
            name: 'Party picks',
          },
        ],
        libraries: [],
      },
    } as never);
    vi.mocked(createLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(<Libraries />);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'New library',
      }),
    );
    const form = within(await screen.findByRole('dialog'));
    await userEvent.type(
      form.getByRole('textbox', {
        name: 'Library name',
      }),
      'My Library',
    );
    await userEvent.click(
      form.getByRole('radio', {
        name: /Choose collections and bundles/,
      }),
    );
    expect(
      form.getByRole('button', {
        name: 'Create draft',
      }),
    ).toBeDisabled();
    expect(
      form.queryByRole('combobox', {
        name: 'Include library',
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      form.getByRole('button', {
        name: 'Add bundle',
      }),
    );
    await userEvent.click(
      await form.findByRole('button', {
        name: /Essentials.*120 distinct games/,
      }),
    );
    await userEvent.click(
      await form.findByRole('button', {
        name: 'Link bundle',
      }),
    );
    expect(
      form.getByRole('button', {
        name: 'Create draft',
      }),
    ).toBeEnabled();
    for (const name of [
      'GameCube Essentials',
      'Nintendo Top 50',
      'PS1 Essentials',
    ]) {
      await userEvent.click(
        await form.findByRole('checkbox', {
          name,
        }),
      );
    }
    expect(form.getByText(/4 distinct collections/)).toBeVisible();
    await userEvent.click(
      form.getByLabelText('Maximum content-rating age', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await form.findByRole('option', {
        name: '10+',
        hidden: true,
      }),
    );
    await userEvent.click(
      form.getByRole('button', {
        name: 'Create draft',
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(createLibrary).mock.calls.at(-1)?.[0].body.configuration).toMatchObject({
        titleSelectionMode: 'Builder',
        includeUntrackedTitles: false,
        includeMatchingGames: false,
        sourceCollectionIds: [
          'gc',
          'n64',
          'ps',
        ],
        libraryInputs: [],
        bundles: [
          {
            id: 'lineup',
            name: 'Essentials',
            version: 'lineup-version',
            collectionIds: [
              'gc',
              'extra',
            ],
          },
        ],
        contentRatingPolicy: {
          maxMinimumAge: 10,
        },
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('rechecks exact handpicks after a membership conflict and preserves the guard across policy edits', async () => {
    const members = (...ids: string[]) =>
      ({
        data: {
          id: 'coop',
          items: finalPage(
            ids.map((titleId) => ({
              titleId,
            })),
          ),
        },
      }) as never;
    vi.mocked(getCollection)
      .mockResolvedValueOnce(members('game', 'extra'))
      .mockResolvedValueOnce(members('game', 'other'));
    vi.mocked(updateLibrary)
      .mockResolvedValueOnce({
        error: {
          detail: 'Selection changed',
        },
        response: {
          status: 409,
        },
      } as never)
      .mockResolvedValueOnce({
        data: library,
      } as never);
    render(
      <LibraryRules
        section="games"
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [
              'game',
              'mine',
            ],
          },
        }}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Use library builder',
      }),
    );
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    const compare = async () => {
      await userEvent.click(
        screen.getByRole('button', {
          name: 'Compare handpicks',
        }),
      );
      await userEvent.click(
        await screen.findByRole('button', {
          name: 'Keep exact selection',
        }),
      );
    };
    await compare();
    await userEvent.click(
      screen.getByRole('switch', {
        name: /Include untracked titles/,
      }),
    );
    const save = screen.getByRole('button', {
      name: 'Save changes',
    });
    await userEvent.click(save);
    expect(await screen.findByText(/Compare handpicks again before saving/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(vi.mocked(updateLibrary).mock.calls.at(-1)?.[0].body).toMatchObject({
      preserveHandpicks: true,
      configuration: {
        includeTitleIds: [
          'mine',
        ],
        excludeTitleIds: [
          'extra',
        ],
      },
    });
    await compare();
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() =>
      expect(vi.mocked(updateLibrary).mock.calls.at(-1)?.[0].body).toMatchObject({
        preserveHandpicks: true,
        configuration: {
          includeTitleIds: [
            'mine',
          ],
          excludeTitleIds: [
            'other',
          ],
        },
      }),
    );
  });

  it('blocks silent loss of exact handpicks when changing sources', async () => {
    vi.mocked(getCollection).mockResolvedValue({
      data: {
        id: 'coop',
        items: finalPage([
          {
            titleId: 'game',
          },
        ]),
      },
    } as never);
    render(
      <LibraryRules
        section="games"
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [
              'game',
            ],
          },
        }}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Use library builder',
      }),
    );
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Compare handpicks',
      }),
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Keep exact selection',
      }),
    );
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'Arcade Essentials',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Continue without preserving handpicks',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    ).toBeEnabled();
  });

  it('checks direct and Live rules impact on the edited titles and stops at a publication', async () => {
    const direct: Library = {
      ...library,
      name: 'Essentials',
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
        sourceCollectionIds: [
          'coop',
        ],
      },
    };
    const live: Library = {
      ...library,
      id: 'family',
      name: 'Family',
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
        libraryInputs: [
          {
            libraryId: direct.id,
            role: 'Exclude',
            mode: 'LiveRules',
          },
        ],
      },
    };
    const frozen: Library = {
      ...library,
      id: 'frozen',
      configuration: {
        ...defaultLibraryConfiguration,
        sourceLibraryId: live.id,
        sourceMode: 'Published',
      },
    };
    const affected = affectedDrafts(
      [
        frozen,
        live,
        direct,
      ],
      'coop',
    );
    expect(affected).toEqual([
      live,
      direct,
    ]);
    vi.mocked(previewLibraryConfiguration)
      .mockResolvedValueOnce({
        data: {
          matchingCount: 2,
          addedCount: 1,
          removedCount: 0,
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          matchingCount: 1,
          addedCount: 0,
          removedCount: 1,
        },
      } as never);
    const commit = vi.fn();
    render(
      <CollectionImpact
        libraries={affected}
        audienceNames="Arcade"
        collectionId="coop"
        edit={{
          adding: false,
          titleIds: [
            'game',
            'another',
          ],
          commit,
        }}
        close={vi.fn()}
        unavailable={false}
      />,
    );
    expect(await screen.findByText(/1 gained · 0 lost · 1 stay eligible/)).toBeInTheDocument();
    expect(screen.getByText(/0 gained · 1 lost · 1 stay eligible/)).toBeInTheDocument();
    expect(screen.getByText(/Shelves update immediately in Arcade/)).toBeInTheDocument();
    expect(screen.getByText('Via Live rules')).toBeInTheDocument();
    expect(commit).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Remove from collection',
      }),
    );
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('keeps handpicks until explicitly reset and previews the exact sources to save', async () => {
    vi.mocked(updateLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <LibraryGames
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [
              'game',
            ],
          },
        }}
        onDirtyChange={() => {}}
      />,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Use library builder',
      }),
    );
    expect(screen.getByText(/Convert handpicks/)).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Start from collections only',
      }),
    );
    const expected = expect.objectContaining({
      body: expect.objectContaining({
        configuration: expect.objectContaining({
          titleSelectionMode: 'Builder',
          sourceCollectionIds: [
            'coop',
          ],
          includeTitleIds: [],
          includeUntrackedTitles: false,
        }),
      }),
    });
    await waitFor(() => expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(expected));
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    );
    await waitFor(() => expect(updateLibrary).toHaveBeenCalledWith(expected));
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('selects a game by availability and system before creating a handpicked draft', async () => {
    vi.mocked(createLibrary).mockResolvedValue({
      data: library,
    } as never);
    vi.mocked(listCatalogTitles).mockResolvedValue({
      data: finalPage([
        {
          id: 'zelda-nes',
          name: 'The Legend of Zelda',
          systemKey: 'nes',
          hasLocalPayload: true,
          coverUrl: '/media/legacy-zelda',
          artwork: [
            poster,
          ],
        },
        {
          id: 'zelda-snes',
          name: 'The Legend of Zelda',
          systemKey: 'snes',
          hasLocalPayload: false,
        },
      ]),
    } as never);
    const router = createMemoryRouter(
      [
        {
          path: '/libraries',
          element: <Libraries />,
        },
        {
          path: '/libraries/:libraryId',
          element: <div>Title selection</div>,
        },
      ],
      {
        initialEntries: [
          '/libraries',
        ],
      },
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
    renderBare(
      <MantineProvider>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'New library',
      }),
    );
    await userEvent.type(
      await screen.findByRole('textbox', {
        name: 'Library name',
      }),
      'Kids',
    );
    await userEvent.type(
      screen.getByRole('textbox', {
        name: 'Include specific games',
      }),
      'Legend of Zelda',
    );
    const option = await screen.findByLabelText('The Legend of Zelda, nes, Local files');
    expect(within(option).getByAltText('')).toHaveAttribute('src', posterUrl);
    await userEvent.click(option);
    const selection = screen.getByRole('list', {
      name: 'Include specific games selection',
    });
    expect(within(selection).getByAltText('')).toHaveAttribute('src', posterUrl);
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Create draft',
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/libraries/kids'));
    expect(router.state.location.search).toBe('?tab=sources');
    expect(createLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          configuration: expect.objectContaining({
            titleSelectionMode: 'Builder',
            includeTitleIds: [
              'zelda-nes',
            ],
          }),
        }),
      }),
    );
  });
  it('links a dashboard publication filter to its exact set of libraries and preserves it on return', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        library,
        {
          ...library,
          id: 'unpublished',
          name: 'Updated',
          updatedAt: '2026-11-01T00:00:00Z',
        },
        {
          ...library,
          id: 'draft',
          name: 'New audience',
          lastMaterializedAt: null,
          needsMaterialization: true,
        },
        {
          ...library,
          id: 'invalid',
          name: 'Broken rules',
          configurationState: 'Invalid',
          needsMaterialization: true,
        },
      ]),
    } as Awaited<ReturnType<typeof listLibraries>>);
    render(
      <Routes>
        <Route
          path="/libraries"
          element={<Libraries />}
        />
        <Route
          path="/libraries/:libraryId"
          element={<LibraryWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/libraries?status=unpublished',
          ],
        },
      },
    );
    expect(
      await screen.findByRole('link', {
        name: /Updated/,
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: /New audience/,
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: /Kids|Broken rules/,
      }),
    ).toBeNull();
    await userEvent.selectOptions(
      screen.getByRole('combobox', {
        name: 'Publication status',
      }),
      'invalid',
    );
    expect(
      screen.queryByRole('link', {
        name: /Updated|New audience|Kids/,
      }),
    ).toBeNull();
    await userEvent.type(
      screen.getByRole('textbox', {
        name: 'Search libraries',
      }),
      'Broken',
    );
    await userEvent.click(
      screen.getByRole('link', {
        name: /Broken rules/,
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Back to libraries',
      }),
    ).toHaveAttribute('href', '/libraries?q=Broken&status=invalid');
  });

  it('retains the direct title section when choosing an audience', async () => {
    render(<Libraries />, {
      routerOptions: {
        initialEntries: [
          '/libraries?inspect=t1&titleReturn=%2Ftitles%2Ft1%2Freleases%3Frelease%3Dr1',
        ],
      },
    });
    expect(
      await screen.findByRole('link', {
        name: /Kids/,
      }),
    ).toHaveAttribute(
      'href',
      '/libraries/kids?tab=preview&inspect=t1&titleReturn=%2Ftitles%2Ft1%2Freleases%3Frelease%3Dr1',
    );
    expect(
      screen.getByRole('link', {
        name: 'Back to title',
      }),
    ).toHaveAttribute('href', '/titles/t1/releases?release=r1');
  });

  it('links audience cards to an addressable workspace and filters by name', async () => {
    render(<Libraries />);
    expect(
      await screen.findByRole('link', {
        name: /Kids/,
      }),
    ).toHaveAttribute('href', '/libraries/kids');
    await userEvent.type(
      screen.getByRole('textbox', {
        name: 'Search libraries',
      }),
      'missing',
    );
    expect(screen.getByText('No matching libraries')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: /Kids/,
      }),
    ).not.toBeInTheDocument();
  });
  it('defaults to an empty draft and clears hidden source selections when switching starting points', async () => {
    vi.mocked(createLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(<Libraries />);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', {
        name: 'New library',
      }),
    );
    const form = within(await screen.findByRole('dialog'));
    expect(
      form.getByRole('radio', {
        name: /Empty library/,
      }),
    ).toBeChecked();
    await user.type(
      form.getByRole('textbox', {
        name: 'Library name',
      }),
      'Family',
    );
    expect(
      form.getByRole('button', {
        name: 'Create draft',
      }),
    ).toBeEnabled();
    expect(
      form.getByLabelText('Unrated games', {
        selector: 'input',
      }),
    ).toHaveValue('Flag for review');
    await user.click(
      form.getByRole('radio', {
        name: /Choose collections and bundles/,
      }),
    );
    await user.click(
      await form.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    await user.click(
      form.getByRole('radio', {
        name: /Empty library/,
      }),
    );
    await user.click(
      form.getByRole('button', {
        name: 'Create draft',
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(createLibrary).mock.calls.at(-1)?.[0].body.configuration).toMatchObject({
        titleSelectionMode: 'Builder',
        bundles: [],
        sourceCollectionIds: [],
        libraryInputs: [],
        includeAllTrackedGames: false,
        includeMatchingGames: false,
        includeTitleIds: [],
        excludeTitleIds: [],
        contentRatingPolicy: {
          maxMinimumAge: 18,
          unknownRatingPolicy: 'NeedsReview',
        },
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('routes advanced bundle changes to the revision-checked composition editor', async () => {
    render(
      <LibraryRules
        section="games"
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'Builder',
            bundles: [
              {
                id: 'lineup',
                name: 'Essentials',
                version: 'v1',
                collectionIds: [
                  'coop',
                ],
              },
            ],
          },
        }}
      />,
    );
    expect(
      await screen.findByRole('link', {
        name: 'Manage bundles in Composition',
      }),
    ).toHaveAttribute('href', `/libraries/${library.id}?tab=sources`);
    expect(screen.getByText(/Linked bundles · Essentials/)).toBeVisible();
    expect(
      screen.queryByRole('button', {
        name: 'Add bundle',
      }),
    ).not.toBeInTheDocument();
  });

  it('updates details independently without replaying sources, limits, or individual choices', async () => {
    vi.mocked(updateLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <LibraryRules
        section="settings"
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'Builder',
            bundles: [
              {
                id: 'lineup',
                name: 'All',
                version: 'v1',
                collectionIds: [
                  'coop',
                ],
              },
            ],
            includeTitleIds: [
              'manual',
            ],
          },
        }}
      />,
    );
    const user = userEvent.setup();
    await user.type(
      screen.getByRole('textbox', {
        name: 'Library name',
      }),
      ' group',
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    );
    await waitFor(() =>
      expect(vi.mocked(updateLibrary).mock.calls.at(-1)?.[0].body).toEqual({
        name: 'Kids group',
        isDefault: false,
      }),
    );
  });

  it('round trips the observed bundle alongside direct links without promoting its members', () => {
    const bundles = [
      {
        id: 'lineup',
        name: 'All',
        version: 'a',
        collectionIds: [
          'coop',
          'arcade',
        ],
      },
    ];
    const sourceCollectionIds = [
      'coop',
    ];
    const form = toFormState({
      ...library,
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
        bundles,
        sourceCollectionIds,
      },
    });
    expect(
      toConfiguration({
        ...form,
        maxMinimumAge: '8',
      }),
    ).toMatchObject({
      bundles,
      sourceCollectionIds,
      contentRatingPolicy: {
        maxMinimumAge: 8,
      },
    });
  });
  it('shows server errors when creation fails and preserves the entered name', async () => {
    vi.mocked(createLibrary).mockResolvedValue({
      error: {
        detail: 'This name is already used.',
      },
      response: {
        status: 400,
      },
    } as never);
    render(<Libraries />);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'New library',
      }),
    );
    await userEvent.type(
      await screen.findByRole('textbox', {
        name: /Library name/,
      }),
      'Everyone',
    );
    expect(
      screen.getByRole('button', {
        name: 'Create draft',
      }),
    ).toBeEnabled();
    await userEvent.click(
      screen.getByRole('radio', {
        name: /All tracked games/,
      }),
    );
    await userEvent.click(
      screen.getByLabelText('Maximum content-rating age', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: '8+',
        hidden: true,
      }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Create draft',
      }),
    );
    await waitFor(() =>
      expect(createLibrary).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeAllTrackedGames: true,
              sourceCollectionIds: [],
              contentRatingPolicy: expect.objectContaining({
                maxMinimumAge: 8,
                unknownRatingPolicy: 'NeedsReview',
              }),
            }),
          }),
        }),
      ),
    );
    expect(await screen.findByText('This name is already used.')).toBeInTheDocument();
    expect(
      await screen.findByRole('textbox', {
        name: /Library name/,
      }),
    ).toHaveValue('Everyone');
  });
  it('preserves rating restrictions when switching to handpicked selection', () => {
    const form = toFormState({
      ...library,
      configuration: {
        ...defaultLibraryConfiguration,
        contentRatingPolicy: {
          ...defaultLibraryConfiguration.contentRatingPolicy,
          maxMinimumAge: 8,
          unknownRatingPolicy: 'Hide',
        },
      },
    });
    form.titleSelectionMode = 'IncludeOnly';
    form.includeTitleIds = [
      'game',
    ];
    const configuration = toConfiguration(form);
    expect(configuration.contentRatingPolicy?.maxMinimumAge).toBe(8);
    expect(configuration.contentRatingPolicy?.unknownRatingPolicy).toBe('Hide');
    expect(configuration.includeTitleIds).toEqual([
      'game',
    ]);
  });
  it('defaults to tracked titles and preserves the opt-in across selection modes', () => {
    expect(toConfiguration(toFormState(null)).includeUntrackedTitles).toBe(false);
    const form = toFormState({
      ...library,
      configuration: {
        ...defaultLibraryConfiguration,
        includeUntrackedTitles: true,
      },
    });
    expect(toConfiguration(form).includeUntrackedTitles).toBe(true);
    expect(
      toConfiguration({
        ...form,
        titleSelectionMode: 'IncludeOnly',
      }).includeUntrackedTitles,
    ).toBe(true);
  });

  it('evaluates and saves the untracked-title option for handpicked games', async () => {
    vi.mocked(updateLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <LibraryGames
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [
              'game',
            ],
          },
        }}
        onDirtyChange={() => {}}
      />,
    );
    const toggle = screen.getByRole('switch', {
      name: /Include untracked titles/,
    });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeUntrackedTitles: true,
            }),
          }),
          signal: expect.any(AbortSignal),
        }),
      ),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    );
    await waitFor(() =>
      expect(updateLibrary).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeUntrackedTitles: true,
              includeTitleIds: [
                'game',
              ],
            }),
          }),
        }),
      ),
    );
    expect(await screen.findByText('All changes saved.')).toHaveAttribute('role', 'status');
  });

  it('saves rating changes in Games without discarding handpicked games', async () => {
    vi.mocked(updateLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <LibraryRules
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: [
              'game',
            ],
          },
        }}
        section="games"
      />,
    );
    await userEvent.click(
      screen.getByLabelText('Maximum content-rating age', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: '8+',
        hidden: true,
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save changes',
      }),
    );
    await waitFor(() =>
      expect(updateLibrary).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeTitleIds: [
                'game',
              ],
              contentRatingPolicy: expect.objectContaining({
                maxMinimumAge: 8,
              }),
            }),
          }),
        }),
      ),
    );
  });
});

describe('shared collection placement', () => {
  it('shows audience-specific counts and detaches without deleting shared curation', async () => {
    render(<LibraryCollections libraryId="kids" />);
    expect(await screen.findByText('Live 12 of 20')).toBeInTheDocument();
    expect(screen.getByText('Draft 15 of 20')).toBeInTheDocument();
    expect(screen.getByText('Shared · 2 libraries')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Detach Couch Co-op',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith({
        path: {
          libraryId: 'kids',
        },
        body: {
          collections: [],
        },
      }),
    );
  });
  it('stops a stale placement write and reloads the ordered list before editing', async () => {
    vi.mocked(listLibraryAttachments).mockResolvedValueOnce({
      data: [
        {
          ...attachment,
          isFeatured: false,
        },
      ],
    } as never);
    render(<LibraryCollections libraryId="kids" />);
    await screen.findByText('Collection placement changed');
    expect(
      screen.getByRole('button', {
        name: 'Attach collection',
      }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('switch', {
        name: 'Featured shelf',
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Reload placements',
      }),
    );
    expect(
      await screen.findByRole('switch', {
        name: 'Featured shelf',
      }),
    ).toBeChecked();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });
  it('changes featured placement only for this library', async () => {
    render(<LibraryCollections libraryId="kids" />);
    await userEvent.click(
      await screen.findByRole('switch', {
        name: 'Featured shelf',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith({
        path: {
          libraryId: 'kids',
        },
        body: {
          collections: [
            {
              collectionId: 'coop',
              isFeatured: false,
            },
          ],
        },
      }),
    );
  });
  it('blocks writes when the first placement read is paused offline', async () => {
    onlineManager.setOnline(false);
    try {
      render(<LibraryCollections libraryId="kids" />);
      expect(
        screen.getByRole('button', {
          name: 'Attach collection',
        }),
      ).toBeDisabled();
      expect(
        screen.getByRole('button', {
          name: /Create.*attach/i,
        }),
      ).toBeDisabled();
      expect(listLibraryAttachments).not.toHaveBeenCalled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await screen.findByText('Couch Co-op');
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });
  it('refuses an outdated featured edit even when both cached reads agree', async () => {
    render(<LibraryCollections libraryId="kids" />);
    const featured = await screen.findByRole('switch', {
      name: 'Featured shelf',
    });
    vi.mocked(listLibraryAttachments).mockResolvedValueOnce({
      data: [
        attachment,
        {
          ...attachment,
          collectionId: 'other',
        },
      ],
    } as never);
    await userEvent.click(featured);
    await screen.findByText(/shelf order or featured settings changed/);
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });
  it('confirms automatic shelves by name before a mixed batch and leaves access unchanged', async () => {
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage([
        {
          id: 'one',
          name: 'Racers',
          behavior: 'Smart',
        },
        {
          id: 'two',
          name: 'Puzzles',
          behavior: 'Curated',
        },
      ]),
    } as never);
    render(
      <LibraryCollections
        libraryId="kids"
        libraryName="Kids"
        sourceIds={[
          'one',
          'two',
        ]}
      />,
    );
    const all = await screen.findByRole('button', {
      name: 'Show all 2 as shelves',
    });
    await userEvent.click(all);
    const dialog = within(
      await screen.findByRole('dialog', {
        name: 'Attach to Kids?',
      }),
    );
    expect(dialog.getByText('Racers')).toBeVisible();
    expect(dialog.getByText('Puzzles')).toBeVisible();
    expect(dialog.getByText(/Dynamic shelves update automatically/)).toBeVisible();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Attach 2 shelves',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            collections: [
              {
                collectionId: 'coop',
                isFeatured: true,
              },
              {
                collectionId: 'one',
                isFeatured: true,
                confirmSmart: true,
              },
              {
                collectionId: 'two',
                isFeatured: true,
              },
            ],
          },
        }),
      ),
    );
    expect(updateLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
  it('adds missing source shelves only on request and preserves the existing order', async () => {
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage([
        {
          id: 'coop',
          name: 'Couch Co-op',
        },
        {
          id: 'one',
          name: 'One',
        },
        {
          id: 'two',
          name: 'Two',
        },
        {
          id: 'other',
          name: 'Unrelated',
        },
      ]),
    } as never);
    render(
      <LibraryCollections
        libraryId="kids"
        sourceIds={[
          'coop',
          'one',
          'two',
        ]}
      />,
    );
    const all = await screen.findByRole('button', {
      name: 'Show all 2 as shelves',
    });
    expect(
      screen.queryByRole('button', {
        name: 'Show Couch Co-op as a shelf',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Show Unrelated as a shelf',
      }),
    ).not.toBeInTheDocument();
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    await userEvent.click(all);
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            collections: [
              {
                collectionId: 'coop',
                isFeatured: true,
              },
              {
                collectionId: 'one',
                isFeatured: true,
              },
              {
                collectionId: 'two',
                isFeatured: true,
              },
            ],
          },
        }),
      ),
    );
    expect(updateLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('attaches an existing collection after intervening placements', async () => {
    render(<LibraryCollections libraryId="kids" />);
    await screen.findByText('Couch Co-op');
    vi.mocked(listLibraryAttachments).mockResolvedValueOnce({
      data: [
        attachment,
        {
          ...attachment,
          collectionId: 'other',
          isFeatured: false,
        },
      ],
    } as never);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Attach collection',
      }),
    );
    await userEvent.click(
      await screen.findByLabelText('Collection', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'Arcade Essentials',
        hidden: true,
      }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Attach collection',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith({
        path: {
          libraryId: 'kids',
        },
        body: {
          collections: [
            {
              collectionId: 'coop',
              isFeatured: true,
            },
            {
              collectionId: 'other',
              isFeatured: false,
            },
            {
              collectionId: 'arcade',
              isFeatured: true,
            },
          ],
        },
      }),
    );
  });
  it('shows a failed save without presenting it as successful', async () => {
    vi.mocked(replaceLibraryAttachments).mockResolvedValue({
      error: {
        detail: 'Collection no longer exists.',
      },
    } as never);
    render(<LibraryCollections libraryId="kids" />);
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Detach Couch Co-op',
      }),
    );
    expect(await screen.findByText(/Collection no longer exists/)).toBeInTheDocument();
    expect(screen.getByText('Couch Co-op')).toBeInTheDocument();
  });
});

it('previews the actual library projection, with bounded pagination', async () => {
  vi.mocked(listLibraryPreviewTitles)
    .mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'one',
            name: 'Mario',
            platformName: 'NES',
            coverUrl: posterUrl,
          },
        ],
        nextCursor: '0:one',
        hasNextPage: true,
      },
    } as never)
    .mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'two',
            name: 'Zelda',
            platformName: 'NES',
            coverUrl: null,
          },
        ],
        nextCursor: null,
        hasNextPage: false,
      },
    } as never);
  render(
    <AudiencePreview
      libraryId="kids"
      defaultMode="Live"
      onReview={vi.fn()}
      onInspect={vi.fn()}
    />,
    {
      routerOptions: {
        initialEntries: [
          '/libraries/kids?tab=preview&section=games',
        ],
      },
    },
  );
  await screen.findByText('Mario');
  const cover = screen.getByAltText('');
  expect(cover.getAttribute('src')).toContain(posterUrl);
  fireEvent.error(cover);
  expect(cover).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Show more games',
    }),
  );
  expect(await screen.findByText('Zelda')).toBeInTheDocument();
  expect(listLibraryPreviewTitles).toHaveBeenLastCalledWith(
    expect.objectContaining({
      path: {
        libraryId: 'kids',
      },
      query: expect.objectContaining({
        view: 'Live',
        observationId: 'essentials-published',
        cursor: '0:one',
      }),
    }),
  );
});

it('keeps unsaved audience rules until the user explicitly discards them', async () => {
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=games',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  await userEvent.click(
    await screen.findByRole('switch', {
      name: /Include missing games/,
    }),
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Preview',
    }),
  );
  expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Keep editing',
    }),
  );
  expect(
    screen.getByRole('switch', {
      name: /Include missing games/,
    }),
  ).toBeChecked();
  expect(router.state.location.search).toBe('?tab=games');
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Preview',
    }),
  );
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Discard',
    }),
  );
  await waitFor(() => expect(router.state.location.search).toBe('?tab=preview'));
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(
    screen.getByRole('tab', {
      name: 'Composition',
    }),
  ).toHaveAttribute('tabIndex', '0');
});

it('drops the library details draft after a discarded Back within the same library', async () => {
  const router = createMemoryRouter(
    [
      {
        element: (
          <DraftGuardProvider>
            <Outlet />
          </DraftGuardProvider>
        ),
        children: [
          {
            path: '/libraries/:libraryId',
            element: <LibraryWorkspace />,
          },
        ],
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=collections',
        '/libraries/kids?tab=overview',
      ],
      initialIndex: 1,
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  // jsdom has no layout, so outside the test env Mantine hides an open menu once floating-ui reports its target as hidden.
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Library actions',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Library details',
    }),
  );
  const details = await screen.findByRole('dialog', {
    name: 'Library details',
  });
  await userEvent.type(
    within(details).getByRole('textbox', {
      name: 'Library name',
    }),
    ' updated',
  );
  await act(async () => {
    await router.navigate(-1);
  });
  await userEvent.click(
    within(
      await screen.findByRole('dialog', {
        name: 'Discard unsaved changes?',
      }),
    ).getByRole('button', {
      name: 'Discard',
    }),
  );
  await waitFor(() => expect(router.state.location.search).toBe('?tab=collections'));
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', {
        name: 'Library details',
      }),
    ).not.toBeInTheDocument(),
  );
  await act(async () => {
    await router.navigate('/libraries/kids?tab=access');
  });
  expect(router.state.location.search).toBe('?tab=access');
  expect(
    screen.queryByRole('dialog', {
      name: 'Discard unsaved changes?',
    }),
  ).not.toBeInTheDocument();
});

it('refreshes attached library cards after editing the shared collection', async () => {
  vi.mocked(listLibraryAttachments)
    .mockResolvedValueOnce({
      data: [
        attachment,
      ],
    } as never)
    .mockResolvedValue({
      data: [
        {
          ...attachment,
          name: 'Weekend Co-op',
        },
      ],
    } as never);
  vi.mocked(updateCollection).mockResolvedValue({
    data: {
      id: 'coop',
      name: 'Weekend Co-op',
    },
  } as never);
  function SharedEditor() {
    const update = useUpdateCollection();
    return (
      <button
        type="button"
        onClick={() =>
          update.mutate({
            collectionId: 'coop',
            request: {
              name: 'Weekend Co-op',
            },
          })
        }
      >
        Rename shared collection
      </button>
    );
  }
  render(
    <>
      <LibraryCollections libraryId="kids" />
      <SharedEditor />
    </>,
  );
  expect(await screen.findByText('Couch Co-op')).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Rename shared collection',
    }),
  );
  expect(await screen.findByText('Weekend Co-op')).toBeInTheDocument();
});

describe('draft Games evaluation', () => {
  it('opens a 30,000-pick editor without hydrating a title per ID', async () => {
    const addGames = vi.fn();
    render(
      <LibraryGames
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'IncludeOnly',
            includeTitleIds: Array.from(
              {
                length: 30000,
              },
              (_, i) => `pick-${i}`,
            ),
          },
        }}
        onDirtyChange={() => {}}
        onAddGames={addGames}
      />,
    );
    expect(await screen.findByText('30,000 selected')).toBeVisible();
    expect(getTitle).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('list', {
        name: 'Handpicked games selection',
      }),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Add games',
      }),
    );
    expect(addGames).toHaveBeenCalledWith('Available');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Manage picks',
      }),
    );
    expect(addGames).toHaveBeenCalledWith('Picked');
    expect(getTitle).not.toHaveBeenCalled();
  });
  it('bounds expanded override details even for large builder selections', async () => {
    render(
      <TitleOverridePicker
        label="Handpicked games"
        value={Array.from(
          {
            length: 30000,
          },
          (_, i) => `pick-${i}`,
        )}
        onChange={() => {}}
      />,
    );
    expect(getTitle).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Show picks',
      }),
    );
    expect(getTitle).toHaveBeenCalledTimes(6);
    const selection = screen.getByRole('list', {
      name: 'Handpicked games selection',
    });
    expect(within(selection).getAllByRole('listitem')).toHaveLength(6);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Hide picks',
      }),
    );
    expect(selection).not.toBeInTheDocument();
  });
  it.each([
    'Rules',
    'IncludeOnly',
  ] as const)('shows resolved covers in %s game results', async (mode) => {
    vi.mocked(getTitle).mockResolvedValue({
      data: {
        id: 'zelda',
        name: 'Zelda',
        artwork: [
          poster,
        ],
      },
    } as never);
    vi.mocked(previewLibraryConfiguration).mockResolvedValue({
      data: evaluationPage({
        evaluatedAt: '2026-09-07T00:00:00Z',
        savedCount: 1,
        matchingCount: 1,
        addedCount: 0,
        removedCount: 0,
        removalReasons: [],
        items: [
          {
            id: 'zelda',
            name: 'Zelda',
            platformName: 'NES',
            coverUrl: posterUrl,
            wasEligible: true,
            isEligible: true,
            isOwned: true,
            isPlayable: true,
            reason: null,
            ratingBoard: null,
            ratingCategory: null,
            ratingAge: null,
            attachedCollectionCount: 0,
          },
        ],
      }),
    } as never);
    render(
      <LibraryGames
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: mode,
            includeTitleIds:
              mode === 'IncludeOnly'
                ? [
                    'zelda',
                  ]
                : [],
          },
        }}
        onDirtyChange={() => {}}
      />,
    );
    const results = await screen.findByRole('list', {
      name: 'Game results',
    });
    expect(within(results).getByAltText('')).toHaveAttribute('src', posterUrl);
    if (mode === 'IncludeOnly') {
      const selection = screen.getByRole('list', {
        name: 'Handpicked games selection',
      });
      expect(await within(selection).findByAltText('')).toHaveAttribute('src', posterUrl);
    }
  });

  it('explains overlaps and switches an individual exception without editing either collection', async () => {
    vi.mocked(previewLibraryConfiguration).mockResolvedValue({
      data: evaluationPage({
        evaluatedAt: library.updatedAt,
        savedCount: 1,
        matchingCount: 1,
        addedCount: 0,
        removedCount: 0,
        removalReasons: [],
        items: [
          {
            id: 'game',
            name: 'Mario',
            platformName: 'NES',
            isEligible: true,
            isOwned: true,
            isPlayable: true,
            attachedCollectionCount: 0,
            sourceCollectionIds: [
              'coop',
              'arcade',
            ],
          },
        ],
      }),
    } as never);
    render(
      <LibraryGames
        library={{
          ...library,
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'Builder',
            sourceCollectionIds: [
              'arcade',
              'coop',
            ],
            includeTitleIds: [
              'game',
            ],
          },
        }}
        onDirtyChange={() => {}}
      />,
    );
    expect(
      await screen.findByText('Couch Co-op · Arcade Essentials · Individual addition'),
    ).toBeInTheDocument();
    await userEvent.selectOptions(
      screen.getByRole('combobox', {
        name: 'Selection for Mario',
      }),
      'Exclude',
    );
    await waitFor(() =>
      expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeTitleIds: [],
              excludeTitleIds: [
                'game',
              ],
            }),
          }),
        }),
      ),
    );
    await userEvent.selectOptions(
      await screen.findByRole('combobox', {
        name: 'Selection for Mario',
      }),
      'Automatic',
    );
    await waitFor(() =>
      expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            configuration: expect.objectContaining({
              includeTitleIds: [],
              excludeTitleIds: [],
            }),
          }),
        }),
      ),
    );
    expect(updateCollection).not.toHaveBeenCalled();
    expect(updateLibrary).not.toHaveBeenCalled();
  });

  it('evaluates the saved rules once when Games opens', async () => {
    render(
      <LibraryGames
        library={library}
        onDirtyChange={() => {}}
      />,
    );
    expect(await screen.findByText('12 eligible games')).toBeInTheDocument();
    expect(previewLibraryConfiguration).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        body: expect.objectContaining({
          configuration: defaultLibraryConfiguration,
        }),
      }),
    );
  });

  it('hides outdated counts as rules change and evaluates without saving', async () => {
    render(
      <LibraryGames
        library={library}
        onDirtyChange={() => {}}
      />,
    );
    expect(await screen.findByText('12 eligible games')).toBeInTheDocument();
    vi.mocked(previewLibraryConfiguration).mockResolvedValue({
      data: evaluationPage({
        evaluatedAt: '2026-09-07T00:01:00Z',
        savedCount: 12,
        matchingCount: 8,
        addedCount: 0,
        removedCount: 4,
        removalReasons: [
          {
            reason: 'ContentRating',
            count: 4,
          },
        ],
        items: [],
        nextCursor: null,
        hasNextPage: false,
      }),
    } as never);
    await userEvent.click(
      screen.getByLabelText('Maximum content-rating age', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: '8+',
        hidden: true,
      }),
    );
    expect(screen.queryByText('12 eligible games')).not.toBeInTheDocument();
    expect(
      await screen.findByText(
        '8 eligible games',
        {},
        {
          timeout: 3000,
        },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('4 · Exceeds the content-rating ceiling')).toBeInTheDocument();
    expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          configuration: expect.objectContaining({
            contentRatingPolicy: expect.objectContaining({
              maxMinimumAge: 8,
            }),
          }),
        }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(updateLibrary).not.toHaveBeenCalled();
  });

  it('searches excluded titles across the catalog and shows an honest error', async () => {
    render(
      <LibraryGames
        library={library}
        onDirtyChange={() => {}}
      />,
    );
    await screen.findByText('12 eligible games');
    vi.mocked(previewLibraryConfiguration).mockResolvedValue({
      error: {
        detail: 'The catalog is updating.',
      },
    } as never);
    await userEvent.type(screen.getByLabelText('Find a game in the catalog'), 'Mario');
    expect(
      await screen.findByText(
        'The catalog is updating.',
        {},
        {
          timeout: 3000,
        },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('12 eligible games')).not.toBeInTheDocument();
    expect(previewLibraryConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          view: 'all',
          query: 'Mario',
        }),
      }),
    );
  });
});

it('keeps published previews available after uploads and refreshes only on request', async () => {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      updatedAt: '2026-09-02T00:00:00Z',
    },
  } as never);
  vi.mocked(materializeLibrary).mockResolvedValue({
    data: {
      jobId: 'refresh-job',
    },
  } as never);
  vi.mocked(getLibraryPublicationStatus).mockResolvedValue({
    data: {
      latestAttempt: {
        jobId: 'previous-job',
        phase: 'Completed',
        isTerminal: true,
        outcome: 'Published',
        createdAt: '2026-09-01T00:00:00Z',
      },
    },
  } as never);
  vi.mocked(getJob).mockResolvedValueOnce({
    data: {
      id: 'refresh-job',
      jobType: 'materialization',
      phase: 'Deferred',
      isTerminal: true,
      publicationOutcome: 'InputsChanged',
      createdAt: '2026-09-02T00:00:00Z',
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=preview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  expect(await screen.findByText('Unpublished changes')).toBeInTheDocument();
  expect(screen.getByText(/Your audience keeps the published library/)).toBeInTheDocument();
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Review & publish',
    }),
  );
  const review = await screen.findByRole('dialog', {
    name: 'Review publication',
  });
  expect(await within(review).findByText('4 → 1 owned games')).toBeInTheDocument();
  expect(within(review).getByText('3 removed')).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
  await userEvent.click(
    within(review).getByRole('button', {
      name: 'Publish changes',
    }),
  );
  await waitFor(() =>
    expect(materializeLibrary).toHaveBeenCalledWith({
      query: {
        reviewedRevision: 'review-revision',
      },
      path: {
        libraryId: 'kids',
      },
    }),
  );
  expect(await screen.findByText(/The library changed during publication/)).toBeInTheDocument();
  expect(
    screen.getByRole('link', {
      name: 'View publication job',
    }),
  ).toHaveAttribute('href', '/jobs/refresh-job');
});

it('returns to the inspected collection game after reviewing publication without publishing', async () => {
  const origin = '/collections/rpgs?tab=preview&library=kids&inspect=t2';
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        {
          pathname: '/libraries/kids',
          search: '?review=publication',
          state: {
            collectionReturnTo: origin,
          },
        },
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider env="test">
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Review publication',
  });
  await userEvent.click(
    within(dialog).getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(
    await screen.findByRole('link', {
      name: 'Back to collection preview',
    }),
  ).toHaveAttribute('href', origin);
  expect(materializeLibrary).not.toHaveBeenCalled();
});

it('follows an accepted publication even if an active attempt appears before the response', async () => {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
        libraryInputs: [
          {
            libraryId: 'picks',
            mode: 'LiveRules',
            role: 'Exclude',
          },
        ],
      },
      needsMaterialization: true,
    },
  } as never);
  let acknowledge!: () => void;
  vi.mocked(materializeLibrary).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = () =>
          resolve({
            data: {
              jobId: 'accepted-job',
            },
          } as never);
      }),
  );
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?review=publication',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  const dialog = await screen.findByRole('dialog', {
    name: 'Review publication',
  });
  await within(dialog).findByText('4 → 1 owned games');
  expect(
    within(dialog).getByText(/includes saved changes from Live rules sources/),
  ).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
  await userEvent.click(
    within(dialog).getByRole('button', {
      name: 'Publish changes',
    }),
  );
  await waitFor(() => expect(materializeLibrary).toHaveBeenCalledTimes(1));
  await act(async () => {
    client.setQueryData(libraryPublicationKey('kids'), {
      latestAttempt: {
        jobId: 'other-job',
        phase: 'Building',
        isTerminal: false,
      },
    });
  });
  expect(dialog).toBeInTheDocument();

  await act(async () => acknowledge());

  expect(
    await screen.findByRole('link', {
      name: 'View publication job',
    }),
  ).toHaveAttribute('href', '/jobs/accepted-job');
  expect(
    screen.queryByRole('dialog', {
      name: 'Review publication',
    }),
  ).not.toBeInTheDocument();
  expect(router.state.location.search).toBe('?tab=overview');
});

it('keeps the published preview while access-narrowing changes wait for an explicit refresh', async () => {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      needsMaterialization: true,
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=preview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  expect(await screen.findByText(/Your audience keeps the published library/)).toBeInTheDocument();
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
});

it('never describes a withdrawn publication as the published library', async () => {
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      needsMaterialization: false,
      lastMaterializedAt: null,
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=overview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  expect(
    await screen.findByText(/Review the games in this draft, then publish it/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Your audience keeps the published library/)).not.toBeInTheDocument();
});

it('previews a new library before publishing without granting access', async () => {
  vi.mocked(getLibraryPreviewStats).mockResolvedValue({
    data: essentialsStats(),
  } as never);
  vi.mocked(listLibraryPreviewTitles).mockImplementation(
    async (options) =>
      ({
        data: essentialsPage(options?.query ?? {}),
      }) as never,
  );
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      ...library,
      needsMaterialization: true,
      lastMaterializedAt: null,
    },
  } as never);
  const router = createMemoryRouter(
    [
      {
        path: '/libraries/:libraryId',
        element: <LibraryWorkspace />,
      },
    ],
    {
      initialEntries: [
        '/libraries/kids?tab=preview',
      ],
    },
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  renderBare(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  expect(
    await screen.findByText(/Review the games in this draft, then publish it/),
  ).toBeInTheDocument();
  expect(await screen.findByText('Not published')).toBeInTheDocument();
  expect(
    screen.getByRole('radio', {
      name: 'Live',
    }),
  ).toBeDisabled();
  await waitFor(() => expect(listLibraryPreviewTitles).toHaveBeenCalledTimes(5));
  expect(materializeLibrary).not.toHaveBeenCalled();
});

describe('existing library dependencies', () => {
  const source = {
    ...library,
    id: 'picks',
    name: 'Staff Picks',
  };
  const derived = {
    ...library,
    configuration: {
      ...defaultLibraryConfiguration,
      sourceLibraryId: source.id,
      inheritCollections: true,
    },
  };

  it('shows legacy dependencies without exposing controls to add or edit them', async () => {
    const configuration = {
      ...derived.configuration,
      titleSelectionMode: 'Builder' as const,
      libraryInputs: [
        {
          libraryId: 'pending',
          role: 'Exclude' as const,
          mode: 'LiveRules' as const,
        },
      ],
    };
    render(
      <LibraryRules
        section="sources"
        library={{
          ...derived,
          configuration,
          revision: 'checked',
        }}
      />,
    );
    expect(screen.getByText('This library uses an older setup')).toBeVisible();
    expect(
      screen.queryByRole('radio', {
        name: 'Live rules',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', {
        name: /library/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('switch', {
        name: /Inherit shelves/,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('switch', {
        name: /Include matching games/,
      }),
    ).not.toBeInTheDocument();
    const original = toFormState({
      ...derived,
      configuration,
    });
    expect(
      toConfiguration({
        ...original,
        includeAllTrackedGames: true,
      }),
    ).toMatchObject({
      sourceLibraryId: source.id,
      sourceMode: 'Published',
      inheritCollections: true,
      libraryInputs: configuration.libraryInputs,
    });
  });

  it('shows both the published limit and Live rules exclusion on the same linked library', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        source,
        {
          ...derived,
          configuration: {
            ...derived.configuration,
            titleSelectionMode: 'Builder',
            sourceMode: 'Published',
            libraryInputs: [
              {
                libraryId: source.id,
                mode: 'LiveRules',
                role: 'Exclude',
              },
            ],
          },
        },
      ]),
    } as never);
    render(<LibraryRelationships library={source} />);
    expect(await screen.findByText('Published games')).toBeInTheDocument();
    expect(screen.getByText('Live rules')).toBeInTheDocument();
  });

  it('links dependent libraries and hides inherited shelves only from this audience', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        source,
        derived,
      ]),
    } as never);
    vi.mocked(listLibraryAttachments).mockResolvedValue({
      data: [
        {
          ...attachment,
          isInherited: true,
        },
      ],
    } as never);
    render(
      <>
        <LibraryRelationships library={source} />
        <LibraryCollections libraryId={derived.id} />
      </>,
    );
    expect(
      await screen.findByRole('link', {
        name: 'Kids',
      }),
    ).toHaveAttribute('href', '/libraries/kids');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Hide Couch Co-op',
      }),
    );
    await waitFor(() =>
      expect(replaceLibraryAttachments).toHaveBeenCalledWith({
        path: {
          libraryId: derived.id,
        },
        body: {
          collections: [],
        },
      }),
    );
  });
});

describe('Essentials saved audience workflow', () => {
  function openEssentials(
    stage: EssentialsStage,
    search = '?tab=overview&q=Ess&status=unpublished',
  ) {
    const stats = essentialsStats(stage);
    const detail = {
      ...library,
      name: 'Essentials',
      publishedGameCount: stats.liveCount,
      itemCount: stats.liveCount === null ? 0 : 68,
      lastMaterializedAt: stats.publishedAt,
      needsMaterialization: stage !== 'published',
    };
    vi.mocked(getLibrary).mockResolvedValue({
      data: detail,
    } as never);
    vi.mocked(getLibraryPreviewStats).mockResolvedValue({
      data: stats,
    } as never);
    vi.mocked(listLibraryAttachments).mockResolvedValue({
      data: stats.collections.map((s) => ({
        ...s,
        visibleCount: s.liveCount ?? 0,
        libraryCount: 1,
      })),
    } as never);
    vi.mocked(listLibraryPreviewTitles).mockImplementation(
      async (options) =>
        ({
          data: essentialsPage(options?.query ?? {}, stage),
        }) as never,
    );
    const router = createMemoryRouter(
      [
        {
          path: '/libraries/:libraryId',
          element: (
            <DraftGuardProvider>
              <LibraryWorkspace />
            </DraftGuardProvider>
          ),
        },
      ],
      {
        initialEntries: [
          `/libraries/kids${search}`,
        ],
      },
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
    renderBare(
      <MantineProvider env="test">
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    return router;
  }

  it('opens exact counts and recovers the overview origin on Back without publishing', async () => {
    const router = openEssentials('swap');
    const uncovered = await screen.findByRole('link', {
      name: 'Without a shelf 1',
    });
    expect(screen.getByText('67 owned games')).toBeInTheDocument();
    expect(screen.getByText('68 releases')).toBeInTheDocument();
    for (const name of [
      'Selected games 67',
      'Owned and playable 67',
      'Attached collections 8',
      'Visible featured 5',
      'On multiple shelves 13',
      'Added 1',
      'Removed 1',
    ]) {
      expect(
        screen.getByRole('link', {
          name,
        }),
      ).toBeInTheDocument();
    }
    await userEvent.click(uncovered);
    expect(await screen.findByText('T68')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Build collections',
      }),
    ).toHaveAttribute('href', '/collections');
    expect(router.state.location.search).toContain('q=Ess&status=unpublished');
    expect(listLibraryPreviewTitles).toHaveBeenCalledTimes(1);
    await act(() => router.navigate(-1));
    expect(
      await screen.findByRole('link', {
        name: 'Without a shelf 1',
      }),
    ).toHaveFocus();
    await userEvent.click(
      screen.getByRole('link', {
        name: 'Untracked 0',
      }),
    );
    expect(await screen.findByText('No games match this view.')).toBeInTheDocument();
    expect(listLibraryPreviewTitles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          view: 'Untracked',
          observationId: 'essentials-swap',
        }),
      }),
    );
    expect(updateLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('offers tracking for an eligible untracked game from the preview', async () => {
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 'T68',
        titleName: 'T68',
        isEligible: true,
        isOwned: true,
        hasPublication: true,
        needsPublish: true,
      },
    } as never);
    vi.mocked(listLibraryTitleReleaseDiagnostics).mockResolvedValue({
      data: finalPage([]),
    } as never);
    openEssentials('swap', '?tab=preview&mode=Changes');
    vi.mocked(listLibraryPreviewTitles).mockImplementation(async (options) => {
      const page = essentialsPage(options?.query ?? {}, 'swap');
      return {
        data: {
          ...page,
          items: page.items.map((item) => ({
            ...item,
            isTracked: item.id !== 'T68',
          })),
        },
      } as never;
    });
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Inspect T68',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Review tracking',
      }),
    ).toBeInTheDocument();
  });

  it('reopens a collapsed diagnostic for the same game and returns to its trigger', async () => {
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 'T11',
        titleName: 'T11',
        isPublished: true,
        isEligible: false,
        hasPublication: true,
        needsPublish: true,
        reason: 'NotInIncludeList',
      },
    } as never);
    vi.mocked(listLibraryTitleReleaseDiagnostics).mockResolvedValue({
      data: finalPage([]),
    } as never);
    const router = openEssentials('swap', '?tab=preview&mode=Changes');
    const why = await screen.findByRole('button', {
      name: 'Why hidden? T11',
    });
    await userEvent.click(why);
    const control = await screen.findByRole('button', {
      name: 'Game visibility',
    });
    expect(control).toHaveFocus();
    await userEvent.click(control);
    expect(control).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(why);
    const reopened = await screen.findByRole('button', {
      name: 'Game visibility',
    });
    expect(reopened).toHaveAttribute('aria-expanded', 'true');
    expect(reopened).toHaveFocus();
    await act(() => router.navigate(-1));
    expect(why).toHaveFocus();
  });

  it('keeps a disappearing shelf manageable and opens its empty draft', async () => {
    openEssentials('emptyShelf');
    await userEvent.click(
      await screen.findByRole('link', {
        name: 'Becoming empty 1',
      }),
    );
    expect(await screen.findByText('Draft 0 of 10')).toBeInTheDocument();
    expect(screen.getByText('Live 10 of 10')).toBeInTheDocument();
    expect(screen.getByText('Omitted from draft')).toBeInTheDocument();
    expect(screen.queryByText('First Picks')).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('link', {
        name: 'Preview H in Draft, 0 of 10',
      }),
    );
    expect(await screen.findByText('No visible games in this collection')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Hidden on this shelf (10)',
      }),
    ).toBeInTheDocument();
    expect(listLibraryPreviewTitles).not.toHaveBeenCalled();
  });

  it.each([
    'success',
    'failure',
  ])('protects a pending save and preview on navigation (%s)', async (outcome) => {
    const router = openEssentials('published', '?tab=games');
    const pending = Promise.withResolvers<never>();
    vi.mocked(updateLibrary).mockReturnValueOnce(pending.promise);
    const toggle = await screen.findByRole('switch', {
      name: /Include missing games/,
    });
    await userEvent.click(toggle);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and preview',
      }),
    );
    await userEvent.click(
      screen.getByRole('tab', {
        name: 'Shelves',
      }),
    );
    await screen.findByText('Saving your changes');
    expect(
      screen.queryByRole('button', {
        name: 'Discard',
      }),
    ).not.toBeInTheDocument();
    await act(async () =>
      pending.resolve(
        (outcome === 'success'
          ? {
              data: library,
            }
          : {
              error: {
                detail: 'Cannot save these rules',
              },
            }) as never,
      ),
    );
    if (outcome === 'success') {
      await screen.findByText('Collections for this audience');
      expect(router.state.location.search).toBe('?tab=collections');
    } else {
      await userEvent.click(
        await screen.findByRole('button', {
          name: 'Keep editing',
        }),
      );
      await screen.findByText('Cannot save these rules');
      expect(toggle).toBeChecked();
      expect(router.state.location.search).toBe('?tab=games');
    }
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('retains edits on failure and saves before entering the draft through the guard', async () => {
    const router = openEssentials('published', '?tab=games&q=Ess');
    vi.mocked(updateLibrary)
      .mockResolvedValueOnce({
        error: {
          detail: 'Could not save rules',
        },
      } as never)
      .mockResolvedValueOnce({
        data: library,
      } as never);
    const toggle = await screen.findByRole('switch', {
      name: /Include missing games/,
    });
    await userEvent.click(toggle);
    expect(screen.getByText('Compared with saved rules')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and preview',
      }),
    );
    await screen.findByText('Could not save rules');
    expect(toggle).toBeChecked();
    expect(router.state.location.search).toBe('?tab=games&q=Ess');
    expect(getLibraryPreviewStats).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and preview',
      }),
    );
    await screen.findByText('Audience shelves and games');
    expect(router.state.location.search).toBe('?tab=preview&q=Ess&mode=Draft');
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('requires a fresh review after a change even if the owned game count is identical', async () => {
    const router = openEssentials('swap');
    await screen.findByRole('link', {
      name: 'Without a shelf 1',
    });
    const impact = {
      revision: 'latest',
      observationId: 'other',
      checkedAt: library.createdAt,
      publishedAt: library.createdAt,
      publishedGames: 67,
      projectedGames: 67,
      assignedAccounts: 1,
      addedGames: 1,
      removedGames: 1,
      addedExamples: [],
      removedExamples: [],
      shelvesEmptied: 1,
      shelvesEmptiedExamples: [
        'H',
      ],
    };
    vi.mocked(reviewLibraryPublication)
      .mockResolvedValueOnce({
        data: impact,
      } as never)
      .mockResolvedValueOnce({
        data: {
          ...impact,
          observationId: 'updated',
        },
      } as never);
    for (let i = 0; i < 2; i++) {
      if (i) onlineManager.setOnline(false);
      try {
        await userEvent.click(
          screen.getByRole('button', {
            name: 'Review & publish',
          }),
        );
        const dialog = within(
          await screen.findByRole('dialog', {
            name: 'Review publication',
          }),
        );
        if (i) {
          await dialog.findByText(/Waiting for a connection/);
          expect(dialog.queryByText('67 → 67 owned games')).not.toBeInTheDocument();
          expect(
            dialog.getByRole('button', {
              name: 'Publish changes',
            }),
          ).toBeDisabled();
          expect(reviewLibraryPublication).toHaveBeenCalledTimes(1);
          act(() => onlineManager.setOnline(true));
        }
        await dialog.findByText('The audience changed since preview');
        expect(dialog.getByText('67 → 67 owned games')).toBeInTheDocument();
        expect(dialog.getByText(/1 shelf would become empty/)).toBeInTheDocument();
        const publish = dialog.getByRole('button', {
          name: 'Publish changes',
        });
        expect(publish).toBeDisabled();
        await userEvent.click(dialog.getByRole('checkbox'));
        expect(publish).toBeEnabled();
        await userEvent.click(
          dialog.getByRole('button', {
            name: 'Cancel',
          }),
        );
        await waitFor(() =>
          expect(router.state.location.search).not.toContain('review=publication'),
        );
      } finally {
        act(() => onlineManager.setOnline(true));
      }
    }
    expect(reviewLibraryPublication).toHaveBeenCalledTimes(2);
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
});
