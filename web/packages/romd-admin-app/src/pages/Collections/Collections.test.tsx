import { MantineProvider } from '@mantine/core';
import type { CollectionSummary, SystemResource } from '@romd/admin-api-client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionPreviewReturnPath } from '../../components/Title/reviewHandoff';
import type { CollectionDetailView as CollectionDetail } from '../../hooks/api/useCollectionManagement';
import {
  type EssentialsStage,
  essentialsPage,
  essentialsStats,
} from '../../test/fixtures/essentials';
import { completePage } from '../../test/fixtures/referencePages';
import { render } from '../../test/utils/render';
import { collectionPage, finalPage } from '../../test/workspacePages';
import { defaultLibraryConfiguration } from '../Libraries/libraryOptions';
import { CollectionWorkspace } from './CollectionWorkspace';
import { Collections } from './index';

const permissions = vi.hoisted(() => ({
  canManageUsers: true,
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    canUploadRoms: true,
    canManageTitles: true,
    canTriggerEnrichment: true,
    canManageUsers: permissions.canManageUsers,
    role: 'Admin',
    hasRole: () => true,
  }),
}));

vi.mock('@romd/admin-api-client', async () => {
  const actual = await vi.importActual('@romd/admin-api-client');
  return {
    ...actual,
    replaceLibraryAttachments: vi.fn(),
    listCollections: vi.fn(),
    listCollectionPicks: vi.fn(),
    previewGameSelection: vi.fn(),
    applyGameSelection: vi.fn(),
    listCollectionLibraryPlacements: vi.fn(),
    getLibrary: vi.fn(),
    getLibraryPreviewStats: vi.fn(),
    listLibraryAttachments: vi.fn(),
    listLibraryPreviewTitles: vi.fn(),
    listLibraries: vi.fn(),
    createCollectionItem: vi.fn(),
    deleteCollectionItem: vi.fn(),
    updateCollection: vi.fn(),
    updateCollectionItemNote: vi.fn(),
    moveCollectionItem: vi.fn(),
    listCollectionItems: vi.fn(),
    getCollectionItem: vi.fn(),
    getLibraryTitleVisibility: vi.fn(),
    getCollection: vi.fn(),
    createCollection: vi.fn(),
    listAdminSystems: vi.fn(),
    listManagedSystems: vi.fn(),
    listCatalogTitles: vi.fn(),
    getMe: vi.fn(),
  };
});

import {
  applyGameSelection,
  createCollection,
  createCollectionItem,
  deleteCollectionItem,
  getCollection,
  getCollectionItem,
  getLibrary,
  getLibraryPreviewStats,
  getLibraryTitleVisibility,
  getMe,
  listAdminSystems,
  listCatalogTitles,
  listCollectionItems,
  listCollectionLibraryPlacements,
  listCollectionPicks,
  listCollections,
  listLibraries,
  listLibraryAttachments,
  listLibraryPreviewTitles,
  listManagedSystems,
  moveCollectionItem,
  previewGameSelection,
  replaceLibraryAttachments,
  updateCollection,
  updateCollectionItemNote,
} from '@romd/admin-api-client';

const mockListCollections = listCollections as ReturnType<typeof vi.fn>;
const mockGetCollectionDetail = getCollection as ReturnType<typeof vi.fn>;
const mockCreateCollection = createCollection as ReturnType<typeof vi.fn>;
const mockListPlatforms = listAdminSystems as ReturnType<typeof vi.fn>;
const mockSearchCatalog = listCatalogTitles as ReturnType<typeof vi.fn>;
const mockGetCurrentUser = getMe as ReturnType<typeof vi.fn>;

const collections: CollectionSummary[] = [
  {
    id: 'rpgs',
    name: 'Essential RPGs',
    description: 'The greats',
    systemKey: null,
    coverUrl: null,
    itemCount: 3,
    isSystem: false,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'recent',
    name: 'Recently Added',
    systemKey: null,
    itemCount: 10,
    isSystem: true,
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const rpgDetail: CollectionDetail = {
  id: 'rpgs',
  name: 'Essential RPGs',
  description: 'The greats',
  systemKey: null,
  coverUrl: null,
  itemCount: 2,
  isSystem: false,
  sortOrder: 0,
  createdAt: '2026-01-01T00:00:00Z',
  items: [
    {
      titleId: 't1',
      titleName: 'Chrono Trigger',
      systemKey: 'snes',
      coverUrl: null,
      note: 'A classic',
      sortOrder: 0,
      addedAt: '2026-01-01T00:00:00Z',
    },
    {
      titleId: 't2',
      titleName: 'Final Fantasy VI',
      systemKey: 'snes',
      coverUrl: null,
      note: null,
      sortOrder: 1,
      addedAt: '2026-01-01T00:00:00Z',
    },
  ],
};

const recentDetail: CollectionDetail = {
  id: 'recent',
  name: 'Recently Added',
  systemKey: null,
  coverUrl: null,
  itemCount: 1,
  isSystem: true,
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00Z',
  items: [
    {
      titleId: 't9',
      titleName: 'Super Metroid',
      systemKey: 'snes',
      coverUrl: null,
      note: null,
      sortOrder: 0,
      addedAt: '2026-01-01T00:00:00Z',
    },
  ],
};

const platforms: SystemResource[] = [
  {
    key: 'snes',
    name: 'Super Nintendo',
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

async function previewOrder() {
  const region = await screen.findByRole('region', {
    name: 'Consumer presentation',
  });
  return within(
    within(region).getByRole('list', {
      hidden: true,
    }),
  );
}

function LibraryDestination() {
  const { pathname, search, state } = useLocation();
  const back = collectionPreviewReturnPath(state?.collectionReturnTo);
  return back && <Link to={back}>{pathname + search}</Link>;
}

function renderCollection(url: string, state?: object) {
  const { pathname, search } = new URL(url, window.location.origin);
  return render(
    <Routes>
      <Route
        path="/libraries/:libraryId"
        element={<LibraryDestination />}
      />
      <Route
        path="/collections"
        element={<Collections />}
      />
      <Route
        path="/collections/:collectionId"
        element={<CollectionWorkspace />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries: [
          {
            pathname,
            search,
            state,
          },
        ],
      },
    },
  );
}

function mockEssentialsFixture(stage: EssentialsStage, id = 'B') {
  const stats = essentialsStats(stage);
  const members = essentialsPage({
    view: 'Draft',
    collectionId: id,
  });
  mockGetCollectionDetail.mockResolvedValue({
    data: collectionPage({
      ...rpgDetail,
      name: id === 'B' ? 'Family Night' : id,
      id,
      itemCount: members.items.length,
      items: members.items.map((game, i) => ({
        ...rpgDetail.items[0],
        titleId: game.id,
        titleName: game.name,
        sortOrder: i,
        note: game.id === 'T08' ? 'Private family note' : null,
      })),
    }),
  });
  vi.mocked(listCollectionLibraryPlacements).mockResolvedValue({
    data: finalPage([
      {
        libraryId: 'kids',
        hasShelf: true,
        publishedShelf: true,
        name: 'Kids',
        isFeatured: false,
      },
      {
        libraryId: 'essentials',
        hasShelf: true,
        publishedShelf: stage !== 'draft',
        name: 'Essentials',
        isFeatured: true,
      },
    ]),
  } as never);
  vi.mocked(getLibrary).mockResolvedValue({
    data: {
      id: 'essentials',
      name: 'Essentials',
      configuration: defaultLibraryConfiguration,
      configurationState: 'Valid',
      needsMaterialization: stage !== 'published',
      lastMaterializedAt: stats.publishedAt,
    },
  } as never);
  vi.mocked(getLibraryPreviewStats).mockResolvedValue({
    data: stats,
  } as never);
  vi.mocked(listLibraryPreviewTitles).mockImplementation(
    async ({ query }) =>
      ({
        data: essentialsPage(query ?? {}, stage),
      }) as never,
  );
}

describe('Collections', () => {
  it('navigates saved selection by rule, handpicks and exceptions with a bounded page on each view', async () => {
    vi.mocked(listCollectionPicks).mockImplementation(async ({ query }) => {
      const exception = query?.scope === 'Exceptions';
      const pinned = query?.scope === 'Handpicked';
      const item = {
        id: 'star',
        name: 'Star',
        system: {
          name: 'SNES',
          compactLabel: 'SNES',
        },
        isPicked: !exception,
        isAutomatic: !pinned && !exception,
        isSkipped: exception,
        selection: {
          selected: !exception,
          ruleKeys: exception
            ? []
            : [
                'A',
                'B',
              ],
          collections: [],
          limits: [],
          libraryInputs: [],
        },
      };
      return {
        data: {
          name: 'SNES racers',
          revision: 'review',
          automaticCount: 221,
          pickedCount: 223,
          skippedCount: 1,
          pendingAddCount: 2,
          pendingRemoveCount: 1,
          matchCount: 1,
          summary: {
            selectedCount: 223,
            handpickedCount: 2,
            excludedCount: 0,
            collections: [],
          },
          rules: [
            {
              key: 'A',
              genre: 'Racing',
              matchCount: 223,
            },
            {
              key: 'B',
              genre: 'Racing',
              localFilesOnly: true,
              matchCount: 223,
            },
            {
              key: 'Z',
              genre: 'Puzzle',
              matchCount: 0,
            },
          ],
          titles: finalPage(
            query?.ruleKey === 'Z'
              ? []
              : [
                  item,
                ],
          ),
        },
      } as never;
    });
    vi.mocked(previewGameSelection).mockResolvedValue({
      data: {
        visibleMatches: [],
        addCount: 0,
        removeCount: 0,
        reviewKey: 'ok',
        audiences: [],
        items: finalPage([]),
      },
    } as never);
    renderCollection('/collections?q=Essential');
    fireEvent.click(
      await screen.findByRole('link', {
        name: 'Manage rules for Essential RPGs',
      }),
    );
    expect(
      await screen.findByText('223 unique games · 221 automatic · 2 handpicked'),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Review updates',
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Update from saved filters')).toBeVisible();
    fireEvent.click(
      dialog.getByRole('button', {
        name: 'Keep browsing',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear selection',
      }),
    );
    const mobile = screen.getByLabelText('Selection view');
    expect(mobile).toHaveTextContent('Pending updates (3)');
    fireEvent.change(mobile, {
      target: {
        value: 'B',
      },
    });
    expect(await screen.findByText('2 matching rules')).toBeVisible();
    expect(vi.mocked(listCollectionPicks).mock.calls.at(-1)?.[0].query).toMatchObject({
      scope: 'Rule',
      ruleKey: 'B',
      limit: 24,
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: /Puzzle 0/,
      }),
    );
    expect(await screen.findByText('No matches yet')).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Stop following',
      }),
    ).toBeEnabled();
    fireEvent.click(
      screen.getByRole('button', {
        name: /Handpicked 2/,
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Unpin · Star',
      }),
    );
    await waitFor(() =>
      expect(
        vi.mocked(previewGameSelection).mock.calls.at(-1)?.[0].body.selection.rules?.release,
      ).toEqual([
        'star',
      ]),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear selection',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: /Exceptions 1/,
      }),
    );
    expect(await screen.findByText('No current match')).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Restore Star',
      }),
    );
    await waitFor(() =>
      expect(
        vi.mocked(previewGameSelection).mock.calls.at(-1)?.[0].body.selection.rules?.restore,
      ).toEqual([
        'star',
      ]),
    );
    expect(mockGetCollectionDetail).not.toHaveBeenCalled();
    expect(mockSearchCatalog).not.toHaveBeenCalled();
    expect(applyGameSelection).not.toHaveBeenCalled();
  });
  it('allows a handpick with a note to be released or annotated in Rules', async () => {
    vi.mocked(listCollectionPicks).mockResolvedValue({
      data: {
        name: 'Essential RPGs',
        revision: 'notes',
        automaticCount: 0,
        skippedCount: 0,
        matchCount: 1,
        rules: [],
        summary: {
          selectedCount: 1,
          handpickedCount: 1,
          excludedCount: 0,
          collections: [],
        },
        titles: finalPage([
          {
            id: 't1',
            name: 'Chrono Trigger',
            isPicked: true,
            system: {
              name: 'SNES',
            },
            selection: {
              selected: true,
              hasNote: true,
              collections: [],
              ruleKeys: [],
              limits: [],
              libraryInputs: [],
            },
          },
        ]),
      },
    } as never);
    vi.mocked(getCollectionItem).mockResolvedValue({
      data: rpgDetail.items[0],
    } as never);
    renderCollection('/collections/rpgs?tab=selection');
    const edit = await screen.findByRole('button', {
      name: 'Edit note for Chrono Trigger',
    });
    expect(
      screen.getByRole('button', {
        name: /Remove pick/,
      }),
    ).toBeEnabled();
    fireEvent.click(edit);
    expect(await screen.findByLabelText('Note')).toHaveValue('A classic');
    expect(mockGetCollectionDetail).not.toHaveBeenCalled();
  });
  describe('Collection rules', () => {
    const racing = {
      key: 'A',
      genre: 'Racing',
      localFilesOnly: false,
      matchCount: 1,
    };
    const saved = {
      name: 'SNES racers',
      revision: 'original',
      pickedCount: 2,
      automaticCount: 1,
      skippedCount: 0,
      matchCount: 2,
      pendingAddCount: 0,
      pendingRemoveCount: 0,
      summary: {
        selectedCount: 2,
        handpickedCount: 1,
        excludedCount: 0,
        collections: [],
      },
      rules: [
        racing,
      ],
      titles: finalPage([]),
    };
    const system = {
      compactLabel: 'SNES',
      name: 'SNES',
    };
    beforeEach(() => {
      vi.mocked(listManagedSystems).mockResolvedValue({
        data: completePage([
          {
            key: 'snes',
            enabled: true,
            name: 'Super Nintendo',
            shortName: 'snes',
          },
        ]),
      } as never);
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: saved,
      } as never);
      vi.mocked(previewGameSelection).mockImplementation(async ({ body }) => {
        const pin = body.selection.rules?.pin.includes('star');
        const skip = body.selection.except.includes('moon');
        const leaving = pin ? 0 : 1;
        const arriving = skip ? 0 : 1;
        const items = [
          {
            id: 'star',
            name: 'Star',
            system,
            removing: !pin,
            matched: false,
            ruleAction: pin ? 'Pin' : 'Leaving',
          },
          {
            id: 'moon',
            name: 'Moon',
            system,
            matched: true,
            removing: false,
            ruleAction: 'Automatic',
          },
        ].filter((i) =>
          i.id === 'star' ? body.direction !== 'Arriving' : !skip && body.direction !== 'Leaving',
        );
        return {
          data: {
            visibleMatches: body.visibleIds?.includes('moon')
              ? [
                  'moon',
                ]
              : [],
            addCount: arriving,
            removeCount: leaving,
            reviewKey: pin && skip ? 'keep-order' : 'swap',
            audiences: [],
            items: finalPage(items),
            rulePreview: {
              selected: 2 + arriving - leaving,
              uniqueMatches: 1,
              overlap: 0,
              skipped: skip ? 1 : 0,
              groupCounts: [
                1,
                1,
              ],
              arriving,
              leaving,
            },
          },
        } as never;
      });
      vi.mocked(applyGameSelection).mockResolvedValue({
        data: {
          pickedCount: 2,
        },
      } as never);
    });
    async function edit() {
      renderCollection('/collections/rpgs?tab=selection');
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Edit rules',
        }),
      );
      return within(await screen.findByRole('dialog'));
    }
    async function review() {
      const button = await screen.findByRole('button', {
        name: 'Review changes',
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await screen.findByText('New collection rules');
      return within(screen.getByRole('dialog'));
    }
    function smartPreview() {
      vi.mocked(previewGameSelection).mockResolvedValue({
        data: {
          reviewKey: 'observed-shelves',
          items: finalPage([]),
          visibleMatches: [],
          addCount: 0,
          removeCount: 0,
          rulePreview: {
            selected: 2,
            uniqueMatches: 1,
            overlap: 0,
            skipped: 0,
            groupCounts: [
              1,
            ],
            arriving: 0,
            leaving: 0,
          },
          audiences: [
            {
              id: 'kids',
              name: 'Kids',
              isSource: false,
              isShelf: true,
              shelfAdditions: 0,
              shelfRemovals: 0,
              outcomes: [],
            },
          ],
        },
      } as never);
    }

    it('opts into Dynamic from the rule editor and saves both exceptions during a pending swap', async () => {
      const editor = await edit();
      const smart = editor.getByRole('checkbox', {
        name: 'Make this a Dynamic collection',
      });
      expect(smart).not.toBeChecked();
      fireEvent.click(smart);
      const review = editor.getByRole('button', {
        name: 'Review changes',
      });
      await waitFor(() => expect(review).toBeEnabled());
      fireEvent.click(review);
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Pin Star',
        }),
      );
      const skip = await screen.findByRole('button', {
        name: 'Skip Moon',
      });
      await waitFor(() => expect(skip).toBeEnabled());
      fireEvent.click(skip);
      await screen.findByText('1 skipped in this review');
      const save = screen.getByRole('button', {
        name: 'Enable Dynamic',
      });
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      await waitFor(() => expect(applyGameSelection).toHaveBeenCalledOnce());
      expect(vi.mocked(applyGameSelection).mock.calls[0][0].body).toMatchObject({
        reviewKey: 'keep-order',
        selection: {
          except: [
            'moon',
          ],
          rules: {
            pin: [
              'star',
            ],
            sync: true,
            behavior: 'Smart',
            replaceGroups: [
              {
                key: 'A',
                genre: 'Racing',
              },
            ],
          },
        },
      });
    });

    it('reviews Dynamic shelf updates even with zero changes, cancels cleanly and requires fresh consent', async () => {
      smartPreview();
      renderCollection('/collections/rpgs?tab=selection');
      for (const cancel of [
        true,
        false,
      ]) {
        const start = await screen.findByRole('button', {
          name: 'Make Dynamic',
        });
        await waitFor(() => expect(start).toBeEnabled());
        fireEvent.click(start);
        const dialog = within(await screen.findByRole('dialog'));
        const consent = await dialog.findByRole('checkbox', {
          name: /Update draft shelves automatically/,
        });
        const enable = dialog.getByRole('button', {
          name: 'Enable Dynamic',
        });
        expect(enable).toBeDisabled();
        expect(dialog.getByText(/Kids will receive updates in Draft/)).toBeVisible();
        fireEvent.click(consent);
        await waitFor(() => expect(enable).toBeEnabled());
        if (cancel) {
          fireEvent.click(
            dialog.getByRole('button', {
              name: 'Cancel',
            }),
          );
          await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
          expect(applyGameSelection).not.toHaveBeenCalled();
        } else fireEvent.click(enable);
      }
      await waitFor(() => expect(applyGameSelection).toHaveBeenCalledOnce());
      expect(vi.mocked(applyGameSelection).mock.calls[0][0].body).toMatchObject({
        reviewKey: 'observed-shelves',
        selection: {
          revision: 'original',
          rules: {
            behavior: 'Smart',
            sync: true,
          },
        },
      });
    });

    it('offers retry on a failed Dynamic refresh and freezes the last complete list without replacing rules', async () => {
      smartPreview();
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: {
          ...saved,
          collectionBehavior: 'Smart',
          refreshState: 'Failed',
        },
      } as never);
      renderCollection('/collections/rpgs?tab=selection');
      expect(await screen.findByText('Refresh failed')).toBeVisible();
      expect(screen.getAllByText('Dynamic')).toHaveLength(2);
      expect(screen.queryByText('Smart')).toBeNull();
      expect(applyGameSelection).not.toHaveBeenCalled();
      expect(
        screen.getByRole('button', {
          name: 'Review and retry',
        }),
      ).toBeEnabled();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Switch to Curated',
        }),
      );
      const dialog = within(await screen.findByRole('dialog'));
      expect(await dialog.findByText(/Keep the current games, rules/)).toBeVisible();
      const save = dialog.getByRole('button', {
        name: 'Save as Curated',
      });
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      await waitFor(() => expect(applyGameSelection).toHaveBeenCalledOnce());
      const rules = vi.mocked(applyGameSelection).mock.calls[0][0].body.selection.rules;
      expect(rules).toMatchObject({
        behavior: 'Curated',
        sync: false,
      });
      expect(rules?.replaceGroups).toBeUndefined();
    });

    it('stopping the last Dynamic rule reviews a Curated snapshot and converts all games to picks', async () => {
      smartPreview();
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: {
          ...saved,
          collectionBehavior: 'Smart',
          refreshState: 'Current',
          skippedCount: 1,
        },
      } as never);
      const editor = await edit();
      fireEvent.click(
        editor.getByRole('button', {
          name: 'Stop following',
        }),
      );
      expect(await editor.findByText(/Dynamic collections need a rule/)).toBeVisible();
      expect(await editor.findByText('1 saved skip kept')).toBeVisible();
      const review = editor.getByRole('button', {
        name: 'Review changes',
      });
      await waitFor(() => expect(review).toBeEnabled());
      fireEvent.click(review);
      await screen.findByText(/Every current game becomes a handpick/);
      const save = screen.getByRole('button', {
        name: 'Save as Curated',
      });
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      await waitFor(() => expect(applyGameSelection).toHaveBeenCalledOnce());
      expect(vi.mocked(applyGameSelection).mock.calls[0][0].body.selection.rules).toMatchObject({
        behavior: 'Curated',
        sync: false,
        replaceGroups: [],
      });
    });

    it('opens the two directions of a pending swap from the directory without loading the whole list', async () => {
      mockListCollections.mockResolvedValue({
        data: finalPage([
          {
            ...collections[0],
            behavior: 'Curated',
            ruleCount: 1,
            pendingAddCount: 1,
            pendingRemoveCount: 1,
          },
        ]),
      });
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: {
          ...saved,
          pendingAddCount: 1,
          pendingRemoveCount: 1,
        },
      } as never);
      renderCollection('/collections');
      const shortcut = await screen.findByRole('link', {
        name: 'Review updates for Essential RPGs',
      });
      expect(shortcut).toHaveTextContent('1 arriving · 1 leaving');
      fireEvent.click(shortcut);
      await screen.findByRole('heading', {
        name: 'Pending updates',
      });
      expect(vi.mocked(listCollectionPicks).mock.calls.at(-1)?.[0].query?.scope).toBe('Updates');
      expect(mockGetCollectionDetail).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Edit rules',
        }),
      );
      expect(await screen.findByText(/This preview includes pending updates/)).toBeVisible();
    });
    it('reviews a final stop and saves the rule change even with no arrivals or departures', async () => {
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: {
          ...saved,
          automaticCount: 0,
          rules: [
            {
              ...racing,
              matchCount: 0,
            },
          ],
          summary: {
            ...saved.summary,
            handpickedCount: 2,
          },
        },
      } as never);
      vi.mocked(previewGameSelection).mockResolvedValue({
        data: {
          visibleMatches: [],
          addCount: 0,
          removeCount: 0,
          reviewKey: 'stopped',
          audiences: [],
          items: finalPage([]),
          rulePreview: {
            selected: 2,
            uniqueMatches: 0,
            overlap: 0,
            skipped: 0,
            groupCounts: [],
            arriving: 0,
            leaving: 0,
          },
        },
      } as never);
      const dialog = await edit();
      fireEvent.click(
        dialog.getByRole('button', {
          name: 'Stop following',
        }),
      );
      const changes = await review();
      await changes.findByText(/Stop following every rule/);
      await changes.findByText('No current games will change.');
      expect(applyGameSelection).not.toHaveBeenCalled();
      fireEvent.click(
        changes.getByRole('button', {
          name: 'Save collection',
        }),
      );
      await screen.findByText('Rules saved · No ongoing rules remain');
      expect(vi.mocked(applyGameSelection).mock.calls[0][0].body).toMatchObject({
        reviewKey: 'stopped',
        selection: {
          rules: {
            replaceGroups: [],
          },
        },
      });
    });
    it('stages a swap, preserves a pin and skip across editing, then saves the reviewed rules by key', async () => {
      const dialog = await edit();
      fireEvent.click(
        dialog.getByRole('checkbox', {
          name: 'Local files only',
        }),
      );
      expect(await dialog.findByText('2 → 2 games')).toBeVisible();
      expect(dialog.getByText('1 arriving')).toBeVisible();
      expect(dialog.getByText('1 leaving')).toBeVisible();
      const changes = await review();
      fireEvent.click(
        await changes.findByRole('button', {
          name: 'Leaving · 1',
        }),
      );
      fireEvent.click(
        await changes.findByRole('button', {
          name: 'Pin Star',
        }),
      );
      fireEvent.click(
        await changes.findByRole('button', {
          name: 'Skip Moon',
        }),
      );
      await changes.findByText(/2 → 2 games · 0 arriving · 0 leaving/);
      fireEvent.click(
        changes.getByRole('button', {
          name: 'Edit conditions',
        }),
      );
      await screen.findByText('0 arriving');
      expect(screen.getByText('0 leaving')).toBeVisible();
      expect(vi.mocked(applyGameSelection)).not.toHaveBeenCalled();
      const final = await review();
      await final.findByText('1 skipped in this review');
      fireEvent.click(
        await final.findByRole('button', {
          name: 'Save collection',
        }),
      );
      await screen.findByText(/Rules saved/);
      expect(vi.mocked(applyGameSelection).mock.calls[0][0].body).toMatchObject({
        reviewKey: 'keep-order',
        selection: {
          targetId: 'rpgs',
          revision: 'original',
          except: [
            'moon',
          ],
          rules: {
            pin: [
              'star',
            ],
            sync: true,
            replaceGroups: [
              {
                key: 'A',
                genre: 'Racing',
                localFilesOnly: true,
              },
            ],
          },
        },
      });
      expect(mockGetCollectionDetail).not.toHaveBeenCalled();
    });
    it('requires a condition or deliberate opt-in to all games and supports undoing a stop before cancel', async () => {
      const dialog = await edit();
      fireEvent.click(
        dialog.getByRole('button', {
          name: 'Stop following',
        }),
      );
      expect(dialog.getByText(/No rules will remain/)).toBeVisible();
      fireEvent.click(
        dialog.getByRole('button', {
          name: 'Undo',
        }),
      );
      expect(dialog.queryByText(/No rules will remain/)).not.toBeInTheDocument();
      fireEvent.click(
        dialog.getByRole('button', {
          name: 'Add another rule',
        }),
      );
      expect(
        dialog.getByRole('button', {
          name: 'Review changes',
        }),
      ).toBeDisabled();
      fireEvent.click(
        dialog.getByRole('checkbox', {
          name: 'Match the entire catalog',
        }),
      );
      await dialog.findByText('2 → 2 games');
      expect(
        dialog.getByRole('button', {
          name: 'Review changes',
        }),
      ).toBeEnabled();
      fireEvent.click(
        dialog.getByRole('button', {
          name: 'Cancel',
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(applyGameSelection).not.toHaveBeenCalled();
    });
    it('keeps a concurrent addition and rechecks local edits before offering a new review', async () => {
      const dialog = await edit();
      await dialog.findByText('2 → 2 games');
      vi.mocked(listCollectionPicks).mockResolvedValue({
        data: {
          ...saved,
          revision: 'new',
          rules: [
            racing,
            {
              ...racing,
              key: 'B',
              genre: 'Puzzle',
            },
          ],
        },
      } as never);
      vi.mocked(previewGameSelection).mockResolvedValueOnce({
        error: {
          detail: 'Changed',
        },
        response: {
          status: 409,
        },
      } as never);
      fireEvent.click(
        dialog.getByRole('checkbox', {
          name: 'Local files only',
        }),
      );
      fireEvent.click(
        await dialog.findByRole('button', {
          name: 'Check latest rules',
        }),
      );
      await dialog.findByRole('button', {
        name: 'Rule 2 · Puzzle',
      });
      expect(
        dialog.getByRole('checkbox', {
          name: 'Local files only',
        }),
      ).toBeChecked();
      expect(
        dialog.getByRole('button', {
          name: 'Review changes',
        }),
      ).toBeDisabled();
      fireEvent.click(
        dialog.getByRole('checkbox', {
          name: 'I’ve checked the saved rules',
        }),
      );
      const changes = await review();
      await changes.findByRole('button', {
        name: 'Skip Moon',
      });
      expect(vi.mocked(previewGameSelection).mock.calls.at(-1)?.[0].body.selection).toMatchObject({
        revision: 'new',
        rules: {
          replaceGroups: [
            {
              key: 'A',
              localFilesOnly: true,
            },
            {
              key: 'B',
              genre: 'Puzzle',
            },
          ],
        },
      });
      expect(applyGameSelection).not.toHaveBeenCalled();
    });
  });

  it('reviews a saved filter against shelves and drafts and pins a departing game', async () => {
    const system = {
      key: 'snes',
      name: 'SNES',
      compactLabel: 'SNES',
    };
    const item = {
      id: 'star',
      name: 'Star',
      system,
      isPicked: true,
      isAutomatic: true,
    };
    vi.mocked(listCollectionPicks).mockResolvedValue({
      data: {
        name: 'Essential RPGs',
        revision: 'membership',
        pickedCount: 3,
        automaticCount: 2,
        matchKey: 'capture',
        matchCount: 0,
        availableCount: 0,
        pendingAddCount: 2,
        pendingRemoveCount: 1,
        rules: [
          {
            system,
            key: 'rule',
            localFilesOnly: false,
            matchCount: 3,
          },
        ],
        titles: finalPage([]),
      },
    } as never);
    vi.mocked(previewGameSelection).mockImplementation(async ({ body }) => {
      const pinned = body.selection.rules?.pin.includes('star');
      const losses = pinned ? 0 : 1;
      return {
        data: {
          visibleMatches: [],
          addCount: 2,
          removeCount: losses,
          reviewKey: pinned ? 'pinned' : 'current',
          items: finalPage([
            {
              ...item,
              removing: !pinned,
              ruleAction: pinned ? 'Pin' : 'Leaving',
            },
          ]),
          audiences: [
            {
              id: 'family',
              name: 'Household',
              isShelf: true,
              isSource: true,
              shelfAdditions: 1,
              shelfRemovals: losses,
              draftGains: 2,
              draftLosses: losses,
              gainsVsLive: 2,
              lossesVsLive: losses,
              outcomes: [
                {
                  reason: 'Eligible',
                  count: 3,
                },
              ],
            },
          ],
        },
      } as never;
    });
    vi.mocked(applyGameSelection).mockResolvedValue({
      data: {
        pickedCount: 5,
      },
    } as never);
    renderCollection('/collections/rpgs?tab=picks');
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Select updates (+2 / −1)',
      }),
    );
    await screen.findByText('2 to add · 1 to remove');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Review changes',
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Draft shelf +1 / −1')).toBeVisible();
    expect(dialog.getByText(/Draft access · .*−1/)).toBeVisible();
    fireEvent.click(
      dialog.getByRole('button', {
        name: 'Pin Star',
      }),
    );
    expect(await dialog.findByText('Draft shelf +1')).toBeVisible();
    expect(dialog.getByText(/Pinned games stay/)).toBeVisible();
    fireEvent.click(
      dialog.getByRole('button', {
        name: 'Save collection',
      }),
    );
    await screen.findByText(/Collection saved · Rules updated/);
    expect(vi.mocked(applyGameSelection).mock.calls[0][0].body).toMatchObject({
      reviewKey: 'pinned',
      selection: {
        target: 'Collection',
        targetId: 'rpgs',
        rules: {
          pin: [
            'star',
          ],
          sync: true,
        },
      },
    });
    expect(mockGetCollectionDetail).not.toHaveBeenCalled();
  });

  it('opens bulk picks without loading every item and reviews shelf gains separately from draft losses', async () => {
    const item = {
      id: 'star',
      name: 'Star',
      system: {
        name: 'SNES',
      },
      hasLocalFiles: true,
      isTracked: true,
    };
    vi.mocked(listCollectionPicks).mockResolvedValue({
      data: {
        name: 'Essential RPGs',
        revision: 'membership',
        pickedCount: 3,
        matchKey: 'capture',
        matchCount: 3812,
        availableCount: 3812,
        titles: finalPage([
          item,
        ]),
      },
    } as never);
    vi.mocked(previewGameSelection).mockResolvedValue({
      data: {
        visibleMatches: [
          'star',
        ],
        addCount: 3812,
        removeCount: 0,
        reviewKey: 'review',
        items: finalPage([
          item,
        ]),
        audiences: [
          {
            id: 'family',
            name: 'Family',
            isSource: true,
            isShelf: true,
            shelfAdditions: 36,
            draftGains: 0,
            draftLosses: 17,
            gainsVsLive: 0,
            lossesVsLive: 17,
            outcomes: [
              {
                reason: 'ExcludedCollection',
                count: 3812,
              },
            ],
          },
        ],
      },
    } as never);
    vi.mocked(applyGameSelection).mockResolvedValue({
      data: {
        pickedCount: 3815,
      },
    } as never);
    renderCollection('/collections?q=Essential');
    fireEvent.click(
      await screen.findByRole('link', {
        name: 'Add games to Essential RPGs',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Add all 3,812 matching',
      }),
    );
    await screen.findByText('3,812 to add');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Review changes',
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByText('Draft shelf +36');
    expect(dialog.getByText(/Draft access · .*−17/)).toBeVisible();
    expect(dialog.getByText(/would remove access/)).toBeVisible();
    fireEvent.click(
      dialog.getByRole('button', {
        name: 'Add to collection',
      }),
    );
    await screen.findByText(/Collection saved · 3,815 games/);
    expect(vi.mocked(applyGameSelection).mock.calls[0][0].body.selection).toMatchObject({
      target: 'Collection',
      targetId: 'rpgs',
      revision: 'membership',
      add: [],
    });
    expect(mockGetCollectionDetail).not.toHaveBeenCalled();
    expect(createCollectionItem).not.toHaveBeenCalled();
    expect(
      screen.getByRole('link', {
        name: 'All collections',
      }),
    ).toHaveAttribute('href', '/collections?q=Essential');
  });
  beforeEach(() => {
    permissions.canManageUsers = true;
    vi.mocked(listCollectionLibraryPlacements).mockResolvedValue({
      data: finalPage([
        {
          libraryId: 'kids',
          hasShelf: true,
          publishedShelf: true,
          name: 'Kids',
          isFeatured: true,
        },
      ]),
    } as never);
    vi.mocked(getLibrary).mockResolvedValue({
      data: {
        id: 'kids',
        name: 'Kids',
        configuration: defaultLibraryConfiguration,
        configurationState: 'Valid',
        needsMaterialization: false,
        lastMaterializedAt: '2026-10-10T10:00:00Z',
      },
    } as never);
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([]),
    } as never);
    vi.mocked(listLibraryAttachments).mockResolvedValue({
      data: [
        {
          collectionId: 'rpgs',
          visibleCount: 1,
          totalCount: 2,
        },
      ],
    } as never);
    vi.mocked(getLibraryPreviewStats).mockResolvedValue({
      data: {
        ...essentialsStats('published'),
        collections: [
          {
            ...essentialsStats('published').collections[0],
            collectionId: 'rpgs',
            name: rpgDetail.name,
            coverUrl: null,
            totalCount: 2,
            liveCount: 1,
            draftCount: 1,
          },
        ],
      },
    } as never);
    vi.mocked(listLibraryPreviewTitles).mockResolvedValue({
      data: {
        items: [
          {
            id: 't1',
            name: 'Chrono Trigger',
            platformName: 'SNES',
            coverUrl: '/artwork/chrono-trigger/poster/preview',
          },
        ],
        nextCursor: null,
        hasNextPage: false,
      },
    } as never);
    mockListCollections.mockResolvedValue({
      data: finalPage(collections),
      error: undefined,
    });
    mockGetCollectionDetail.mockImplementation(
      ({
        path,
      }: {
        path: {
          collectionId: string;
        };
      }) =>
        Promise.resolve({
          data: collectionPage(path.collectionId === 'recent' ? recentDetail : rpgDetail),
          error: undefined,
        }),
    );
    mockCreateCollection.mockResolvedValue({
      data: {
        ...collections[0],
        id: 'new',
        name: 'Co-op Night',
      },
      error: undefined,
    });
    mockListPlatforms.mockResolvedValue({
      data: completePage(platforms),
      error: undefined,
    });
    mockSearchCatalog.mockResolvedValue({
      data: {
        items: [],
        hasNextPage: false,
        nextCursor: null,
      },
      error: undefined,
    });
    mockGetCurrentUser.mockResolvedValue({
      data: null,
      error: undefined,
    });
  });

  it('separates direct and bundled access from display and hands off to a draft', async () => {
    vi.mocked(listCollectionLibraryPlacements).mockResolvedValue({
      data: finalPage([
        {
          libraryId: 'family',
          name: 'Family',
          direct: true,
          bundleNames: [
            'Essentials',
          ],
          isFeatured: false,
          hasShelf: true,
          liveVisibleCount: 5,
          publishedShelf: true,
          publishedFeatured: true,
          pendingChanges: true,
        },
        {
          libraryId: 'teens',
          name: 'Teens',
          direct: false,
          bundleNames: [],
          isFeatured: true,
          hasShelf: true,
          liveVisibleCount: 0,
        },
        {
          libraryId: 'arcade',
          name: 'Arcade',
          direct: false,
          bundleNames: [
            'Weekend',
          ],
          hasShelf: false,
          isFeatured: false,
          liveVisibleCount: 7,
        },
      ]),
    } as never);
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        {
          id: 'kids',
          name: 'Kids',
        },
      ]),
    } as never);
    renderCollection('/collections/rpgs?tab=audiences');
    expect(await screen.findByText('Direct · Via Essentials')).toBeVisible();
    expect(screen.getByText('Live · 5 visible · Featured on Home')).toBeVisible();
    expect(screen.getByText('Browsable shelf')).toBeVisible();
    expect(screen.getByText('Shelf only')).toBeVisible();
    expect(screen.getByText('Games only')).toBeVisible();
    expect(screen.getByText('Unpublished changes')).toBeVisible();
    expect(listLibraries).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Use in library…',
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      await dialog.findByRole('link', {
        name: 'Kids',
      }),
    ).toHaveAttribute('href', '/libraries/kids?tab=sources&addCollection=rpgs');
    expect(
      dialog.getByRole('link', {
        name: 'New library…',
      }),
    ).toHaveAttribute('href', '/libraries?new=1&collection=rpgs');
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });

  it('shows a removed shelf until publication without presenting it as draft access', async () => {
    vi.mocked(listCollectionLibraryPlacements).mockResolvedValue({
      data: finalPage([
        {
          libraryId: 'family',
          name: 'Family',
          direct: false,
          bundleNames: [],
          isFeatured: false,
          hasShelf: false,
          liveVisibleCount: 5,
          publishedShelf: true,
          publishedFeatured: true,
          pendingChanges: true,
        },
      ]),
    } as never);
    renderCollection('/collections/rpgs?tab=audiences');
    expect(await screen.findByText('Removed from draft')).toBeVisible();
    expect(screen.getByText('No access granted')).toBeVisible();
    expect(
      screen
        .getByRole('link', {
          name: 'View Live',
        })
        .getAttribute('href'),
    ).toContain('mode=Live');
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders a scannable list with per-collection game counts', async () => {
    render(
      <Routes>
        <Route
          path="/"
          element={<Collections />}
        />
        <Route
          path="/collections"
          element={<Collections />}
        />
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
    );

    expect(await screen.findByText('Essential RPGs')).toBeInTheDocument();
    expect(screen.getByText('Recently Added')).toBeInTheDocument();
    expect(screen.getAllByText('System').length).toBeGreaterThanOrEqual(1);
    // Counts belong to each collection; no misleading summed unique-game count.
    expect(screen.getByText(/3 titles/)).toBeInTheDocument();
    expect(screen.getByText(/10 titles/)).toBeInTheDocument();
  });

  it('shows vocabulary only on demand', async () => {
    render(
      <MantineProvider env="test">
        <Collections />
      </MantineProvider>,
    );
    expect(screen.queryByText(/A collection is an ordered selection/)).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'About collections',
      }),
    );
    await waitFor(() =>
      expect(screen.getByText(/A collection is an ordered selection/)).toBeVisible(),
    );
  });

  it('keeps the selection through search and sends every collection to the library builder', async () => {
    function Builder() {
      const { state } = useLocation();
      return <p>{state.buildFromCollections.join(',')}</p>;
    }
    render(
      <Routes>
        <Route
          path="/"
          element={<Collections />}
        />
        <Route
          path="/libraries"
          element={<Builder />}
        />
      </Routes>,
    );
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: 'Select Essential RPGs for a library or bundle',
      }),
    );
    await userEvent.type(
      screen.getByRole('textbox', {
        name: 'Find a collection',
      }),
      'recent',
    );
    expect(screen.queryByText('Essential RPGs')).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'Select Recently Added for a library or bundle',
      }),
    );
    await userEvent.click(
      screen.getByRole('link', {
        name: 'Build library from 2',
      }),
    );
    expect(await screen.findByText('rpgs,recent')).toBeInTheDocument();
  });

  it('links game sources even if the collection is not displayed on any shelf', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        {
          id: 'kids',
          name: 'Kids',
          collectionIds: [],
          configuration: {
            ...defaultLibraryConfiguration,
            titleSelectionMode: 'Builder',
            sourceCollectionIds: [
              'rpgs',
            ],
          },
        },
      ]),
    } as never);
    render(<Collections />);
    const link = await screen.findByRole('link', {
      name: 'Kids',
    });
    expect(link).toHaveAttribute('href', '/libraries/kids?tab=sources');
    expect(screen.getByText('Supplies games to')).toBeInTheDocument();
    expect(screen.getAllByText('Not used in a library')).toHaveLength(1);
  });

  it('links batched library associations without per-collection requests', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      data: finalPage([
        {
          id: 'kids',
          name: 'Kids',
          collectionIds: [
            'rpgs',
          ],
        },
      ]),
    } as never);
    render(<Collections />);
    expect(
      await screen.findByRole('link', {
        name: 'Kids',
      }),
    ).toHaveAttribute('href', '/libraries/kids?tab=collections');
    expect(
      screen.getByRole('link', {
        name: 'Not used in a library',
      }),
    ).toHaveAttribute('href', '/collections/recent?tab=audiences');
    expect(listCollectionLibraryPlacements).not.toHaveBeenCalled();
    expect(listLibraries).toHaveBeenCalledTimes(1);
  });

  it('does not request library data for curators without user-management access', async () => {
    permissions.canManageUsers = false;
    render(<Collections />);
    expect(await screen.findByText('Essential RPGs')).toBeInTheDocument();
    expect(listLibraries).not.toHaveBeenCalled();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Not used in a library')).not.toBeInTheDocument();
  });

  it('does not mistake unavailable associations for an unused collection', async () => {
    vi.mocked(listLibraries).mockResolvedValue({
      error: {},
      response: {
        status: 500,
      },
    } as never);
    render(<Collections />);
    expect(
      (
        await screen.findAllByRole('button', {
          name: 'Retry library associations',
        })
      ).length,
    ).toBe(2);
    expect(screen.queryByText('Not used in a library')).not.toBeInTheDocument();
  });

  it('uses singular counts and omits placeholder descriptions', async () => {
    mockListCollections.mockResolvedValue({
      data: finalPage([
        {
          ...collections[0],
          itemCount: 1,
          description: null,
        },
      ]),
    });
    render(<Collections />);
    expect(await screen.findByText('1 collection')).toBeInTheDocument();
    expect(screen.getByText(/1 title · No artwork/)).toBeInTheDocument();
    expect(screen.queryByText('A shared, ordered selection of games.')).not.toBeInTheDocument();
  });

  it('loads the ordered collection with the resolved poster beside its game', async () => {
    const user = userEvent.setup();
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        items: [
          {
            ...rpgDetail.items[0],
            coverUrl: '/media/chrono-trigger-legacy',
            posterUrl: '/artwork/chrono-trigger/poster/current',
          },
          rpgDetail.items[1],
        ],
      }),
    });
    render(
      <Routes>
        <Route
          path="/"
          element={<Collections />}
        />
        <Route
          path="/collections"
          element={<Collections />}
        />
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
    );

    await user.click(await screen.findByText('Essential RPGs'));

    expect(await screen.findByText('Chrono Trigger')).toBeInTheDocument();
    expect(screen.getByText('Final Fantasy VI')).toBeInTheDocument();
    expect(screen.getByText('A classic')).toBeInTheDocument();
    const poster = screen.getByAltText('');
    expect(poster).toHaveAttribute('src', '/artwork/chrono-trigger/poster/current');
    fireEvent.error(poster);
    expect(poster).not.toBeInTheDocument();
  });

  it('renders a system collection read-only (no edit or add controls)', async () => {
    const user = userEvent.setup();
    render(
      <Routes>
        <Route
          path="/"
          element={<Collections />}
        />
        <Route
          path="/collections"
          element={<Collections />}
        />
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
    );

    await user.click(await screen.findByText('Recently Added'));

    // Items still display...
    expect(await screen.findByText('Super Metroid')).toBeInTheDocument();
    // ...but authoring controls are suppressed for system-managed collections.
    expect(screen.queryByText('Add a title')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: /^edit$/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('creates a collection from the modal', async () => {
    const user = userEvent.setup();
    render(
      <Routes>
        <Route
          path="/"
          element={<Collections />}
        />
        <Route
          path="/collections"
          element={<Collections />}
        />
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
    );

    await user.click(
      await screen.findByRole('button', {
        name: /new collection/i,
      }),
    );
    await user.type(await screen.findByLabelText(/name/i), 'Co-op Night');
    await user.click(
      screen.getByRole('button', {
        name: /create collection/i,
      }),
    );

    await waitFor(() => {
      expect(mockCreateCollection).toHaveBeenCalledWith({
        body: {
          name: 'Co-op Night',
          description: null,
          systemKey: null,
        },
      });
    });
  });
  it('opens legacy collection links in the dedicated workspace', async () => {
    render(
      <Routes>
        <Route
          path="/collections"
          element={<Collections />}
        />
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections?collection=rpgs',
          ],
        },
      },
    );
    expect(
      await screen.findByRole('heading', {
        name: 'Essential RPGs',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('tab', {
        name: 'Games',
      }),
    ).toBeInTheDocument();
  });

  it('keeps existing artwork when editing collection details', async () => {
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        coverUrl: '/media/cover1',
      }),
    });
    vi.mocked(updateCollection).mockResolvedValue({
      data: {
        ...collections[0],
        coverUrl: '/media/cover1',
      },
    } as never);
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs',
          ],
        },
      },
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit details & artwork',
      }),
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Save changes',
      }),
    );
    await waitFor(() =>
      expect(updateCollection).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            coverMediaId: 'cover1',
            name: 'Essential RPGs',
          }),
        }),
      ),
    );
    expect(await screen.findByText('Collection details saved.')).toHaveAttribute('role', 'status');
  });

  it('keeps a failed note and its retry in the editor', async () => {
    vi.mocked(updateCollectionItemNote).mockResolvedValue({
      error: {
        detail: 'Note could not be saved.',
      },
    } as Awaited<ReturnType<typeof updateCollectionItemNote>>);
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs',
          ],
        },
      },
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit note for Chrono Trigger',
      }),
    );
    const note = await screen.findByLabelText('Note');
    await userEvent.type(note, ' favorite');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save',
      }),
    );
    expect(await screen.findByText('Note could not be saved.')).toBeVisible();
    expect(note).toHaveValue('A classic favorite');
    expect(
      screen.getByRole('button', {
        name: 'Save',
      }),
    ).toBeEnabled();
    expect(screen.queryByText('Some changes could not be saved')).toBeNull();
  });

  it('requires a refresh when another contributor already released a Dynamic handpick', async () => {
    permissions.canManageUsers = false;
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        behavior: 'Smart',
        items: [
          {
            ...rpgDetail.items[0],
            isDynamic: true,
            revision: 'picked',
          },
          rpgDetail.items[1],
        ],
      }),
    });
    vi.mocked(deleteCollectionItem).mockResolvedValueOnce({
      error: {
        detail: 'Membership changed.',
      },
      response: new Response(null, {
        status: 412,
      }),
    } as never);
    renderCollection('/collections/rpgs');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Remove Chrono Trigger',
      }),
    );
    const dialog = within(
      await screen.findByRole('dialog', {
        name: 'Release Chrono Trigger?',
      }),
    );
    expect(dialog.getByText(/stays in place as an automatic game/)).toBeVisible();
    expect(dialog.getByText(/note stays only if/)).toBeVisible();
    const release = dialog.getByRole('button', {
      name: 'Release handpick',
    });
    await userEvent.click(release);
    expect(await dialog.findByText('Membership changed.')).toBeVisible();
    expect(release).toBeDisabled();
    expect(deleteCollectionItem).toHaveBeenCalledWith({
      path: {
        collectionId: 'rpgs',
        titleId: 't1',
      },
      headers: {
        'If-Match': '"picked"',
      },
    });
    expect(previewGameSelection).not.toHaveBeenCalled();

    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        behavior: 'Smart',
        items: [
          {
            ...rpgDetail.items[0],
            isAutomatic: true,
            isDynamic: true,
            revision: 'released',
          },
          rpgDetail.items[1],
        ],
      }),
    });
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Refresh collection',
      }),
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Skip Chrono Trigger',
      }),
    );
    const skip = within(
      await screen.findByRole('dialog', {
        name: 'Skip Chrono Trigger?',
      }),
    );
    vi.mocked(deleteCollectionItem).mockResolvedValueOnce({
      data: collectionPage({
        ...rpgDetail,
        items: [
          rpgDetail.items[1],
        ],
        itemCount: 1,
      }),
    } as never);
    await userEvent.click(
      skip.getByRole('button', {
        name: 'Skip game',
      }),
    );
    await waitFor(() =>
      expect(deleteCollectionItem).toHaveBeenLastCalledWith({
        path: {
          collectionId: 'rpgs',
          titleId: 't1',
        },
        headers: {
          'If-Match': '"released"',
        },
      }),
    );
  });

  it('keeps rejected contributor picks selected without exposing audience data', async () => {
    permissions.canManageUsers = false;
    const acceptedItem = {
      titleId: 't3',
      titleName: 'EarthBound',
      systemKey: 'snes',
      sortOrder: 2,
      note: null,
      coverUrl: null,
      posterUrl: '/artwork/earthbound/poster/current',
      addedAt: '2026-10-21T00:00:00Z',
    };
    mockSearchCatalog.mockResolvedValue({
      data: {
        items: [
          {
            id: 't3',
            name: 'EarthBound',
            systemKey: 'snes',
            coverUrl: '/media/earthbound-legacy-cover',
            artwork: [
              {
                role: 'Poster',
                url: '/artwork/earthbound/poster/current',
              },
            ],
          },
          {
            id: 't4',
            name: 'Secret of Mana',
            systemKey: 'snes',
          },
        ],
        hasNextPage: false,
      },
    });
    vi.mocked(createCollectionItem)
      .mockImplementationOnce(async () => {
        mockGetCollectionDetail.mockResolvedValue({
          data: collectionPage({
            ...rpgDetail,
            items: [
              ...rpgDetail.items,
              acceptedItem,
            ],
          }),
        });
        return {
          data: acceptedItem,
          request: new Request('http://localhost'),
          response: new Response(null, {
            status: 201,
          }),
        };
      })
      .mockResolvedValueOnce({
        error: {
          detail: 'Try again later.',
        },
        response: {
          status: 400,
        },
      } as never);
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs',
          ],
        },
      },
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Add games',
      }),
    );
    expect(listCollectionLibraryPlacements).not.toHaveBeenCalled();
    const earthBound = await screen.findByRole('checkbox', {
      name: /^Select EarthBound ·/,
    });
    const cover = screen
      .getAllByAltText('')
      .find((image) => image.getAttribute('src') === '/artwork/earthbound/poster/current');
    if (!cover) throw new Error('Expected a catalog cover before simulating an image load failure');
    fireEvent.error(cover);
    expect(cover).not.toBeInTheDocument();
    await userEvent.click(earthBound);
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: /^Select Secret of Mana ·/,
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Add 2 games',
      }),
    );
    expect(await screen.findByText(/Added 1 of 2 games/)).toBeInTheDocument();
    expect(screen.getByAltText('')).toHaveAttribute('src', acceptedItem.posterUrl);
    expect(
      screen.getByRole('checkbox', {
        name: /^Select Secret of Mana ·/,
      }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', {
        name: /^Select EarthBound ·/,
      }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', {
        name: 'Add 1 game',
      }),
    ).toBeEnabled();
  });

  function mockSuccessfulMove(pending?: Promise<void>) {
    vi.mocked(moveCollectionItem).mockImplementation(async () => {
      if (pending) await pending;
      return {
        data: undefined,
        request: new Request('http://localhost'),
        response: new Response(null, {
          status: 204,
        }),
      };
    });
  }

  function renderSecondPage(pending?: Promise<void>) {
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        itemCount: 52,
      }),
    });
    const items = rpgDetail.items.map((item, i) => ({
      ...item,
      sortOrder: 50 + i,
    }));
    vi.mocked(listCollectionItems).mockResolvedValue({
      data: finalPage(items),
      request: new Request('http://localhost'),
      response: new Response(),
    });
    mockSuccessfulMove(pending);
    renderCollection('/collections/rpgs?arrange=1', {
      memberPages: [
        'more',
      ],
    });
  }

  it('does not reopen Games when a cross-page move completes after leaving the tab', async () => {
    const save = Promise.withResolvers<void>();
    renderSecondPage(save.promise);
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Move Chrono Trigger up',
      }),
    );
    expect(moveCollectionItem).toHaveBeenCalledWith({
      path: {
        collectionId: 'rpgs',
        titleId: 't1',
      },
      body: {
        position: 50,
      },
    });
    await userEvent.click(
      screen.getByRole('tab', {
        name: 'Used in',
      }),
    );
    expect(
      screen.getByRole('tab', {
        name: 'Used in',
      }),
    ).toHaveAttribute('aria-selected', 'true');
    await act(async () => {
      save.resolve();
      await save.promise;
    });
    await waitFor(() => expect(mockGetCollectionDetail).toHaveBeenCalledTimes(2));
    expect(
      screen.getByRole('tab', {
        name: 'Used in',
      }),
    ).toHaveAttribute('aria-selected', 'true');
  });

  it('drags within a later page and sends the full collection position once on release', async () => {
    renderSecondPage();
    const grip = await screen.findByRole('button', {
      name: 'Move Chrono Trigger to position',
    });
    expect(grip).toHaveTextContent('51');
    expect(screen.getByText('51–52 of 52')).toBeVisible();
    const list = screen.getByRole('list', {
      name: 'Collection games',
    });
    const [first, last] = within(list).getAllByRole('listitem');
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 180));
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 80));
    vi.spyOn(last, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 320, 100));
    const pointer = {
      pointerId: 3,
      pointerType: 'touch',
      button: 0,
      clientX: 15,
    };
    function drag() {
      fireEvent.pointerDown(grip, {
        ...pointer,
        clientY: 20,
      });
      fireEvent.pointerMove(grip, {
        ...pointer,
        clientY: 160,
      });
    }
    drag();
    expect(last).toHaveAttribute('data-drop', 'after');
    fireEvent.pointerCancel(grip, pointer);
    expect(last).not.toHaveAttribute('data-drop');
    drag();
    expect(moveCollectionItem).not.toHaveBeenCalled();
    fireEvent.pointerUp(grip, {
      ...pointer,
      clientY: 160,
    });
    await waitFor(() =>
      expect(moveCollectionItem).toHaveBeenCalledWith({
        path: {
          collectionId: 'rpgs',
          titleId: 't1',
        },
        body: {
          position: 52,
        },
      }),
    );
    await waitFor(() => expect(grip).toBeEnabled());
    expect(moveCollectionItem).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves the single game on the last page to First and returns to the correct page', async () => {
    const last = {
      ...rpgDetail.items[0],
      titleId: 'last',
      titleName: 'Last game',
      sortOrder: 50,
    };
    const firstPage = {
      ...rpgDetail,
      itemCount: 51,
    };
    mockGetCollectionDetail.mockResolvedValueOnce({
      data: collectionPage(firstPage),
    });
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...firstPage,
        items: [
          {
            ...last,
            sortOrder: 0,
          },
          ...firstPage.items,
        ],
      }),
    });
    vi.mocked(listCollectionItems).mockResolvedValue({
      data: finalPage([
        last,
      ]),
      request: new Request('http://localhost'),
      response: new Response(),
    });
    mockSuccessfulMove();
    renderCollection('/collections/rpgs?arrange=1', {
      memberPages: [
        'next',
      ],
    });
    const position = await screen.findByRole('button', {
      name: 'Move Last game to position',
    });
    expect(position).toHaveTextContent('51');
    expect(position).not.toHaveAttribute('data-grip');
    await userEvent.click(position);
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'First',
      }),
    );
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Move game',
      }),
    );
    expect(await screen.findByText(/Last game moved to position 1/)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: 'Move Last game to position',
        }),
      ).toHaveTextContent(/^1$/),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(moveCollectionItem).toHaveBeenCalledWith({
      path: {
        collectionId: 'rpgs',
        titleId: 'last',
      },
      body: {
        position: 1,
      },
    });
    expect(moveCollectionItem).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed move next to the sticky controls and allows retry without leaving Arrange', async () => {
    vi.mocked(moveCollectionItem).mockRejectedValueOnce(new Error('Order changed. Try again.'));
    renderCollection('/collections/rpgs?arrange=1');
    const down = await screen.findByRole('button', {
      name: 'Move Chrono Trigger down',
    });
    await userEvent.click(down);
    const error = await screen.findByText('Order changed. Try again.');
    expect(error.closest('[role="alert"]')).toBeVisible();
    expect(error.closest('[data-order-toolbar]')).toBeVisible();
    expect(down).toBeEnabled();
    expect(moveCollectionItem).toHaveBeenCalledTimes(1);
  });

  it('locks moves and the old Next cursor through reload and recovery without replaying the move', async () => {
    mockSuccessfulMove();
    const page = collectionPage({
      ...rpgDetail,
      itemCount: 51,
    });
    mockGetCollectionDetail.mockResolvedValueOnce({
      data: {
        ...page,
        items: {
          ...page.items,
          hasNextPage: true,
          nextCursor: 'old',
        },
      },
    });
    renderCollection('/collections/rpgs?arrange=1');
    const grip = await screen.findByRole('button', {
      name: 'Move Chrono Trigger to position',
    });
    const nextPage = screen.getByRole('button', {
      name: 'Next page',
    });
    expect(nextPage).toBeEnabled();
    const refresh = Promise.withResolvers<unknown>();
    mockGetCollectionDetail.mockReturnValueOnce(refresh.promise);
    grip.focus();
    fireEvent.keyDown(grip, {
      key: 'ArrowUp',
    });
    expect(moveCollectionItem).not.toHaveBeenCalled();
    fireEvent.keyDown(grip, {
      key: 'End',
    });
    await waitFor(() => expect(mockGetCollectionDetail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(grip).toBeDisabled());
    expect(nextPage).toBeDisabled();
    expect(moveCollectionItem).toHaveBeenCalledWith({
      path: {
        collectionId: 'rpgs',
        titleId: 't1',
      },
      body: {
        position: 2,
      },
    });
    refresh.resolve({
      error: {
        detail: 'Temporarily unavailable',
      },
    });
    expect(await screen.findByText(/Could not refresh these games/)).toBeVisible();
    expect(grip).toBeDisabled();
    expect(nextPage).toBeDisabled();
    expect(listCollectionItems).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', {
        name: 'Move Final Fantasy VI up',
      }),
    ).toBeDisabled();
    mockGetCollectionDetail.mockResolvedValueOnce({
      data: {
        ...page,
        items: {
          ...page.items,
          items: [
            ...rpgDetail.items,
          ].reverse(),
          hasNextPage: true,
          nextCursor: 'fresh',
        },
      },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Retry',
      }),
    );
    await waitFor(() => expect(grip).toBeEnabled());
    expect(grip).toHaveTextContent('2');
    expect(nextPage).toBeEnabled();
    expect(moveCollectionItem).toHaveBeenCalledTimes(1);
  });

  it('offers only precise full-collection moves for filtered rule matches', async () => {
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        itemCount: 200,
      }),
    });
    vi.mocked(listCollectionItems).mockResolvedValue({
      data: finalPage(
        rpgDetail.items.map((item, i) => ({
          ...item,
          isAutomatic: true,
          sortOrder: i ? 175 : 19,
        })),
      ),
      request: new Request('http://localhost'),
      response: new Response(),
    });
    mockSuccessfulMove();
    renderCollection('/collections/rpgs?membership=automatic&arrange=1');
    const position = await screen.findByRole('button', {
      name: 'Move Chrono Trigger to position',
    });
    expect(position).not.toHaveAttribute('data-grip');
    expect(position).toHaveTextContent('Move');
    expect(screen.getByText(/Clear filters to drag/)).toBeVisible();
    fireEvent.keyDown(position, {
      key: 'End',
    });
    expect(moveCollectionItem).not.toHaveBeenCalled();
    expect(
      screen.getByRole('combobox', {
        name: 'Membership',
      }),
    ).toHaveValue('Rule match');
    expect(
      screen.queryByRole('button', {
        name: 'Move Chrono Trigger down',
      }),
    ).toBeNull();
    await userEvent.click(position);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByLabelText('Move to position')).toHaveValue('');
    expect(
      dialog.getByRole('button', {
        name: 'Move game',
      }),
    ).toBeDisabled();
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Last',
      }),
    );
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Move game',
      }),
    );
    await waitFor(() =>
      expect(moveCollectionItem).toHaveBeenCalledWith({
        path: {
          collectionId: 'rpgs',
          titleId: 't1',
        },
        body: {
          position: 200,
        },
      }),
    );
    expect(moveCollectionItem).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(position).toBeEnabled());
  });

  it('opens 30,000 games without draining pages and moves one title by absolute position', async () => {
    const detail = collectionPage({
      ...rpgDetail,
      itemCount: 30000,
    });
    mockGetCollectionDetail.mockResolvedValue({
      data: {
        ...detail,
        items: {
          ...detail.items,
          nextCursor: 'more',
          hasNextPage: true,
        },
      },
    });
    vi.mocked(listCollectionItems).mockResolvedValue({
      data: finalPage([
        {
          ...rpgDetail.items[1],
          sortOrder: 29999,
          titleName: 'Last game',
        },
      ]),
    } as never);
    mockSuccessfulMove();
    renderCollection('/collections/rpgs');
    expect(await screen.findByText('30,000 games')).toBeVisible();
    expect(
      screen.getByRole('tab', {
        name: 'Games',
      }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.queryByRole('tab', {
        name: 'Build',
      }),
    ).toBeNull();
    expect(listCollectionItems).not.toHaveBeenCalled();
    expect(mockSearchCatalog).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Next page',
      }),
    );
    expect(await screen.findByText('Last game')).toBeVisible();
    expect(listCollectionItems).toHaveBeenCalledTimes(1);
    expect(listCollectionItems).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          cursor: 'more',
          limit: 50,
        }),
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Previous page',
      }),
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Arrange',
      }),
    );
    await userEvent.type(screen.getByLabelText('Search collection games'), 'last');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Move Last game to position',
      }),
    );
    expect(listCollectionItems).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          query: 'last',
          cursor: undefined,
        }),
      }),
    );
    const input = await screen.findByLabelText('Move to position');
    await userEvent.clear(input);
    await userEvent.type(input, '10');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Move game',
      }),
    );
    await waitFor(() =>
      expect(moveCollectionItem).toHaveBeenCalledWith({
        path: {
          collectionId: 'rpgs',
          titleId: 't2',
        },
        body: {
          position: 10,
        },
      }),
    );
  });

  it('reviews a pin in place and applies the exact reviewed selection', async () => {
    const item = {
      ...rpgDetail.items[0],
      isAutomatic: true,
    };
    mockGetCollectionDetail.mockResolvedValue({
      data: collectionPage({
        ...rpgDetail,
        items: [
          item,
        ],
      }),
    });
    vi.mocked(listCollectionPicks).mockResolvedValue({
      data: {
        revision: 'current',
        titles: finalPage([
          {
            id: 't1',
            isPicked: true,
            isAutomatic: true,
          },
        ]),
      },
    } as never);
    vi.mocked(previewGameSelection).mockResolvedValue({
      data: {
        reviewKey: 'receipt',
        audiences: [
          {
            id: 'kids',
            name: 'Kids',
            draftGains: 0,
            draftLosses: 0,
          },
        ],
      },
    } as never);
    vi.mocked(applyGameSelection).mockResolvedValue({
      data: {},
    } as never);
    renderCollection('/collections/rpgs');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Pin Chrono Trigger',
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('No access change')).toBeVisible();
    expect(applyGameSelection).not.toHaveBeenCalled();
    await userEvent.click(
      dialog.getByRole('button', {
        name: 'Pin game',
      }),
    );
    await waitFor(() =>
      expect(applyGameSelection).toHaveBeenCalledWith({
        body: {
          reviewKey: 'receipt',
          selection: expect.objectContaining({
            target: 'Collection',
            targetId: 'rpgs',
            revision: 'current',
            rules: expect.objectContaining({
              pin: [
                't1',
              ],
            }),
          }),
        },
      }),
    );
  });

  it('previews the selected audience and explains a hidden collection game', async () => {
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 't2',
        titleName: 'Final Fantasy VI',
        hasPublication: true,
        isPublished: false,
        needsPublish: false,
        isEligible: false,
        isOwned: false,
        reason: 'ContentRating',
        ratingBoard: 'Esrb',
        ratingCategory: 'T',
        ratingAge: 13,
      },
    } as Awaited<ReturnType<typeof getLibraryTitleVisibility>>);
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs?tab=preview',
          ],
        },
      },
    );
    const order = await previewOrder();
    expect(order.getByText('Chrono Trigger')).toBeVisible();
    expect(listLibraryPreviewTitles).toHaveBeenCalledWith(
      expect.objectContaining({
        path: {
          libraryId: 'kids',
        },
        query: expect.objectContaining({
          view: 'Live',
          collectionId: 'rpgs',
        }),
      }),
    );
    const cover = order.getByAltText('');
    expect(cover).toHaveAttribute(
      'src',
      new URL('/artwork/chrono-trigger/poster/preview', window.location.origin).href,
    );
    fireEvent.error(cover);
    expect(cover).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByLabelText('Investigate a game', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'Final Fantasy VI',
        hidden: true,
      }),
    );
    expect(await screen.findByText('Hidden from this audience')).toBeInTheDocument();
    expect(getLibraryTitleVisibility).toHaveBeenCalledWith(
      expect.objectContaining({
        path: {
          libraryId: 'kids',
          titleId: 't2',
        },
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'Open ratings',
      }),
    ).toHaveAttribute('href', '/titles/t2/ratings');
    expect(screen.getByText('Exceeds the content-rating ceiling')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Review library policy',
      }),
    ).toHaveAttribute('href', '/libraries/kids?tab=games');
  });
  it.each([
    {
      published: true,
      eligible: false,
      owned: false,
      current: 'Visible to this audience',
      saved: 'Excluded',
    },
    {
      published: false,
      eligible: true,
      owned: true,
      current: 'Hidden from this audience',
      saved: 'Eligible and owned',
    },
    {
      published: false,
      eligible: true,
      owned: false,
      current: 'Hidden from this audience',
      saved: 'Eligible without owned files',
    },
  ])('compares the published result with $saved in a bookmarked collection preview', async ({
    published,
    eligible,
    owned,
    current,
    saved,
  }) => {
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 't2',
        titleName: 'Final Fantasy VI',
        hasPublication: true,
        isPublished: published,
        needsPublish: true,
        isEligible: eligible,
        isOwned: owned,
        reason: eligible ? null : 'ManualExclude',
        ratingBoard: null,
        ratingCategory: null,
        ratingAge: null,
      },
    } as Awaited<ReturnType<typeof getLibraryTitleVisibility>>);
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs?tab=preview&library=kids&inspect=t2',
          ],
        },
      },
    );
    expect(await screen.findByText(current)).toBeVisible();
    expect(screen.getByText(saved)).toBeVisible();
    const publication = screen.queryByRole('link', {
      name: 'Review publication',
    });
    const release = screen.queryByRole('link', {
      name: 'Open releases',
    });
    if (eligible && owned) {
      expect(publication).toHaveAttribute('href', '/libraries/kids?review=publication');
      expect(release).not.toBeInTheDocument();
    } else if (eligible) {
      expect(screen.getByText(/Only games with owned releases/)).toBeVisible();
      expect(release).toHaveAttribute('href', '/titles/t2/releases');
      expect(publication).not.toBeInTheDocument();
    } else {
      expect(
        screen.getByText('Publishing the saved rules will hide this game from Kids.'),
      ).toBeVisible();
      expect(publication).not.toBeInTheDocument();
      expect(release).not.toBeInTheDocument();
      expect(
        screen.getByRole('link', {
          name: 'Review library policy',
        }),
      ).toHaveAttribute('href', '/libraries/kids?tab=games');
    }
  });
  it('avoids checking the wrong audience after a bookmarked placement is detached', async () => {
    render(
      <Routes>
        <Route
          path="/collections/:collectionId"
          element={<CollectionWorkspace />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections/rpgs?tab=preview&library=removed&inspect=t2',
          ],
        },
      },
    );
    expect(await screen.findByText(/no longer attached/)).toBeVisible();
    expect(getLibraryTitleVisibility).not.toHaveBeenCalled();
    expect(getLibraryPreviewStats).not.toHaveBeenCalled();
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 't2',
        titleName: 'Final Fantasy VI',
        hasPublication: true,
        isPublished: true,
        isEligible: true,
        isOwned: true,
      },
    } as never);
    await userEvent.click(
      screen.getByLabelText('Library', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'Kids',
        hidden: true,
      }),
    );
    const order = await previewOrder();
    expect(order.getByText('Chrono Trigger')).toBeVisible();
  });
  it('previews the first saved Essentials draft in shelf order and never discloses collection notes', async () => {
    mockEssentialsFixture('draft');
    renderCollection('/collections/B?tab=preview');
    expect(await screen.findByText(/Choose a library to check/)).toBeVisible();
    expect(getLibraryPreviewStats).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByLabelText('Library', {
        selector: 'input',
      }),
    );
    await userEvent.click(
      await screen.findByRole('option', {
        name: 'Essentials',
        hidden: true,
      }),
    );
    const order = await previewOrder();
    expect(order.getAllByText(/^T\d+$/).map((element) => element.textContent)).toEqual([
      'T17',
      'T08',
      'T09',
      'T10',
      'T11',
      'T12',
      'T13',
      'T14',
      'T15',
      'T16',
    ]);
    expect(screen.getByText('Not published')).toBeVisible();
    expect(
      screen.getByRole('radio', {
        name: 'Live',
      }),
    ).toBeDisabled();
    expect(screen.queryByText('Private family note')).not.toBeInTheDocument();
    expect(getLibraryPreviewStats).toHaveBeenCalledTimes(1);
    expect(listLibraryPreviewTitles).toHaveBeenCalledWith(
      expect.objectContaining({
        path: {
          libraryId: 'essentials',
        },
        query: expect.objectContaining({
          view: 'Draft',
          collectionId: 'B',
          observationId: 'essentials-draft',
        }),
      }),
    );
    expect(replaceLibraryAttachments).not.toHaveBeenCalled();
  });

  it('checks only the expanded audience and opens the unpublished draft directly', async () => {
    mockEssentialsFixture('draft');
    renderCollection('/collections/B?tab=audiences&q=Family');
    const check = await screen.findByRole('button', {
      name: 'Check visibility for Essentials',
    });
    expect(getLibraryPreviewStats).not.toHaveBeenCalled();
    expect(listLibraryAttachments).not.toHaveBeenCalled();
    expect(getLibrary).not.toHaveBeenCalled();
    await userEvent.click(check);
    const draft = await screen.findByRole('link', {
      name: 'Draft 10 of 10',
    });
    expect(screen.getByText('Live not published')).toBeVisible();
    expect(draft.getAttribute('href')).toContain('q=Family');
    expect(listLibraryPreviewTitles).not.toHaveBeenCalled();
    expect(getLibraryPreviewStats).toHaveBeenCalledTimes(1);
    expect(getLibraryPreviewStats).toHaveBeenCalledWith(
      expect.objectContaining({
        path: {
          libraryId: 'essentials',
        },
      }),
    );
    await userEvent.click(draft);
    expect((await previewOrder()).getByText('T17')).toBeVisible();
    expect(
      screen.getByLabelText('Library', {
        selector: 'input',
      }),
    ).toHaveValue('Essentials');
    expect(
      screen.getByRole('link', {
        name: 'All collections',
      }),
    ).toHaveAttribute('href', '/collections?q=Family');
  });

  it('defaults to pending saved changes and shows T11 only in the live Family Night shelf', async () => {
    mockEssentialsFixture('swap');
    renderCollection('/collections/B?tab=preview&library=essentials');
    expect((await previewOrder()).getByText('T17')).toBeVisible();
    expect(
      screen.getByRole('radio', {
        name: 'Draft',
      }),
    ).toBeChecked();
    expect((await previewOrder()).queryByText('T11')).not.toBeInTheDocument();
    const playableOrder = () => {
      const list = screen.getByRole('list', {
        name: 'Visible games in play order',
      });
      expect(list.closest('[inert]')).toBeNull();
      return within(list)
        .getAllByRole('listitem')
        .map((row) => row.textContent?.split(' · ')[0]);
    };
    expect(playableOrder()).toEqual([
      'T17',
      'T08',
      'T09',
      'T10',
      'T12',
      'T13',
      'T14',
      'T15',
      'T16',
    ]);
    await userEvent.click(screen.getByText('Live'));
    expect((await previewOrder()).getByText('T11')).toBeVisible();
    expect(playableOrder()).toEqual([
      'T17',
      'T08',
      'T09',
      'T10',
      'T11',
      'T12',
      'T13',
      'T14',
      'T15',
      'T16',
    ]);
    expect(listLibraryPreviewTitles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          view: 'Live',
          collectionId: 'B',
        }),
      }),
    );
    await userEvent.click(
      screen.getByRole('tab', {
        name: 'Used in',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Draft 9 of 10',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Live 10 visible',
      }),
    ).toBeVisible();
  });

  it('reports an unavailable check, then retries the same audience and explains an omitted shelf', async () => {
    mockEssentialsFixture('emptyShelf', 'H');
    vi.mocked(getLibraryPreviewStats).mockResolvedValueOnce({
      error: {
        detail: 'System rebuild in progress.',
      },
    } as never);
    renderCollection('/collections/H?tab=audiences&library=essentials');
    expect(await screen.findByText(/System rebuild in progress/)).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: 'Draft 0 of 10',
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Retry',
      }),
    );
    const draft = await screen.findByRole('link', {
      name: 'Draft 0 of 10',
    });
    expect(screen.getByText(/shelf will be omitted/)).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Live 10 visible',
      }),
    ).toBeVisible();
    await userEvent.click(draft);
    expect(await screen.findByText(/No visible games in this collection/)).toBeVisible();
  });

  it('retains the shelf and audience through diagnostics and publication review', async () => {
    mockEssentialsFixture('swap');
    vi.mocked(getLibraryTitleVisibility).mockResolvedValue({
      data: {
        titleId: 'T11',
        titleName: 'T11',
        hasPublication: true,
        isPublished: true,
        isEligible: false,
        reason: 'NotInIncludeList',
      },
    } as never);
    renderCollection('/collections/B?tab=preview&library=essentials&mode=Changes&q=Family');
    await screen.findByLabelText('Why hidden? T11');
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Why hidden? T11',
      }),
    );
    const back = await screen.findByRole('link', {
      name: '/libraries/essentials?tab=preview&mode=Draft&section=shelf&shelf=B&inspect=T11',
    });
    expect(back.getAttribute('href')).toContain('mode=Changes&q=Family&inspect=T11');
    await userEvent.click(back);
    const input = await screen.findByLabelText('Investigate a game', {
      selector: 'input',
    });
    expect(input).toHaveFocus();
    expect(input).toHaveValue('T11');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Review publication',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: '/libraries/essentials?review=publication',
      }),
    ).toHaveAttribute(
      'href',
      '/collections/B?tab=preview&library=essentials&mode=Changes&q=Family&inspect=T11',
    );
  });

  it('resets a prior published audience filter before checking a new unpublished audience', async () => {
    mockEssentialsFixture('draft');
    renderCollection('/collections/B?tab=audiences&library=kids&mode=Live&search=Other');
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Check visibility for Essentials',
      }),
    );
    await userEvent.click(
      screen.getByRole('tab', {
        name: 'Preview',
      }),
    );
    expect((await previewOrder()).getByText('T17')).toBeVisible();
    expect(listLibraryPreviewTitles).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          view: 'Draft',
          query: undefined,
        }),
      }),
    );
  });

  it('explains missing attachments without previewing arbitrary libraries', async () => {
    vi.mocked(listCollectionLibraryPlacements).mockResolvedValue({
      data: finalPage([]),
    } as never);
    renderCollection('/collections/rpgs?tab=preview&q=greats');
    const go = await screen.findByRole('link', {
      name: 'Go to Used in',
    });
    expect(go).toHaveAttribute('href', '/collections/rpgs?tab=audiences&q=greats');
    expect(getLibraryPreviewStats).not.toHaveBeenCalled();
    expect(listLibraryPreviewTitles).not.toHaveBeenCalled();
  });

  it('preserves collection search and returns focus to the opened row', async () => {
    renderCollection('/collections');
    await userEvent.type(
      await screen.findByRole('textbox', {
        name: 'Find a collection',
      }),
      'greats',
    );
    const row = await screen.findByRole('link', {
      name: /^Essential RPGs/,
    });
    expect(row).toHaveAttribute('href', '/collections/rpgs?q=greats');
    await userEvent.click(row);
    await userEvent.click(
      await screen.findByRole('tab', {
        name: 'Preview',
      }),
    );
    await userEvent.click(
      screen.getByRole('link', {
        name: 'All collections',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: /^Essential RPGs/,
      }),
    ).toHaveFocus();
    expect(
      screen.getByRole('textbox', {
        name: 'Find a collection',
      }),
    ).toHaveValue('greats');
    expect(screen.queryByText('Recently Added')).not.toBeInTheDocument();
  });

  it('keeps a validated library placement return link across workspace tabs', async () => {
    const origin = '/libraries/kids?tab=collections&q=Kids';
    renderCollection('/collections/rpgs', {
      libraryReturnTo: origin,
    });
    await userEvent.click(
      await screen.findByRole('tab', {
        name: 'Preview',
      }),
    );
    expect((await previewOrder()).getByText('Chrono Trigger')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Back to library',
      }),
    ).toHaveAttribute('href', origin);
    const preview = '/collections/rpgs?tab=preview&library=kids&mode=Changes';
    expect(collectionPreviewReturnPath(preview)).toBe(preview);
    expect(collectionPreviewReturnPath('/collections/rpgs?tab=build&library=kids')).toBeUndefined();
    expect(collectionPreviewReturnPath(`//invalid.example${preview}`)).toBeUndefined();
  });
});
