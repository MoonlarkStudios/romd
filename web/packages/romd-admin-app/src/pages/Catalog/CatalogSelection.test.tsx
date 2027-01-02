import type { CatalogTitle } from '@romd/admin-api-client';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import type { BulkAddTo } from '../Libraries/BulkAddTo';
import { TitlesLens } from './TitlesLens';
import { useCatalogFilters } from './useCatalogFilters';

const api = vi.hoisted(() => ({
  listAdminSystems: vi.fn(),
  listCatalogTitles: vi.fn(),
  getCatalogStats: vi.fn(),
  captureCatalogGames: vi.fn(),
  batchSetTitleTracking: vi.fn(),
}));
vi.mock('@romd/admin-api-client', async (original) => ({
  ...(await original<typeof import('@romd/admin-api-client')>()),
  ...api,
}));
vi.mock('../../hooks/api/useManagedSystems', () => ({
  useManagedSystems: () => ({
    data: [],
  }),
}));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    canManageUsers: true,
    canManageTitles: true,
  }),
}));
const review = vi.hoisted(() => vi.fn());
vi.mock('../Libraries/BulkAddTo', () => ({
  BulkAddTo: (props: ComponentProps<typeof BulkAddTo>) => {
    review(props);
    return (
      <>
        <button
          type="button"
          onClick={() =>
            props.onClose(
              new Map(
                props.exceptions.map((game) => [
                  game.id,
                  game,
                ]),
              ),
            )
          }
        >
          Cancel review
        </button>
        <button
          type="button"
          onClick={() =>
            props.onClose(
              new Map([
                [
                  second.id,
                  second,
                ],
              ]),
            )
          }
        >
          Keep only Bramble Run skipped
        </button>
        <button
          type="button"
          onClick={props.onSaved}
        >
          Save picks
        </button>
        <button
          type="button"
          onClick={props.onRecapture}
        >
          Recheck matches
        </button>
      </>
    );
  },
}));

const first: CatalogTitle = {
  id: 'a',
  name: 'Alpine Circuit',
  systemKey: 'snes',
};
const second: CatalogTitle = {
  id: 'b',
  name: 'Bramble Run',
  systemKey: 'snes',
};
const third: CatalogTitle = {
  id: 'c',
  name: 'Coast Drive',
  systemKey: 'snes',
};
const capture = {
  count: 223,
  matchKey: 'set-1',
  canKeepUpdated: true,
  reason: null,
};

function open(locked = false) {
  const path = locked
    ? '/systems/snes?tab=titles&systemKey=wrong&tracked=untracked&genre=Racing&artworkStatus=Poster&sortBy=rating'
    : '/catalog?view=all&systemKey=snes&genre=Racing';
  return render(
    <TitlesLens
      lockedFilters={
        locked
          ? {
              systemKey: 'snes',
              tracked: 'tracked',
            }
          : undefined
      }
    />,
    {
      routerOptions: {
        initialEntries: [
          path,
        ],
      },
    },
  );
}
function actions() {
  return within(
    screen.getByRole('region', {
      name: 'Selection actions',
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  api.listAdminSystems.mockResolvedValue({
    data: finalPage([]),
  });
  api.listCatalogTitles.mockImplementation(({ query }) =>
    Promise.resolve({
      data: query.cursor
        ? finalPage([
            third,
          ])
        : finalPage({
            items: [
              first,
              second,
            ],
            nextCursor: 'more',
          }),
    }),
  );
  api.getCatalogStats.mockResolvedValue({
    data: {
      totalCount: 223,
    },
  });
  api.captureCatalogGames.mockResolvedValue({
    data: capture,
  });
});

it('keeps loaded selections fixed when another page arrives and clears only after saving', async () => {
  open();
  fireEvent.click(await screen.findByLabelText('Select loaded titles'));
  fireEvent.click(screen.getByText('Load More'));
  expect(await screen.findByLabelText('Select Coast Drive')).not.toBeChecked();
  expect(actions().getByText('2 selected')).toBeVisible();
  expect(actions().getByLabelText('Clear selection')).toAppearBefore(
    actions().getByRole('button', {
      name: 'Add to…',
    }),
  );
  fireEvent.click(actions().getByText('Add to…'));
  expect(review).toHaveBeenLastCalledWith(
    expect.objectContaining({
      games: [
        first,
        second,
      ],
      exceptions: [],
      capture: undefined,
    }),
  );
  fireEvent.click(screen.getByText('Cancel review'));
  expect(screen.getByLabelText('Select Alpine Circuit')).toBeChecked();
  fireEvent.click(actions().getByText('Add to…'));
  fireEvent.click(screen.getByText('Save picks'));
  expect(screen.getByLabelText('Select Alpine Circuit')).not.toBeChecked();
  expect(screen.getByLabelText('Select Coast Drive')).toBeVisible();
  expect(api.captureCatalogGames).not.toHaveBeenCalled();
  expect(api.batchSetTitleTracking).not.toHaveBeenCalled();
});

it('keeps both filters when system and genre are chosen before the router finishes navigating', async () => {
  const { result } = renderHook(() => useCatalogFilters(), {
    wrapper: MemoryRouter,
  });
  await act(async () => {
    result.current.setFilter('systemKey', 'snes');
    result.current.setFilter('genre', 'Racing');
  });
  expect(result.current.filters).toMatchObject({
    systemKey: 'snes',
    genre: 'Racing',
  });
});

it('offers every match at the result count before a manual pick', async () => {
  open();
  const all = await screen.findByRole('button', {
    name: 'Select all 223 matches',
  });
  expect(screen.getByLabelText('Select loaded titles')).not.toBeChecked();
  expect(
    screen.getByRole('combobox', {
      name: 'Genre',
    }),
  ).toHaveValue('Racing');
  expect(
    screen.getByRole('button', {
      name: 'Filters',
    }),
  ).toHaveAttribute('aria-expanded', 'false');
  expect(api.captureCatalogGames).not.toHaveBeenCalled();
  fireEvent.click(all);
  expect(await screen.findByText('223 selected · All matches')).toBeVisible();
  expect(api.captureCatalogGames).toHaveBeenCalledOnce();
  expect(api.batchSetTitleTracking).not.toHaveBeenCalled();
});

it('checks all matches explicitly, preserving skips across pages without selecting them for tracking', async () => {
  open();
  fireEvent.click(await screen.findByLabelText('Select loaded titles'));
  fireEvent.click(await actions().findByText('Select all 223 matches'));
  expect(await actions().findByText('223 selected · All matches')).toBeVisible();
  expect(actions().queryByText('Track')).toBeNull();
  expect(actions().queryByText('Untrack')).toBeNull();
  expect(
    screen.getByRole('button', {
      name: 'Enrich titles',
    }),
  ).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Select Alpine Circuit'));
  fireEvent.click(screen.getByText('Load More'));
  const next = await screen.findByLabelText('Select Coast Drive');
  expect(next).toBeChecked();
  fireEvent.click(next);
  expect(actions().getByText('221 selected · 2 skipped')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Select Alpine Circuit'));
  expect(actions().getByText('222 selected · 1 skipped')).toBeVisible();
  fireEvent.click(actions().getByText('Add to…'));
  expect(review).toHaveBeenLastCalledWith(
    expect.objectContaining({
      games: [],
      capture,
      exceptions: [
        third,
      ],
    }),
  );
  fireEvent.click(screen.getByText('Cancel review'));
  expect(next).not.toBeChecked();
  fireEvent.click(actions().getByText('Restore skipped'));
  expect(next).toBeChecked();
  fireEvent.click(actions().getByLabelText('Clear selection'));
  expect(next).not.toBeChecked();
  expect(api.batchSetTitleTracking).not.toHaveBeenCalled();
  expect(api.captureCatalogGames).toHaveBeenCalledOnce();
  expect(api.listCatalogTitles).toHaveBeenCalledTimes(2);
});

it('brings review edits back to both loaded titles and all matches without writing', async () => {
  open();
  fireEvent.click(await screen.findByLabelText('Select loaded titles'));
  fireEvent.click(actions().getByText('Add to…'));
  fireEvent.click(screen.getByText('Keep only Bramble Run skipped'));
  expect(actions().getByText('1 selected')).toBeVisible();
  expect(screen.getByLabelText('Select Bramble Run')).not.toBeChecked();
  fireEvent.click(await actions().findByText('Select all 223 matches'));
  await actions().findByText('223 selected · All matches');
  fireEvent.click(screen.getByLabelText('Select Alpine Circuit'));
  fireEvent.click(actions().getByText('Add to…'));
  fireEvent.click(screen.getByText('Keep only Bramble Run skipped'));
  expect(actions().getByText('222 selected · 1 skipped')).toBeVisible();
  expect(screen.getByLabelText('Select Alpine Circuit')).toBeChecked();
  expect(screen.getByLabelText('Select Bramble Run')).not.toBeChecked();
  fireEvent.click(actions().getByText('Add to…'));
  expect(review).toHaveBeenLastCalledWith(
    expect.objectContaining({
      capture,
      exceptions: [
        second,
      ],
    }),
  );
  expect(api.batchSetTitleTracking).not.toHaveBeenCalled();
});

it('captures the locked Systems scope without cursor or sort and refreshes a stale observation explicitly', async () => {
  open(true);
  fireEvent.click(await screen.findByLabelText('Select Bramble Run'));
  fireEvent.click(await actions().findByText('Select all 223 matches'));
  await actions().findByText('223 selected · All matches');
  const scope = {
    systemKey: 'snes',
    tracked: 'tracked',
    genre: 'Racing',
    artworkStatus: 'Poster',
    releaseCompleteness: 'all',
  };
  expect(api.captureCatalogGames.mock.calls[0][0].body).toEqual({
    scope,
  });
  fireEvent.click(screen.getByLabelText('Select Bramble Run'));
  fireEvent.click(actions().getByText('Add to…'));
  expect(review).toHaveBeenLastCalledWith(
    expect.objectContaining({
      scope,
      capture,
      exceptions: [
        second,
      ],
    }),
  );
  const fresh = {
    ...capture,
    matchKey: 'set-2',
  };
  api.captureCatalogGames.mockResolvedValue({
    data: fresh,
  });
  fireEvent.click(screen.getByText('Recheck matches'));
  expect(await screen.findByText(/Previous skips cleared/)).toBeVisible();
  fireEvent.click(actions().getByText('Add to…'));
  expect(review).toHaveBeenLastCalledWith(
    expect.objectContaining({
      scope,
      capture: fresh,
      exceptions: [],
    }),
  );
});

it('keeps loaded checks after a failed capture and discards a late response after changing filters', async () => {
  api.captureCatalogGames.mockResolvedValueOnce({
    error: {
      detail: 'Try again.',
    },
  });
  open();
  fireEvent.click(await screen.findByLabelText('Select Alpine Circuit'));
  const all = await actions().findByText('Select all 223 matches');
  fireEvent.click(all);
  expect(await actions().findByText('Try again.')).toBeVisible();
  expect(screen.getByLabelText('Select Alpine Circuit')).toBeChecked();
  fireEvent.click(screen.getByLabelText('Select Bramble Run'));
  expect(actions().queryByText('Try again.')).toBeNull();
  const response = Promise.withResolvers<{
    data: typeof capture;
  }>();
  api.captureCatalogGames.mockReturnValueOnce(response.promise);
  fireEvent.click(all);
  await waitFor(() => expect(api.captureCatalogGames).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByLabelText('Search titles'), {
    target: {
      value: 'Coast',
    },
  });
  await waitFor(() => expect(api.captureCatalogGames.mock.calls[1][0].signal.aborted).toBe(true));
  await act(async () =>
    response.resolve({
      data: capture,
    }),
  );
  expect(
    screen.queryByRole('region', {
      name: 'Selection actions',
    }),
  ).toBeNull();
  expect(screen.getByLabelText('Select Alpine Circuit')).not.toBeChecked();
});
