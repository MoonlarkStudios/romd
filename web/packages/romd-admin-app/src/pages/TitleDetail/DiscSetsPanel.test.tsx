import type { DiscSet } from '@romd/admin-api-client';
import {
  getLibraryDiscSetOptions,
  listAdminDiscSets,
  updateAdminDiscSet,
} from '@romd/admin-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryManagementKeys } from '../../hooks/api/useLibraryManagement';
import { render } from '../../test/utils/render';
import { LibraryDiscSets } from '../Libraries/LibraryDiscSets';
import { DiscSetsPanel, useTitleDiscSets } from './DiscSetsPanel';

vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  listAdminDiscSets: vi.fn(),
  updateAdminDiscSet: vi.fn(),
  getLibraryDiscSetOptions: vi.fn(),
}));
const page = <T,>(items: T[]) => ({
  items,
  nextCursor: null,
  hasNextPage: false,
});
const set: DiscSet = {
  id: 'set-1',
  catalogSourceId: 'source-1',
  systemKey: 'psx',
  revision: 'revision-1',
  decision: 'proposed',
  correction: null,
  decidedBy: null,
  decidedAt: null,
  reason: null,
  proposal: {
    name: 'Game (USA)',
    expectedDiscCount: null,
    reviewReasons: [],
    ruleVersion: 'v1',
    members: [
      {
        name: 'Game (USA) (Disc 1)',
        entryKey: 'disc-1',
        ordinal: 1,
        releaseId: 'r1',
        issue: null,
      },
      {
        name: 'Game (USA) (Disc 2)',
        entryKey: 'disc-2',
        ordinal: 2,
        releaseId: 'r2',
        issue: null,
      },
    ],
  },
};
function DiscSetsFixture() {
  const [selectedId, onSelect] = useState<string | null>(null);
  const query = useTitleDiscSets('title', true);
  return (
    <DiscSetsPanel
      query={query}
      selectedId={selectedId}
      onSelect={onSelect}
    />
  );
}

async function openSet() {
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Game \(USA\)/,
    }),
  );
  await screen.findByRole('textbox', {
    name: 'Decision reason',
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listAdminDiscSets).mockResolvedValue({
    data: page([
      set,
    ]),
    error: undefined,
    request: new Request('http://localhost'),
    response: new Response(),
  });
  vi.mocked(updateAdminDiscSet).mockResolvedValue({
    data: set,
    error: undefined,
    request: new Request('http://localhost'),
    response: new Response(),
  });
});
describe('DiscSetsPanel', () => {
  it('continues an empty first page with the server cursor before declaring that no proposals exist', async () => {
    vi.mocked(listAdminDiscSets).mockResolvedValueOnce({
      data: {
        items: [],
        nextCursor: 'continued',
        hasNextPage: true,
      },
      error: undefined,
      request: new Request('http://localhost'),
      response: new Response(),
    });
    render(<DiscSetsFixture />);
    expect(await screen.findByText(/Expected: unknown/)).toBeInTheDocument();
    expect(listAdminDiscSets).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        query: {
          titleId: 'title',
          cursor: 'continued',
          limit: 100,
        },
      }),
    );
    expect(screen.queryByText(/No disc proposals/)).not.toBeInTheDocument();
  });

  it('refreshes Library choices after a grouping decision without changing draft choices', async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: Infinity,
        },
      },
    });
    const stale = {
      selectedIds: [],
      selected: [],
      page: page([]),
    };
    client.setQueryData(libraryManagementKeys.discSetOptionsFor('other'), stale);
    vi.mocked(getLibraryDiscSetOptions)
      .mockResolvedValueOnce({
        data: stale,
        error: undefined,
        request: new Request('http://localhost'),
        response: new Response(),
      })
      .mockResolvedValue({
        data: {
          ...stale,
          page: page([
            {
              id: set.id,
              name: 'Game (USA)',
              titleId: 'title',
              systemKey: 'psx',
              memberCount: 2,
              expectedDiscCount: null,
              isEligible: true,
              issue: null,
            },
          ]),
        },
        error: undefined,
        request: new Request('http://localhost'),
        response: new Response(),
      });
    const change = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <LibraryDiscSets
          libraryId="lib"
          value={[
            'dirty',
          ]}
          onChange={change}
        />
        <DiscSetsFixture />
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Choose disc sets',
      }),
    );
    await waitFor(() => expect(getLibraryDiscSetOptions).toHaveBeenCalledTimes(1));
    await openSet();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Accept proposal',
      }),
    );
    expect(
      await screen.findByRole('checkbox', {
        name: 'Game (USA) · psx',
      }),
    ).toBeEnabled();
    expect(getLibraryDiscSetOptions).toHaveBeenCalledTimes(2);
    expect(
      client.getQueryState(libraryManagementKeys.discSetOptionsFor('other'))?.isInvalidated,
    ).toBe(true);
    expect(
      screen.getByText('Selected set dirty: details not loaded. This choice will be preserved.'),
    ).toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it('shows unknown total and accepts a proposal with its revision', async () => {
    render(<DiscSetsFixture />);
    expect(await screen.findByText(/Expected: unknown/)).toBeInTheDocument();
    await openSet();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Accept proposal',
      }),
    );
    await waitFor(() =>
      expect(updateAdminDiscSet).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: {
            'If-Match': '"revision-1"',
          },
          body: expect.objectContaining({
            decision: 'accept',
            expectedDiscCount: null,
          }),
        }),
      ),
    );
  });
  it('keeps manual ordinals until a real move and submits only the reordered disc fields on save', async () => {
    render(<DiscSetsFixture />);
    await openSet();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Correct membership and order',
      }),
    );
    fireEvent.change(screen.getByLabelText('Ordinal for member 2'), {
      target: {
        value: '4',
      },
    });
    fireEvent.keyDown(
      screen.getByRole('button', {
        name: 'Move disc-2 to position',
      }),
      {
        key: 'End',
      },
    );
    expect(screen.getByLabelText('Ordinal for member 2')).toHaveValue('4');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Add disc',
      }),
    );
    fireEvent.change(screen.getByLabelText('Source entry for member 3'), {
      target: {
        value: 'disc-3',
      },
    });
    fireEvent.keyDown(
      screen.getByRole('button', {
        name: 'Move disc-3 to position',
      }),
      {
        key: 'Home',
      },
    );
    expect(screen.getByLabelText('Source entry for member 1')).toHaveValue('disc-3');
    expect(updateAdminDiscSet).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Save correction',
      }),
    );
    await waitFor(() =>
      expect(updateAdminDiscSet).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            decision: 'correct',
            members: [
              {
                entryKey: 'disc-3',
                ordinal: 1,
              },
              {
                entryKey: 'disc-1',
                ordinal: 2,
              },
              {
                entryKey: 'disc-2',
                ordinal: 3,
              },
            ],
          }),
        }),
      ),
    );
  });

  it('locks every correction field and exit while a move saves and recovers after a conflict', async () => {
    const saving = Promise.withResolvers<Awaited<ReturnType<typeof updateAdminDiscSet>>>();
    vi.mocked(updateAdminDiscSet).mockReturnValueOnce(saving.promise);
    render(<DiscSetsFixture />);
    await openSet();
    const action = (name: string) =>
      screen.getByRole('button', {
        name,
      });
    fireEvent.click(action('Correct membership and order'));
    fireEvent.keyDown(action('Move disc-2 to position'), {
      key: 'Home',
    });
    fireEvent.click(action('Save correction'));
    await waitFor(() => expect(action('Close correction')).toBeDisabled());
    for (const field of [
      'Set name',
      'Expected disc count (blank means unknown)',
      'Decision reason',
      'Source entry for member 1',
      'Ordinal for member 1',
    ]) {
      expect(screen.getByLabelText(field)).toBeDisabled();
    }
    expect(action('Move disc-2 to position')).toBeDisabled();
    saving.resolve({
      data: undefined,
      error: {
        title: 'Conflict',
      },
      request: new Request('http://localhost'),
      response: new Response(null, {
        status: 412,
      }),
    });
    await screen.findByText('This set changed. Reload before saving your correction.');
    expect(action('Move disc-2 to position')).toBeEnabled();
    expect(screen.getByLabelText('Source entry for member 1')).toHaveValue('disc-2');
    expect(action('Close correction')).toBeEnabled();
  });
  it('persists reordered membership as a correction', async () => {
    render(<DiscSetsFixture />);
    await openSet();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Correct membership and order',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Move member 2 up',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Save correction',
      }),
    );
    await waitFor(() =>
      expect(updateAdminDiscSet).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            decision: 'correct',
            members: [
              {
                entryKey: 'disc-2',
                ordinal: 1,
              },
              {
                entryKey: 'disc-1',
                ordinal: 2,
              },
            ],
          }),
        }),
      ),
    );
  });
  it('keeps review issues visible and requires correction before acceptance', async () => {
    vi.mocked(listAdminDiscSets).mockResolvedValue({
      data: page([
        {
          ...set,
          proposal: {
            ...set.proposal,
            reviewReasons: [
              'DuplicateDiscNumber',
            ],
          },
        },
      ]),
      error: undefined,
      request: new Request('http://localhost'),
      response: new Response(),
    });
    render(<DiscSetsFixture />);
    await openSet();
    expect(await screen.findByText('Duplicate disc number')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Accept proposal',
      }),
    ).toBeDisabled();
  });
  it('keeps an in-progress correction when the set is collapsed', async () => {
    render(<DiscSetsFixture />);
    await openSet();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Correct membership and order',
      }),
    );
    fireEvent.change(
      screen.getByRole('textbox', {
        name: 'Set name',
      }),
      {
        target: {
          value: 'Draft set name',
        },
      },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: /Game \(USA\)/,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('textbox', {
          name: 'Set name',
        }),
      ).not.toBeInTheDocument(),
    );
    await openSet();
    expect(
      screen.getByRole('textbox', {
        name: 'Set name',
      }),
    ).toHaveValue('Draft set name');
  });

  it('reports stale correction conflicts without discarding the editor', async () => {
    vi.mocked(updateAdminDiscSet).mockResolvedValue({
      data: undefined,
      error: {
        title: 'Conflict',
      },
      request: new Request('http://localhost'),
      response: new Response(null, {
        status: 412,
      }),
    });
    render(<DiscSetsFixture />);
    await openSet();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Reject set',
      }),
    );
    expect(
      await screen.findByText('This set changed. Reload before saving your correction.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Reload',
      }),
    ).toBeInTheDocument();
  });
});
