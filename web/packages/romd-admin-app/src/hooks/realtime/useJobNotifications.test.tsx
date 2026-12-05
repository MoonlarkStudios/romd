import { MantineProvider } from '@mantine/core';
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

const { showSpy, updateSpy, hideSpy, jobsState } = vi.hoisted(() => ({
  showSpy: vi.fn(),
  updateSpy: vi.fn(),
  hideSpy: vi.fn(),
  jobsState: {
    jobs: [] as unknown[],
  },
}));

vi.mock('@mantine/notifications', () => ({
  notifications: {
    show: showSpy,
    update: updateSpy,
    hide: hideSpy,
  },
}));

vi.mock('../api/useJobs', () => ({
  useJobs: () => ({
    data: jobsState.jobs,
  }),
}));

interface NotificationProps {
  title?: string;
  message?: string;
  color?: string;
}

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
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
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

function allTerminalCalls(): NotificationProps[] {
  return [
    ...showSpy.mock.calls,
    ...updateSpy.mock.calls,
  ].map((call) => call[0] as NotificationProps);
}

describe('media convergence notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jobsState.jobs = [];
  });
  it.each([
    [
      'Completed',
      'Completed',
      'Complete',
      'green',
    ],
    [
      'Failed',
      'Failed',
      'Failed',
      'red',
    ],
    [
      'Superseded',
      'Superseded',
      'Superseded',
      'gray',
    ],
  ])('keeps %s notifications distinct and refreshes retained media metadata', (phase, outcome, label, color) => {
    const cache = new QueryClient();
    for (const key of [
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
    ])
      cache.setQueryData(key, {});
    jobsState.jobs = [
      subjectReconciliationJob(),
    ];
    const { rerender } = renderNotificationsHook(cache);
    jobsState.jobs = [
      subjectReconciliationJob({
        phase,
        outcome,
        isTerminal: true,
      }),
    ];
    rerender();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: `Media reconciliation: ${label}`,
        color,
        loading: false,
      }),
    );
    for (const key of [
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
    ])
      expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
  });
  it('uses failed disc counters rather than the count of bulk job error records', () => {
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      selectionReconciliationJob({
        isTerminal: true,
        phase: 'CompletedWithErrors',
        selection: {
          ...selectionReconciliationJob().selection,
          failed: 5,
          completed: 6,
        },
        hasErrors: true,
        errors: [
          {
            item: 'bulk',
            message: 'Child failures',
            occurredAt: '2026-10-02T15:00:00Z',
          },
        ],
      }),
    ];
    rerender();
    expect(showSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Media reconciliation: Completed with errors',
        message: '6 / 6 finished · 5 failed · 2 skipped',
        color: 'yellow',
      }),
    );
  });
  it('updates progress for changed bulk counters even when the percentage is unchanged', () => {
    jobsState.jobs = [
      selectionReconciliationJob(),
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      selectionReconciliationJob({
        selection: {
          ...selectionReconciliationJob().selection,
          completed: 4,
        },
      }),
    ];
    rerender();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('4 / 6 finished'),
        loading: true,
      }),
    );
  });
  it('shows active deferral and a changed next attempt without a success toast', () => {
    jobsState.jobs = [
      subjectReconciliationJob({
        phase: 'Pending',
      }),
    ];
    const { rerender } = renderNotificationsHook();
    jobsState.jobs = [
      subjectReconciliationJob({
        phase: 'Pending',
        nextAttemptAt: '2026-10-02T15:00:00Z',
      }),
    ];
    rerender();
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Deferred: Next attempt'),
        loading: true,
        autoClose: false,
      }),
    );
    expect(allTerminalCalls().some((call) => call.color === 'green')).toBe(false);
  });
});

describe('useJobNotifications', () => {
  beforeEach(() => {
    showSpy.mockClear();
    updateSpy.mockClear();
    hideSpy.mockClear();
    jobsState.jobs = [];
  });

  it('shows a neutral deferred notification, not the green success toast, on a deferred transition', () => {
    jobsState.jobs = [
      makeJob({}),
    ];
    const { rerender } = renderNotificationsHook();

    jobsState.jobs = [
      makeJob({
        isTerminal: true,
        phase: 'Deferred',
        publicationOutcome: 'InputsChanged',
        progressPercent: '100',
      }),
    ];
    rerender();

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Library publication: Deferred',
        message:
          'The library changed during publication. Review the updated changes and publish again.',
        color: 'gray',
      }),
    );
    const calls = allTerminalCalls();
    expect(calls.some((props) => props.color === 'green')).toBe(false);
    expect(calls.some((props) => props.message?.includes('processed successfully'))).toBe(false);
  });

  it('shows the deferred notification for a job that appears already terminal', () => {
    const { rerender } = renderNotificationsHook();

    jobsState.jobs = [
      makeJob({
        id: 'm2',
        isTerminal: true,
        phase: 'Deferred',
      }),
    ];
    rerender();

    expect(showSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Library publication: Deferred',
        color: 'gray',
      }),
    );
    expect(allTerminalCalls().some((props) => props.color === 'green')).toBe(false);
  });

  it('still shows the green success toast for a completed materialization', () => {
    jobsState.jobs = [
      makeJob({}),
    ];
    const { rerender } = renderNotificationsHook();

    jobsState.jobs = [
      makeJob({
        isTerminal: true,
        phase: 'Completed',
        progressPercent: '100',
      }),
    ];
    rerender();

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Library publication: Complete',
        message: 'Family Room processed successfully',
        color: 'green',
      }),
    );
  });
});

it.each([
  [
    'Cancelled',
    'Cancelled',
    'gray',
  ],
  [
    'Failed',
    'Failed',
    'red',
  ],
  [
    'CompletedWithErrors',
    'Completed with errors',
    'yellow',
  ],
])('reports %s without a success notification', (phase, label, color) => {
  updateSpy.mockClear();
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
  expect(updateSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      title: `Library publication: ${label}`,
      color,
    }),
  );
});

describe.each([
  {
    jobType: 'enrichment',
    failureTitle: 'Title enrichment: Failed',
  },
  {
    jobType: 'bulk_enrichment',
    failureTitle: 'Bulk enrichment (legacy): Failed',
  },
  {
    jobType: 'artwork-completion',
    failureTitle: 'Enrichment run stopped with an error',
  },
])('$jobType notifications', ({ jobType, failureTitle }) => {
  const job = (overrides: Record<string, unknown> = {}) =>
    makeJob({
      id: 'run',
      jobType,
      sourceFilename: 'Test subject',
      total: 12,
      ...overrides,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    jobsState.jobs = [];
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
        isTerminal: true,
        phase,
      }),
      job({
        id: 'already-finished',
        isTerminal: true,
        phase,
      }),
    ];
    rerender();

    expect(showSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(hideSpy).not.toHaveBeenCalled();
  });

  it.each([
    false,
    true,
  ])('links a failure to the job when first seen terminal is %s', (firstSeenTerminal) => {
    const { result, rerender } = renderNotificationsHook();
    if (!firstSeenTerminal) {
      jobsState.jobs = [
        job({
          phase: 'Enriching',
        }),
      ];
      rerender();
    }

    // Failed retries are distinct jobs even when their source and scope match.
    const failed = job({
      isTerminal: true,
      phase: 'Failed',
    });
    jobsState.jobs = [
      failed,
    ];
    rerender();
    jobsState.jobs = [];
    rerender();
    jobsState.jobs = [
      failed,
    ];
    rerender();

    expect(showSpy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: 'job-run',
        title: failureTitle,
        color: 'red',
      }),
    );
    expect(updateSpy).not.toHaveBeenCalled();
    const message = showSpy.mock.calls[0][0].message as ReactNode;
    // The global Notifications host is outside the router.
    const { getByRole } = render(<MantineProvider>{message}</MantineProvider>);
    const link = getByRole('link', {
      name: 'View job',
    });
    expect(link).toHaveAttribute('href', '/jobs/run');
    fireEvent.click(link);
    expect(result.current).toBe('/jobs/run');
    expect(hideSpy).toHaveBeenCalledExactlyOnceWith('job-run');

    jobsState.jobs = [
      failed,
      job({
        id: 'retry',
        isTerminal: true,
        phase: 'Failed',
      }),
    ];
    rerender();
    expect(showSpy).toHaveBeenCalledTimes(2);
    expect(showSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: 'job-retry',
      }),
    );
  });

  it('shows a single warning for a completed job with errors', () => {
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
        isTerminal: true,
        phase: 'Completed',
        hasErrors: true,
      }),
    ];
    rerender();

    expect(showSpy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        color: 'yellow',
      }),
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('keeps terminal failures from the initial snapshot quiet', () => {
    const failed = job({
      isTerminal: true,
      phase: 'Failed',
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

    expect(showSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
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
    expect(showSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Metadata update: Completed with errors',
        message: 'SNES · 2 titles will retry automatically.',
        color: 'yellow',
      }),
    );
    for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
