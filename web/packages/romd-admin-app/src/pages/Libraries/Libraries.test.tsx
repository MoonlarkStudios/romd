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
import { AuthContext } from '../../contexts/AuthContext';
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
import { Libraries } from './index';
import { LibraryRules } from './LibraryRules';
import { LibrarySetup } from './LibrarySetup';
import { LibraryRelationships } from './LibrarySource';
import { LibraryWorkspace } from './LibraryWorkspace';
import { recentDestinationsKey } from './singleGameSelection';

vi.mock('../../hooks/api/useJobs', async (original) => ({
  ...(await original<typeof import('../../hooks/api/useJobs')>()),
  useJobs: () => ({
    data: [],
  }),
}));

import { toConfiguration, toFormState } from './libraryForm';
import { defaultLibraryConfiguration } from './libraryOptions';

vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getLibrary: vi.fn(),
  getLibrarySetup: vi.fn(),
  updateLibrarySetup: vi.fn(),
  getCollection: vi.fn(),
  listCollectionItems: vi.fn(),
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
  listCollectionItems,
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
it('hands the assigned starter library off to the consumer portal and People after publication', async () => {
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
          '/libraries/starter?tab=overview',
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

it('starts with a name, then opens the empty editor without reading the catalog', async () => {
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
        element={<LibraryWorkspace />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          '/libraries',
        ],
      },
    },
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'New library',
    }),
  );
  expect(screen.queryByRole('radio')).toBeNull();
  expect(screen.queryByText('Starting point')).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Create draft',
    }),
  ).toBeDisabled();
  await userEvent.type(
    screen.getByRole('textbox', {
      name: 'Library name',
    }),
    'Kids',
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Create draft',
    }),
  );
  expect(
    await screen.findByRole('button', {
      name: 'Add collections…',
    }),
  ).toBeVisible();
  expect(createLibrary).toHaveBeenCalledWith({
    body: {
      name: 'Kids',
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
      },
    },
  });
  expect(listCatalogTitles).not.toHaveBeenCalled();
  expect(materializeLibrary).not.toHaveBeenCalled();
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
  vi.mocked(listBundles).mockResolvedValue({
    data: finalPage([]),
  } as never);
  vi.mocked(getLibrarySetup).mockResolvedValue({
    data: {
      ...library,
      revision: 'checked',
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
      },
    },
  } as never);

  vi.mocked(previewLibraryConfiguration).mockResolvedValue({
    data: evaluationPage({
      setupRevision: 'checked',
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
    recent: string[] = [],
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
        revision: `revision-${vi.mocked(updateLibrarySetup).mock.calls.length + 1}`,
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
              coop: 6,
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
    client.setQueryData(
      recentDestinationsKey('admin'),
      recent.map((id) => ({
        id,
        name: 'Old name',
        target: 'Collection',
      })),
    );
    renderBare(
      <MantineProvider env="test">
        <QueryClientProvider client={client}>
          <AuthContext.Provider
            value={{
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
            }}
          >
            <RouterProvider router={router} />
          </AuthContext.Provider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    return router;
  }
  const bundle = {
    id: 'weekend',
    name: 'Weekend',
    version: 'v1',
    collectionIds: [
      'arcade',
      'coop',
    ],
  };
  const linked = {
    ...defaultLibraryConfiguration,
    titleSelectionMode: 'Builder' as const,
    sourceCollectionIds: [
      'arcade',
    ],
    bundles: [
      bundle,
    ],
    shelves: [
      {
        collectionId: 'coop',
        isFeatured: true,
      },
    ],
  };

  const lastWrite = () => vi.mocked(updateLibrarySetup).mock.calls.at(-1)?.[0];
  async function openPicker() {
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Add collections and bundles',
      }),
    );
    return within(
      await screen.findByRole('dialog', {
        name: 'Add to Kids',
      }),
    );
  }

  it('ranks only available recent choices, separates existing sources and checks eligibility', async () => {
    setup(0, undefined, [
      'arcade',
      'gone',
      'coop',
    ]);
    const picker = await openPicker();
    await picker.findByText('Recent');
    const first = within(picker.getAllByRole('listitem')[0]);
    const choice = first.getByRole('checkbox', {
      name: 'Couch Co-op',
    });
    expect(picker.getAllByText('Couch Co-op')).toHaveLength(1);
    expect(picker.queryByText('Old name')).toBeNull();
    expect(
      picker.queryByRole('checkbox', {
        name: 'Arcade Essentials',
      }),
    ).toBeNull();
    expect(picker.getByText(/In this library/)).toBeVisible();
    await userEvent.click(choice);
    expect(await first.findByText(/6 of 18 eligible/)).toBeVisible();
    await userEvent.type(picker.getByRole('searchbox'), 'Arcade');
    await waitFor(() => expect(picker.queryByText('Recent')).toBeNull());
    expect(await picker.findByText('Arcade Essentials')).toBeVisible();
    expect(picker.queryByText('Couch Co-op')).toBeNull();
    await userEvent.click(
      picker.getByRole('button', {
        name: '1 selected',
      }),
    );
    expect(
      await picker.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    ).toBeChecked();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
  });

  it('opens directly on shelf choices after Use in library, without applying the selection', async () => {
    const router = setup();
    await act(async () => {
      await router.navigate('/libraries/kids?tab=sources&addCollection=coop');
    });
    const picker = within(
      await screen.findByRole('dialog', {
        name: 'Add to Kids',
      }),
    );
    expect(
      await picker.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    ).toBeChecked();
    expect(
      picker.getByRole('checkbox', {
        name: 'Also add Couch Co-op as a shelf',
      }),
    ).not.toBeChecked();
    expect(
      picker.getByRole('button', {
        name: 'Show all',
      }),
    ).toBeVisible();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    await userEvent.click(
      picker.getByRole('button', {
        name: 'Cancel',
      }),
    );
    await waitFor(() => expect(router.state.location.search).toBe('?tab=sources'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps an existing starred shelf when adding a second path to its games', async () => {
    setup(0, linked);
    const picker = await openPicker();
    await userEvent.click(
      await picker.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    expect(picker.getByText('Already on Shelves')).toBeVisible();
    expect(
      picker.queryByRole('checkbox', {
        name: 'Also add Couch Co-op as a shelf',
      }),
    ).toBeNull();
    await picker.findByText(/distinct games after limits/);
    await userEvent.click(
      picker.getByRole('button', {
        name: 'Add 1 to draft',
      }),
    );
    await screen.findByText('Saved to draft');
    expect(lastWrite()?.body.shelves).toEqual(linked.shelves);
    expect(lastWrite()?.body.sourceCollectionIds).toEqual([
      'arcade',
      'coop',
    ]);
  });

  it('drops only the current editor drag into an empty shelf list and saves once on release', async () => {
    setup();
    const source = await screen.findByRole('article', {
      name: 'Arcade Essentials',
    });
    const target = screen.getByRole('region', {
      name: 'Shelves',
    });
    const dataTransfer = {
      setData: vi.fn(),
      getData: () => 'arcade',
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.drop(target, {
      dataTransfer,
    });
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    fireEvent.dragOver(target, {
      dataTransfer,
    });
    expect(dataTransfer.dropEffect).toBe('copy');
    expect(target).toHaveAttribute('data-accepts');
    fireEvent.dragEnd(source, {
      dataTransfer,
    });
    fireEvent.drop(target, {
      dataTransfer,
    });
    expect(target).not.toHaveAttribute('data-accepts');
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    fireEvent.dragOver(target, {
      dataTransfer,
    });
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    fireEvent.drop(target, {
      dataTransfer,
    });
    fireEvent.dragEnd(source, {
      dataTransfer,
    });
    await screen.findByText('Saved to draft');
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    expect(lastWrite()).toMatchObject({
      headers: {
        'If-Match': '"revision-1"',
      },
      body: {
        sourceCollectionIds: [
          'arcade',
        ],
        shelves: [
          {
            collectionId: 'arcade',
            isFeatured: false,
            confirmSmart: true,
          },
        ],
      },
    });
    expect(
      screen.getByRole('button', {
        name: 'Show Arcade Essentials at shelf 1',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Feature Arcade Essentials on Home',
      }),
    ).toBeVisible();
  });

  it('ignores drops over shelf controls instead of appending a shelf', async () => {
    setup(0, linked);
    const source = await screen.findByRole('article', {
      name: 'Arcade Essentials',
    });
    const dataTransfer = {
      setData: vi.fn(),
      getData: () => 'arcade',
      dropEffect: '',
    };
    const target = screen.getByRole('button', {
      name: 'Add shelf',
    });
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    expect(
      fireEvent.dragOver(target, {
        dataTransfer,
      }),
    ).toBe(true);
    fireEvent.drop(target, {
      dataTransfer,
    });
    expect(
      within(
        screen.getByRole('list', {
          name: 'Shelf order',
        }),
      ).getAllByRole('listitem'),
    ).toHaveLength(1);
    expect(updateLibrarySetup).not.toHaveBeenCalled();
  });

  it('inserts at the drop line and moves a previously placed source without losing its star', async () => {
    setup(0, linked);
    const source = await screen.findByRole('article', {
      name: 'Arcade Essentials',
    });
    const dataTransfer = {
      setData: vi.fn(),
      getData: () => 'arcade',
      dropEffect: '',
    };
    const target = screen.getByRole('list', {
      name: 'Shelf order',
    });
    const first = within(target).getByRole('listitem');
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    fireEvent.dragOver(first, {
      dataTransfer,
    });
    expect(first).toHaveAttribute('data-drop', 'before');
    fireEvent.drop(first, {
      dataTransfer,
    });
    await screen.findByText('Saved to draft');
    expect(lastWrite()?.body.shelves?.map((item) => item.collectionId)).toEqual([
      'arcade',
      'coop',
    ]);
    await userEvent.click(
      screen.getByRole('button', {
        name: /Weekend.*Bundle/,
      }),
    );
    const coop = screen.getByRole('article', {
      name: 'Couch Co-op',
    });
    const move = {
      ...dataTransfer,
      getData: () => 'coop',
    };
    const top = within(target).getAllByRole('listitem')[0];
    fireEvent.dragStart(coop, {
      dataTransfer: move,
    });
    fireEvent.dragOver(top, {
      dataTransfer: move,
    });
    expect(move.dropEffect).toBe('move');
    fireEvent.drop(top, {
      dataTransfer: move,
    });
    await waitFor(() => expect(updateLibrarySetup).toHaveBeenCalledTimes(2));
    expect(lastWrite()?.body).toMatchObject({
      bundles: linked.bundles,
      sourceCollectionIds: linked.sourceCollectionIds,
      shelves: [
        ...linked.shelves,
        {
          collectionId: 'arcade',
          isFeatured: false,
        },
      ],
    });
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });

  it('drops a bundle as one ordered block at the insertion line and undoes the whole addition', async () => {
    // A bundle and a collection can have the same public ID.
    const weekend = {
      ...bundle,
      id: 'coop',
      collectionIds: [
        'skip',
        'racing',
        'coop',
        'arcade',
      ],
      skippedCollectionIds: [
        'skip',
      ],
    };
    const existing = [
      ...linked.shelves,
      {
        collectionId: 'puzzle',
        isFeatured: false,
      },
    ];
    setup(0, {
      ...linked,
      bundles: [
        weekend,
      ],
      shelves: existing,
      sourceCollectionIds: [
        'arcade',
        'puzzle',
      ],
    });
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage(
        [
          'arcade',
          'coop',
          'racing',
          'puzzle',
          'skip',
        ].map((id) => ({
          id,
          name: id,
          behavior: id === 'arcade' ? 'Smart' : 'Curated',
        })),
      ),
    } as never);
    const source = await screen.findByRole('button', {
      name: /Weekend.*Bundle/,
    });
    const target = within(
      screen.getByRole('list', {
        name: 'Shelf order',
      }),
    ).getAllByRole('listitem')[1];
    const dataTransfer = {
      setData: vi.fn(),
      getData: () => weekend.id,
      effectAllowed: '',
      dropEffect: '',
    };
    expect(source).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    fireEvent.dragOver(target, {
      dataTransfer,
    });
    expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-romd-bundle', weekend.id);
    expect(dataTransfer.dropEffect).toBe('copy');
    expect(target).toHaveAttribute('data-drop', 'before');
    expect(screen.getByText('Drop to add 2 shelves')).toBeInTheDocument();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    fireEvent.drop(target, {
      dataTransfer,
    });
    fireEvent.dragEnd(source, {
      dataTransfer,
    });
    await screen.findByText('Saved to draft');
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    expect(lastWrite()).toMatchObject({
      headers: {
        'If-Match': '"revision-1"',
      },
      body: {
        bundles: [
          weekend,
        ],
        sourceCollectionIds: [
          'arcade',
          'puzzle',
        ],
        shelves: [
          existing[0],
          {
            collectionId: 'racing',
            isFeatured: false,
          },
          {
            collectionId: 'arcade',
            isFeatured: false,
            confirmSmart: true,
          },
          existing[1],
        ],
      },
    });
    expect(source).toHaveAttribute('draggable', 'false');
    fireEvent.dragStart(source, {
      dataTransfer,
    });
    fireEvent.drop(target, {
      dataTransfer,
    });
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Undo',
      }),
    );
    await waitFor(() => expect(lastWrite()?.body.shelves).toEqual(existing));
    expect(updateLibrarySetup).toHaveBeenCalledTimes(2);
    expect(lastWrite()?.headers).toEqual({
      'If-Match': '"revision-2"',
    });
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });

  it('keeps the bundle expandable and refuses a partial drop when a member is unavailable', async () => {
    setup(0, {
      ...linked,
      bundles: [
        {
          ...bundle,
          collectionIds: [
            'arcade',
            'missing',
          ],
        },
      ],
    });
    const source = await screen.findByRole('button', {
      name: /Weekend.*Bundle/,
    });
    expect(source).toHaveAttribute('draggable', 'false');
    await userEvent.click(source);
    expect(source).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Options for Weekend',
      }),
    );
    expect(
      await screen.findByRole('menuitem', {
        name: 'Add all as shelves',
      }),
    ).toHaveAttribute('data-disabled');
    expect(updateLibrarySetup).not.toHaveBeenCalled();
  });

  it('adds missing bundle shelves in order, skipping local exclusions and preserving existing placements', async () => {
    setup(0, {
      ...linked,
      bundles: [
        {
          ...bundle,
          collectionIds: [
            'skip',
            'arcade',
            'coop',
            'racing',
          ],
          skippedCollectionIds: [
            'skip',
          ],
        },
      ],
    });
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage(
        [
          'arcade',
          'coop',
          'racing',
          'skip',
        ].map((id) => ({
          id,
          name: id,
          behavior: 'Curated',
        })),
      ),
    } as never);
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Options for Weekend',
      }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Add all as shelves',
      }),
    );
    await screen.findByText('Saved to draft');
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    expect(lastWrite()?.body.shelves).toEqual([
      ...linked.shelves,
      {
        collectionId: 'arcade',
        isFeatured: false,
      },
      {
        collectionId: 'racing',
        isFeatured: false,
      },
    ]);
    expect(lastWrite()?.body.bundles?.[0].skippedCollectionIds).toEqual([
      'skip',
    ]);
    expect(lastWrite()?.body.sourceCollectionIds).toEqual(linked.sourceCollectionIds);
  });

  it('reveals a shelf from a filtered list without saving a new placement', async () => {
    const router = setup(0, {
      ...linked,
      shelves: [
        {
          collectionId: 'arcade',
          isFeatured: false,
        },
      ],
    });
    await act(async () => {
      await router.navigate('/libraries/kids?tab=sources&placements=empty');
    });
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Show Arcade Essentials at shelf 1',
      }),
    );
    expect(router.state.location.search).toBe('?tab=sources');
    expect(
      await screen.findByRole('button', {
        name: 'Feature Arcade Essentials on Home',
      }),
    ).toHaveFocus();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
  });

  it('reorders and undoes a shelf inline with the saved collection choices and current revision', async () => {
    const initial = [
      {
        collectionId: 'arcade',
        isFeatured: false,
      },
      {
        collectionId: 'coop',
        isFeatured: true,
      },
    ];
    const router = setup(0, {
      ...linked,
      shelves: initial,
    });
    fireEvent.keyDown(
      await screen.findByRole('button', {
        name: 'Move Arcade Essentials to position',
      }),
      {
        key: 'End',
      },
    );
    const undo = await screen.findByRole('button', {
      name: 'Undo',
    });
    expect(lastWrite()).toMatchObject({
      headers: {
        'If-Match': '"revision-1"',
      },
      body: {
        shelves: [
          initial[1],
          initial[0],
        ],
        sourceCollectionIds: linked.sourceCollectionIds,
        bundles: linked.bundles,
      },
    });
    await userEvent.click(undo);
    await waitFor(() =>
      expect(lastWrite()).toMatchObject({
        headers: {
          'If-Match': '"revision-2"',
        },
        body: {
          shelves: initial,
        },
      }),
    );
    expect(router.state.location.search).toBe('?tab=sources');
    expect(
      screen.getByRole('tab', {
        name: 'Edit library',
        selected: true,
      }),
    ).toBeVisible();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('starts Preview on Home after returning to the editor from a filtered shelf', async () => {
    const router = setup();
    await act(async () =>
      router.navigate(
        '/libraries/kids?tab=sources&mode=Live&section=shelf&shelf=coop&filter=Hidden&placements=empty',
      ),
    );
    await userEvent.click(
      await screen.findByRole('tab', {
        name: 'Preview',
      }),
    );
    await waitFor(() => expect(router.state.location.search).toBe('?tab=preview&mode=Draft'));
    expect(
      await screen.findByRole('tab', {
        name: 'Preview',
        selected: true,
      }),
    ).toBeVisible();
  });

  it('uses the compact editor for 30,000 allowed games and opens bounded draft results on demand', async () => {
    setup(30000);
    const results = await screen.findByRole('button', {
      name: '9 owned games in draft',
    });
    expect(screen.getByText('30,000 allowed · 3 excluded')).toBeVisible();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Games',
      'Edit library',
      'People',
      'Settings',
      'Preview',
    ]);
    expect(screen.queryByText(/Handpick games/)).toBeNull();
    expect(getLibrary).not.toHaveBeenCalled();
    expect(getTitle).not.toHaveBeenCalled();
    expect(listCatalogTitles).not.toHaveBeenCalled();
    expect(vi.mocked(previewLibraryConfiguration).mock.calls[0][0].body).toMatchObject({
      limit: 24,
      useSavedChoices: true,
      configuration: {
        includeTitleIds: [],
        excludeTitleIds: [],
      },
    });
    await userEvent.click(results);
    expect(await screen.findByText('9 visible owned')).toBeVisible();
    expect(screen.getByText('8 playable')).toBeVisible();
    vi.mocked(previewLibraryConfiguration).mockResolvedValueOnce({
      error: {
        detail: 'Could not read this page',
      },
    } as never);
    fireEvent.change(screen.getByLabelText('Find a game in the catalog'), {
      target: {
        value: 'Zelda',
      },
    });
    expect(await screen.findByText('Could not read this page')).toBeVisible();
    expect(vi.mocked(previewLibraryConfiguration).mock.calls.at(-1)?.[0].body).toMatchObject({
      limit: 24,
      query: 'Zelda',
      view: 'all',
    });
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('inspects a bundle without selecting, preserves checks across searches and previews combined distinct games', async () => {
    setup(30000);
    vi.mocked(listBundles).mockResolvedValue({
      data: finalPage([
        {
          id: 'weekend',
          name: 'Weekend',
          revision: 'v1',
          collectionCount: 2,
          gameCount: 230,
        },
      ]),
    } as never);
    vi.mocked(getBundle).mockResolvedValue({
      data: {
        id: 'weekend',
        name: 'Weekend',
        revision: 'v1',
        gameCount: 230,
        collections: [
          {
            id: 'arcade',
            name: 'Arcade Essentials',
            gameCount: 222,
          },
          {
            id: 'coop',
            name: 'Couch Co-op',
            gameCount: 18,
          },
        ],
      },
    } as never);
    const picker = await openPicker();
    await userEvent.click(
      await picker.findByRole('button', {
        name: 'Inspect Weekend',
      }),
    );
    const weekend = picker.getByRole('checkbox', {
      name: 'Weekend',
    });
    expect(weekend).not.toBeChecked();
    expect(await picker.findByText(/Couch Co-op · Curated · 18 games/)).toBeVisible();
    await userEvent.click(weekend);
    await userEvent.click(
      await picker.findByRole('checkbox', {
        name: 'Also add Couch Co-op as a shelf via Weekend',
      }),
    );
    await userEvent.click(
      picker.getByRole('button', {
        name: 'Skip Arcade Essentials from Weekend here',
      }),
    );
    expect(picker.getByText(/Skipped here.*Still added directly/)).toBeVisible();
    await userEvent.click(
      picker.getByRole('checkbox', {
        name: 'Also add Arcade Essentials as a shelf via Weekend',
      }),
    );
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    await userEvent.type(picker.getByRole('searchbox'), 'Couch');
    await userEvent.click(
      await picker.findByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    );
    const direct = picker.getByRole('checkbox', {
      name: 'Also add Couch Co-op as a shelf',
    });
    expect(direct).toBeChecked();
    const editedBundle = {
      ...bundle,
      skippedCollectionIds: [
        'arcade',
      ],
    };
    const shelves = [
      {
        collectionId: 'coop',
        isFeatured: false,
      },
      {
        collectionId: 'arcade',
        isFeatured: false,
        confirmSmart: true,
      },
    ];
    expect(await picker.findByText(/10 distinct games after limits/)).toBeVisible();
    expect(vi.mocked(previewLibraryConfiguration).mock.calls.at(-1)?.[0].body).toMatchObject({
      useSavedChoices: true,
      configuration: {
        sourceCollectionIds: [
          'arcade',
          'coop',
        ],
        shelves,
        bundles: [
          editedBundle,
        ],
      },
    });
    expect(updateLibrarySetup).not.toHaveBeenCalled();
    await userEvent.click(
      picker.getByRole('button', {
        name: 'Add 2 to draft',
      }),
    );
    await screen.findByText('Saved to draft');
    expect(lastWrite()).toMatchObject({
      headers: {
        'If-Match': '"revision-1"',
      },
      body: {
        bundles: [
          editedBundle,
        ],
        shelves,
        sourceCollectionIds: [
          'arcade',
          'coop',
        ],
      },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Undo',
      }),
    );
    await waitFor(() =>
      expect(lastWrite()).toMatchObject({
        headers: {
          'If-Match': '"revision-2"',
        },
        body: {
          bundles: [],
          sourceCollectionIds: [
            'arcade',
          ],
        },
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('shows the first collection games on explicit inspection without loading the other pages', async () => {
    setup();
    vi.mocked(getCollection).mockResolvedValue({
      data: {
        id: 'coop',
        name: 'Couch Co-op',
        items: {
          items: [
            {
              titleId: 'a',
              titleName: 'Co-op Driver',
              systemKey: 'snes',
            },
          ],
          hasNextPage: true,
          nextCursor: 'more',
        },
      },
    } as never);
    const dialog = await openPicker();
    expect(getCollection).not.toHaveBeenCalled();
    await userEvent.click(
      await dialog.findByRole('button', {
        name: 'Inspect Couch Co-op',
      }),
    );
    expect(await dialog.findByText(/Co-op Driver · SNES/)).toBeVisible();
    expect(
      dialog.getByRole('link', {
        name: 'View collection',
      }),
    ).toHaveAttribute('href', '/collections/coop');
    expect(
      dialog.getByRole('checkbox', {
        name: 'Couch Co-op',
      }),
    ).not.toBeChecked();
    expect(listCollectionItems).not.toHaveBeenCalled();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
  });

  it('keeps the editor, saved display and undo action when a publication review is cancelled', async () => {
    const router = setup();
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Add Arcade Essentials as a shelf',
      }),
    );
    await screen.findByText('Saved to draft');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Feature Arcade Essentials on Home',
      }),
    );
    await screen.findByText('Saved to draft');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Review & publish',
      }),
    );
    const review = within(
      await screen.findByRole('dialog', {
        name: 'Review & publish',
      }),
    );
    await review.findByText('4 → 1 owned games');
    await userEvent.click(
      review.getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(router.state.location.search).toBe('?tab=sources');
    expect(
      screen.getByRole('button', {
        name: 'Undo',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Unfeature Arcade Essentials',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(getLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });

  it('offers broad collections without loosening limits or adding handpicked games', async () => {
    setup();
    const picker = await openPicker();
    expect(
      await picker.findByRole('checkbox', {
        name: 'All tracked games',
      }),
    ).toBeEnabled();
    await userEvent.click(
      picker.getByRole('checkbox', {
        name: 'All titles',
      }),
    );
    await picker.findByText(/distinct games after limits/);
    await userEvent.click(
      picker.getByRole('button', {
        name: 'Add 1 to draft',
      }),
    );
    await screen.findByText('Saved to draft');
    expect(lastWrite()?.body).toMatchObject({
      includeAllTitles: true,
      includeAllTrackedGames: false,
      includeUntrackedTitles: false,
      contentRatingPolicy: defaultLibraryConfiguration.contentRatingPolicy,
      includeTitleIds: [],
    });
  });

  it('edits a display once across overlapping paths without reordering shelves and preserves it on a local skip', async () => {
    setup(0, linked);
    await userEvent.click(
      await screen.findByRole('button', {
        name: /Weekend.*Bundle/,
      }),
    );
    const via = screen.getByRole('button', {
      name: 'Add Arcade Essentials as a shelf via Weekend',
    });
    await userEvent.click(via);
    await screen.findByText('Saved to draft');
    const direct = screen.getByRole('button', {
      name: 'Show Arcade Essentials at shelf 2',
    });
    expect(via).toHaveAccessibleName('Show Arcade Essentials at shelf 2 via Weekend');
    await userEvent.click(direct);
    const star = screen.getByRole('button', {
      name: 'Feature Arcade Essentials on Home',
    });
    expect(star).toHaveFocus();
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    await userEvent.click(star);
    await screen.findByText('Saved to draft');
    expect(lastWrite()?.body.shelves).toEqual([
      {
        collectionId: 'coop',
        isFeatured: true,
      },
      {
        collectionId: 'arcade',
        isFeatured: true,
        confirmSmart: true,
      },
    ]);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Options for Arcade Essentials in Weekend',
      }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Skip from Weekend here',
      }),
    );
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(/Still added directly/)).toBeVisible();
    expect(await review.findByText('2 removed')).toBeVisible();
    await userEvent.click(
      review.getByRole('button', {
        name: 'Skip here',
      }),
    );
    await waitFor(() =>
      expect(lastWrite()?.body.bundles?.[0].skippedCollectionIds).toEqual([
        'arcade',
      ]),
    );
    expect(lastWrite()?.body.shelves).toHaveLength(2);
    await userEvent.click(
      await screen.findByRole('button', {
        name: /^Restore .+ in .+$/,
      }),
    );
    await waitFor(() => expect(lastWrite()?.body.bundles?.[0].skippedCollectionIds).toEqual([]));
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });

  it('can keep the last shelf without granting access and unpacks only active members', async () => {
    setup(0, linked);
    await userEvent.click(
      await screen.findByRole('button', {
        name: /Weekend.*Bundle/,
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Options for Couch Co-op in Weekend',
      }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Skip from Weekend here',
      }),
    );
    const review = within(await screen.findByRole('dialog'));
    await userEvent.click(
      review.getByRole('checkbox', {
        name: /Keep the shelf/,
      }),
    );
    await review.findByText('2 removed');
    await userEvent.click(
      review.getByRole('button', {
        name: 'Skip here',
      }),
    );
    await screen.findByText('Saved to draft');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Options for Weekend',
      }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Unpack as direct collections',
      }),
    );
    await waitFor(() =>
      expect(lastWrite()?.body).toMatchObject({
        shelves: linked.shelves,
        bundles: [],
        sourceCollectionIds: [
          'arcade',
        ],
      }),
    );
  });

  it('keeps changes after failed autosave, retries the observed revision and guards a stale setup', async () => {
    setup(30000);
    vi.mocked(updateLibrarySetup)
      .mockResolvedValueOnce({
        error: {
          detail: 'Could not save draft',
        },
        response: {
          status: 503,
        },
      } as never)
      .mockResolvedValueOnce({
        error: {
          detail: 'Conflict',
        },
        response: {
          status: 412,
        },
      } as never);
    const place = await screen.findByRole('button', {
      name: 'Add Arcade Essentials as a shelf',
    });
    await userEvent.click(place);
    expect(await screen.findByText('Could not save draft')).toBeVisible();
    expect(place).toHaveAccessibleName('Show Arcade Essentials at shelf 1');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Retry save',
      }),
    );
    await screen.findByText('This draft changed');
    expect(lastWrite()?.headers).toEqual({
      'If-Match': '"revision-1"',
    });
    expect(place).toHaveAccessibleName('Show Arcade Essentials at shelf 1');
    expect(place).toBeDisabled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Reload saved setup',
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: 'Add Arcade Essentials as a shelf',
        }),
      ).toBeEnabled(),
    );
    expect(updateLibrarySetup).toHaveBeenCalledTimes(2);
  });

  it('rechecks a local shelf edit against a changed shared bundle before saving it', async () => {
    setup(0, linked);
    const place = await screen.findByRole('button', {
      name: 'Add Arcade Essentials as a shelf',
    });
    vi.mocked(updateLibrarySetup).mockResolvedValueOnce({
      error: {
        detail: 'Changed',
      },
      response: {
        status: 412,
      },
    } as never);
    const freshBundle = {
      ...bundle,
      version: 'v2',
      collectionIds: [
        'arcade',
        'coop',
        'racing',
      ],
    };
    const latest = {
      ...library,
      revision: 'refreshed',
      configuration: {
        ...linked,
        bundles: [
          freshBundle,
        ],
        allowedGenres: [
          'Racing',
        ],
      },
    };
    vi.mocked(getLibrarySetup).mockResolvedValue({
      data: latest,
    } as never);
    vi.mocked(previewLibraryConfiguration).mockResolvedValue({
      data: evaluationPage({
        setupRevision: 'refreshed',
        matchingCount: 15,
        savedCount: 15,
        addedCount: 0,
        removedCount: 0,
        removalReasons: [],
        items: [],
      }),
    } as never);
    await userEvent.click(place);
    expect(await screen.findByText('No change to game access')).toBeVisible();
    expect(updateLibrarySetup).toHaveBeenCalledTimes(1);
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Apply my edit to the latest draft',
      }),
    );
    await waitFor(() =>
      expect(lastWrite()).toMatchObject({
        headers: {
          'If-Match': '"refreshed"',
        },
        body: {
          bundles: [
            freshBundle,
          ],
          allowedGenres: [
            'Racing',
          ],
          shelves: [
            {
              collectionId: 'coop',
              isFeatured: true,
            },
            {
              collectionId: 'arcade',
              isFeatured: false,
            },
          ],
        },
      }),
    );
  });

  it('autosaves audience limits using the same lineup, without serializing the individual exceptions', async () => {
    const router = setup(30000, linked);
    await userEvent.click(
      await screen.findByRole('button', {
        name: /Audience limits/,
      }),
    );
    expect(router.state.location.search).toBe('?tab=limits');
    await userEvent.click(
      await screen.findByRole('switch', {
        name: /Include untracked titles/,
      }),
    );
    await screen.findByText('Saved to draft');
    expect(lastWrite()?.body).toMatchObject({
      bundles: [
        bundle,
      ],
      includeUntrackedTitles: true,
      includeTitleIds: [],
      excludeTitleIds: [],
      shelves: linked.shelves,
    });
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
    await waitFor(() => expect(lastWrite()?.body.contentRatingPolicy?.maxMinimumAge).toBe(8));
    expect(getLibrary).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
  });
});

async function openExport() {
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Library actions',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Export library…',
    }),
  );
  await screen.findByRole('dialog', {
    name: 'Export library',
  });
}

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
  await openExport();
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
  await openExport();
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
  await openExport();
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
  await openExport();
  const savedFormat = screen.getByRole('combobox', {
    name: 'Library export format',
  });
  expect(savedFormat).toBeEnabled();
  expect(savedFormat).toHaveValue('chd');
});

function renderExportWorkspace(exportFormats: Library['exportFormats']) {
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
  await openExport();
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
  await openExport();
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
  vi.mocked(getLibrarySetup)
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
  await openExport();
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
  await openExport();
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
  await openExport();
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
  await openExport();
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

  it('opens a draft from selected collections and preserves the lineup without attaching shelves', async () => {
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
    expect(dialog.getByText(/2 selected collections/)).toBeVisible();
    await userEvent.type(
      dialog.getByRole('textbox', {
        name: 'Library name',
      }),
      'My Library',
    );
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Create draft',
      }),
    );
    expect(await screen.findByText('Draft created')).toBeInTheDocument();
    expect(createLibrary).toHaveBeenCalledWith({
      body: {
        name: 'My Library',
        configuration: {
          ...defaultLibraryConfiguration,
          titleSelectionMode: 'Builder',
          sourceCollectionIds: [
            'coop',
            'arcade',
          ],
        },
      },
    });
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
    expect(materializeLibrary).not.toHaveBeenCalled();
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
  it('updates details independently without replaying sources, limits, or individual choices', async () => {
    vi.mocked(updateLibrary).mockResolvedValue({
      data: library,
    } as never);
    render(
      <LibraryRules
        section="settings"
        onDirtyChange={vi.fn()}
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
      screen.getByRole('button', {
        name: 'Create draft',
      }),
    );
    expect(createLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          configuration: expect.objectContaining({
            includeAllTrackedGames: false,
            sourceCollectionIds: [],
          }),
        }),
      }),
    );
    expect(await screen.findByText('This name is already used.')).toBeInTheDocument();
    expect(
      await screen.findByRole('textbox', {
        name: /Library name/,
      }),
    ).toHaveValue('Everyone');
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

it('keeps failed audience limit saves until the user explicitly discards them', async () => {
  vi.mocked(updateLibrarySetup).mockResolvedValueOnce({
    error: {
      detail: 'Could not save',
    },
    response: {
      status: 500,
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
        '/libraries/kids?tab=limits',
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
    screen.getByRole('tab', {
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
  expect(router.state.location.search).toBe('?tab=limits');
  await userEvent.click(
    screen.getByRole('tab', {
      name: 'Preview',
    }),
  );
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Discard',
    }),
  );
  await waitFor(() => expect(router.state.location.search).toBe('?tab=preview&mode=Draft'));
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(
    screen.getByRole('tab', {
      name: 'Preview',
      selected: true,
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
  vi.mocked(getLibrarySetup).mockResolvedValue({
    data: {
      ...library,
      revision: 'shared',
      configuration: {
        ...defaultLibraryConfiguration,
        titleSelectionMode: 'Builder',
        shelves: [
          {
            collectionId: 'coop',
            isFeatured: true,
          },
        ],
      },
    },
  } as never);
  vi.mocked(listCollections)
    .mockResolvedValueOnce({
      data: finalPage([
        {
          id: 'coop',
          name: 'Couch Co-op',
        },
      ]),
    } as never)
    .mockResolvedValue({
      data: finalPage([
        {
          id: 'coop',
          name: 'Weekend Co-op',
        },
      ]),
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
      <LibrarySetup libraryId="kids" />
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

it('keeps published previews available after uploads and refreshes only on request', async () => {
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
  expect(
    screen.getByRole('status', {
      name: 'Publication status',
    }),
  ).toHaveAccessibleDescription(/Your audience keeps the published library/);
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Review & publish',
    }),
  );
  const review = await screen.findByRole('dialog', {
    name: 'Review & publish',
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
    name: 'Review & publish',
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
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
    name: 'Review & publish',
  });
  await within(dialog).findByText('4 → 1 owned games');
  expect(within(dialog).getByText('Kids')).toBeInTheDocument();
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
      name: 'Review & publish',
    }),
  ).not.toBeInTheDocument();
  expect(router.state.location.search).toBe('?tab=overview');
});

it('keeps the published preview while access-narrowing changes wait for an explicit refresh', async () => {
  vi.mocked(getLibrarySetup).mockResolvedValue({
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

  expect(
    await screen.findByRole('status', {
      name: 'Publication status',
    }),
  ).toHaveAccessibleDescription(/Your audience keeps the published library/);
  expect(await screen.findByText('Audience shelves and games')).toBeInTheDocument();
  expect(materializeLibrary).not.toHaveBeenCalled();
});

it('never describes a withdrawn publication as the published library', async () => {
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
    await screen.findByRole('status', {
      name: 'Publication status',
    }),
  ).toHaveAccessibleDescription(/Review the games in this draft/);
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
  vi.mocked(getLibrarySetup).mockResolvedValue({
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
    await screen.findByRole('status', {
      name: 'Publication status',
    }),
  ).toHaveAccessibleDescription(/Review the games in this draft/);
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

  it.each([
    {
      sourceLibraryId: source.id,
    },
    {
      inheritCollections: true,
    },
    {
      libraryInputs: [
        {
          libraryId: source.id,
          mode: 'LiveRules',
          role: 'Exclude',
        },
      ],
    },
  ])('directs inherited drafts to a rebuild before editing %o', async (dependency) => {
    vi.mocked(getLibrarySetup).mockResolvedValue({
      data: {
        ...library,
        revision: 'inherited-version',
        configuration: {
          ...defaultLibraryConfiguration,
          titleSelectionMode: 'Builder',
          ...dependency,
        },
      },
    } as never);
    render(<LibrarySetup libraryId={library.id} />);
    expect(await screen.findByText('Rebuild this library')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'New library',
      }),
    ).toHaveAttribute('href', '/libraries?new=1');
    expect(screen.queryByText('Audience limits')).not.toBeInTheDocument();
    expect(updateLibrarySetup).not.toHaveBeenCalled();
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

  it('links dependent libraries and hides a shelf for one audience without dropping access', async () => {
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
    const configuration = {
      ...defaultLibraryConfiguration,
      titleSelectionMode: 'Builder' as const,
      sourceCollectionIds: [
        'coop',
      ],
      shelves: [
        {
          collectionId: 'coop',
          isFeatured: true,
        },
      ],
    };
    vi.mocked(getLibrarySetup).mockResolvedValue({
      data: {
        ...library,
        revision: 'shelf-version',
        configuration,
      },
    } as never);
    vi.mocked(updateLibrarySetup).mockResolvedValue({
      data: {
        ...library,
        revision: 'shelf-version-2',
        configuration: {
          ...configuration,
          shelves: [],
        },
      },
    } as never);
    render(
      <>
        <LibraryRelationships library={source} />
        <LibrarySetup libraryId={derived.id} />
      </>,
    );
    expect(
      await screen.findByRole('link', {
        name: 'Kids',
      }),
    ).toHaveAttribute('href', '/libraries/kids');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Shelf options for Couch Co-op',
      }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Remove shelf only',
      }),
    );
    await waitFor(() =>
      expect(updateLibrarySetup).toHaveBeenCalledWith({
        path: {
          libraryId: derived.id,
        },
        headers: {
          'If-Match': '"shelf-version"',
        },
        body: {
          ...configuration,
          shelves: [],
        },
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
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
    vi.mocked(getLibrarySetup).mockResolvedValue({
      data: {
        ...detail,
        revision: 'checked',
        configuration: {
          ...defaultLibraryConfiguration,
          titleSelectionMode: 'Builder',
          shelves: stats.collections.map(({ collectionId, isFeatured }) => ({
            collectionId,
            isFeatured,
          })),
        },
      },
    } as never);
    vi.mocked(listCollections).mockResolvedValue({
      data: finalPage(
        stats.collections.map((s) => ({
          id: s.collectionId,
          name: s.name,
          itemCount: s.totalCount,
        })),
      ),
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
    expect(screen.getByText('Live 10 visible')).toBeInTheDocument();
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
  ])('protects a pending autosave on navigation (%s)', async (outcome) => {
    const router = openEssentials('published', '?tab=limits');
    const pending = Promise.withResolvers<never>();
    vi.mocked(updateLibrarySetup).mockReturnValueOnce(pending.promise);
    const toggle = await screen.findByRole('switch', {
      name: /Include missing games/,
    });
    await userEvent.click(toggle);
    await userEvent.click(
      screen.getByRole('tab', {
        name: 'Preview',
      }),
    );
    await screen.findByText('Saving your changes');
    expect(
      screen.queryByRole('button', {
        name: 'Discard',
      }),
    ).toBeNull();
    await act(async () =>
      pending.resolve(
        (outcome === 'success'
          ? {
              data: {
                ...library,
                revision: 'checked',
              },
            }
          : {
              error: {
                detail: 'Cannot save these rules',
              },
              response: {
                status: 500,
              },
            }) as never,
      ),
    );
    if (outcome === 'success') {
      await screen.findByText('Audience shelves and games');
      expect(router.state.location.search).toBe('?tab=preview&mode=Draft');
    } else {
      await userEvent.click(
        await screen.findByRole('button', {
          name: 'Keep editing',
        }),
      );
      expect(await screen.findByText('Cannot save these rules')).toBeVisible();
      expect(toggle).toBeChecked();
      expect(router.state.location.search).toBe('?tab=limits');
    }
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
            name: 'Review & publish',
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
