import { getConsumerLibraryPublication } from '@romd/consumer-api-client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fetchPlayerCapability } from '../services/playerBridge';
import {
  browserPlaybackCapabilityQueryKey,
  useBrowserPlaybackAvailability,
  useBrowserPlaybackCapability,
} from './useBrowserPlaybackCapability';
import { LibraryPublicationObserver } from './useLibraryRefresh';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'account',
    },
    isAuthenticated: true,
  }),
}));
vi.mock('@romd/consumer-api-client', () => ({
  getConsumerLibraryPublication: vi.fn(),
}));
vi.mock('../services/playerBridge', () => ({
  fetchPlayerCapability: vi.fn(),
}));

function PlaybackDiscovery() {
  useBrowserPlaybackCapability();
  return null;
}

it('reruns a temporary discovery failure on reconnect without caching a denial', async () => {
  const client = new QueryClient();
  const discovery = vi
    .mocked(fetchPlayerCapability)
    .mockResolvedValueOnce({
      status: 'unavailable',
      reason: 'Temporary failure',
      retryable: true,
    })
    .mockResolvedValueOnce({
      status: 'unavailable',
      reason: 'Player disabled',
    });
  const online = onlineManager.isOnline();
  onlineManager.setOnline(false);
  try {
    const { result } = renderHook(() => useBrowserPlaybackAvailability('gc'), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(client.getQueryData(browserPlaybackCapabilityQueryKey)).toBeUndefined();
    expect(discovery).toHaveBeenCalledOnce();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.reason).toBe('Player disabled'));
    expect(discovery).toHaveBeenCalledTimes(2);
  } finally {
    onlineManager.setOnline(online);
    discovery.mockReset();
  }
});

it('leaves the library in a settled state after a stalled player discovery', async () => {
  const client = new QueryClient();
  const discovery = vi
    .mocked(fetchPlayerCapability)
    .mockImplementationOnce(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useBrowserPlaybackAvailability('gc'), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(result.current.loading).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(15_010));
    expect(discovery).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({
      available: false,
      loading: false,
      reason: expect.stringMatching(/try again from game details/i),
    });
  } finally {
    discovery.mockReset();
    vi.useRealTimers();
  }
});

it('discards warmed library pages when the same account receives a new publication', async () => {
  vi.mocked(getConsumerLibraryPublication)
    .mockResolvedValueOnce({
      data: {
        version: 'previous',
      },
    } as never)
    .mockResolvedValueOnce({
      data: {
        version: 'current',
      },
    } as never);
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  const reset = vi.spyOn(client, 'resetQueries');
  const versionKey = [
    'library-publication',
    'account',
  ];
  const catalogKey = [
    'consumer',
    'catalog',
    {},
  ];
  client.setQueryData(
    [
      'consumer',
      'currentUser',
    ],
    {
      id: 'account',
    },
  );
  render(
    <QueryClientProvider client={client}>
      <LibraryPublicationObserver />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(client.getQueryData(versionKey)).toBe('previous'));
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
  client.setQueryData(catalogKey, {
    pages: [
      'previous page',
    ],
    pageParams: [
      'previous cursor',
    ],
  });
  expect(client.getQueryData(catalogKey)).toBeDefined();
  await act(async () => {
    await client.refetchQueries({
      queryKey: versionKey,
    });
  });

  await waitFor(() => expect(client.getQueryData(catalogKey)).toBeUndefined());
  expect(
    client.getQueryData([
      'consumer',
      'currentUser',
    ]),
  ).toEqual({
    id: 'account',
  });
});

it('reconciles Browse on the first observation while preserving a mounted player', async () => {
  let finishObservation: (() => void) | undefined;
  vi.mocked(getConsumerLibraryPublication).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finishObservation = resolve;
    });
    return {
      data: {
        version: 'current',
      },
    } as never;
  });
  const client = new QueryClient();
  const titleKey = [
    'consumer',
    'title',
    'game',
  ];
  const playerKey = [
    'consumer',
    'playbackTitle',
    'account',
    'game',
  ];
  const playing = {
    id: 'game',
  };
  render(
    <QueryClientProvider client={client}>
      <LibraryPublicationObserver />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(finishObservation).toBeDefined());
  client.setQueryData(titleKey, {
    id: 'game',
  });
  client.setQueryData(playerKey, playing);

  await act(async () => finishObservation?.());

  await waitFor(() => expect(client.getQueryData(titleKey)).toBeUndefined());
  expect(client.getQueryData(playerKey)).toBe(playing);
});

it('keeps a pending playback discovery when the first observation resets Browse', async () => {
  let finishObservation: (() => void) | undefined;
  vi.mocked(getConsumerLibraryPublication).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finishObservation = resolve;
    });
    return {
      data: {
        version: 'current',
      },
    } as never;
  });
  // Hold the real query and its consumed signal, as a slow player origin does
  // right after sign-in while the first publication observation resolves.
  vi.mocked(fetchPlayerCapability).mockImplementation(() => new Promise<never>(() => {}));
  const client = new QueryClient();
  const titleKey = [
    'consumer',
    'title',
    'game',
  ];
  render(
    <QueryClientProvider client={client}>
      <LibraryPublicationObserver />
      <PlaybackDiscovery />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(finishObservation).toBeDefined());
  await waitFor(() => expect(fetchPlayerCapability).toHaveBeenCalledTimes(1));
  const signal = vi.mocked(fetchPlayerCapability).mock.calls[0]?.[0];
  if (!signal) throw new Error('Discovery must consume its cancellation signal');
  client.setQueryData(titleKey, {
    id: 'game',
  });

  await act(async () => finishObservation?.());

  await waitFor(() => expect(client.getQueryData(titleKey)).toBeUndefined());
  expect(signal.aborted).toBe(false);
  expect(fetchPlayerCapability).toHaveBeenCalledTimes(1);
});
