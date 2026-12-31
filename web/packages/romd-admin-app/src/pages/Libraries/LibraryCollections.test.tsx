import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { LibraryExceptions } from './LibraryExceptions';
import { LibraryPublishDialog } from './LibraryPublishDialog';

const api = vi.hoisted(() => ({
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
beforeEach(() => {
  vi.resetAllMocks();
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
