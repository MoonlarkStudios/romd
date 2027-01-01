import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { GameSystemFilter } from '../Catalog/GameBrowserControls';
import { LibraryWorkspace } from './LibraryWorkspace';

const api = vi.hoisted(() => ({
  inspectLiveSelection: vi.fn(),
  editLiveSelection: vi.fn(),
  browseLibraryTitles: vi.fn(),
  countLibraryTitles: vi.fn(),
  listLibraryPicks: vi.fn(),
  applyGameSelection: vi.fn(),
  previewGameSelection: vi.fn(),
  getTitle: vi.fn(),
  getLibrary: vi.fn(),
  getLibraryPreviewStats: vi.fn(),
  getLibrarySetup: vi.fn(),
  listLibraries: vi.fn(),
  listCollections: vi.fn(),
  previewLibraryConfiguration: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async (original) => ({
  ...(await original<typeof import('@romd/admin-api-client')>()),
  ...api,
}));
vi.mock('../../hooks/api/useManagedSystems', () => ({
  useManagedSystems: () => ({
    data: [
      {
        key: 'snes',
        enabled: true,
        name: 'Super Nintendo',
        shortName: 'SNES',
      },
    ],
  }),
}));
function result(name = 'G00001', nextCursor: string | null = null) {
  return {
    data: {
      name: 'Household',
      publishedAt: '2026-01-01',
      observationId: 'live',
      shelvesByTitle: {
        a: [
          'night',
        ],
      },
      titles: {
        items: [
          {
            name,
            id: 'a',
            platformName: 'SNES',
            isPlayable: true,
            attachedCollectionCount: 1,
          },
        ],
        nextCursor,
        hasNextPage: !!nextCursor,
      },
    },
  };
}
function open(search = '', actor?: string) {
  render(
    <Routes>
      <Route
        path="/libraries/:libraryId"
        element={<LibraryWorkspace />}
      />
    </Routes>,
    {
      auth: actor
        ? {
            user: {
              id: actor,
              email: 'admin@example.test',
              roles: [
                'Admin',
              ],
              libraryId: null,
            },
            isAuthenticated: true,
            isLoading: false,
            error: null,
            retry: async () => {},
            login: async () => {},
            logout: async () => {},
          }
        : undefined,
      routerOptions: {
        initialEntries: [
          `/libraries/home?q=House&status=unpublished${search}`,
        ],
      },
    },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  api.getLibraryPreviewStats.mockResolvedValue({
    data: {
      observationId: 'live',
      collections: [
        {
          collectionId: 'night',
          name: 'Family Night',
          liveCount: 128,
          draftCount: 345,
          isFeatured: true,
        },
      ],
    },
  });
  api.previewGameSelection.mockImplementation(
    ({ body: { selection, visibleIds = [], review } }) => {
      const bulk = selection.filters.length > 0;
      const names = bulk
        ? [
            'Solar',
            'Moon',
          ].filter((name) => !selection.except.includes(name))
        : [
            ...selection.add,
            ...selection.remove,
          ];
      const items = picks(names).data.titles.items.map((g) => ({
        ...g,
        matched: bulk,
        ruleAction: selection.source
          ? selection.add.includes(g.id)
            ? 'SourceAndPick'
            : 'Source'
          : undefined,
        removing: selection.remove.includes(g.id),
        reason: 'ContentRating',
      }));
      const count = bulk ? 1842 - selection.except.length : selection.add.length;
      return {
        data: {
          source: selection.source
            ? {
                name: selection.source.name ?? 'Family Night',
                behavior: selection.source.collectionId ? 'Curated' : selection.source.behavior,
                collectionId: selection.source.collectionId,
                memberCount: count,
                localAddCount: selection.add.length,
                skipCount: selection.except.length,
                pinCount: 0,
                sameFilters: true,
                sameBehavior: !selection.source.collectionId,
                additionalCount: 1,
                missingCount: 1,
                differentSkips: 2,
              }
            : undefined,
          addCount: selection.source ? 0 : count,
          removeCount: selection.remove.length,
          exceptionCount: selection.except.length,
          savedSkips: selection.filters.some((f: { keepUpdated?: boolean }) => f.keepUpdated)
            ? selection.except.length
            : 0,
          visibleMatches: visibleIds,
          reviewKey: review ? 'checked' : null,
          items: {
            items,
            hasNextPage: false,
          },
          audiences: review
            ? [
                {
                  id: 'home',
                  name: 'Household',
                  isShelf: false,
                  isSource: true,
                  ratings: {
                    maxMinimumAge: 10,
                    unknownRatingPolicy: 'NeedsReview',
                  },
                  draftGains: 0,
                  draftLosses: 0,
                  gainsVsLive: 0,
                  lossesVsLive: 0,
                  outcomes: [
                    {
                      reason: 'ContentRating',
                      count: count + selection.remove.length,
                    },
                  ],
                },
              ]
            : [],
        },
      };
    },
  );
  api.browseLibraryTitles.mockResolvedValue(result());
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 222,
    },
  });
});
it('keeps an unpublished library in the searchable Games workspace until Preview is chosen', async () => {
  api.browseLibraryTitles.mockResolvedValue({
    data: {
      ...result().data,
      publishedAt: null,
      titles: {
        items: [],
        hasNextPage: false,
      },
    },
  });
  api.getLibrarySetup.mockResolvedValue({
    data: {
      id: 'home',
      name: 'Household',
      revision: 'draft-1',
      configuration: {
        titleSelectionMode: 'Builder',
      },
    },
  });
  api.listCollections.mockResolvedValue({
    data: {
      items: [],
    },
  });
  api.previewLibraryConfiguration.mockResolvedValue({
    data: {
      setupRevision: 'draft-1',
      evaluatedAt: '2026-12-01T10:00:00Z',
      visibleOwnedCount: 30000,
      matchingCount: 30000,
      playableCount: 234,
      page: {
        items: [
          {
            id: 'one',
            name: 'Solar Sprint',
            platformName: 'SNES',
            isEligible: true,
            isPlayable: true,
          },
        ],
        nextCursor: 'next',
      },
    },
  });
  open('&tab=browse');
  expect(
    await screen.findByRole('link', {
      name: 'Solar Sprint',
    }),
  ).toHaveAttribute('href', '/titles/one');
  expect(
    screen.getByRole('tab', {
      name: 'Games',
      selected: true,
    }),
  ).toBeVisible();
  expect(
    screen.getByRole('tab', {
      name: 'Preview',
      selected: false,
    }),
  ).toBeVisible();
  expect(screen.queryByLabelText('Preview mode')).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Next games',
    }),
  ).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Search games'), {
    target: {
      value: 'Solar',
    },
  });
  await waitFor(() =>
    expect(api.previewLibraryConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          query: 'Solar',
          limit: 24,
          view: 'matching',
          useSavedChoices: true,
        }),
      }),
    ),
  );
});

it('shows the first Live page before counts and keeps directory filters separate from game search', async () => {
  const count = Promise.withResolvers<unknown>();
  api.countLibraryTitles.mockReturnValue(count.promise);
  open('&systemKey=snes&genre=Racing');
  expect(
    await screen.findByRole('link', {
      name: 'G00001',
    }),
  ).toBeVisible();
  expect(
    screen.getByRole('link', {
      name: 'All libraries',
    }),
  ).toHaveAttribute('href', '/libraries?q=House&status=unpublished');
  expect(api.getLibraryPreviewStats).toHaveBeenCalledWith(
    expect.objectContaining({
      query: {
        view: 'Live',
      },
    }),
  );
  expect(
    screen.getByRole('tab', {
      name: 'Edit library',
    }),
  ).toBeVisible();
  expect(screen.getByText('128')).toBeVisible();
  expect(
    screen
      .getByRole('link', {
        name: 'Add collections…',
      })
      .getAttribute('href'),
  ).toContain('tab=sources&choose=1');
  const request = api.browseLibraryTitles.mock.calls[0][0];
  expect(request.path.libraryId).toBe('home');
  expect(request.query).toMatchObject({
    systemKey: 'snes',
    genre: 'Racing',
    query: undefined,
    limit: 48,
    order: 'Name',
  });
  expect(api.countLibraryTitles.mock.calls[0][0].query).toMatchObject({
    systemKey: 'snes',
    genre: 'Racing',
  });
  await act(async () =>
    count.resolve({
      data: {
        observationId: 'live',
        count: 222,
      },
    }),
  );
  expect(await screen.findByText('1–1 of 222')).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Preview G00001',
    }),
  );
  expect(
    await screen.findByRole('link', {
      name: 'View releases',
    }),
  ).toHaveAttribute('href', '/titles/a/releases');
  expect(screen.getByRole('complementary')).toHaveTextContent('Family Night');
  fireEvent.keyDown(document, {
    key: 'Escape',
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Remove Racing',
    }),
  );
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query.genre).toBeUndefined(),
  );
  for (const fn of [
    api.getLibrary,
    api.listLibraries,
    api.listCollections,
    api.previewLibraryConfiguration,
  ])
    expect(fn).not.toHaveBeenCalled();
});
it('bounds results to one page and remembers shelf layout independently of Catalog', async () => {
  localStorage.setItem('romd-catalog-view', '"grid"');
  api.browseLibraryTitles
    .mockResolvedValueOnce(result('A', 'second'))
    .mockResolvedValueOnce(result('B'));
  open();
  const table = await screen.findByRole('table', {
    name: 'Library games',
  });
  expect(within(table).getByText('A')).toBeVisible();
  fireEvent.click(
    screen.getAllByRole('button', {
      name: 'Next page',
    })[0],
  );
  expect(await screen.findByText('B')).toBeVisible();
  expect(screen.queryByText('A')).toBeNull();
  expect(api.browseLibraryTitles.mock.calls[1][0].query.cursor).toBe('second');
  fireEvent.click(
    screen.getByRole('button', {
      name: /Family Night/,
    }),
  );
  expect(await screen.findByTestId('catalog-grid')).toBeVisible();
  expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
    cursor: undefined,
    collectionId: 'night',
    order: 'Shelf',
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: 'List view',
    }),
  );
  expect(
    screen.getByRole('table', {
      name: 'Library games',
    }),
  ).toBeVisible();
  expect(localStorage.getItem('romd-catalog-view')).toBe('"grid"');
  fireEvent.click(screen.getByLabelText('Also on other shelves'));
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
      collectionId: 'night',
      coverage: 'Multiple',
      order: 'Shelf',
    }),
  );
  expect(
    screen
      .getByRole('link', {
        name: 'Add collections…',
      })
      .getAttribute('href'),
  ).toContain('layout=list');
});
it('keeps a short system label searchable by its full name in a compact filter', async () => {
  render(
    <GameSystemFilter
      choices={[
        {
          key: 'snes',
          name: 'Super Nintendo',
          shortName: 'snes',
        },
      ]}
      compact
      value="snes"
      loading={false}
      failed={false}
      onChange={vi.fn()}
    />,
  );
  const system = screen.getByRole('combobox', {
    name: 'System',
  });
  expect(system).toHaveValue('SNES');
  fireEvent.focus(system);
  fireEvent.click(system);
  fireEvent.change(system, {
    target: {
      value: 'Super Nintendo',
    },
  });
  expect(
    await screen.findByRole('option', {
      name: 'SNES',
    }),
  ).toBeVisible();
});

it('accepts abbreviated systems and ignores results from a superseded game search', async () => {
  const slow = Promise.withResolvers<unknown>();
  api.browseLibraryTitles.mockImplementation(({ query }) =>
    query.query === 'early' ? slow.promise : Promise.resolve(result(query.query ?? 'Original')),
  );
  open('&layout=grid');
  expect(await screen.findByTestId('catalog-grid')).toBeVisible();
  const system = screen.getByRole('combobox', {
    name: 'System',
  });
  fireEvent.change(system, {
    target: {
      value: 'snes',
    },
  });
  fireEvent.click(await screen.findByText('Super Nintendo'));
  const search = screen.getByRole('textbox', {
    name: 'Search games',
  });
  fireEvent.change(search, {
    target: {
      value: 'early',
    },
  });
  await waitFor(() =>
    expect(api.browseLibraryTitles.mock.calls.at(-1)?.[0].query).toMatchObject({
      systemKey: 'snes',
      query: 'early',
    }),
  );
  const signal = api.browseLibraryTitles.mock.calls.at(-1)?.[0].signal;
  fireEvent.change(search, {
    target: {
      value: 'current',
    },
  });
  await screen.findByText('current');
  expect(
    screen.getByRole('link', {
      name: 'current',
    }),
  ).toBeVisible();
  expect(signal.aborted).toBe(true);
  await act(async () => slow.resolve(result('earlier result')));
  expect(screen.queryByText('earlier result')).toBeNull();
  expect(
    screen.getByRole('link', {
      name: 'current',
    }),
  ).toBeVisible();
});
it('restarts an expired continuation once, hides mismatched counts and offers a manual retry', async () => {
  api.browseLibraryTitles.mockResolvedValueOnce({
    error: {
      errorCode: 'Libraries.BrowseExpired',
    },
  });
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'stale',
      count: 999,
    },
  });
  open('&after=stale&genre=Racing');
  await waitFor(() => expect(api.browseLibraryTitles).toHaveBeenCalledTimes(2));
  expect(api.browseLibraryTitles.mock.calls[1][0].query).toMatchObject({
    cursor: undefined,
    genre: 'Racing',
  });
  const retry = await screen.findByRole('button', {
    name: 'Refresh games',
  });
  expect(screen.queryByText(/999/)).toBeNull();
  expect(screen.queryByText('G00001')).toBeNull();
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 222,
    },
  });
  fireEvent.click(retry);
  expect(await screen.findByText('G00001')).toBeVisible();
  expect(api.browseLibraryTitles).toHaveBeenCalledTimes(3);
});

function picks(names: string[], picked = false, cursor?: string) {
  return {
    data: {
      name: 'Household',
      revision: 'draft-3',
      selectionMode: 'IncludeOnly',
      pickedCount: 30000,
      matchKey: 'capture',
      matchCount: 1842,
      availableCount: picked ? 0 : 1842,
      titles: {
        items: names.map((name) => ({
          id: name,
          name,
          system: {
            name: 'Super Nintendo',
            compactLabel: 'SNES',
          },
          isPicked: picked,
          hasLocalFiles: true,
          isTracked: true,
        })),
        nextCursor: cursor,
        hasNextPage: !!cursor,
      },
    },
  };
}

function savedSources() {
  const game = picks([
    'G00001',
  ]).data.titles.items[0];
  const sources = [
    {
      id: 'first',
      name: 'First Picks',
      role: 'Include',
      count: 11,
    },
    {
      id: 'snes',
      name: 'SNES racers',
      role: 'Include',
      count: 223,
    },
  ];
  return {
    data: {
      ...picks([]).data,
      automaticCount: 0,
      skippedCount: 0,
      rules: [],
      summary: {
        collections: sources,
        handpickedCount: 0,
        selectedCount: 233,
        excludedCount: 0,
        ratings: {
          maxMinimumAge: 10,
          unknownRatingPolicy: 'NeedsReview',
        },
      },
      titles: {
        items: [
          {
            ...game,
            id: 'a',
            isLive: true,
            selection: {
              selected: true,
              ruleKeys: [],
              limits: [
                'ContentRating',
              ],
              draftReason: 'ContentRating',
              libraryInputs: [],
              collections: [
                {
                  collectionId: 'first',
                  handpicked: true,
                  rules: [],
                },
                {
                  collectionId: 'snes',
                  handpicked: false,
                  rules: [
                    'SNES · Racing',
                    'SNES · Racing · Local files',
                  ],
                },
              ],
            },
          },
        ],
      },
    },
  };
}
it('explains a Live result with current Draft sources, both filters and a rating block', async () => {
  api.listLibraryPicks.mockResolvedValue(savedSources());
  open('&tab=browse&find=Solar&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Preview G00001',
    }),
  );
  const why = await screen.findByRole('button', {
    name: 'Why is G00001 here?',
  });
  why.focus();
  fireEvent.click(why);
  const modal = within(await screen.findByRole('dialog'));
  expect(await modal.findByText('SNES · Racing · Local files')).toBeVisible();
  expect(modal.getByText('First Picks · Include')).toBeVisible();
  expect(modal.getByText('SNES · Racing')).toBeVisible();
  expect(modal.getByText('Above rating limit')).toBeVisible();
  expect(modal.getByText('Draft · Hidden')).toBeVisible();
  expect(modal.getByText('Live · Included')).toBeVisible();
  expect(
    modal.getAllByRole('link', {
      name: /Open collection rules/,
    })[1],
  ).toHaveAttribute('href', '/collections/snes?tab=selection&choiceGame=a');
  expect(api.listLibraryPicks.mock.calls[0][0].query).toEqual({
    scope: 'Inspect',
    titleId: 'a',
    limit: 1,
  });
  fireEvent.keyDown(screen.getByRole('dialog'), {
    key: 'Escape',
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByDisplayValue('Solar')).toBeVisible();
  expect(api.getLibrary).not.toHaveBeenCalled();
});
it('can follow future matches in a new collection even before any games are available', async () => {
  setupBuilder();
  const empty = picks([], true);
  empty.data.matchCount = 0;
  empty.data.selectionMode = 'Builder';
  api.listLibraryPicks.mockResolvedValue(empty);
  open('&tab=picks&create=1&from=sources&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Follow future matches',
    }),
  );
  expect(
    screen.queryByRole('radio', {
      name: 'Add once',
    }),
  ).toBeNull();
  expect(screen.getByLabelText(/Collection name/)).toBeVisible();
  await waitFor(() =>
    expect(api.previewGameSelection.mock.calls.at(-1)?.[0].body.selection).toMatchObject({
      filters: [
        {
          systemKey: 'snes',
          keepUpdated: true,
        },
      ],
      source: {
        name: 'SNES',
      },
    }),
  );
});

function setupBuilder() {
  const catalog = picks([
    'Solar',
    'Moon',
  ]);
  catalog.data.selectionMode = 'Builder';
  api.listLibraryPicks.mockResolvedValue(catalog);
  api.getLibrarySetup.mockResolvedValue({
    data: {
      name: 'Household',
      configuration: {
        sourceCollectionIds: [],
      },
    },
  });
  api.listCollections.mockResolvedValue({
    data: {
      items: [
        {
          id: 'night',
          name: 'Family Night',
          behavior: 'Curated',
          itemCount: 1842,
        },
      ],
      nextCursor: null,
      hasNextPage: false,
    },
  });
}

it('reviews a named collection with its exceptions before creating it', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&create=1&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 selected · Dynamic');
  expect(
    screen.queryByRole('radio', {
      name: 'Add once',
    }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Solar/,
    }),
  );
  await screen.findByText('1,841 selected · Dynamic');
  const name = screen.getByLabelText(/Collection name/);
  const reads = api.previewGameSelection.mock.calls.length;
  fireEvent.change(name, {
    target: {
      value: '  ',
    },
  });
  expect(
    screen.getByRole('button', {
      name: 'Review collection',
    }),
  ).toBeDisabled();
  fireEvent.change(name, {
    target: {
      value: 'SNES favorites',
    },
  });
  fireEvent.click(screen.getByText('Curated'));
  expect(api.previewGameSelection.mock.calls.length).toBe(reads);
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review collection',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('SNES favorites')).toBeVisible();
  expect(dialog.getByText(/1,841 games in collection/)).toBeVisible();
  expect(dialog.getByText(/Future changes wait/)).toBeVisible();
  expect(
    dialog.getByRole('button', {
      name: /Above rating limit/,
    }),
  ).toBeVisible();
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Keep browsing',
    }),
  );
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Collection name/)).toHaveValue('SNES favorites');
  fireEvent.click(screen.getByText('Dynamic'));
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review collection',
    }),
  );
  const confirm = await screen.findByRole('button', {
    name: 'Create and link',
  });
  api.applyGameSelection.mockResolvedValue({
    data: {
      sourceCollectionId: 'new',
      pickedCount: 0,
    },
  });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(api.applyGameSelection).toHaveBeenCalled());
  await waitFor(() => expect(api.getLibrarySetup).toHaveBeenCalled());
  expect(api.applyGameSelection).toHaveBeenCalledWith({
    body: {
      reviewKey: 'checked',
      selection: expect.objectContaining({
        target: 'Library',
        targetId: 'home',
        add: [],
        except: [
          'Solar',
        ],
        source: {
          behavior: 'Smart',
          name: 'SNES favorites',
        },
        filters: [
          expect.objectContaining({
            keepUpdated: true,
            systemKey: 'snes',
            matchKey: 'capture',
          }),
        ],
      }),
    },
  });
  expect(api.getLibrary).not.toHaveBeenCalled();
});

it('starts with a collection on the direct path and requires review of differences before reuse', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&create=1&systemKey=snes');
  expect(
    await screen.findByRole('heading', {
      name: 'Create a collection for Household',
    }),
  ).toBeVisible();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 selected · Dynamic');
  fireEvent.click(screen.getByText('Use existing'));
  const picker = await screen.findByPlaceholderText('Find a collection');
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.click(picker);
  fireEvent.click(
    await screen.findByRole('option', {
      name: /Family Night/,
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Compare collection',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(
    await dialog.findByText(/1 extra · 1 missing · 0 pinned · 2 different skips/),
  ).toBeVisible();
  expect(dialog.getByText(/Curated here, Dynamic requested/)).toBeVisible();
  const link = dialog.getByRole('button', {
    name: 'Link collection',
  });
  expect(link).toBeDisabled();
  expect(
    dialog.queryByRole('button', {
      name: 'Undo change to Solar',
    }),
  ).toBeNull();
  fireEvent.click(
    dialog.getByRole('checkbox', {
      name: /Link the existing collection/,
    }),
  );
  expect(link).toBeEnabled();
  api.applyGameSelection.mockResolvedValue({
    error: {
      detail: 'Collection changed',
    },
    response: {
      status: 409,
    },
  });
  fireEvent.click(link);
  expect(await dialog.findByText('Collection changed')).toBeVisible();
  expect(api.applyGameSelection.mock.calls[0][0].body.selection.source).toEqual({
    behavior: 'Smart',
    collectionId: 'night',
  });
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Review again',
    }),
  );
  expect(
    await dialog.findByRole('button', {
      name: 'Link collection',
    }),
  ).toBeDisabled();
});

it('does not turn a title search into library exceptions inside collection creation', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&create=1&find=Highway');
  expect(await screen.findByText(/Clear the title search/)).toBeVisible();
  expect(
    await screen.findByRole('button', {
      name: /Add Solar/,
    }),
  ).toBeDisabled();
  expect(
    screen.queryByRole('button', {
      name: /Add all/,
    }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: /Add .*on page/,
    }),
  ).toBeNull();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});

it('counts the whole collection even when some matches are already handpicked or excluded here', async () => {
  const catalog = picks([
    'Solar',
    'Moon',
  ]);
  catalog.data.selectionMode = 'Builder';
  catalog.data.availableCount = 1800;
  api.listLibraryPicks.mockResolvedValue(catalog);
  open('&tab=picks&from=sources&create=1&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,800 matching',
    }),
  );
  await screen.findByText('1,842 selected · Dynamic');
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Solar/,
    }),
  );
  await screen.findByText('1,841 selected · Dynamic');
  expect(api.previewGameSelection).toHaveBeenCalledTimes(1);
  expect(api.previewGameSelection.mock.calls[0][0].body.selection.source).toBeDefined();
  expect(screen.getByText(/1,800 available here/)).toBeVisible();
});

const emptyBasket = {
  libraryId: null,
  revision: 'empty',
  observationId: 'live',
  selected: 0,
  outside: 0,
  excluded: 0,
  checkedIds: [],
  games: {
    items: [],
  },
};
const activeBasket = {
  ...emptyBasket,
  revision: 'picks',
  libraryId: 'home',
  libraryName: 'Household',
  selected: 220,
  excluded: 2,
  outside: 219,
  checkedIds: [
    'a',
  ],
};
function liveMocks() {
  api.inspectLiveSelection.mockResolvedValue({
    data: emptyBasket,
  });
  api.editLiveSelection.mockResolvedValue({
    data: {
      revision: 'changed',
    },
  });
}
it('selects a bounded page and confirms replacing it with an observed query without matching IDs', async () => {
  liveMocks();
  api.inspectLiveSelection
    .mockResolvedValueOnce({
      data: emptyBasket,
    })
    .mockResolvedValue({
      data: {
        ...activeBasket,
        selected: 1,
        outside: 0,
        excluded: 0,
      },
    });
  open('&genre=Racing', 'admin');
  const page = await screen.findByRole('button', {
    name: 'Select game 1',
  });
  await waitFor(() => expect(page).toBeEnabled());
  fireEvent.click(page);
  await waitFor(() =>
    expect(api.editLiveSelection).toHaveBeenCalledWith({
      headers: {
        'If-Match': '"empty"',
      },
      body: {
        action: 'Include',
        libraryId: 'home',
        observationId: 'live',
        definition: {
          version: 1,
          order: 'Name',
          genre: 'Racing',
        },
        replace: false,
        titleIds: [
          'a',
        ],
      },
    }),
  );
  const all = screen.getByRole('button', {
    name: 'Select all 222 matches',
  });
  await waitFor(() =>
    expect(
      screen.getByRole('checkbox', {
        name: /Select G00001/,
      }),
    ).toBeChecked(),
  );
  await waitFor(() => expect(all).toBeEnabled());
  fireEvent.click(all);
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(api.editLiveSelection).toHaveBeenCalledTimes(1);
  fireEvent.click(all);
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Replace selection',
    }),
  );
  await waitFor(() =>
    expect(api.editLiveSelection).toHaveBeenLastCalledWith({
      headers: {
        'If-Match': '"picks"',
      },
      body: {
        action: 'All',
        libraryId: 'home',
        observationId: 'live',
        definition: {
          version: 1,
          order: 'Name',
          genre: 'Racing',
        },
        replace: true,
      },
    }),
  );
});
it('reviews all outside matches before trimming and rejects a stale edit without resubmission', async () => {
  liveMocks();
  api.inspectLiveSelection.mockResolvedValue({
    data: activeBasket,
  });
  api.editLiveSelection.mockResolvedValue({
    error: {
      errorCode: 'Libraries.PreconditionFailed',
    },
  });
  open('&find=G00100', 'admin');
  fireEvent.click(
    await screen.findByRole('button', {
      name: '219 outside these filters',
    }),
  );
  await waitFor(() =>
    expect(api.inspectLiveSelection.mock.lastCall?.[0].query).toMatchObject({
      query: 'G00100',
      section: 'Outside',
      limit: 24,
    }),
  );
  const trim = 'Keep 1 matching game · remove 219';
  fireEvent.click(
    screen.getByRole('button', {
      name: trim,
    }),
  );
  expect(api.editLiveSelection).not.toHaveBeenCalled();
  const dialog = within(
    await screen.findByRole('dialog', {
      name: 'Keep only these matches?',
    }),
  );
  expect(dialog.getByText(/219 outside these filters/)).toBeVisible();
  fireEvent.click(
    dialog.getByRole('button', {
      name: trim,
    }),
  );
  expect(await screen.findByText(/changed or expired/)).toBeVisible();
  expect(api.editLiveSelection).toHaveBeenCalledTimes(1);
  expect(api.editLiveSelection.mock.calls[0][0].body.action).toBe('KeepMatching');
});

it('does not reopen review when an exclusion finishes after dismissal', async () => {
  liveMocks();
  const receipt = Promise.withResolvers<unknown>();
  api.editLiveSelection.mockReturnValue(receipt.promise);
  const basket = {
    ...activeBasket,
    games: {
      items: [
        {
          title: {
            id: 'a',
            name: 'G00001',
            platformName: 'SNES',
          },
          position: 1,
          outside: false,
        },
      ],
    },
  };
  api.inspectLiveSelection.mockResolvedValue({
    data: basket,
  });
  open('', 'admin');
  const review = await screen.findByRole('button', {
    name: 'Review selection, 220 selected',
  });
  fireEvent.click(review);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Exclude G00001',
    }),
  );
  await waitFor(() => expect(api.editLiveSelection).toHaveBeenCalledTimes(1));
  fireEvent.keyDown(screen.getByRole('dialog'), {
    key: 'Escape',
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  api.inspectLiveSelection.mockResolvedValue({
    data: {
      ...basket,
      selected: 219,
      revision: 'next',
      checkedIds: [],
    },
  });
  await act(async () =>
    receipt.resolve({
      data: {
        revision: 'next',
      },
    }),
  );
  expect(
    await screen.findByRole('button', {
      name: 'Review selection, 219 selected',
    }),
  ).toBeVisible();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('opens the shared Add to flow from Live using the captured rule and basket revision', async () => {
  liveMocks();
  api.inspectLiveSelection.mockResolvedValue({
    data: {
      ...activeBasket,
      dynamicScope: {
        systemKey: 'snes',
        genre: 'Racing',
      },
    },
  });
  api.previewGameSelection.mockResolvedValue({
    data: {
      catalog: {
        destination: 'Racers',
        catalogOnly: 1,
        alreadyPicked: 0,
        automatic: 0,
        blocked: 0,
      },
      addCount: 221,
      removeCount: 0,
      savedSkips: 2,
      reviewKey: 'checked',
      audiences: [],
      items: {
        items: [
          {
            id: 'other',
            name: 'Night shift',
            system: {
              key: 'snes',
            },
            ruleAction: 'CatalogOnly',
          },
        ],
      },
    },
  });
  api.applyGameSelection.mockResolvedValue({
    data: {
      sourceCollectionId: 'racers',
      pickedCount: 221,
    },
  });
  open('&find=Solar', 'admin');
  const add = await screen.findByRole('button', {
    name: 'Add to…',
  });
  await waitFor(() => expect(add).toBeEnabled());
  expect(screen.queryByText('Save view')).toBeNull();
  fireEvent.click(add);
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.queryByText(/Make a library exception/)).toBeNull();
  fireEvent.click(await dialog.findByText('New collection'));
  expect(dialog.getByText(/Follow SNES · Racing across the full catalog/)).toBeVisible();
  fireEvent.change(dialog.getByLabelText(/Collection name/), {
    target: {
      value: 'Racers',
    },
  });
  fireEvent.click(dialog.getByText('Dynamic · Update automatically'));
  fireEvent.click(dialog.getByText('Review collection'));
  expect(await dialog.findByText('1 game outside Household')).toBeVisible();
  expect(dialog.getByText(/Outside this library/)).toBeVisible();
  const batch = api.previewGameSelection.mock.calls.at(-1)?.[0].body.catalog;
  expect(batch).toMatchObject({
    target: 'Collection',
    titles: [],
    except: [],
    live: {
      libraryId: 'home',
      version: 'picks',
    },
    create: {
      behavior: 'Smart',
      keepUpdated: true,
      name: 'Racers',
    },
  });
  expect(batch.scope).toBeUndefined();
  expect(batch.matchKey).toBeUndefined();
  api.inspectLiveSelection.mockResolvedValue({
    data: emptyBasket,
  });
  fireEvent.click(dialog.getByText('Create collection'));
  await waitFor(() =>
    expect(api.applyGameSelection).toHaveBeenCalledWith({
      body: {
        selection: null,
        reviewKey: 'checked',
        catalog: batch,
      },
    }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole('button', {
        name: 'Add to…',
      }),
    ).toBeNull(),
  );
});

it('keeps a manual Live basket on cancel and only offers Curated creation', async () => {
  liveMocks();
  api.inspectLiveSelection.mockResolvedValue({
    data: {
      ...activeBasket,
      dynamicUnavailableReason: 'Choose Select all matches to make a Dynamic collection.',
    },
  });
  open('', 'admin');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add to…',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.click(await dialog.findByText('New collection'));
  expect(dialog.getByText('Curated · Add once')).toBeVisible();
  expect(dialog.queryByText(/Dynamic · Update/)).toBeNull();
  expect(dialog.getByText(/Select all matches/)).toBeVisible();
  fireEvent.click(dialog.getByText('Change destination'));
  expect(await dialog.findByLabelText('Search collections')).toBeVisible();
  fireEvent.keyDown(document.body, {
    key: 'Escape',
    code: 'Escape',
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    screen.getByRole('button', {
      name: 'Review selection, 220 selected',
    }),
  ).toBeEnabled();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  expect(api.editLiveSelection).not.toHaveBeenCalled();
});

it('offers one confirmed replacement when the only match is already selected', async () => {
  liveMocks();
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 1,
    },
  });
  api.inspectLiveSelection.mockResolvedValue({
    data: activeBasket,
  });
  open('&find=G00001', 'admin');
  const replace = await screen.findByRole('button', {
    name: 'Replace with 1 match',
  });
  await waitFor(() => expect(replace).toBeEnabled());
  expect(
    screen.getByRole('checkbox', {
      name: /Select G00001/,
    }),
  ).toBeChecked();
  expect(
    screen.queryByRole('button', {
      name: /^(Selected game 1|Select 1 match|Add 1 match)$/,
    }),
  ).toBeNull();
  expect(screen.getByLabelText('Clear selection')).toAppearBefore(
    screen.getByRole('button', {
      name: 'Add to…',
    }),
  );
  fireEvent.click(replace);
  const dialog = within(await screen.findByRole('dialog'));
  expect(api.editLiveSelection).not.toHaveBeenCalled();
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Replace selection',
    }),
  );
  await waitFor(() => expect(api.editLiveSelection).toHaveBeenCalledOnce());
  expect(api.editLiveSelection.mock.calls[0][0].body).toMatchObject({
    action: 'All',
    definition: {
      query: 'G00001',
    },
    replace: true,
  });
});
it('can append the only unselected match without replacing earlier picks', async () => {
  liveMocks();
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 1,
    },
  });
  api.inspectLiveSelection.mockResolvedValue({
    data: {
      ...activeBasket,
      checkedIds: [],
      outside: 220,
    },
  });
  open('&find=G00001', 'admin');
  const append = await screen.findByRole('button', {
    name: 'Add 1 match',
  });
  await waitFor(() => expect(append).toBeEnabled());
  fireEvent.click(append);
  await waitFor(() => expect(api.editLiveSelection).toHaveBeenCalledOnce());
  expect(api.editLiveSelection.mock.calls[0][0].body).toMatchObject({
    action: 'Include',
    titleIds: [
      'a',
    ],
    replace: false,
  });
});
it('captures the filter even when all Live matches fit on the first page', async () => {
  liveMocks();
  api.countLibraryTitles.mockResolvedValue({
    data: {
      observationId: 'live',
      count: 1,
    },
  });
  open('&genre=Racing', 'admin');
  const select = await screen.findByRole('button', {
    name: 'Select 1 match',
  });
  await waitFor(() => expect(select).toBeEnabled());
  expect(
    screen.queryByRole('button', {
      name: 'Select game 1',
    }),
  ).toBeNull();
  fireEvent.click(select);
  await waitFor(() => expect(api.editLiveSelection).toHaveBeenCalledOnce());
  const { body } = api.editLiveSelection.mock.calls[0][0];
  expect(body).toMatchObject({
    action: 'All',
    definition: {
      genre: 'Racing',
    },
    replace: false,
  });
  expect(body.titleIds).toBeUndefined();
});
