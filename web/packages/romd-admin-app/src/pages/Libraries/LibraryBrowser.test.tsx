import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { LibraryWorkspace } from './LibraryWorkspace';

const api = vi.hoisted(() => ({
  browseLibraryTitles: vi.fn(),
  countLibraryTitles: vi.fn(),
  listLibraryPicks: vi.fn(),
  applyGameSelection: vi.fn(),
  previewGameSelection: vi.fn(),
  getTitle: vi.fn(),
  getLibrary: vi.fn(),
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
vi.mock('../../hooks/api/useLibraryExperience', () => ({
  useLibraryAttachments: () => ({
    data: [
      {
        collectionId: 'night',
        name: 'Family Night',
        visibleCount: 128,
        isFeatured: true,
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
function open(search = '') {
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
          `/libraries/home?q=House&status=unpublished${search}`,
        ],
      },
    },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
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
  expect(
    screen
      .getByRole('link', {
        name: 'Audience limits',
      })
      .getAttribute('href'),
  ).toContain('tab=limits');
  expect(
    screen
      .getByRole('link', {
        name: 'Add collection',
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
        name: 'Audience limits',
      })
      .getAttribute('href'),
  ).toContain('layout=list');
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
  expect(
    await screen.findByRole('link', {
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
      name: /Open shared Selection/,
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
it('stages a library-only exclusion, switches sources and undoes without loading the library editor', async () => {
  api.listLibraryPicks.mockResolvedValue(savedSources());
  open('&tab=sources&choice=Selected');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Exclude G00001 from Household only',
    }),
  );
  await waitFor(() => expect(api.previewGameSelection).toHaveBeenCalled());
  expect(api.previewGameSelection.mock.calls[0][0].body.selection).toMatchObject({
    target: 'Library',
    targetId: 'home',
    rules: {
      exclude: [
        'a',
      ],
    },
    remove: [],
  });
  fireEvent.click(
    screen.getByRole('button', {
      name: /SNES racers 223/,
    }),
  );
  expect(
    await screen.findByRole('link', {
      name: 'Open shared Selection',
    }),
  ).toHaveAttribute('href', '/collections/snes?tab=selection');
  expect(api.listLibraryPicks.mock.calls.at(-1)[0].query).toMatchObject({
    scope: 'Source',
    sourceId: 'snes',
    limit: 24,
  });
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Undo change to G00001',
    }),
  );
  expect(
    screen.queryByRole('button', {
      name: 'Review changes',
    }),
  ).toBeNull();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  expect(api.getLibrary).not.toHaveBeenCalled();
});
it('opens a filtered handpick link to a bounded catalog and reviews only edits across filters and pages', async () => {
  api.listLibraryPicks.mockImplementation(({ query }) => {
    if (query.scope === 'Picked')
      return picks(
        [
          'Echo',
        ],
        true,
      );
    if (query.query)
      return picks([
        'Dune',
      ]);
    return query.cursor
      ? picks([
          'River',
        ])
      : picks(
          [
            'Solar',
            'Moon',
          ],
          false,
          'next',
        );
  });
  api.applyGameSelection.mockResolvedValue({
    data: {
      pickedCount: 30001,
      revision: 'draft-4',
    },
  });
  open('&tab=picks&systemKey=snes&genre=Racing');
  expect(
    await screen.findByRole('button', {
      name: /Add Solar/,
    }),
  ).toBeVisible();
  expect(api.listLibraryPicks.mock.calls[0][0].query).toMatchObject({
    scope: 'Available',
    limit: 24,
    systemKey: 'snes',
    genre: 'Racing',
  });
  expect(
    screen
      .getByRole('link', {
        name: 'Back to Live',
      })
      .getAttribute('href'),
  ).toContain('tab=browse&systemKey=snes&genre=Racing');
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Add 2 on page',
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Moon/,
    }),
  );
  fireEvent.click(
    screen.getAllByRole('button', {
      name: 'Next page',
    })[0],
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add River/,
    }),
  );
  fireEvent.change(
    screen.getByRole('textbox', {
      name: 'Search games',
    }),
    {
      target: {
        value: 'Dune',
      },
    },
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add Dune/,
    }),
  );
  expect(api.listLibraryPicks.mock.calls.at(-1)?.[0].query.cursor).toBeUndefined();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Clear filters',
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Handpicked/,
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Remove Echo/,
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review changes',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText('3 to add · 1 to remove')).toBeVisible();
  fireEvent.click(
    await dialog.findByRole('button', {
      name: 'Undo change to River',
    }),
  );
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  await dialog.findByText('Dune');
  fireEvent.click(
    await dialog.findByRole('button', {
      name: 'Save to draft',
    }),
  );
  expect(await screen.findByText(/Draft saved · 30,001 handpicked/)).toBeVisible();
  expect(api.applyGameSelection).toHaveBeenCalledWith({
    body: {
      reviewKey: 'checked',
      selection: {
        target: 'Library',
        targetId: 'home',
        revision: 'draft-3',
        filters: [],
        except: [],
        add: [
          'Solar',
          'Dune',
        ],
        remove: [
          'Echo',
        ],
      },
    },
  });
  expect(api.getLibrary).not.toHaveBeenCalled();
  expect(api.previewLibraryConfiguration).not.toHaveBeenCalled();
  expect(api.getTitle).not.toHaveBeenCalled();
});

it.each([
  'IncludeOnly',
  'Rules',
])('offers one-time picks from the %s library URL without creating a library rule', async (mode) => {
  const catalog = picks([
    'Solar',
    'Moon',
  ]);
  catalog.data.selectionMode = mode;
  api.listLibraryPicks.mockResolvedValue(catalog);
  api.applyGameSelection.mockResolvedValue({
    data: {
      pickedCount: 31841,
    },
  });
  open('&tab=picks&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 to add');
  expect(screen.queryByText('Keep updated')).toBeNull();
  expect(screen.getByText(/Use a Dynamic collection to follow future matches/)).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Solar/,
    }),
  );
  await screen.findByText('1,841 to add');
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review changes',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(
    await dialog.findByRole('button', {
      name: /Above rating limit/,
    }),
  ).toBeVisible();
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Save to draft',
    }),
  );
  await screen.findByText(/Draft saved/);
  const approved = api.applyGameSelection.mock.calls[0][0].body;
  expect(approved).toMatchObject({
    reviewKey: 'checked',
    selection: {
      target: 'Library',
      filters: [
        {
          systemKey: 'snes',
        },
      ],
      except: [
        'Solar',
      ],
      add: [],
      remove: [],
    },
  });
  expect(approved.selection.filters[0].keepUpdated).toBeUndefined();
  expect(approved.selection.source).toBeUndefined();
});

it('does not offer a standing filter for an empty legacy library result', async () => {
  const empty = picks([], true);
  empty.data.matchCount = 0;
  api.listLibraryPicks.mockResolvedValue(empty);
  open('&tab=picks&systemKey=snes');
  await screen.findByText('No games match these filters');
  expect(
    screen.queryByRole('button', {
      name: 'Follow future matches',
    }),
  ).toBeNull();
  expect(api.previewGameSelection).not.toHaveBeenCalled();
});

it('can follow future matches in a new collection even before any games are available', async () => {
  setupBuilder();
  const empty = picks([], true);
  empty.data.matchCount = 0;
  empty.data.selectionMode = 'Builder';
  api.listLibraryPicks.mockResolvedValue(empty);
  open('&tab=picks&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Follow future matches',
    }),
  );
  expect(
    screen.getByRole('radio', {
      name: 'Keep updated',
    }),
  ).toBeChecked();
  expect(
    screen.getByRole('radio', {
      name: 'Add once',
    }),
  ).toBeDisabled();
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

it('keeps Add once local and reviews a named collection with its exceptions before creating it', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 to add');
  expect(
    screen.getByRole('radio', {
      name: 'Add once',
    }),
  ).toBeChecked();
  expect(screen.queryByLabelText(/Collection name/)).toBeNull();
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Solar/,
    }),
  );
  fireEvent.click(screen.getByText('Keep updated'));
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

it('keeps a title or alias search local even when entering through Create collection', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&create=1&find=Highway');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 to add');
  expect(screen.getByText(/Title searches can only be added once/)).toBeVisible();
  expect(screen.queryByText('Keep updated')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review changes',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/These picks will stay in this library/)).toBeVisible();
  expect(
    dialog.getByRole('button', {
      name: 'Save to draft',
    }),
  ).toBeVisible();
  const selection = api.previewGameSelection.mock.calls.at(-1)?.[0].body.selection;
  expect(selection.source).toBeUndefined();
  expect(selection.filters[0].keepUpdated).toBeFalsy();
  expect(selection.filters[0].query).toBe('Highway');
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

it('undoes an overlapping local handpick without creating a shared skip', async () => {
  setupBuilder();
  open('&tab=picks&from=sources&create=1&systemKey=snes');
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add Solar/,
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 in filters · 1 local');
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review collection',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('1 handpick added only to this library')).toBeVisible();
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Undo change to Solar',
    }),
  );
  await waitFor(() =>
    expect(
      api.previewGameSelection.mock.calls.filter(([request]) => request.body.review).at(-1)?.[0]
        .body,
    ).toMatchObject({
      review: true,
      selection: {
        add: [],
        except: [],
        source: {
          behavior: 'Smart',
        },
      },
    }),
  );
  expect(await dialog.findByText(/1,842 games in collection · 0 skipped/)).toBeVisible();
  expect(dialog.queryByText(/handpick added only/)).toBeNull();
});

it('captures a whole system, skips and restores games and saves only the reviewed filter and exceptions', async () => {
  api.listLibraryPicks.mockResolvedValue(
    picks([
      'Solar',
      'Moon',
    ]),
  );
  api.applyGameSelection.mockResolvedValue({
    data: {
      pickedCount: 31841,
    },
  });
  open('&tab=picks&systemKey=snes&from=sources');
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Add all 1,842 matching',
    }),
  );
  await screen.findByText('1,842 to add');
  expect(screen.queryByText('Keep updated')).toBeNull();
  expect(screen.getByText(/Use a Dynamic collection to follow future matches/)).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo Solar/,
    }),
  );
  await screen.findByText('1,841 to add');
  fireEvent.click(
    screen.getByRole('button', {
      name: '1 skipped',
    }),
  );
  const exceptions = within(await screen.findByRole('dialog'));
  fireEvent.click(
    exceptions.getByRole('button', {
      name: 'Restore',
    }),
  );
  await screen.findByText('1,842 to add');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review changes',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  expect(
    await dialog.findByText(/Allows ratings up to 10\+ · Unrated held for review/),
  ).toBeVisible();
  fireEvent.click(
    await dialog.findByRole('button', {
      name: /Above rating limit/,
    }),
  );
  await waitFor(() =>
    expect(api.previewGameSelection.mock.calls.at(-1)?.[0].body).toMatchObject({
      audienceId: 'home',
      outcome: 'ContentRating',
    }),
  );
  fireEvent.click(
    await dialog.findByRole('button', {
      name: 'Undo change to Moon',
    }),
  );
  await dialog.findByText('Solar');
  fireEvent.click(
    dialog.getByRole('button', {
      name: 'Save to draft',
    }),
  );
  await screen.findByText(/Draft saved/);
  expect(api.applyGameSelection).toHaveBeenCalledWith({
    body: {
      reviewKey: 'checked',
      selection: {
        target: 'Library',
        targetId: 'home',
        revision: 'draft-3',
        add: [],
        remove: [],
        except: [
          'Moon',
        ],
        filters: [
          {
            matchKey: 'capture',
            query: null,
            systemKey: 'snes',
            genre: null,
            localFilesOnly: false,
          },
        ],
      },
    },
  });
});

it('preserves the basket on a stale draft and requires an explicit reload', async () => {
  const original = picks([
    'Copper',
  ]);
  const updated = picks([
    'Copper',
  ]);
  updated.data.revision = 'draft-4';
  api.listLibraryPicks.mockResolvedValueOnce(original).mockResolvedValue(updated);
  api.applyGameSelection.mockResolvedValue({
    error: {
      detail: 'The selection or audience changed. Review again before saving.',
    },
    response: {
      status: 409,
    },
  });
  open('&tab=picks');
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Add Copper/,
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Review changes',
    }),
  );
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByText('Copper');
  fireEvent.click(
    await dialog.findByRole('button', {
      name: 'Save to draft',
    }),
  );
  const discard = await dialog.findByRole('button', {
    name: 'Discard and reload',
  });
  expect(dialog.getByText('Copper')).toBeVisible();
  expect(
    dialog.queryByRole('button', {
      name: 'Save to draft',
    }),
  ).toBeNull();
  fireEvent.click(discard);
  expect(
    await screen.findByRole('button', {
      name: /Add Copper/,
    }),
  ).toBeVisible();
  expect(api.applyGameSelection).toHaveBeenCalledOnce();
});

it('opens Manage picks on the saved selection and keeps individual exclusions out of page additions', async () => {
  api.listLibraryPicks.mockImplementation(({ query }) => {
    if (query.scope === 'Picked')
      return picks(
        [
          'Moon',
        ],
        true,
      );
    const catalog = picks([
      'Echo',
      'Sun',
      'Moon',
    ]);
    Object.assign(catalog.data.titles.items[1], {
      isExcluded: true,
    });
    Object.assign(catalog.data.titles.items[2], {
      isPicked: true,
    });
    return catalog;
  });
  open('&tab=picks&from=games&picks=selected');
  expect(
    await screen.findByRole('button', {
      name: /Remove Moon/,
    }),
  ).toBeVisible();
  expect(api.listLibraryPicks.mock.calls[0][0].query.scope).toBe('Picked');
  const back = screen
    .getByRole('link', {
      name: 'Back to game access',
    })
    .getAttribute('href');
  expect(back).toContain('tab=games');
  expect(back).not.toContain('picks=');
  fireEvent.click(
    screen.getByRole('button', {
      name: 'All games',
    }),
  );
  expect(
    await screen.findByRole('button', {
      name: /Excluded Sun/,
    }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Add 1 on page',
    }),
  );
  expect(
    screen.getByRole('button', {
      name: /Undo Echo/,
    }),
  ).toBeVisible();
  expect(
    screen.getByRole('button', {
      name: /Remove Moon/,
    }),
  ).toBeVisible();
  expect(screen.getByText('1 to add')).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Clear page additions',
    }),
  );
  expect(
    screen.queryByRole('button', {
      name: 'Review changes',
    }),
  ).toBeNull();
  expect(api.applyGameSelection).not.toHaveBeenCalled();
});
