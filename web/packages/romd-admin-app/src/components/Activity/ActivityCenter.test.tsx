import type { Job } from '@romd/admin-api-client';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { ActivityCenter } from './ActivityCenter';

const { retryMutate, cancelMutate, archiveMutate, state } = vi.hoisted(() => ({
  state: {
    manager: true,
    admin: true,
    jobs: undefined as Job[] | undefined,
    error: false,
    loading: false,
  },
  retryMutate: vi.fn(),
  cancelMutate: vi.fn(),
  archiveMutate: vi.fn(),
}));

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasRole: (role: string) => (role === 'Admin' ? state.admin : state.manager),
  }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(state, {
    manager: true,
    admin: true,
    jobs: undefined,
    error: false,
    loading: false,
  });
});

vi.mock('../../hooks/api/useJobs', () => {
  const base = (over: Record<string, unknown>): Job =>
    ({
      id: 'x',
      correlationId: 'c',
      sourceFilename: '',
      phase: 'Completed',
      progressPercent: '100',
      errors: [],
      isTerminal: true,
      hasErrors: false,
      ...over,
    }) as Job;

  const jobs = [
    base({
      id: 'r1',
      jobType: 'upload',
      sourceFilename: 'pack.zip',
      isTerminal: false,
      progressPercent: '40',
      phase: 'Hashing',
      nextAttemptAt: '2026-09-29T23:00:00Z',
      errors: [
        {
          item: 'deferral',
          message: 'Media inspection capacity is occupied',
          occurredAt: '',
          reason: 'Unknown',
        },
      ],
    }),
    base({
      id: 'n1',
      jobType: 'bulk_enrichment',
      sourceFilename: 'SNES',
      totalTitles: '10',
      phase: 'CompletedWithErrors',
      failedCount: '3',
      hasErrors: true,
      errors: [
        {
          item: 'X',
          message: 'boom',
          occurredAt: '',
          reason: 'ProviderError',
        },
      ],
    }),
    base({
      id: 'e1',
      jobType: 'materialization',
      sourceFilename: 'Library Materialization',
    }),
    base({
      id: 'e2',
      jobType: 'materialization',
      sourceFilename: 'Family Room',
      phase: 'Deferred',
    }),
    base({
      id: 'e3',
      jobType: 'artwork-completion',
      sourceFilename: 'Fill missing artwork',
      total: 12,
      phase: 'Completed',
    }),
  ];

  return {
    useJobs: () => ({
      data: state.jobs ?? jobs,
      isPending: state.loading,
      isError: state.error,
    }),
  };
});

vi.mock('../../hooks/api/useJobActions', () => ({
  useCancelJob: () => ({
    mutateAsync: cancelMutate,
  }),
  useRetryJob: () => ({
    mutateAsync: retryMutate,
  }),
  useArchiveJob: () => ({
    mutateAsync: archiveMutate,
  }),
}));

vi.mock('../../hooks/realtime/JobSocketContext', () => ({
  useConnectionStatus: () => 'connected',
}));

describe('ActivityCenter', () => {
  it('separates running and needs-attention counts', () => {
    render(<ActivityCenter />);
    expect(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    ).toHaveAccessibleDescription('1 active, 2 need attention in recent jobs');
    expect(screen.getByText('1 active')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('partitions jobs into running, needs-attention, and earlier zones', async () => {
    const user = userEvent.setup();
    render(<ActivityCenter />);

    await user.click(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    );

    expect(await screen.findByText('In progress')).toBeInTheDocument();
    expect(screen.getByText('Import pack.zip')).toBeInTheDocument();
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
    expect(screen.getByText('Enrich 10 titles · SNES')).toBeInTheDocument();
    expect(screen.getByText('3 titles failed')).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Enrich 10 titles · SNES',
      }),
    ).toHaveAttribute('href', '/jobs/n1');
    expect(
      screen.getByRole('link', {
        name: 'Full history',
      }),
    ).toHaveAttribute('href', '/jobs?archive=all');
    expect(screen.getByText('Earlier')).toBeInTheDocument();
    expect(screen.getByText('Publish library')).toBeInTheDocument();
  });

  it('shows an upload retry reason without counting a failed file', async () => {
    const user = userEvent.setup();
    render(<ActivityCenter />);
    await user.click(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    );
    expect(await screen.findByText('Retry scheduled')).toBeInTheDocument();
    expect(screen.getByText('Media inspection capacity is occupied')).toBeInTheDocument();
    expect(screen.queryByText(/failed so far/)).not.toBeInTheDocument();
  });

  it('flags a deferred publication for review', async () => {
    const user = userEvent.setup();
    render(<ActivityCenter />);

    await user.click(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    );

    const publication = await screen.findByRole('group', {
      name: 'Publish Family Room',
    });
    expect(within(publication).getByText(/publish again/)).toBeInTheDocument();
    expect(screen.getByText('Deferred')).toBeInTheDocument();
  });

  it('names an enrichment run with the shared job title', async () => {
    const user = userEvent.setup();
    render(<ActivityCenter />);

    await user.click(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    );

    expect(await screen.findByText('Enrichment run · 12 titles')).toBeInTheDocument();
    expect(screen.queryByText('Fill missing artwork')).not.toBeInTheDocument();
  });

  it('retries a failed job from the needs-attention zone', async () => {
    const user = userEvent.setup();
    retryMutate.mockResolvedValue({
      kind: 'items',
      requeued: 3,
    });
    render(<ActivityCenter />);

    await user.click(
      screen.getByRole('button', {
        name: 'Activity',
      }),
    );
    await user.click(
      await screen.findByRole('button', {
        name: /retry 3 failed/i,
      }),
    );

    expect(retryMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'n1',
      }),
    );
  });
});

async function openActivity() {
  render(<ActivityCenter />);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Activity',
    }),
  );
  return within(await screen.findByRole('dialog'));
}

it('offers a local reversible hide without archiving', async () => {
  const panel = await openActivity();
  const row = panel.getByRole('group', {
    name: 'Enrich 10 titles · SNES',
  });
  await userEvent.click(
    within(row).getByRole('button', {
      name: 'Hide until reload',
    }),
  );
  expect(panel.queryByText('Enrich 10 titles · SNES')).not.toBeInTheDocument();
  expect(archiveMutate).not.toHaveBeenCalled();
  await userEvent.click(
    panel.getByRole('button', {
      name: 'Show 1 hidden',
    }),
  );
  expect(panel.getByText('Enrich 10 titles · SNES')).toBeInTheDocument();
});

it('honors job action eligibility and links straight to import receipts', async () => {
  state.manager = false;
  state.admin = false;
  state.jobs = [
    {
      id: 'metadata',
      jobType: 'metadata-rematerialization',
      phase: 'Updating',
      isTerminal: false,
    },
    {
      id: 'upload',
      jobType: 'upload',
      sourceFilename: 'file.zip',
      phase: 'Failed',
      isTerminal: true,
      errors: [],
    },
    {
      id: 'bulk',
      jobType: 'bulk_enrichment',
      phase: 'Failed',
      isTerminal: true,
      failedCount: 4,
      hasErrors: true,
    },
    {
      id: 'disc',
      jobType: 'media-reconciliation',
      phase: 'Failed',
      isTerminal: true,
      errors: [],
    },
  ] as Job[];
  const panel = await openActivity();
  expect(
    panel.queryByRole('button', {
      name: 'Cancel',
    }),
  ).not.toBeInTheDocument();
  expect(
    panel.queryByRole('button', {
      name: /Retry/,
    }),
  ).not.toBeInTheDocument();
  expect(
    panel.getByRole('link', {
      name: 'Import file.zip',
    }),
  ).toHaveAttribute('href', '/jobs/upload#import-results');
});

it('surfaces a failed cancellation in the drawer', async () => {
  cancelMutate.mockRejectedValueOnce(new Error('The job is already complete.'));
  const panel = await openActivity();
  await userEvent.click(
    panel.getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(cancelMutate).not.toHaveBeenCalled();
  const confirmation = within(
    await screen.findByRole('dialog', {
      name: 'Cancel job?',
    }),
  );
  expect(confirmation.getByText(/Upload unprocessed files again/)).toBeInTheDocument();
  await userEvent.click(
    confirmation.getByRole('button', {
      name: 'Confirm cancellation',
    }),
  );
  expect(cancelMutate).toHaveBeenCalledExactlyOnceWith('r1');
  expect(await panel.findByText('The job is already complete.')).toBeInTheDocument();
});

it('makes a failed media selection retryable and uses actual item counters', async () => {
  state.jobs = [
    {
      id: 'media',
      jobType: 'media-reconciliation',
      phase: 'CompletedWithErrors',
      isTerminal: true,
      hasErrors: true,
      selection: {
        completed: 6,
        created: 6,
        adopted: 0,
        failed: 5,
        skipped: 2,
      },
      errors: [
        {
          item: 'bulk',
          message: 'Failed',
          occurredAt: '',
        },
      ],
    },
  ] as Job[];
  retryMutate.mockRejectedValueOnce(new Error('The source is missing.'));
  const panel = await openActivity();
  expect(panel.getByText('6 / 6 finished · 5 failed · 2 skipped')).toBeInTheDocument();
  await userEvent.click(
    panel.getByRole('button', {
      name: 'Retry media',
    }),
  );
  expect(await panel.findByText('The source is missing.')).toBeInTheDocument();
});

it('never reports a failed refresh as empty history', async () => {
  state.jobs = [];
  state.error = true;
  const panel = await openActivity();
  expect(panel.getByText('Could not refresh activity')).toBeInTheDocument();
  expect(panel.queryByText('No recent activity.')).not.toBeInTheDocument();
});

it('keeps completed upload receipts with rejections visible beside later successful imports', async () => {
  state.jobs = [
    0,
    3,
    2,
  ].map((romsRejected) => ({
    jobType: 'upload' as const,
    sourceFilename: 'pack.zip',
    phase: 'Completed',
    isTerminal: true,
    hasErrors: false,
    errors: [],
    progressPercent: 100,
    correlationId: 'batch',
    id: String(romsRejected),
    trackedOnly: romsRejected === 2,
    romsIngested: 127,
    romsRejected,
  }));
  const panel = await openActivity();
  expect(panel.getByText('Earlier')).toBeInTheDocument();
  expect(panel.getByText('127 imported · 3 rejected')).toBeInTheDocument();
  expect(panel.getByText('127 imported · 2 skipped')).toBeInTheDocument();
  expect(panel.getAllByText('Completed')).toHaveLength(3);
  expect(panel.queryByText('Needs attention')).not.toBeInTheDocument();
});
