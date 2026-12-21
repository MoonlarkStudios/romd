import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { playDay } from '../utils/playTime';
import { Activity } from './Activity';
import { ActivitySession } from './ActivitySession';

const harness = vi.hoisted(() => ({
  remove: vi.fn(),
  clear: vi.fn(),
  next: vi.fn(),
  sessions: [] as Array<{
    sessionId: string;
    titleId: string;
    clientId: string;
    startedAt: string;
    endedAt: string | null;
    activeDurationSeconds: number | null;
  }>,
}));
vi.mock('../hooks/usePlayActivity', () => ({
  usePlaySession: () => ({
    data: harness.sessions[0],
  }),
  usePlaySessions: () => ({
    data: {
      pages: [
        {
          items: harness.sessions,
        },
      ],
    },
    hasNextPage: true,
    fetchNextPage: harness.next,
  }),
  useDeletePlaySession: () => ({
    mutateAsync: harness.remove,
  }),
  useClearPlaySessions: () => ({
    mutateAsync: harness.clear,
  }),
}));
vi.mock('../hooks/useConsumerLibrary', () => ({
  useTitleDetail: () => ({
    data: {
      id: 'title-1',
      releases: [],
      media: [],
      name: 'Super Mario Kart',
      system: {
        key: 'snes',
        name: 'Super Nintendo Entertainment System',
        compactLabel: 'SNES',
      },
      artwork: [],
    },
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  harness.sessions = [
    {
      sessionId: 'session-1',
      titleId: 'title-1',
      clientId: 'romd.web',
      startedAt: '2026-09-14T20:00:00Z',
      endedAt: null,
      activeDurationSeconds: null,
    },
  ];
});
it('shows game identity and honest duration labels instead of raw IDs', () => {
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </MantineProvider>,
  );
  expect(
    screen.getByRole('region', {
      name: 'Play history',
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('link', {
      name: 'Super Mario Kart',
    }),
  ).toHaveAttribute('href', '/titles/title-1');
  expect(
    screen.getByRole('link', {
      name: 'Super Mario Kart',
    }),
  ).toHaveAccessibleDescription(/Super Nintendo Entertainment System/);
  expect(screen.getByText('SNES')).toBeInTheDocument();
  expect(screen.getByRole('listitem')).toHaveTextContent('Super Mario Kart');
  expect(screen.getByText('Browser')).toBeInTheDocument();
  expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
  expect(screen.getByText('End not recorded')).toBeInTheDocument();
  expect(screen.queryByText('romd.web')).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Load older sessions',
    }),
  );
  expect(harness.next).toHaveBeenCalledOnce();
});
it('keeps short recorded sessions distinct from unknown durations', () => {
  harness.sessions[0].activeDurationSeconds = 12;
  harness.sessions[0].endedAt = '2026-09-14T20:00:12Z';
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </MantineProvider>,
  );
  expect(screen.getByText('12s')).toBeInTheDocument();
  expect(screen.queryByText('End not recorded')).not.toBeInTheDocument();
});
it('keeps a failed deletion open for retry and never clears all history', async () => {
  harness.remove.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </MantineProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Session options for Super Mario Kart',
    }),
  );
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove from history',
    }),
  );
  expect(harness.remove).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Remove session',
    }),
  );
  expect(await screen.findByText(/Your history could not be updated/)).toBeInTheDocument();
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Remove session',
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(harness.remove).toHaveBeenCalledWith('session-1');
  expect(harness.clear).not.toHaveBeenCalled();
});
it('keeps session removal cancellable and navigates only after an explicit successful retry', async () => {
  harness.remove.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  render(
    <MantineProvider env="test">
      <MemoryRouter
        initialEntries={[
          '/activity/session-1',
        ]}
      >
        <Routes>
          <Route
            path="/activity/:sessionId"
            element={<ActivitySession />}
          />
          <Route
            path="/activity"
            element={<div>History list</div>}
          />
        </Routes>
      </MemoryRouter>
    </MantineProvider>,
  );
  const open = screen.getByRole('button', {
    name: 'Delete session',
  });
  open.focus();
  fireEvent.click(open);
  const cancel = await screen.findByRole('button', {
    name: 'Cancel',
  });
  await waitFor(() => expect(cancel).toHaveFocus());
  fireEvent.keyDown(cancel, {
    key: 'Escape',
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(open).toHaveFocus());
  expect(harness.remove).not.toHaveBeenCalled();
  fireEvent.click(open);
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Remove session',
    }),
  );
  expect(await screen.findByText(/Your history could not be updated/)).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Remove session',
    }),
  );
  expect(await screen.findByText('History list')).toBeVisible();
  expect(harness.remove).toHaveBeenCalledTimes(2);
  expect(harness.remove).toHaveBeenLastCalledWith('session-1');
  expect(harness.clear).not.toHaveBeenCalled();
});
it('offers the library when there is no history', () => {
  harness.sessions = [];
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </MantineProvider>,
  );
  expect(
    screen.getByRole('link', {
      name: 'Browse games',
    }),
  ).toHaveAttribute('href', '/library');
  expect(
    screen.queryByRole('button', {
      name: 'Manage history',
    }),
  ).not.toBeInTheDocument();
});

it('groups same-day replays, preserving partial times and deletion of just the chosen session', async () => {
  harness.sessions.push({
    ...harness.sessions[0],
    sessionId: 'session-2',
    activeDurationSeconds: 80,
    endedAt: '2026-09-14T20:02:00Z',
  });
  render(
    <MantineProvider env="test">
      <MemoryRouter>
        <Activity />
      </MemoryRouter>
    </MantineProvider>,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText('1m recorded')).toBeVisible();
  const toggle = screen.getByRole('button', {
    name: '2 sessions',
  });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('End not recorded')).toBeVisible();
  expect(screen.getByText('1m')).toBeVisible();
  fireEvent.click(
    screen.getAllByRole('button', {
      name: /Session options/,
    })[1],
  );
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove from history',
    }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Remove session',
    }),
  );
  await waitFor(() => expect(harness.remove).toHaveBeenCalledWith('session-2'));
  expect(harness.clear).not.toHaveBeenCalled();
});

it('uses local calendar days across the new year', () => {
  const now = new Date(2026, 0, 1, 2);
  expect(playDay(new Date(2025, 11, 31, 23, 58).toISOString(), now)).toBe('Yesterday');
  expect(playDay(new Date(2026, 0, 1, 0, 8).toISOString(), now)).toBe('Today');
});
