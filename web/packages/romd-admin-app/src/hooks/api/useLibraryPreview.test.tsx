import { client, type LibraryPreviewStatsView } from '@romd/admin-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { defaultLibraryConfiguration } from '../../pages/Libraries/libraryOptions';
import { server } from '../../test/msw/server';
import { invalidateLibraryPreviews, useUpdateLibrary } from './useLibraryManagement';
import {
  cachedDraftObservation,
  useLibraryPreviewRails,
  useLibraryPreviewStats,
  useLibraryPreviewTitles,
} from './useLibraryPreview';

const titlesUrl = '*/api/libraries/:libraryId/preview';
const statsUrl = `${titlesUrl}/stats`;
const queryOf = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
const stats = (observationId: string) =>
  HttpResponse.json({
    observationId,
    checkedAt: '2026-12-31T12:00:00Z',
    collections: [],
  });
const conflict = (errorCode = 'Libraries.PreviewExpired') =>
  HttpResponse.json(
    {
      status: 409,
      errorCode,
      detail: 'Audience unavailable.',
    },
    {
      status: 409,
    },
  );
const page = (id: string, nextCursor: string | null = null) =>
  HttpResponse.json({
    items: [
      {
        id,
        name: id,
        platformName: 'SNES',
        coverUrl: null,
      },
    ],
    nextCursor,
    hasNextPage: nextCursor !== null,
  });

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return {
    promise,
    resolve,
  };
}

function harness() {
  const cache = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cache}>{children}</QueryClientProvider>
  );
  return {
    cache,
    wrapper,
  };
}

beforeEach(() =>
  client.setConfig({
    baseUrl: window.location.origin,
  }),
);
afterEach(() =>
  client.setConfig({
    baseUrl: '',
  }),
);

it('defers until an audience is selected and uses a separate Live read when Draft is blocked', async () => {
  const checks: string[] = [];
  const reads: Record<string, string>[] = [];
  server.use(
    http.get(statsUrl, ({ request }) => {
      const { view } = queryOf(request);
      checks.push(view);
      return view === 'Draft' ? conflict('Libraries.CatalogRebuilding') : stats('L1');
    }),
    http.get(titlesUrl, ({ request }) => {
      reads.push(queryOf(request));
      return page('T11');
    }),
  );
  const { cache, wrapper } = harness();
  const { result, rerender } = renderHook(
    ({ id, view }: { id?: string; view: LibraryPreviewStatsView }) => {
      const info = useLibraryPreviewStats(id, view);
      return {
        info,
        games: useLibraryPreviewTitles(info.group, {
          view,
        }),
      };
    },
    {
      wrapper,
      initialProps: {
        view: 'Draft',
      },
    },
  );
  await act(() => invalidateLibraryPreviews(cache));
  expect(result.current.info.fetchStatus).toBe('idle');
  expect(checks).toEqual([]);
  rerender({
    id: 'essentials',
    view: 'Draft',
  });
  await waitFor(() => expect(result.current.info.isError).toBe(true));
  expect(result.current.info.error?.message).toBe('Audience unavailable.');
  expect(reads).toEqual([]);
  rerender({
    id: 'essentials',
    view: 'Live',
  });
  await waitFor(() => expect(result.current.games.isSuccess).toBe(true));
  expect(checks).toEqual([
    'Draft',
    'Live',
  ]);
  expect(reads).toEqual([
    {
      observationId: 'L1',
      view: 'Live',
    },
  ]);
  expect(cachedDraftObservation(cache, 'essentials')).toBeUndefined();
});

it('restarts simultaneous expired rails as one group, then stops until a manual refresh', async () => {
  const reads: Record<string, string>[] = [];
  let checks = 0;
  server.use(
    http.get(statsUrl, () => stats(`D${++checks}`)),
    http.get(titlesUrl, ({ request }) => {
      const query = queryOf(request);
      reads.push(query);
      return query.observationId === 'D3'
        ? page(query.collectionId === 'B' ? 'T17' : 'T01')
        : conflict();
    }),
  );
  const { cache, wrapper } = harness();
  const { result } = renderHook(
    () => {
      const info = useLibraryPreviewStats('essentials');
      return {
        info,
        rails: useLibraryPreviewRails(info.group, [
          'A',
          'B',
        ]),
      };
    },
    {
      wrapper,
    },
  );
  await waitFor(() => expect(result.current.info.expired).toBe(true));
  expect(checks).toBe(2);
  expect(result.current.rails.every((rail) => !rail.data)).toBe(true);
  expect(reads.map((r) => r.observationId)).toEqual([
    'D1',
    'D1',
    'D2',
    'D2',
  ]);
  expect(reads.every((r) => r.limit === '24' && r.view === 'Draft')).toBe(true);
  act(() => result.current.info.refresh());
  await waitFor(() =>
    expect(result.current.rails.map((rail) => rail.data?.items[0].id)).toEqual([
      'T01',
      'T17',
    ]),
  );
  expect(result.current.info.expired).toBe(false);
  expect(checks).toBe(3);
  expect(cachedDraftObservation(cache, 'essentials')).toBe('D3');
  expect(cachedDraftObservation(cache, 'other')).toBeUndefined();
});

it('restarts an expired continuation at the first page with all filters and no old titles', async () => {
  let checks = 0;
  const reads: Record<string, string>[] = [];
  server.use(
    http.get(statsUrl, () => stats(`D${++checks}`)),
    http.get(titlesUrl, ({ request }) => {
      const query = queryOf(request);
      reads.push(query);
      if (query.cursor) return conflict();
      return query.observationId === 'D1' ? page('T11', 'old') : page('T12');
    }),
  );
  const { wrapper } = harness();
  const filters = {
    view: 'HiddenOnShelf' as const,
    collectionId: 'B',
    reason: 'Untracked',
    query: 'T1',
    limit: 7,
  };
  const { result } = renderHook(
    () => {
      const info = useLibraryPreviewStats('essentials');
      return useLibraryPreviewTitles(info.group, filters);
    },
    {
      wrapper,
    },
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() =>
    expect(result.current.data?.pages.flatMap((p) => p.items.map((t) => t.id))).toEqual([
      'T12',
    ]),
  );
  expect(reads).toEqual([
    {
      ...filters,
      limit: '7',
      observationId: 'D1',
    },
    {
      ...filters,
      limit: '7',
      observationId: 'D1',
      cursor: 'old',
    },
    {
      ...filters,
      limit: '7',
      observationId: 'D2',
    },
  ]);
});

it('isolates filters, cancels late responses and refreshes stats before requesting changed membership', async () => {
  const old = deferred();
  const reads: string[] = [];
  let checks = 0;
  server.use(
    http.get(statsUrl, () => stats(`D${++checks}`)),
    http.get(titlesUrl, async ({ request }) => {
      const { observationId, query } = queryOf(request);
      reads.push(`${observationId}:${query}`);
      if (query === 'T11') {
        await old.promise;
        return conflict();
      }
      return page(query);
    }),
  );
  const { cache, wrapper } = harness();
  const { result, rerender } = renderHook(
    (query: string) => {
      const info = useLibraryPreviewStats('essentials');
      return useLibraryPreviewTitles(info.group, {
        view: 'Selected',
        query,
      });
    },
    {
      wrapper,
      initialProps: 'T11',
    },
  );
  await waitFor(() =>
    expect(reads).toEqual([
      'D1:T11',
    ]),
  );
  rerender('T68');
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('T68'));
  old.resolve();
  await act(() => invalidateLibraryPreviews(cache));
  await waitFor(() =>
    expect(reads).toEqual([
      'D1:T11',
      'D1:T68',
      'D2:T68',
    ]),
  );
  expect(checks).toBe(2);
  expect(result.current.data?.pages[0].items[0].id).toBe('T68');
});

it('does not restart an unrelated 409 or mix Live reads with the observation captured for review', async () => {
  const checks: string[] = [];
  server.use(
    http.get(statsUrl, ({ request }) => {
      const { view } = queryOf(request);
      checks.push(view);
      return stats(view === 'Draft' ? 'D1' : 'L1');
    }),
    http.get(titlesUrl, () => conflict('Libraries.MaterializationInputsChanging')),
  );
  const { cache, wrapper } = harness();
  const { result, rerender } = renderHook(
    (view: LibraryPreviewStatsView) => {
      const info = useLibraryPreviewStats('essentials', view);
      return useLibraryPreviewTitles(info.group, {
        view,
      });
    },
    {
      wrapper,
      initialProps: 'Draft',
    },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  rerender('Live');
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(checks).toEqual([
    'Draft',
    'Live',
  ]);
  expect(cachedDraftObservation(cache, 'essentials')).toBe('D1');
});

it.each([
  'placement save',
  'publication',
])('restarts the in-flight first read after a %s', async (change) => {
  const beforeSave = deferred();
  let checks = 0;
  server.use(
    http.get(statsUrl, async () => {
      if (++checks === 1) {
        await beforeSave.promise;
        return stats('D1');
      }
      return stats('D2');
    }),
    http.get('*/api/libraries/:libraryId/setup', () =>
      HttpResponse.json({
        revision: 'D1',
        configuration: {
          shelves: [],
        },
      }),
    ),
    http.put('*/api/libraries/:libraryId/setup', () =>
      HttpResponse.json({
        id: 'essentials',
        revision: 'D2',
      }),
    ),
  );
  const { cache, wrapper } = harness();
  const { result } = renderHook(
    () => ({
      info: useLibraryPreviewStats('essentials'),
      save: useUpdateLibrary(),
    }),
    {
      wrapper,
    },
  );
  await waitFor(() => expect(checks).toBe(1));
  if (change === 'publication') {
    act(() => {
      void invalidateLibraryPreviews(cache);
    });
  } else {
    act(() =>
      result.current.save.mutate({
        libraryId: 'essentials',
        revision: 'D1',
        request: {
          name: 'Essentials',
          isDefault: false,
          configuration: {
            ...defaultLibraryConfiguration,
            shelves: [
              {
                collectionId: 'B',
                isFeatured: false,
              },
            ],
          },
        },
      }),
    );
  }
  try {
    await waitFor(() => expect(result.current.info.data?.observationId).toBe('D2'));
  } finally {
    beforeSave.resolve();
  }
  if (change === 'placement save')
    await waitFor(() => expect(result.current.save.isSuccess).toBe(true));
  expect(cachedDraftObservation(cache, 'essentials')).toBe('D2');
});
