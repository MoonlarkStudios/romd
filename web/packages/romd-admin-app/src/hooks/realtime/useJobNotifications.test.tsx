import { MantineProvider } from '@mantine/core';
import { notifications, notificationsStore } from '@mantine/notifications';
import type { Job } from '@romd/admin-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  selectionReconciliationJob,
  subjectReconciliationJob,
} from '../../test/fixtures/mediaReconciliationJobs';
import { useJobNotifications } from './useJobNotifications';

const jobsState = vi.hoisted(() => ({
  jobs: [] as Job[],
}));

vi.mock('../api/useJobs', () => ({
  useJobs: () => ({
    data: jobsState.jobs,
  }),
}));

function makeJob(overrides: Record<string, unknown>): Job {
  return {
    id: 'm1',
    correlationId: 'c1',
    jobType: 'materialization',
    sourceFilename: 'Family Room',
    phase: 'Materializing',
    progressPercent: '50',
    errors: [],
    isTerminal: false,
    hasErrors: false,
    ...overrides,
  } as Job;
}

function renderNotificationsHook(
  queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  }),
  initialEntry = '/',
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[
          initialEntry,
        ]}
      >
        {children}
      </MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(
    () => {
      useJobNotifications();
      return useLocation().pathname;
    },
    {
      wrapper,
    },
  );
}

beforeEach(() => {
  jobsState.jobs = [];
  notifications.clean();
});

const messages = () => notificationsStore.getState().notifications;

function renderMessage() {
  expect(messages()).toHaveLength(1);
  return render(<MantineProvider>{messages()[0].message}</MantineProvider>);
}

describe('job transitions and feedback', () => {
  it.each([
    'Completed',
    'Failed',
    'Superseded',
  ])('refreshes media metadata after %s and only alerts on failure', (phase) => {
    const cache = new QueryClient();
    const keys = [
      [
        'roms',
      ],
      [
        'dashboard',
        'storage',
      ],
      [
        'titleDetail',
      ],
    ];
    for (const key of keys) cache.setQueryData(key, {});
    jobsState.jobs = [
      subjectReconciliationJob(),
    ];
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      subjectReconciliationJob({
        phase,
        outcome: phase,
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(phase === 'Failed' ? 1 : 0);
    for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('uses media item counters in a partial result and links to the job', () => {
    const { rerender } = renderNotificationsHook();
    const original = selectionReconciliationJob();
    const job = selectionReconciliationJob({
      phase: 'CompletedWithErrors',
      isTerminal: true,
      selection: {
        ...original.selection,
        failed: 5,
        completed: 6,
      },
      errors: [
        {
          item: 'bulk',
          message: 'Child failures',
          occurredAt: '2026-10-02T15:00:00Z',
        },
      ],
    });
    jobsState.jobs = [
      job,
    ];
    rerender();
    const message = renderMessage();
    expect(message.getByText(/6 \/ 6 finished · 5 failed · 2 skipped/)).toBeInTheDocument();
    expect(
      message.getByRole('link', {
        name: 'View job',
      }),
    ).toHaveAttribute('href', `/jobs/${job.id}`);
  });

  it('keeps active deferrals, progress and changed bulk counters quiet', () => {
    const first = selectionReconciliationJob();
    jobsState.jobs = [
      first,
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      selectionReconciliationJob({
        selection: {
          ...first.selection,
          completed: 4,
        },
      }),
    ];
    rerender();
    jobsState.jobs = [
      selectionReconciliationJob({
        nextAttemptAt: '2026-10-02T15:00:00Z',
        phase: 'Pending',
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
  });

  it.each([
    true,
    false,
  ])('explains a deferred publication when first observed terminal is %s', (firstSeenTerminal) => {
    if (!firstSeenTerminal)
      jobsState.jobs = [
        makeJob({}),
      ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      makeJob({
        isTerminal: true,
        phase: 'Deferred',
        publicationOutcome: 'InputsChanged',
      }),
    ];
    rerender();
    expect(renderMessage().getByText(/The library changed during publication/)).toBeInTheDocument();
    expect(messages()[0]).toMatchObject({
      color: 'orange',
      title: 'Publish Family Room · Deferred',
    });
  });

  it.each([
    'Completed',
    'Cancelled',
  ])('keeps a publication quiet through %s', (phase) => {
    jobsState.jobs = [
      makeJob({}),
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      makeJob({
        isTerminal: true,
        phase,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
  });

  it('does not bury a failure behind six unclosable progress notices', () => {
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = Array.from(
      {
        length: 6,
      },
      (_, id) =>
        makeJob({
          id: String(id),
          correlationId: String(id),
        }),
    );
    rerender();
    expect(messages()).toHaveLength(0);
    jobsState.jobs = jobsState.jobs.map((job, index) =>
      index
        ? job
        : {
            ...job,
            isTerminal: true,
            phase: 'Failed',
          },
    );
    rerender();
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatchObject({
      color: 'red',
      withCloseButton: true,
    });
    expect(notificationsStore.getState().queue).toHaveLength(0);
  });

  it('combines unrelated exceptions into one link without a queue and releases the slot on dismissal', () => {
    const { rerender } = renderNotificationsHook();
    for (let i = 1; i <= 6; i++) {
      jobsState.jobs = [
        ...jobsState.jobs,
        makeJob({
          id: String(i),
          correlationId: String(i),
          phase: 'Failed',
          isTerminal: true,
        }),
      ];
      rerender();
    }
    expect(
      renderMessage().getByRole('link', {
        name: 'View job history',
      }),
    ).toHaveAttribute('href', '/jobs');
    expect(notificationsStore.getState().queue).toHaveLength(0);
    notifications.hide(messages()[0].id ?? '');
    jobsState.jobs = [
      ...jobsState.jobs,
      makeJob({
        id: 'another',
        correlationId: 'another',
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(1);
    expect(messages()[0].title).toBe('Publish Family Room · Failed');
  });

  it('keeps a selected receipt quiet without suppressing a failing sibling in the open batch', () => {
    const batchId = '00000000-1111-4222-8333-444444444444';
    const open = '11111111-1111-4222-8333-444444444444';
    const sibling = '22222222-1111-4222-8333-444444444444';
    const { rerender } = renderNotificationsHook(
      undefined,
      `/roms/import?batch=${batchId}&job=${open}`,
    );
    const failure = (id: string) =>
      makeJob({
        id,
        correlationId: batchId,
        jobType: 'upload',
        phase: 'Failed',
        isTerminal: true,
      });
    jobsState.jobs = [
      failure(open),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
    jobsState.jobs = [
      failure(open),
      failure(sibling),
    ];
    rerender();
    expect(
      renderMessage().getByRole('link', {
        name: 'View related jobs',
      }),
    ).toHaveAttribute('href', `/jobs?correlationId=${batchId}&archive=all`);
  });

  it('links an unseen failure when the active import URL only identifies a batch', () => {
    const batchId = '00000000-1111-4222-8333-444444444444';
    const { rerender } = renderNotificationsHook(undefined, `/roms/import?batch=${batchId}`);
    jobsState.jobs = [
      makeJob({
        id: 'first',
        correlationId: batchId,
        jobType: 'upload',
        phase: 'Completed',
        isTerminal: true,
      }),
      makeJob({
        id: 'second',
        correlationId: batchId,
        jobType: 'upload',
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    expect(
      renderMessage().getByRole('link', {
        name: 'View import results',
      }),
    ).toHaveAttribute('href', '/jobs/second#import-results');
  });

  it('does not announce an older failure exposed by archiving a recent job', () => {
    jobsState.jobs = [
      makeJob({
        id: 'recent',
        createdAt: '2026-11-01T15:00:00Z',
      }),
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      makeJob({
        id: 'older',
        createdAt: '2026-10-01T15:00:00Z',
        completedAt: '2026-10-02T16:00:00Z',
        isTerminal: true,
        phase: 'Failed',
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
  });

  it('handles a job running at reload, even if its terminal state has no error records', () => {
    jobsState.jobs = [
      makeJob({
        id: 'upload',
        jobType: 'upload',
      }),
    ];
    const { result, rerender } = renderNotificationsHook();
    jobsState.jobs = [
      makeJob({
        id: 'upload',
        jobType: 'upload',
        isTerminal: true,
        phase: 'Failed',
      }),
    ];
    rerender();
    const link = renderMessage().getByRole('link', {
      name: 'View import results',
    });
    expect(link).toHaveAttribute('href', '/jobs/upload#import-results');
    fireEvent.click(link);
    expect(result.current).toBe('/jobs/upload');
    expect(messages()).toHaveLength(0);
  });

  it('groups related exceptions across updates and never reopens a dismissed group', () => {
    const { rerender } = renderNotificationsHook();
    const failed = (id: string) =>
      makeJob({
        id,
        jobType: 'upload',
        phase: 'CompletedWithErrors',
        isTerminal: true,
      });
    jobsState.jobs = [
      failed('one'),
      failed('two'),
    ];
    rerender();
    jobsState.jobs = [
      ...jobsState.jobs,
      failed('three'),
    ];
    rerender();
    const link = renderMessage().getByRole('link', {
      name: 'View related jobs',
    });
    expect(link).toHaveAttribute('href', '/jobs?correlationId=c1&archive=all');
    notifications.hide(messages()[0].id ?? '');
    jobsState.jobs = [
      ...jobsState.jobs,
      failed('four'),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
    jobsState.jobs = [
      ...jobsState.jobs,
      {
        ...failed('five'),
        correlationId: 'other',
      },
    ];
    rerender();
    expect(messages()).toHaveLength(1);
  });

  it('links a growing group without creating another toast', () => {
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      makeJob({
        id: 'one',
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    const firstId = messages()[0].id;
    jobsState.jobs = [
      ...jobsState.jobs,
      makeJob({
        id: 'two',
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    expect(
      renderMessage().getByRole('link', {
        name: 'View related jobs',
      }),
    ).toBeInTheDocument();
    expect(messages()[0].id).toBe(firstId);
  });

  it('keeps an open job quiet while still invalidating its data', () => {
    const cache = new QueryClient();
    const cancel = vi.spyOn(cache, 'cancelQueries');
    cache.setQueryData(
      [
        'libraries',
      ],
      {},
    );
    const { rerender } = renderNotificationsHook(cache, '/jobs/m1');
    jobsState.jobs = [
      makeJob({
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
    expect(cancel).toHaveBeenCalledWith({
      queryKey: [
        'libraries',
        'preview',
        'stats',
      ],
    });
    expect(
      cache.getQueryState([
        'libraries',
      ])?.isInvalidated,
    ).toBe(true);
  });
});

describe.each([
  'enrichment',
  'bulk_enrichment',
  'artwork-completion',
])('%s feedback', (jobType) => {
  const job = (overrides: Record<string, unknown> = {}) =>
    makeJob({
      id: 'run',
      jobType,
      sourceFilename: 'Test subject',
      total: 12,
      ...overrides,
    });
  it.each([
    'Completed',
    'Cancelled',
  ])('keeps the job quiet through %s', (phase) => {
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      job({
        phase: 'Pending',
      }),
    ];
    rerender();
    jobsState.jobs = [
      job({
        phase: 'Enriching',
        hasErrors: true,
        progressPercent: 40,
      }),
    ];
    rerender();
    jobsState.jobs = [
      job({
        phase: 'Enriching',
        nextAttemptAt: '2026-10-02T15:00:00Z',
      }),
    ];
    rerender();
    jobsState.jobs = [
      job({
        phase,
        isTerminal: true,
      }),
      job({
        id: 'already-finished',
        phase,
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(0);
  });

  it.each([
    false,
    true,
  ])('links one failure across recent page churn when first seen terminal is %s', (firstSeenTerminal) => {
    const { result, rerender } = renderNotificationsHook();
    if (!firstSeenTerminal) {
      jobsState.jobs = [
        job({
          phase: 'Enriching',
        }),
      ];
      rerender();
    }
    const failed = job({
      phase: 'Failed',
      isTerminal: true,
    });
    jobsState.jobs = [
      failed,
    ];
    rerender();
    const link = renderMessage().getByRole('link', {
      name: 'View job',
    });
    expect(link).toHaveAttribute('href', '/jobs/run');
    expect(messages()[0].color).toBe('red');
    fireEvent.click(link);
    expect(result.current).toBe('/jobs/run');
    expect(messages()).toHaveLength(0);
    jobsState.jobs = [];
    rerender();
    jobsState.jobs = [
      failed,
    ];
    rerender();
    expect(messages()).toHaveLength(0);
    jobsState.jobs = [
      failed,
      job({
        id: 'retry',
        correlationId: 'next-action',
        phase: 'Failed',
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(1);
  });
  it('warns once for partial completion', () => {
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      job({
        phase: 'Enriching',
        hasErrors: true,
      }),
    ];
    rerender();
    jobsState.jobs = [
      job({
        phase: 'Completed',
        hasErrors: true,
        isTerminal: true,
      }),
    ];
    rerender();
    expect(messages()).toHaveLength(1);
    expect(messages()[0].color).toBe('orange');
  });
  it('keeps failures from the initial snapshot quiet even after page churn', () => {
    const failed = job({
      phase: 'Failed',
      isTerminal: true,
    });
    jobsState.jobs = [
      failed,
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [];
    rerender();
    jobsState.jobs = [
      failed,
    ];
    rerender();
    expect(messages()).toHaveLength(0);
  });
});

it('refreshes an idle workbench when a new enrichment job appears', () => {
  jobsState.jobs = [];
  const cache = new QueryClient();
  cache.setQueryData(
    [
      'enrichment-workspace',
      'list',
    ],
    {
      processing: 0,
    },
  );
  const { rerender } = renderNotificationsHook(cache);
  jobsState.jobs = [
    makeJob({
      jobType: 'enrichment',
      titleId: 't1',
      phase: 'Pending',
      isTerminal: false,
    }),
  ];
  rerender();
  expect(
    cache.getQueryState([
      'enrichment-workspace',
      'list',
    ])?.isInvalidated,
  ).toBe(true);
  cache.clear();
});

describe('workspace refresh coalescing', () => {
  let cache: QueryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    cache = new QueryClient();
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        progressPercent: 0,
      }),
    ];
  });
  afterEach(() => {
    cache.clear();
    vi.useRealTimers();
  });
  const workspaceCalls = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.filter(
      ([filters]) =>
        (
          filters as
            | {
                queryKey?: string[];
              }
            | undefined
        )?.queryKey?.[0] === 'enrichment-workspace',
    );

  it('coalesces a continuous burst into one bounded progress refresh', () => {
    const invalidations = vi.spyOn(cache, 'invalidateQueries');
    const { rerender } = renderNotificationsHook(cache);
    for (let progress = 1; progress <= 10; progress++) {
      jobsState.jobs = [
        makeJob({
          jobType: 'enrichment',
          progressPercent: progress,
        }),
      ];
      rerender();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(workspaceCalls(invalidations)).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(workspaceCalls(invalidations)).toHaveLength(1);
  });

  it('refreshes completion immediately and cancels pending progress work', () => {
    const invalidations = vi.spyOn(cache, 'invalidateQueries');
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        progressPercent: 10,
      }),
    ];
    rerender();
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        isTerminal: true,
        phase: 'Completed',
      }),
    ];
    rerender();
    expect(workspaceCalls(invalidations)).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(workspaceCalls(invalidations)).toHaveLength(1);
  });

  it('coalesces new and terminal jobs in the same update into one immediate refresh', () => {
    const invalidations = vi.spyOn(cache, 'invalidateQueries');
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        isTerminal: true,
        phase: 'Completed',
      }),
      makeJob({
        id: 'new-job',
        jobType: 'artwork-completion',
      }),
    ];
    rerender();
    expect(workspaceCalls(invalidations)).toHaveLength(1);
  });

  it('refreshes workspace lists on progress and leaves run details to their own schedule', () => {
    const counts = [
      'enrichment-workspace',
      'counts',
      '',
    ];
    const list = [
      'enrichment-workspace',
      'list',
      'NeedsReview',
      '',
    ];
    const runKey = [
      'enrichment-workspace',
      'run',
      'run',
    ];
    const runItemsKey = [
      ...runKey,
      'items',
      'Review',
    ];
    for (const key of [
      counts,
      list,
      runKey,
      runItemsKey,
    ])
      cache.setQueryData(key, {});
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        progressPercent: 10,
      }),
    ];
    rerender();
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(cache.getQueryState(list)?.isInvalidated).toBe(true);
    expect(cache.getQueryState(runKey)?.isInvalidated).toBe(false);
    expect(cache.getQueryState(runItemsKey)?.isInvalidated).toBe(false);
    expect(cache.getQueryState(counts)?.isInvalidated).toBe(false);
  });

  it.each([
    'artwork-completion',
    'enrichment',
  ])('refreshes the global counts and marks cached run details stale when a %s job finishes', (jobType) => {
    const counts = [
      'enrichment-workspace',
      'counts',
      '',
    ];
    const runKey = [
      'enrichment-workspace',
      'run',
      'run',
    ];
    const unrelatedRunKey = [
      'enrichment-workspace',
      'run',
      'other',
    ];
    cache.setQueryData(counts, {});
    cache.setQueryData(runKey, {});
    cache.setQueryData(unrelatedRunKey, {});
    jobsState.jobs = [
      makeJob({
        id: 'run',
        jobType,
      }),
    ];
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        id: 'run',
        jobType,
        isTerminal: true,
        phase: 'Completed',
      }),
    ];
    rerender();
    expect(cache.getQueryState(counts)?.isInvalidated).toBe(true);
    expect(cache.getQueryState(runKey)?.isInvalidated).toBe(true);
    expect(cache.getQueryState(unrelatedRunKey)?.isInvalidated).toBe(true);
  });

  it('cancels pending refresh when the notification reactor unmounts', () => {
    const invalidations = vi.spyOn(cache, 'invalidateQueries');
    const { rerender, unmount } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        jobType: 'enrichment',
        progressPercent: 10,
      }),
    ];
    rerender();
    unmount();
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(workspaceCalls(invalidations)).toHaveLength(0);
  });
});

describe('metadata update notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jobsState.jobs = [];
  });
  it('reports deferred titles as automatic retries and refreshes policy and metadata', () => {
    const cache = new QueryClient();
    const keys = [
      [
        'metadata-policy',
        'snes',
      ],
      [
        'titleDetail',
      ],
      [
        'titleEnrichment',
      ],
      [
        'enrichment-workspace',
      ],
    ];
    for (const key of keys) cache.setQueryData(key, {});
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      makeJob({
        id: 'metadata-job',
        jobType: 'metadata-rematerialization',
        sourceFilename: 'SNES',
        systemKey: 'snes',
        phase: 'CompletedWithErrors',
        isTerminal: true,
        deferredCount: 2,
      }),
    ];
    rerender();
    expect(renderMessage().getByText(/2 titles will retry automatically/)).toBeInTheDocument();
    expect(messages()[0]).toMatchObject({
      title: 'Update metadata · SNES · Completed with errors',
      color: 'orange',
    });
    for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

it('coalesces aggregate refreshes for simultaneous import completions', () => {
  vi.useFakeTimers();
  const cache = new QueryClient();
  try {
    const invalidations = vi.spyOn(cache, 'invalidateQueries');
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = Array.from(
      {
        length: 6,
      },
      (_, id) =>
        makeJob({
          id: String(id),
          jobType: 'upload',
          phase: 'Completed',
          isTerminal: true,
        }),
    );
    rerender();
    const calls = (key: string) =>
      invalidations.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === key);
    expect(calls('roms')).toHaveLength(1);
    expect(calls('trackedCollection')).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(calls('trackedCollection')).toHaveLength(1);
  } finally {
    cache.clear();
    vi.useRealTimers();
  }
});
