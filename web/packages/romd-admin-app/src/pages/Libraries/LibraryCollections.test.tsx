import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { LibraryCollections } from './LibraryCollections';
import { LibraryExceptions } from './LibraryExceptions';
import { LibraryPublishDialog } from './LibraryPublishDialog';

const api = vi.hoisted(() => ({
  getLibrarySetup: vi.fn(),
  updateLibrarySetup: vi.fn(),
  listLibraryAttachments: vi.fn(),
  getLibraryPreviewStats: vi.fn(),
  listCollections: vi.fn(),
  listLibraryPicks: vi.fn(),
  previewGameSelection: vi.fn(),
  applyGameSelection: vi.fn(),
  reviewLibraryPublication: vi.fn(),
  materializeLibrary: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  ...api,
}));
const layout = [
  {
    collectionId: 'a',
    isFeatured: true,
  },
  {
    collectionId: 'b',
    isFeatured: false,
  },
];
const setup = {
  revision: 'fresh',
  configuration: {
    titleSelectionMode: 'Builder',
    sourceCollectionIds: [
      'b',
    ],
    shelves: layout,
  },
};
const rows = layout.map((item, i) => ({
  ...item,
  name: i ? 'Co-op' : 'Racing',
  totalCount: 12,
  draftCount: 10,
  liveCount: 9,
}));
const crossing = {
  id: 'moon',
  name: 'Moon Cup',
  reasons: [
    'ContentRating',
  ],
  minimumAge: 12,
  maximumAge: 7,
};
const title = {
  id: 'moon',
  name: 'Moon Cup',
  system: {
    name: 'SNES',
  },
  isPicked: false,
  isExcluded: false,
};
const picks = (game = title) => ({
  data: {
    name: 'Family',
    revision: 'r1',
    titles: finalPage([
      game,
    ]),
    matchCount: 1,
  },
});
const button = (name: string | RegExp) =>
  screen.getByRole('button', {
    name,
  });
function arrange() {
  render(
    <LibraryCollections
      libraryId="family"
      libraryName="Family"
      sourceIds={[
        'b',
        'c',
        'd',
      ]}
    />,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  api.listLibraryAttachments.mockResolvedValue({
    data: rows,
  });
  api.getLibraryPreviewStats.mockResolvedValue({
    data: {
      collections: rows,
      observationId: 'o1',
    },
  });
  api.getLibrarySetup.mockResolvedValue({
    data: setup,
  });
  api.updateLibrarySetup.mockImplementation(async ({ body }) => ({
    data: {
      ...setup,
      configuration: body,
    },
  }));
  api.listCollections.mockResolvedValue({
    data: finalPage([
      {
        id: 'c',
        name: 'Puzzle',
        behavior: 'Smart',
      },
      {
        id: 'd',
        name: 'Arcade',
      },
    ]),
  });
  api.listLibraryPicks.mockResolvedValue(picks());
  api.previewGameSelection.mockResolvedValue({
    data: {
      reviewKey: 'check',
      audiences: [
        {
          id: 'family',
          draftGains: 1,
          outcomes: [
            {
              reason: 'NewlyIncluded',
            },
          ],
          exceptions: [
            crossing,
          ],
        },
      ],
    },
  });
  api.applyGameSelection.mockResolvedValue({
    data: {
      revision: 'r2',
    },
  });
});
it('previews Home with populated featured shelves and detaches only the local shelf', async () => {
  arrange();
  expect(await screen.findByText('1. Racing')).toBeVisible();
  expect(
    screen.getByRole('link', {
      name: 'Preview Racing in Draft, 10 of 12',
    }),
  ).toBeVisible();
  fireEvent.click(button('Detach Racing'));
  await waitFor(() =>
    expect(api.updateLibrarySetup).toHaveBeenCalledWith({
      path: {
        libraryId: 'family',
      },
      headers: {
        'If-Match': '"fresh"',
      },
      body: {
        ...setup.configuration,
        shelves: [
          layout[1],
        ],
      },
    }),
  );
});
it('moves a shelf to an exact position without changing which is featured', async () => {
  arrange();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Move Co-op to position',
    }),
  );
  fireEvent.change(screen.getByLabelText('Position for Co-op'), {
    target: {
      value: '1',
    },
  });
  fireEvent.click(button('Move shelf'));
  await waitFor(() => expect(api.updateLibrarySetup).toHaveBeenCalled());
  expect(api.updateLibrarySetup.mock.calls[0][0].body.shelves).toEqual(
    [
      ...layout,
    ].reverse(),
  );
});
it('keeps mixed additions unfeatured and asks about a Dynamic shelf first', async () => {
  arrange();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Show all 2 as shelves',
    }),
  );
  expect(within(await screen.findByRole('dialog')).getByText('Puzzle')).toBeVisible();
  expect(api.updateLibrarySetup).not.toHaveBeenCalled();
  fireEvent.click(button('Attach 2 shelves'));
  await waitFor(() => expect(api.updateLibrarySetup).toHaveBeenCalled());
  expect(api.updateLibrarySetup.mock.calls[0][0].body.shelves).toMatchObject([
    ...layout,
    {
      collectionId: 'c',
      isFeatured: false,
    },
    {
      collectionId: 'd',
      isFeatured: false,
    },
  ]);
});
it('preserves a shelf another editor added when undoing a later append', async () => {
  const other = {
    collectionId: 'other',
    isFeatured: false,
  };
  const before = [
    ...layout,
    other,
  ];
  const after = [
    ...before,
    {
      collectionId: 'd',
      isFeatured: false,
    },
  ];
  api.getLibrarySetup
    .mockResolvedValueOnce({
      data: {
        ...setup,
        configuration: {
          shelves: before,
        },
      },
    })
    .mockResolvedValue({
      data: {
        ...setup,
        configuration: {
          shelves: after,
        },
      },
    });
  arrange();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Show Arcade as a shelf',
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Undo',
    }),
  );
  await waitFor(() => expect(api.updateLibrarySetup).toHaveBeenCalledTimes(2));
  expect(api.updateLibrarySetup.mock.calls[0][0].body.shelves).toEqual(after);
  expect(api.updateLibrarySetup.mock.calls[1][0].body.shelves).toEqual(before);
});

it('rejects an order change between seeing the layout and saving it', async () => {
  api.getLibrarySetup.mockResolvedValue({
    data: {
      ...setup,
      configuration: {
        shelves: [
          ...layout,
        ].reverse(),
      },
    },
  });
  arrange();
  await screen.findByText('1. Racing');
  fireEvent.click(button('Move Racing down'));
  expect(await screen.findByText(/shelf order or featured settings changed/)).toBeVisible();
  expect(api.updateLibrarySetup).not.toHaveBeenCalled();
});
it('keeps placement blocked when counts and saved layout disagree', async () => {
  api.getLibraryPreviewStats.mockResolvedValue({
    data: {
      collections: [],
      observationId: 'o1',
    },
  });
  arrange();
  expect(await screen.findByText('Collection placement changed')).toBeVisible();
  expect(button('Add shelf only…')).toBeDisabled();
});
it('keeps the last layout and reports a lost race with another editor', async () => {
  api.updateLibrarySetup.mockResolvedValue({
    error: {
      detail: 'This draft changed.',
    },
  });
  arrange();
  await screen.findByText('1. Racing');
  fireEvent.click(screen.getAllByLabelText('Featured shelf')[0]);
  expect(await screen.findByText(/This draft changed/)).toBeVisible();
  expect(screen.queryByText('Draft saved')).toBeNull();
  expect(screen.getAllByLabelText('Featured shelf')[0]).toBeChecked();
});
it('reviews a named game and the rating it crosses before allowing it', async () => {
  render(<LibraryExceptions libraryId="family" />, {
    routerOptions: {
      initialEntries: [
        '/libraries/family?tab=exceptions&choiceGame=moon',
      ],
    },
  });
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Allow',
    }),
  );
  expect(api.listLibraryPicks.mock.calls[0][0].query).toMatchObject({
    scope: 'Inspect',
    titleId: 'moon',
  });
  await screen.findByText(/Rated 12\+.*limit is 7/);
  expect(api.applyGameSelection).not.toHaveBeenCalled();
  fireEvent.click(button('Allow in Family'));
  await waitFor(() =>
    expect(api.applyGameSelection).toHaveBeenCalledWith({
      body: {
        selection: {
          target: 'Library',
          targetId: 'family',
          revision: 'r1',
          add: [
            'moon',
          ],
          remove: [],
          filters: [],
          except: [],
        },
        reviewKey: 'check',
      },
    }),
  );
  expect(await screen.findByText('Moon Cup · Allowed in draft')).toBeVisible();
});
it.each([
  [
    true,
    false,
    'release',
  ],
  [
    false,
    true,
    'clearExclusion',
  ],
] as const)('returns a game to library rules with the reviewed %s / %s decision', async (isPicked, isExcluded, key) => {
  api.listLibraryPicks.mockResolvedValue(
    picks({
      ...title,
      isPicked,
      isExcluded,
    }),
  );
  render(<LibraryExceptions libraryId="family" />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Use library rules',
    }),
  );
  const modal = within(await screen.findByRole('dialog'));
  await modal.findByText('Enters the draft');
  fireEvent.click(
    modal.getByRole('button', {
      name: 'Use library rules',
    }),
  );
  await waitFor(() => expect(api.applyGameSelection).toHaveBeenCalled());
  expect(api.applyGameSelection.mock.calls[0][0].body.selection.rules[key]).toEqual([
    'moon',
  ]);
});
it('describes the first publication of one owned game on a new shelf', async () => {
  api.reviewLibraryPublication.mockResolvedValue({
    data: {
      revision: 'latest',
      observationId: 'o1',
      checkedAt: '2026-12-31',
      projectedGames: 1,
      assignedAccounts: 0,
      addedGames: 1,
      removedGames: 0,
      addedExamples: [],
      removedExamples: [],
      shelvesEmptied: 0,
      shelfChanges: [
        {
          collectionId: 'a',
          name: 'Racing',
          change: 'Added',
          liveCount: 0,
          draftCount: 1,
          draftPosition: 1,
          draftFeatured: true,
        },
      ],
    },
  });
  render(
    <LibraryPublishDialog
      libraryName="Family"
      libraryId="family"
      action="Publish"
      close={vi.fn()}
      accepted={vi.fn()}
    />,
  );
  expect(await screen.findByText('1 owned game in the first publication')).toBeVisible();
  expect(screen.getByText('0 → 1 game · Position 1 · Featured on Home')).toBeVisible();
});

it('publishes shelf differences with zero game delta and binds confirmation to the review', async () => {
  const accepted = vi.fn();
  api.reviewLibraryPublication.mockResolvedValue({
    data: {
      revision: 'latest',
      observationId: 'o1',
      publishedAt: '2026-12-30',
      checkedAt: '2026-12-31',
      publishedGames: 10,
      projectedGames: 10,
      assignedAccounts: 2,
      addedGames: 0,
      removedGames: 0,
      addedExamples: [],
      removedExamples: [],
      shelvesEmptied: 0,
      exceptions: [
        crossing,
      ],
      exceptionReviewId: 'match',
      shelfChanges: [
        {
          collectionId: 'a',
          name: 'Racing',
          change: 'Updated',
          liveCount: 8,
          draftCount: 8,
          featuredChanged: true,
          draftFeatured: true,
          liveFeatured: false,
        },
      ],
    },
  });
  api.materializeLibrary.mockResolvedValue({
    data: {
      jobId: 'job',
    },
  });
  render(
    <LibraryPublishDialog
      libraryName="Family"
      libraryId="family"
      action="Publish"
      close={vi.fn()}
      accepted={accepted}
    />,
  );
  expect(await screen.findByText('No change to game access')).toBeVisible();
  expect(screen.getByText(/Featured on Home/)).toBeVisible();
  expect(button('Publish')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Allow these exceptions for everyone assigned to Family'));
  fireEvent.click(button('Publish'));
  await waitFor(() =>
    expect(api.materializeLibrary).toHaveBeenCalledWith({
      path: {
        libraryId: 'family',
      },
      query: {
        reviewedRevision: 'latest',
        exceptionReviewId: 'match',
      },
    }),
  );
  await waitFor(() => expect(accepted).toHaveBeenCalledWith('job'));
});
