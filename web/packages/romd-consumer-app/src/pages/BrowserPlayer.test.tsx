import { Blob as NativeBlob } from 'node:buffer';
import { createHash } from 'node:crypto';
import { MantineProvider } from '@mantine/core';
import type { ConsumerPlatformBiosItem, ConsumerReleaseManifest } from '@romd/consumer-api-client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import { User } from 'oidc-client-ts';
import {
  createMemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useBlocker,
  useLocation,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCachedSession, userManager } from '../auth/userManager';
import { issueReleaseManifest, useTitleDetail } from '../hooks/useConsumerLibrary';
import {
  createBrowserBiosPreferenceKey,
  createBrowserSaveId,
} from '../services/browserSaveIdentity';
import { render } from '../test/utils/render';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { BrowserPlayer } from './BrowserPlayer';

const bridgeHarness = vi.hoisted(() => ({
  create: vi.fn(),
  shutdown: vi.fn<() => Promise<void>>(),
  dispose: vi.fn(),
  control: vi.fn(),
  setShell: vi.fn(),
  setSound: vi.fn(),
  changeBinding: vi.fn(),
  setLayout: vi.fn(),
  transport: vi.fn(),
  requestSaves:
    vi.fn<
      () => Promise<{
        ok: boolean;
        file?: Blob;
        fileName?: string;
      }>
    >(),
  saveWarning: undefined as string | undefined,
}));
const activityHarness = vi.hoisted(() => ({
  put: vi.fn(),
}));

vi.mock('../hooks/useConsumerLibrary', () => ({
  issueReleaseManifest: vi.fn(),
  useTitleDetail: vi.fn(),
}));

vi.mock('../hooks/usePlayActivity', () => ({
  putPlaySessionSnapshot: activityHarness.put,
}));

vi.mock('../services/playerBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/playerBridge')>();
  return {
    ...actual,
    createPlayerBridge: bridgeHarness.create,
    fetchPlayerCapability: async (signal: AbortSignal) => {
      const result = await actual.fetchPlayerCapability(signal);
      if (result.status === 'available' && bridgeHarness.saveWarning) {
        result.capability.saveStorageWarning = bridgeHarness.saveWarning;
      }
      return result;
    },
  };
});

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  return {
    ...actual,
    useBlocker: vi.fn(() => ({
      state: 'unblocked',
      location: undefined,
      proceed: undefined,
      reset: undefined,
    })),
  };
});

const authHarness = vi.hoisted(() => ({
  userId: 'person-a',
  authenticated: true,
}));
vi.mock('../contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/AuthContext')>()),
  useAuth: () => ({
    user: {
      id: authHarness.userId,
    },
    isAuthenticated: authHarness.authenticated,
    isLoading: false,
  }),
}));

const helloSha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
const biosItem = {
  biosId: 'bios-1',
  name: 'System BIOS',
  fileName: 'Example.rom',
  isAvailable: true,
  sizeBytes: '8192',
  // 8 KiB of zeros.
  sha256: '9f1dcbc35c350d6027f98be0f5c8b43b42ca52b7604459c0c42be3aa88913d47',
  contentGrant: {
    downloadUrl: '/delivery/bios/selected',
    expiresAt: '2099-01-01T00:00:00Z',
  },
};
const alternateBios = {
  ...biosItem,
  name: 'Alternate',
  // 8 KiB filled with 0x01.
  sha256: '6ba042a6672c64272ce75901468fd210026cd674fe9f1e11b46c9302e47e2136',
  contentGrant: {
    ...biosItem.contentGrant,
    downloadUrl: '/delivery/bios/other',
  },
};

function biosPreferenceKey() {
  return createBrowserBiosPreferenceKey(
    createManifest().serverInstanceId,
    authHarness.userId,
    'coleco',
  );
}

describe('BrowserPlayer', () => {
  beforeEach(() => {
    vi.mocked(issueReleaseManifest).mockReset();
    authHarness.userId = 'person-a';
    authHarness.authenticated = true;
    vi.mocked(useBlocker).mockReturnValue({
      state: 'unblocked',
      location: undefined,
      proceed: undefined,
      reset: undefined,
    });
    bridgeHarness.saveWarning = undefined;
    bridgeHarness.create.mockReset();
    bridgeHarness.shutdown.mockReset();
    bridgeHarness.dispose.mockReset();
    bridgeHarness.control.mockReset();
    bridgeHarness.setShell.mockReset();
    bridgeHarness.setLayout.mockReset();
    bridgeHarness.changeBinding.mockReset();
    bridgeHarness.setSound.mockReset();
    bridgeHarness.transport.mockReset();
    bridgeHarness.requestSaves.mockReset();
    bridgeHarness.shutdown.mockResolvedValue();
    activityHarness.put.mockReset();
    activityHarness.put.mockResolvedValue(undefined);
    bridgeHarness.create.mockReturnValue({
      ready: Promise.resolve({
        features: [
          'session-resume',
        ],
        type: 'hello',
        protocol: 2,
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
        },
        cores: [
          'snes9x',
        ],
      }),
      shutdown: bridgeHarness.shutdown,
      dispose: bridgeHarness.dispose,
      control: bridgeHarness.control,
      setShell: bridgeHarness.setShell,
      setSound: bridgeHarness.setSound,
      changeBinding: bridgeHarness.changeBinding,
      setLayout: bridgeHarness.setLayout,
      transport: bridgeHarness.transport,
      requestSaves: bridgeHarness.requestSaves,
    });
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:verified');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    clearCachedSession();
    vi.unstubAllGlobals();
  });

  async function prepareLiveIssuer(subject: string) {
    await userManager.events.load(
      new User({
        access_token: 'test',
        token_type: 'Bearer',
        profile: {
          sub: subject,
        },
      }),
    );
    const actual = await vi.importActual<typeof import('../hooks/useConsumerLibrary')>(
      '../hooks/useConsumerLibrary',
    );
    preparePlayable();
    vi.mocked(issueReleaseManifest).mockImplementation(actual.issueReleaseManifest);
    return vi.mocked(fetch).mockReset();
  }

  it('refuses to issue a manifest after the active account changes', async () => {
    const requests = await prepareLiveIssuer('person-b');
    queuePlayerConfig('snes9x', true);
    renderPlayer();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not prepare your game/i);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it.each([
    'portal configuration',
    'player configuration',
    'player JSON',
    'release manifest',
  ])('times out a stalled %s and retries with fresh metadata on the same page', async (stage) => {
    const requests = await prepareLiveIssuer(authHarness.userId);
    const stalled = Promise.withResolvers<Response>();
    const body = Promise.withResolvers<unknown>();
    const origin = jsonResponse({
      playerOrigin: 'http://player.localhost:5175',
    });
    if (stage === 'release manifest') queuePlayerConfig('snes9x', true);
    else if (stage !== 'portal configuration') requests.mockResolvedValueOnce(origin);
    if (stage === 'player JSON') {
      const response = jsonResponse({});
      vi.spyOn(response, 'json').mockReturnValue(body.promise);
      requests.mockResolvedValueOnce(response);
    } else {
      requests.mockReturnValueOnce(stalled.promise);
    }
    vi.useFakeTimers();
    renderPlayer();
    await act(() => vi.advanceTimersByTimeAsync(14_999));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const count = stage === 'portal configuration' ? 1 : stage === 'release manifest' ? 3 : 2;
    expect(requests).toHaveBeenCalledTimes(count);
    const [request, options] = requests.mock.calls[count - 1];
    const signal = request instanceof Request ? request.signal : options?.signal;
    expect(signal?.aborted).toBe(false);
    if (stage === 'release manifest')
      expect(request).toMatchObject({
        method: 'POST',
      });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent(/preparing your game timed out/i);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
    vi.useRealTimers();

    requests.mockReset();
    queuePlayerConfig('snes9x', true);
    requests
      .mockResolvedValueOnce(jsonResponse(createManifest()))
      .mockResolvedValueOnce(new Response('hello'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Try again',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(requests).toHaveBeenCalledTimes(4);
    expect(requests.mock.calls[2][0]).toMatchObject({
      method: 'POST',
    });
    await act(async () => {
      stalled.resolve(stage === 'portal configuration' ? origin : jsonResponse(createManifest()));
      body.resolve({});
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(bridgeHarness.create).toHaveBeenCalledOnce();
    expect(requests).toHaveBeenCalledTimes(4);
  });

  it('neither replays offline grants on reconnect nor caches a successful retry', async () => {
    const requests = await prepareLiveIssuer(authHarness.userId);
    const stalled = Promise.withResolvers<Response>();
    queuePlayerConfig('snes9x', true);
    requests.mockReturnValueOnce(stalled.promise);
    const client = new QueryClient();
    const online = onlineManager.isOnline();
    onlineManager.setOnline(false);
    try {
      vi.useFakeTimers();
      render(
        <QueryClientProvider client={client}>
          <Routes>
            <Route
              path="/titles/:titleId/releases/:releaseId/play"
              element={<BrowserPlayer />}
            />
          </Routes>
        </QueryClientProvider>,
        {
          withAuth: false,
          routerOptions: {
            initialEntries: [
              '/titles/title-1/releases/release-1/play',
            ],
          },
        },
      );
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);
      expect(requests).toHaveBeenCalledTimes(3);
      expect((requests.mock.calls[2][0] as Request).signal.aborted).toBe(true);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
      vi.useRealTimers();
      await act(async () => {
        onlineManager.setOnline(true);
        stalled.resolve(jsonResponse(createManifest()));
      });
      expect(requests).toHaveBeenCalledTimes(3);
      expect(bridgeHarness.create).not.toHaveBeenCalled();
      queuePlayerConfig('snes9x', true);
      requests
        .mockResolvedValueOnce(jsonResponse(createManifest()))
        .mockResolvedValueOnce(new Response('hello'));
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Try again',
        }),
      );
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
      expect(requests).toHaveBeenCalledTimes(7);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      onlineManager.setOnline(online);
    }
  });

  it('rejects a grant for another title before fetching content', async () => {
    const manifest = createManifest();
    manifest.titleId = 'another-title';
    const issue = preparePlayable(createTitle(), manifest);
    renderPlayer();
    expect(await screen.findByRole('alert')).toHaveTextContent(/unable to check this release/i);
    expect(issue).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('keeps transport details out of metadata failures', async () => {
    const issue = preparePlayable();
    issue.mockRejectedValueOnce(new Error('https://private.invalid?grant=sensitive'));
    renderPlayer();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not prepare your game/i);
    expect(alert).not.toHaveTextContent(/private|sensitive/);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('aborts a pending player configuration request on unmount', async () => {
    const issue = preparePlayable();
    const stalled = Promise.withResolvers<Response>();
    vi.mocked(fetch)
      .mockReset()
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockReturnValueOnce(stalled.promise);
    const view = renderPlayer();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const signal = vi.mocked(fetch).mock.calls[1][1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => stalled.resolve(jsonResponse({})));
    expect(issue).not.toHaveBeenCalled();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it.each([
    'timeout',
    'wrong title',
  ])('stops an expired track grant renewal and revokes the verified descriptor on %s', async (failure) => {
    // jsdom Blob lacks text(). Use the native implementation for the real CUE parser.
    vi.stubGlobal('Blob', NativeBlob);
    const sheet = 'FILE "one.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00';
    const title = createTitle();
    title.system.key = 'psx';
    const manifest = createManifest();
    manifest.systemKey = 'psx';
    manifest.runtime.packaging = 'direct_files';
    manifest.runtime.launch = {
      type: 'file',
      relativePath: 'game.cue',
    };
    const item = manifest.items[0];
    manifest.items = [
      {
        ...item,
        relativePath: 'game.cue',
        sizeBytes: String(sheet.length),
        sha256: createHash('sha256').update(sheet).digest('hex'),
      },
      {
        ...item,
        relativePath: 'one.bin',
      },
    ];
    const renewal = Promise.withResolvers<ConsumerReleaseManifest>();
    const issue = preparePlayable(title, manifest, 'pcsx_rearmed');
    issue.mockResolvedValueOnce(manifest).mockReturnValueOnce(renewal.promise);
    vi.mocked(fetch).mockReset();
    queuePlayerConfig('pcsx_rearmed', true);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(sheet))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 401,
        }),
      );
    vi.useFakeTimers();
    renderPlayer();
    await act(async () => {
      await vi.waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    });
    const { signal, releaseId } = issue.mock.calls[1][0];
    expect(releaseId).toBe(manifest.releaseId);
    expect(signal.aborted).toBe(false);
    if (failure === 'timeout') {
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(signal.aborted).toBe(true);
      expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);
      await act(async () => renewal.resolve(manifest));
    } else {
      await act(async () =>
        renewal.resolve({
          ...manifest,
          titleId: 'another-title',
        }),
      );
      expect(screen.getByRole('alert')).toHaveTextContent(/unable to check this release/i);
    }
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:verified');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('authorizes each launch, skips repeat downloads and isolates server and account changes', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('Blob', NativeBlob);
    async function play(expectedRequests: number, server = 'server-a') {
      vi.mocked(fetch).mockReset();
      bridgeHarness.create.mockClear();
      const manifest = createManifest();
      manifest.serverInstanceId = server;
      const issue = preparePlayable(createTitle(), manifest);
      const view = renderPlayer();
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
      expect(issue).toHaveBeenCalledExactlyOnceWith({
        accountId: authHarness.userId,
        releaseId: manifest.releaseId,
        signal: expect.any(AbortSignal),
      });
      // Always request both player configurations, even when the ROM is local.
      expect(fetch).toHaveBeenCalledTimes(expectedRequests);
      view.unmount();
    }
    await play(3);
    await play(2);
    vi.mocked(fetch).mockReset();
    bridgeHarness.create.mockClear();
    const issue = preparePlayable();
    issue.mockRejectedValueOnce(new Error('Release access revoked'));
    const view = renderPlayer();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not prepare your game/i);
    expect(alert).not.toHaveTextContent('Release access revoked');
    expect(issue).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
    view.unmount();
    authHarness.userId = 'person-b';
    await play(3);
    await play(3, 'server-b');
  });

  it('stops before issuing a manifest when an older player only advertises the shared Genesis core', async () => {
    const title = createTitle();
    title.system.key = 'segacd';
    const issue = preparePlayable(title, createManifest(), 'genesis_plus_gx', 'hello', false);
    renderPlayer();
    expect(await screen.findByText(/needs an update/)).toBeInTheDocument();
    expect(issue).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('stops a direct GameCube launch before issuing a grant without isolation', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    const title = createTitle();
    title.system.key = 'gc';
    const issue = preparePlayable(title, createManifest(), 'dolphin');
    renderPlayer();
    expect(
      await screen.findByText(/isolated browser with WebGPU and WebAssembly JSPI/),
    ).toBeInTheDocument();
    expect(issue).not.toHaveBeenCalled();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  function gameCubeBrowser(requestAdapter: () => Promise<unknown>) {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('WebGL2RenderingContext', vi.fn());
    vi.stubGlobal('DecompressionStream', vi.fn());
    vi.stubGlobal(
      'HTMLCanvasElement',
      class {
        transferControlToOffscreen() {}
      },
    );
    vi.stubGlobal('WebAssembly', {
      Suspending: vi.fn(),
    });
    const original = navigator;
    vi.stubGlobal(
      'navigator',
      Object.create(original, {
        gpu: {
          value: {
            requestAdapter,
          },
        },
      }),
    );
    return getContext;
  }

  it('stops before granting a disc when WebGPU is present without an adapter', async () => {
    const requestAdapter = vi.fn().mockResolvedValue(null);
    gameCubeBrowser(requestAdapter);
    const title = createTitle();
    title.system.key = 'gc';
    const issue = preparePlayable(title, createManifest(), 'dolphin');
    renderPlayer();
    expect(await screen.findByText(/working WebGPU adapter/)).toBeInTheDocument();
    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(issue).not.toHaveBeenCalled();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('rejects an advertised but unavailable WebGL 2 context before granting a disc', async () => {
    const getContext = gameCubeBrowser(async () => ({}));
    const title = createTitle();
    title.system.key = 'gc';
    const issue = preparePlayable(title, createManifest(), 'dolphin');
    renderPlayer();
    expect(await screen.findByText(/working WebGL 2 context/)).toBeInTheDocument();
    expect(getContext).toHaveBeenCalledWith('webgl2');
    expect(issue).not.toHaveBeenCalled();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('keeps an unavailable GameCube disc blocked until retry obtains a fresh grant', async () => {
    gameCubeBrowser(async () => ({})).mockReturnValue({
      isContextLost: () => false,
      getExtension: vi.fn().mockReturnValue(null),
    } as WebGL2RenderingContext);
    const title = createTitle();
    title.system.key = 'gc';
    const manifest = createManifest();
    manifest.systemKey = 'gc';
    manifest.runtime.packaging = 'direct_files';
    manifest.runtime.launch = {
      type: 'file',
      relativePath: 'Game.iso',
    };
    manifest.items[0].relativePath = 'Game.iso';
    const denied = structuredClone(manifest);
    denied.isDeliveryComplete = false;
    const item = denied.items[0];
    item.isAvailable = false;
    item.contentGrant = null;
    item.sha256 = null;
    item.formats = (
      [
        'original',
        'rvz',
      ] as const
    ).map((format) => ({
      format,
      state: 'unsupported',
      label: format,
      relativePath: format === 'rvz' ? 'Game.rvz' : 'Game.iso',
      profileVersion: 'unknown',
      runtimeApplicability: [],
    }));
    const issue = preparePlayable(title, manifest, 'dolphin');
    issue.mockResolvedValueOnce(denied);
    renderPlayer();
    expect(await screen.findByRole('alert')).toHaveTextContent('check media verification');
    expect(issue).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();

    vi.mocked(fetch).mockReset();
    queuePlayerResponses('dolphin', 'hello', true);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Try again',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(issue).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(bridgeHarness.create.mock.calls[0][2]).toMatchObject({
      core: 'dolphin',
      verifiedFile: {
        contentSha256: helloSha256,
        relativePath: 'Game.iso',
      },
    });
  });

  it('allows a slow verified GameCube disc transfer and sends the account-scoped save without a BIOS', async () => {
    const loseContext = vi.fn();
    const getExtension = vi.fn().mockReturnValue({
      loseContext,
    });
    gameCubeBrowser(async () => ({})).mockReturnValue({
      isContextLost: () => false,
      getExtension,
    } as WebGL2RenderingContext);
    const title = createTitle();
    title.system.key = 'gc';
    const manifest = createManifest();
    manifest.systemKey = 'gc';
    manifest.runtime.packaging = 'direct_files';
    manifest.runtime.launch = {
      type: 'file',
      relativePath: 'Game.rvz',
    };
    manifest.items[0].relativePath = 'Game.rvz';
    preparePlayable(title, manifest, 'dolphin');
    const disc = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReset();
    queuePlayerConfig('dolphin', true);
    vi.mocked(fetch).mockReturnValueOnce(disc.promise);
    vi.useFakeTimers();
    renderPlayer();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(vi.mocked(fetch).mock.calls[2][1]?.signal?.aborted).toBe(false);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
    vi.useRealTimers();
    await act(async () => disc.resolve(new Response('hello')));
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    const [frame, , load] = bridgeHarness.create.mock.calls[0];
    expect(getExtension).toHaveBeenCalledWith('WEBGL_lose_context');
    expect(loseContext).toHaveBeenCalledOnce();
    expect(frame).toHaveAttribute('allow', expect.stringContaining('cross-origin-isolated'));
    expect(load).toMatchObject({
      core: 'dolphin',
      disc: {
        system: 'gc',
        tracks: [],
      },
      saveId: await createBrowserSaveId(manifest.serverInstanceId, authHarness.userId, helloSha256),
      verifiedFile: {
        contentSha256: helloSha256,
        relativePath: 'Game.rvz',
      },
    });
    expect(load.verifiedBios).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('uses the built-in PlayStation BIOS with no ROMD matches and allows a local override', async () => {
    const title = createTitle();
    title.system.key = 'psx';
    const manifest = createManifest();
    manifest.systemKey = 'psx';
    manifest.runtime.packaging = 'direct_files';
    manifest.runtime.launch = {
      type: 'file',
      relativePath: 'Game.chd',
    };
    manifest.items[0].relativePath = 'Game.chd';
    preparePlayable(title, manifest, 'pcsx_rearmed');
    const empty = {
      systemKey: 'psx',
      items: [],
    };
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(empty));
    renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    const load = bridgeHarness.create.mock.calls[0][2];
    expect(load.disc).toEqual({
      system: 'psx',
      tracks: [],
      builtin: true,
    });
    expect(load.verifiedBios).toBeUndefined();
    expect(vi.mocked(fetch).mock.calls[3][0]).toMatchObject({
      url: `${window.location.origin}/api/systems/psx/bios`,
    });
    act(() =>
      bridgeHarness.create.mock.calls[0][3]({
        event: 'ready',
      }),
    );
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(empty));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change BIOS',
      }),
    );
    await screen.findByText('No matching BIOS is available from ROMD.');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use a local file',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
    const local = bridgeHarness.create.mock.calls[1][2];
    expect(local.disc).toEqual({
      system: 'psx',
      tracks: [],
    });
    expect(local.verifiedFile).toBe(load.verifiedFile);
    expect(local.saveId).toBe(load.saveId);
  });

  it('automatically verifies one distinct BIOS without replacing a previous preference', async () => {
    const key = await biosPreferenceKey();
    localStorage.setItem(key, alternateBios.sha256);
    prepareColeco([
      biosItem,
      {
        ...biosItem,
        sha256: biosItem.sha256.toUpperCase(),
      },
      {
        ...alternateBios,
        isAvailable: false,
      },
    ]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192)));
    renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(bridgeHarness.create.mock.calls[0][2].verifiedBios.size).toBe(8192);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(localStorage.getItem(key)).toBe(alternateBios.sha256);
  });

  it('reuses a verified selection with a fresh grant for a different game on the same account', async () => {
    prepareColeco([
      alternateBios,
      biosItem,
      {
        ...biosItem,
        name: 'Repeated DAT group',
        sha256: biosItem.sha256.toUpperCase(),
      },
    ]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192)));
    const first = renderPlayer();
    const choice = await screen.findByRole('radio', {
      name: 'System BIOS',
    });
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(vi.mocked(fetch).mock.calls[3][0]).toMatchObject({
      url: `${window.location.origin}/api/systems/coleco/bios`,
      cache: 'no-store',
    });
    fireEvent.click(choice);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use ROMD BIOS',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenLastCalledWith(
      `${window.location.origin}/delivery/bios/selected`,
      expect.objectContaining({
        credentials: 'omit',
        cache: 'no-store',
      }),
    );
    const load = bridgeHarness.create.mock.calls[0][2];
    expect(load.verifiedBios).toBeInstanceOf(Blob);
    expect(load.verifiedBios.size).toBe(8192);
    expect(JSON.stringify(load)).not.toContain('/delivery/bios/');
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(localStorage.getItem(await biosPreferenceKey())).toBe(biosItem.sha256);
    first.unmount();

    const secondGame = prepareColeco(
      [
        alternateBios,
        {
          ...biosItem,
          name: 'Renamed',
          contentGrant: {
            ...biosItem.contentGrant,
            downloadUrl: '/delivery/bios/fresh',
          },
        },
      ],
      2,
    );
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192)));
    renderPlayer(undefined, secondGame);
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenLastCalledWith(
      `${window.location.origin}/delivery/bios/fresh`,
      expect.anything(),
    );
    expect(bridgeHarness.create.mock.calls[1][2].verifiedBios.size).toBe(8192);
    expect(bridgeHarness.create.mock.calls[1][2].saveId).not.toBe(load.saveId);
  });

  it('distinguishes identical labels with accessible SHA-256 prefixes, even when the first eight digits match', async () => {
    const collision = {
      ...alternateBios,
      name: biosItem.name,
      sha256: biosItem.sha256.slice(0, 8) + 'a'.repeat(56),
    };
    prepareColeco([
      collision,
      biosItem,
      alternateBios,
    ]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192)));
    renderPlayer();
    const [first, second] = await screen.findAllByRole('radio', {
      name: biosItem.name,
    });
    expect(first).toHaveAccessibleDescription('Example.rom · SHA-256 9f1dcbc3aaaa');
    expect(second).toHaveAccessibleDescription('Example.rom · SHA-256 9f1dcbc35c35');
    expect(
      screen.getByRole('radio', {
        name: alternateBios.name,
      }),
    ).toHaveAccessibleDescription('Example.rom');
    fireEvent.click(second);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use ROMD BIOS',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(localStorage.getItem(await biosPreferenceKey())).toBe(biosItem.sha256);
  });

  it('allows a remembered BIOS to be changed before Start without downloading the game again', async () => {
    const key = await biosPreferenceKey();
    localStorage.setItem(key, alternateBios.sha256);
    const items = [
      biosItem,
      alternateBios,
    ];
    prepareColeco(items);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(new Uint8Array(8192).fill(1)))
      .mockResolvedValueOnce(
        jsonResponse({
          systemKey: 'coleco',
          items,
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array(8192)));
    renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    const load = bridgeHarness.create.mock.calls[0][2];
    act(() =>
      bridgeHarness.create.mock.calls[0][3]({
        event: 'ready',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change BIOS',
      }),
    );
    expect(
      await screen.findByRole('radio', {
        name: 'Alternate',
      }),
    ).toBeChecked();
    expect(bridgeHarness.dispose).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole('radio', {
        name: 'System BIOS',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use ROMD BIOS',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
    expect(bridgeHarness.create.mock.calls[1][2].verifiedFile).toBe(load.verifiedFile);
    expect(bridgeHarness.create.mock.calls[1][2].saveId).toBe(load.saveId);
    expect(localStorage.getItem(key)).toBe(biosItem.sha256);
  });

  it('asks again when a remembered BIOS is missing and never saves a failed choice', async () => {
    const key = await biosPreferenceKey();
    localStorage.setItem(key, 'a'.repeat(64));
    prepareColeco([
      biosItem,
      alternateBios,
    ]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192).fill(1)));
    renderPlayer();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Use ROMD BIOS',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not download and verify');
    expect(localStorage.getItem(key)).toBe('a'.repeat(64));
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('can choose a BIOS when preference storage is unavailable', async () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    vi.mocked(localStorage.getItem).mockImplementation(blocked);
    vi.mocked(localStorage.setItem).mockImplementation(blocked);
    try {
      prepareColeco([
        biosItem,
        alternateBios,
      ]);
      vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192)));
      renderPlayer();
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Use ROMD BIOS',
        }),
      );
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
      expect(bridgeHarness.create.mock.calls[0][2].verifiedBios.size).toBe(8192);
    } finally {
      vi.mocked(localStorage.getItem).mockReset();
      vi.mocked(localStorage.setItem).mockReset();
    }
  });

  it('keeps local BIOS selection available without a usable ROMD grant', async () => {
    prepareColeco([
      {
        ...biosItem,
        isAvailable: false,
      },
      {
        ...biosItem,
        sizeBytes: '1024',
      },
      {
        ...biosItem,
        sha256: null,
      },
      {
        ...biosItem,
        contentGrant: null,
      },
      {
        ...biosItem,
        contentGrant: {
          ...biosItem.contentGrant,
          downloadUrl: 'https://other.test/delivery/bios/wrong',
        },
      },
      {
        ...biosItem,
        contentGrant: {
          ...biosItem.contentGrant,
          downloadUrl: '/delivery/content/wrong',
        },
      },
    ]);
    renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(bridgeHarness.create.mock.calls[0][2]).not.toHaveProperty('verifiedBios');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('rejects corrupt firmware, requests fresh grants on retry, and still allows a local file', async () => {
    prepareColeco([
      biosItem,
    ]);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(new Uint8Array(8192).fill(1)))
      .mockResolvedValueOnce(
        jsonResponse({
          systemKey: 'other',
          items: [
            biosItem,
          ],
        }),
      );
    renderPlayer();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not download and verify');
    expect(bridgeHarness.create).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Try again',
      }),
    );
    await screen.findByText(/Could not check ROMD/);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use a local file',
      }),
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(bridgeHarness.create.mock.calls[0][2]).not.toHaveProperty('verifiedBios');
  });

  it('aborts an in-flight BIOS download when leaving the player', async () => {
    prepareColeco([
      biosItem,
    ]);
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
    const view = renderPlayer();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    const signal = vi.mocked(fetch).mock.calls[4][1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('leaves fullscreen to the fallback player and keeps the frame mounted through Quit', async () => {
    const requestFullscreen = vi.fn();
    Object.defineProperty(document, 'fullscreenEnabled', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    });
    try {
      preparePlayable();
      renderPlayer();
      const frame = await screen.findByTitle(/browser player/i);
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(1));
      const onEvent = bridgeHarness.create.mock.calls[0][3];
      act(() =>
        onEvent({
          event: 'game-started',
        }),
      );
      const player = frame.closest('#romd-browser-player');
      expect(player).toHaveAttribute('data-playing');
      expect(player).not.toHaveAttribute('data-expanded');
      expect(
        screen.queryByRole('button', {
          name: /full ?screen|expand player|restore player size/i,
        }),
      ).not.toBeInTheDocument();
      expect(requestFullscreen).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Quit',
        }),
      );
      const dialog = await screen.findByRole('dialog', {
        name: 'Leave this game?',
      });
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: 'Keep playing',
        }),
      );
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(screen.getByTitle(/browser player/i)).toBe(frame);
      expect(bridgeHarness.create).toHaveBeenCalledOnce();
      expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
      Reflect.deleteProperty(document, 'fullscreenEnabled');
    }
  });

  it('auto-starts a playable Release and presents save-storage warnings before play', async () => {
    bridgeHarness.saveWarning =
      'This player runs on a different site. Export important saves before switching portals.';
    vi.mocked(issueReleaseManifest).mockResolvedValue(createManifest());
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response(new TextEncoder().encode('hello'), {
          status: 200,
          headers: {
            'Content-Length': '5',
            'Content-Type': 'application/octet-stream',
          },
        }),
      );

    renderPlayer();

    expect(useTitleDetail).toHaveBeenCalledWith('title-1', {
      playbackAccountId: 'person-a',
    });
    await waitFor(() => {
      expect(issueReleaseManifest).toHaveBeenCalledWith({
        accountId: authHarness.userId,
        releaseId: 'release-1',
        signal: expect.any(AbortSignal),
      });
    });
    expect(await screen.findByText(/loading your player/i)).toBeInTheDocument();
    const frame = screen.getByTitle(/browser player/i);

    expect(frame).toBeInTheDocument();
    expect(frame).toHaveAttribute('allow', 'autoplay; gamepad; fullscreen; screen-wake-lock');
    expect(frame).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-pointer-lock allow-downloads',
    );
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(frame).toHaveAttribute('src', 'http://player.localhost:5175/');
    expect(frame).not.toHaveAttribute('allowfullscreen');
    expect(screen.getByText(/This player runs on a different site/)).toBeVisible();
    expect(screen.getByTestId('player-stage')).toContainElement(frame);
    expect(
      screen.getByRole('heading', {
        name: 'Super Metroid',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Back to game details',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Quit',
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/manual & map/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^notes$/i)).not.toBeInTheDocument();
  });

  it('keeps unsupported platforms Download-only without requesting a manifest', async () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: {
        ...createTitle(),
        system: {
          key: 'ps2',
          name: 'PlayStation 2',
          compactLabel: 'PlayStation 2',
        },
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);

    renderPlayer();

    expect(await screen.findByText(/this platform is not mapped/i)).toBeInTheDocument();
    expect(issueReleaseManifest).not.toHaveBeenCalled();
  });

  it('uses separate identities after an account switch and ignores events from the old frame', async () => {
    preparePlayable();
    const view = renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    const firstId = bridgeHarness.create.mock.calls[0][2].saveId;
    const oldEvent = bridgeHarness.create.mock.calls[0][3];
    expect(firstId).toMatch(/^[a-f0-9]{64}$/);
    authHarness.userId = 'person-b';
    preparePlayable();
    view.rerender(
      <Routes>
        <Route
          path="/titles/:titleId/releases/:releaseId/play"
          element={<BrowserPlayer />}
        />
      </Routes>,
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
    expect(bridgeHarness.create.mock.calls[1][2].saveId).not.toBe(firstId);
    act(() =>
      oldEvent({
        event: 'game-started',
      }),
    );
    expect(activityHarness.put).not.toHaveBeenCalled();
  });

  it('does not prepare a game without an authenticated save owner', () => {
    authHarness.authenticated = false;
    preparePlayable();
    renderPlayer();
    expect(screen.getByText('Sign in to use your browser saves.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(bridgeHarness.create).not.toHaveBeenCalled();
  });

  it('cannot navigate from an old account’s pending exit activity after replacement', async () => {
    preparePlayable();
    const view = renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    const oldEvent = bridgeHarness.create.mock.calls[0][3];
    act(() =>
      oldEvent({
        event: 'game-started',
      }),
    );
    let finishActivity!: () => void;
    activityHarness.put.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishActivity = resolve;
      }),
    );
    act(() =>
      oldEvent({
        event: 'exit',
      }),
    );
    authHarness.userId = 'person-b';
    preparePlayable();
    view.rerender(
      <Routes>
        <Route
          path="/titles/:titleId"
          element={<TitleDestination />}
        />
        <Route
          path="/titles/:titleId/releases/:releaseId/play"
          element={<BrowserPlayer />}
        />
      </Routes>,
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
    const newEvent = bridgeHarness.create.mock.calls[1][3];
    act(() =>
      newEvent({
        event: 'game-started',
      }),
    );
    const [newSessionId, newStart] = activityHarness.put.mock.calls[2];
    expect(newSessionId).not.toBe(activityHarness.put.mock.calls[0][0]);
    await act(async () => finishActivity());
    expect(screen.queryByTestId('title-destination')).not.toBeInTheDocument();
    expect(screen.getByTitle(/browser player/i)).toBeInTheDocument();
    expect(screen.getByText('In session')).toBeInTheDocument();
    act(() => {
      oldEvent({
        event: 'error',
        code: 'old-frame-error',
        message: 'Discarded old frame',
      });
      newEvent({
        event: 'exit',
      });
    });
    await waitFor(() => expect(activityHarness.put).toHaveBeenCalledTimes(4));
    expect(activityHarness.put.mock.calls[3]).toEqual([
      newSessionId,
      {
        ...newStart,
        endedAt: expect.any(String),
        activeDurationSeconds: expect.any(Number),
      },
    ]);
  });

  it('discards a pending manifest when the signed-in account changes', async () => {
    const stale = Promise.withResolvers<ConsumerReleaseManifest>();
    const oldManifest = preparePlayable().mockReturnValueOnce(stale.promise);
    const view = renderPlayer();
    await waitFor(() => expect(oldManifest).toHaveBeenCalledOnce());
    const { signal } = oldManifest.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    authHarness.userId = 'person-b';
    vi.mocked(fetch).mockReset();
    preparePlayable();
    view.rerender(
      <Routes>
        <Route
          path="/titles/:titleId/releases/:releaseId/play"
          element={<BrowserPlayer />}
        />
      </Routes>,
    );
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    expect(useTitleDetail).toHaveBeenLastCalledWith('title-1', {
      playbackAccountId: 'person-b',
    });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      stale.resolve(createManifest());
    });
    expect(bridgeHarness.create).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('shares an in-flight shutdown so rapid exits cannot remove the iframe early', async () => {
    let resolveShutdown = () => undefined;
    bridgeHarness.shutdown.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveShutdown = resolve;
      }),
    );
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(issueReleaseManifest).mockResolvedValue(createManifest());
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response(new TextEncoder().encode('hello'), {
          status: 200,
          headers: {
            'Content-Length': '5',
            'Content-Type': 'application/octet-stream',
          },
        }),
      );

    renderPlayer();
    expect(await screen.findByTitle(/browser player/i)).toBeInTheDocument();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(1));
    const back = screen.getByRole('button', {
      name: /back to game/i,
    });

    act(() => {
      fireEvent.click(back);
      fireEvent.click(back);
    });

    expect(bridgeHarness.shutdown).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle(/browser player/i)).toBeInTheDocument();

    await act(async () => resolveShutdown());
    expect(await screen.findByTestId('title-destination')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTitle(/browser player/i)).not.toBeInTheDocument();
    });
  });

  it('keeps a failed save visible instead of navigating away as a successful exit', async () => {
    preparePlayable();
    bridgeHarness.shutdown.mockRejectedValue(
      new Error('Browser saves could not be persisted: quota exceeded'),
    );
    renderPlayer();
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
    fireEvent.click(
      screen.getByRole('button', {
        name: /back to game/i,
      }),
    );
    expect(
      await screen.findByText('Browser saves could not be persisted: quota exceeded'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('title-destination')).not.toBeInTheDocument();
  });

  it.each([
    false,
    true,
  ])('restores the prior paused state when cancelling Quit (paused: %s)', async (paused) => {
    preparePlayable();
    renderPlayer();
    await screen.findByTitle(/browser player/i);
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalled());
    const event = bridgeHarness.create.mock.calls[0][3];
    act(() => {
      event({
        event: 'game-started',
      });
      event({
        event: 'controls-ready',
      });
    });
    if (paused)
      act(() =>
        event({
          event: 'paused',
        }),
      );
    bridgeHarness.control.mockClear();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Quit',
      }),
    );
    expect(
      await screen.findByRole('dialog', {
        name: 'Leave this game?',
      }),
    ).toBeInTheDocument();
    expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
    if (paused) expect(bridgeHarness.control).not.toHaveBeenCalled();
    else expect(bridgeHarness.control).toHaveBeenLastCalledWith('pause');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Keep playing',
      }),
    );
    if (paused) expect(bridgeHarness.control).not.toHaveBeenCalled();
    else expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
  });

  it('protects Back navigation and waits for shutdown after confirmation', async () => {
    const actual = await vi.importActual<typeof import('react-router')>('react-router');
    vi.mocked(useBlocker).mockImplementation(actual.useBlocker);
    preparePlayable();
    const router = createMemoryRouter(
      [
        {
          path: '/library',
          element: <div>Library destination</div>,
        },
        {
          path: '/titles/:titleId/releases/:releaseId/play',
          element: <BrowserPlayer />,
        },
      ],
      {
        initialEntries: [
          '/library',
          '/titles/title-1/releases/release-1/play',
        ],
      },
    );
    renderBase(
      <MantineProvider>
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>,
    );
    await screen.findByTitle(/browser player/i);
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalled());
    const event = bridgeHarness.create.mock.calls[0][3];
    act(() => {
      event({
        event: 'game-started',
      });
      event({
        event: 'controls-ready',
      });
    });
    await act(() => router.navigate(-1));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Keep playing',
      }),
    );
    expect(router.state.location.pathname).toContain('/play');
    expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
    await act(() => router.navigate(-1));
    let finish = () => {};
    bridgeHarness.shutdown.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Leave game',
      }),
    );
    expect(bridgeHarness.shutdown).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle(/browser player/i)).toBeInTheDocument();
    await act(async () => finish());
    expect(await screen.findByText('Library destination')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/library');
  });

  it('keeps the Home return context after confirming Quit', async () => {
    preparePlayable();
    const state = {
      titleReturn: {
        href: '/',
        label: 'Home',
        section: 'home',
        scroll: {
          y: 400,
          rails: {},
        },
      },
    };
    renderPlayer(state);
    await screen.findByTitle(/browser player/i);
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalled());
    const event = bridgeHarness.create.mock.calls[0][3];
    act(() =>
      event({
        event: 'game-started',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Quit',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Leave game',
      }),
    );
    expect(await screen.findByTestId('title-destination')).toHaveTextContent(JSON.stringify(state));
  });

  it('tracks one retry-safe session from the actual game-started event through exit', async () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(issueReleaseManifest).mockResolvedValue(createManifest());
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response(new TextEncoder().encode('hello'), {
          status: 200,
          headers: {
            'Content-Length': '5',
            'Content-Type': 'application/octet-stream',
          },
        }),
      );

    renderPlayer();
    await screen.findByTitle(/browser player/i);
    await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalled());
    const onEvent = bridgeHarness.create.mock.calls[0]?.[3] as
      | ((event: {
          event: 'ready' | 'game-started' | 'exit' | 'controls-ready' | 'paused' | 'resumed';
        }) => void)
      | undefined;
    expect(onEvent).toBeTypeOf('function');

    const originalFrame = screen.getByTitle(/browser player/i);
    act(() =>
      onEvent?.({
        event: 'ready',
      }),
    );
    await waitFor(() => expect(screen.queryByText(/Loading your player/)).not.toBeInTheDocument());
    expect(screen.getByTitle(/browser player/i)).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(activityHarness.put).not.toHaveBeenCalled();

    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    act(() =>
      onEvent?.({
        event: 'game-started',
      }),
    );
    await waitFor(() => expect(screen.getByText('In session')).toBeInTheDocument());
    expect(screen.getByTitle(/browser player/i)).toBe(originalFrame);
    expect(bridgeHarness.create).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('player-launch')).toHaveAttribute('data-playing', 'true');
    expect(
      screen.queryByRole('button', {
        name: 'Back to game details',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Quit',
      }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Player help',
      }),
    );
    const playerHelp = await screen.findByText(/Open Control Settings/);
    await waitFor(() => expect(playerHelp.closest('[tabindex="-1"]')).toHaveFocus());
    act(() =>
      onEvent?.({
        event: 'controls-ready',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Pause',
      }),
    );
    expect(bridgeHarness.control).toHaveBeenLastCalledWith('pause');
    // The portal waits for authoritative state, rather than optimistically
    // changing its button while the runtime may still be running.
    expect(
      screen.queryByRole('button', {
        name: 'Resume',
      }),
    ).not.toBeInTheDocument();
    clock.mockReturnValue(6000);
    act(() =>
      onEvent?.({
        event: 'paused',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Resume',
      }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Controls',
      }),
    );
    expect(bridgeHarness.control).toHaveBeenLastCalledWith('open-controls');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Resume',
      }),
    );
    expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    clock.mockReturnValue(16000);
    act(() =>
      onEvent?.({
        event: 'resumed',
      }),
    );
    expect(
      screen.getByRole('button', {
        name: 'Pause',
      }),
    ).toBeInTheDocument();
    clock.mockReturnValue(18000);
    act(() =>
      onEvent?.({
        event: 'game-started',
      }),
    );
    act(() =>
      onEvent?.({
        event: 'exit',
      }),
    );

    await waitFor(() => expect(activityHarness.put).toHaveBeenCalledTimes(2));
    const [sessionId, start] = activityHarness.put.mock.calls[0];
    expect(start).toMatchObject({
      clientId: 'romd.web',
      titleId: 'title-1',
      releaseId: 'release-1',
    });
    expect(activityHarness.put.mock.calls[1]?.[0]).toBe(sessionId);
    expect(activityHarness.put.mock.calls[1]?.[1]).toMatchObject({
      ...start,
      endedAt: expect.any(String),
      activeDurationSeconds: 7,
    });
    clock.mockRestore();
  });

  describe('session shell', () => {
    async function startShellSession() {
      preparePlayable();
      renderPlayer();
      const frame = await screen.findByTitle(/browser player/i);
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(1));
      const onEvent = bridgeHarness.create.mock.calls[0][3];
      const emit = (event: string) =>
        act(() =>
          onEvent({
            event,
          }),
        );
      emit('game-started');
      emit('controls-ready');
      emit('shell-ready');
      return {
        frame,
        emit,
        stage: screen.getByTestId('player-stage'),
      };
    }
    const pausedMenu = () =>
      screen.getByRole('dialog', {
        name: 'Paused',
      });
    const menuItem = (name: string | RegExp) =>
      within(pausedMenu()).getByRole('button', {
        name,
      });

    it('replaces the header controls with a pause menu that Esc opens and closes', async () => {
      const { frame, emit } = await startShellSession();
      expect(screen.getByText('Open game menu')).toBeVisible();
      for (const name of [
        'Pause',
        'Controls',
        'Quit',
        'Full screen',
        'Expand player',
        'Restore player size',
      ]) {
        expect(
          screen.queryByRole('button', {
            name,
          }),
        ).not.toBeInTheDocument();
      }
      expect(
        screen.getByRole('button', {
          name: 'Menu',
        }),
      ).toBeInTheDocument();
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('play', false);

      emit('menu-requested');
      expect(screen.queryByText('Open game menu')).not.toBeInTheDocument();
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('pause');
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('menu', false);
      expect(menuItem('Resume')).toHaveFocus();
      expect(
        within(pausedMenu()).queryByRole('button', {
          name: 'Full screen',
        }),
      ).not.toBeInTheDocument();

      fireEvent.keyDown(menuItem('Resume'), {
        key: 'ArrowDown',
      });
      expect(menuItem('Controls')).toHaveFocus();
      fireEvent.keyDown(menuItem('Controls'), {
        key: 'ArrowUp',
      });
      fireEvent.keyDown(menuItem('Resume'), {
        key: 'Tab',
        shiftKey: true,
      });
      expect(menuItem('Quit game')).toHaveFocus();

      fireEvent.keyDown(menuItem('Quit game'), {
        key: 'Escape',
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('play', false);
      expect(
        screen.queryByRole('dialog', {
          name: 'Paused',
        }),
      ).not.toBeInTheDocument();
      expect(frame).toHaveFocus();

      emit('menu-requested');
      emit('menu-requested');
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('opens the menu from the top bar and from Esc on ROMD’s own controls', async () => {
      await startShellSession();
      const menuButton = screen.getByRole('button', {
        name: 'Menu',
      });
      fireEvent.keyDown(menuButton, {
        key: 'Escape',
      });
      expect(menuItem('Resume')).toHaveFocus();
      fireEvent.click(menuItem('Resume'));
      fireEvent.click(menuButton);
      expect(pausedMenu()).toBeInTheDocument();
      expect(bridgeHarness.control.mock.calls.map(([action]) => action)).toEqual([
        'pause',
        'resume',
        'pause',
      ]);
    });

    it('hands input to the controls panel and returns to the menu when it closes', async () => {
      const { frame, emit } = await startShellSession();
      emit('menu-requested');
      fireEvent.click(menuItem('Controls'));
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('open-controls');
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('panel', false);
      expect(frame).toHaveFocus();
      expect(
        screen.queryByRole('dialog', {
          name: 'Paused',
        }),
      ).not.toBeInTheDocument();

      emit('menu-requested');
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('close-controls');
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('menu', false);
      expect(menuItem('Controls')).toHaveFocus();

      fireEvent.click(menuItem('Controls'));
      bridgeHarness.control.mockClear();
      emit('controls-closed');
      expect(menuItem('Controls')).toHaveFocus();
      expect(bridgeHarness.control).not.toHaveBeenCalled();
    });

    it('moves between all three quit choices with the arrows and cancels with Escape', async () => {
      const user = userEvent.setup();
      const { emit } = await startShellSession();
      reportSaves([]);
      emit('menu-requested');
      emit('paused');
      fireEvent.click(menuItem('Quit game'));
      const dialog = within(
        await screen.findByRole('dialog', {
          name: 'Leave this game?',
        }),
      );
      const keep = dialog.getByRole('button', {
        name: 'Keep playing',
      });
      const save = dialog.getByRole('button', {
        name: 'Save & quit',
      });
      const leave = dialog.getByRole('button', {
        name: 'Leave without saving',
      });
      await waitFor(() => expect(keep).toHaveFocus());
      await user.keyboard('{ArrowLeft}');
      expect(save).toHaveFocus();
      await user.keyboard('{ArrowUp}');
      expect(leave).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(save).toHaveFocus();
      await user.keyboard('{ArrowDown}');
      expect(keep).toHaveFocus();
      await user.keyboard('{ArrowLeft}{Escape}');
      await waitFor(() => expect(menuItem('Quit game')).toHaveFocus());
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();
      expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
    });

    it('confirms Quit over the menu and returns to it on Keep playing', async () => {
      const { emit } = await startShellSession();
      emit('menu-requested');
      emit('paused');
      fireEvent.click(menuItem('Quit game'));
      const dialog = await screen.findByRole('dialog', {
        name: 'Leave this game?',
      });
      expect(
        screen.queryByRole('dialog', {
          name: 'Paused',
        }),
      ).not.toBeInTheDocument();
      expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('menu', false);

      bridgeHarness.control.mockClear();
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: 'Keep playing',
        }),
      );
      await waitFor(() => expect(menuItem('Quit game')).toHaveFocus());
      expect(bridgeHarness.control).not.toHaveBeenCalled();

      fireEvent.click(menuItem('Quit game'));
      fireEvent.click(
        within(
          await screen.findByRole('dialog', {
            name: 'Leave this game?',
          }),
        ).getByRole('button', {
          name: 'Leave game',
        }),
      );
      await waitFor(() => expect(bridgeHarness.shutdown).toHaveBeenCalledOnce());
    });

    it('hides the top bar and cursor when idle and brings them back on activity', async () => {
      const { emit, stage } = await startShellSession();
      const topBar = screen.getByRole('toolbar', {
        name: 'Player',
      });
      vi.useFakeTimers();
      try {
        emit('activity');
        act(() => {
          vi.advanceTimersByTime(2499);
        });
        expect(topBar).not.toHaveAttribute('data-hidden');
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(topBar).toHaveAttribute('data-hidden', 'true');
        expect(stage).toHaveAttribute('data-cursor-hidden', 'true');
        expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('play', true);

        emit('activity');
        expect(topBar).not.toHaveAttribute('data-hidden');
        expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('play', false);

        fireEvent.focus(
          screen.getByRole('button', {
            name: 'Menu',
          }),
        );
        act(() => {
          vi.advanceTimersByTime(10_000);
        });
        expect(topBar).not.toHaveAttribute('data-hidden');

        emit('menu-requested');
        act(() => {
          vi.advanceTimersByTime(10_000);
        });
        expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('menu', false);
        expect(topBar).toHaveAttribute('inert');
      } finally {
        vi.useRealTimers();
      }
    });

    it('puts the stage in fullscreen with Esc locked, and opens the menu when the browser leaves it', async () => {
      const requestFullscreen = vi.fn().mockResolvedValue(undefined);
      const keyboard = {
        lock: vi.fn().mockResolvedValue(undefined),
        unlock: vi.fn(),
      };
      let fullscreenElement: Element | null = null;
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: true,
      });
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => fullscreenElement,
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        configurable: true,
        value: requestFullscreen,
      });
      Object.defineProperty(navigator, 'keyboard', {
        configurable: true,
        value: keyboard,
      });
      const changeFullscreen = (element: Element | null) =>
        act(() => {
          fullscreenElement = element;
          document.dispatchEvent(new Event('fullscreenchange'));
        });
      try {
        const { frame, stage } = await startShellSession();
        expect(
          screen.queryByRole('button', {
            name: /expand player|restore player size/i,
          }),
        ).not.toBeInTheDocument();
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Full screen',
          }),
        );
        expect(requestFullscreen.mock.contexts[0]).toBe(stage);
        expect(requestFullscreen).toHaveBeenCalledWith({
          navigationUI: 'hide',
        });
        expect(frame).toHaveFocus();
        await waitFor(() =>
          expect(keyboard.lock).toHaveBeenCalledWith([
            'Escape',
          ]),
        );

        changeFullscreen(stage);
        expect(
          screen.getByRole('button', {
            name: 'Exit full screen',
          }),
        ).toBeInTheDocument();

        changeFullscreen(null);
        expect(screen.getByTitle(/browser player/i)).toBe(frame);
        expect(bridgeHarness.create).toHaveBeenCalledOnce();
        expect(keyboard.unlock).toHaveBeenCalledOnce();
        expect(bridgeHarness.control).toHaveBeenLastCalledWith('pause');
        expect(menuItem('Full screen')).toHaveFocus();
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
        Reflect.deleteProperty(document, 'fullscreenEnabled');
        Reflect.deleteProperty(document, 'fullscreenElement');
        Reflect.deleteProperty(navigator, 'keyboard');
      }
    });

    function connectPad(visible = true) {
      let pressed: number[] = [];
      Object.defineProperty(navigator, 'getGamepads', {
        configurable: true,
        value: () =>
          visible
            ? [
                {
                  index: 0,
                  mapping: 'standard',
                  axes: [],
                  buttons: Array.from(
                    {
                      length: 17,
                    },
                    (_, index) => ({
                      pressed: pressed.includes(index),
                    }),
                  ),
                },
              ]
            : [],
      });
      const frames = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)));
      return {
        frames,
        hold(index: number) {
          pressed = [
            index,
          ];
        },
        release() {
          pressed = [];
        },
        async tap(index: number) {
          visible = true;
          pressed = [
            index,
          ];
          await frames();
          pressed = [];
          await frames();
        },
      };
    }

    it('lands on Start without a controller, navigates across the frame and exits with Escape', async () => {
      preparePlayable();
      renderPlayer();
      const frame = await screen.findByTitle(/browser player/i);
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
      const report = (event: string) =>
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            type: 'event',
            event,
          }),
        );
      report('ready');
      expect(frame).toHaveFocus();
      expect(screen.getByText('Enter')).toBeInTheDocument();
      report('launch-previous');
      const back = screen.getByRole('button', {
        name: 'Back to game details',
      });
      expect(back).toHaveFocus();
      report('launch-back');
      expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
      fireEvent.keyDown(back, {
        key: 'ArrowDown',
      });
      expect(frame).toHaveFocus();
      report('launch-back');
      expect(bridgeHarness.shutdown).toHaveBeenCalledOnce();
      expect(await screen.findByTestId('title-destination')).toBeInTheDocument();
    });

    it('leaves intentional focus on Game details when the player becomes ready', async () => {
      preparePlayable();
      renderPlayer();
      await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
      const back = screen.getByRole('button', {
        name: 'Back to game details',
      });
      act(() => back.focus());
      act(() =>
        bridgeHarness.create.mock.calls[0][3]({
          event: 'ready',
        }),
      );
      expect(back).toHaveFocus();
      fireEvent.keyDown(back, {
        key: 'Escape',
      });
      expect(await screen.findByTestId('title-destination')).toBeInTheDocument();
    });

    it('hands Start to the ready frame and honours controller Back through normal shutdown', async () => {
      const { tap } = connectPad();
      const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        preparePlayable();
        renderPlayer();
        const frame = await screen.findByTitle(/browser player/i);
        await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            event: 'ready',
          }),
        );
        expect(frame).toHaveFocus();
        expect(screen.getByText('Start')).toBeVisible();
        await tap(4);
        expect(frame).toHaveFocus();
        await tap(0);
        expect(bridgeHarness.create).toHaveBeenCalledOnce();
        expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
        await tap(1);
        expect(bridgeHarness.shutdown).toHaveBeenCalledOnce();
        expect(await screen.findByTestId('title-destination')).toBeInTheDocument();
      } finally {
        focused.mockRestore();
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('lets a newly connected controller pick a BIOS and return to Start', async () => {
      const { tap, frames } = connectPad(false);
      const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        prepareColeco([
          biosItem,
          alternateBios,
        ]);
        vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(8192).fill(1)));
        renderPlayer();
        const first = await screen.findByRole('radio', {
          name: 'System BIOS',
        });
        await tap(13);
        act(() => window.dispatchEvent(new Event('gamepadconnected')));
        await frames();
        await tap(13);
        expect(first).toHaveFocus();
        await tap(13);
        await tap(0);
        expect(
          screen.getByRole('radio', {
            name: 'Alternate',
          }),
        ).toBeChecked();
        await tap(13);
        expect(
          screen.getByRole('button', {
            name: 'Use ROMD BIOS',
          }),
        ).toHaveFocus();
        await tap(0);
        await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            event: 'ready',
          }),
        );
        const frame = screen.getByTitle(/browser player/i);
        expect(frame).toHaveFocus();
        await tap(13);
        expect(
          screen.getByRole('button', {
            name: 'Change BIOS',
          }),
        ).toHaveFocus();
        await tap(12);
        expect(frame).toHaveFocus();
      } finally {
        focused.mockRestore();
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('lets a controller retry a failed launch and leaves gameplay inputs alone', async () => {
      const { tap } = connectPad();
      const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        preparePlayable();
        renderPlayer();
        await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledOnce());
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            event: 'error',
            code: 'asset-loading-failed',
            message: 'Failed to start',
          }),
        );
        expect(
          screen.getByRole('button', {
            name: 'Try again',
          }),
        ).toHaveFocus();
        preparePlayable();
        await tap(0);
        await waitFor(() => expect(bridgeHarness.create).toHaveBeenCalledTimes(2));
        act(() =>
          bridgeHarness.create.mock.calls[1][3]({
            event: 'game-started',
          }),
        );
        await tap(1);
        expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      } finally {
        focused.mockRestore();
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('lets a controller answer Quit even when the game uses its own menu', async () => {
      const { tap, hold, release, frames } = connectPad();
      const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        const { emit, frame } = await startShellSession();
        emit('shell-unavailable');
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Quit',
          }),
        );
        const keep = await screen.findByRole('button', {
          name: 'Keep playing',
        });
        await waitFor(() => expect(keep).toHaveFocus());
        await tap(14);
        expect(
          screen.getByRole('button', {
            name: 'Leave game',
          }),
        ).toHaveFocus();
        focused.mockReturnValue(false);
        act(() => window.dispatchEvent(new Event('blur')));
        hold(0);
        await frames();
        focused.mockReturnValue(true);
        act(() => window.dispatchEvent(new Event('focus')));
        await frames();
        release();
        await frames();
        expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
        await tap(15);
        expect(keep).toHaveFocus();
        await tap(0);
        await waitFor(() => expect(keep).not.toBeInTheDocument());
        expect(frame).toHaveFocus();
        expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
      } finally {
        focused.mockRestore();
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('lets a controller move through the menu, answer the leave dialog and resume', async () => {
      const { frames, tap } = connectPad(false);
      const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      try {
        const { emit } = await startShellSession();
        emit('menu-requested');
        await frames();

        await tap(12);
        expect(menuItem('Quit game')).toHaveFocus();
        // The hints switch from key names to controller glyphs.
        expect(within(pausedMenu()).queryByText('Enter')).not.toBeInTheDocument();
        await tap(0);
        const leaveDialog = await screen.findByRole('dialog', {
          name: 'Leave this game?',
        });
        await waitFor(() =>
          expect(
            within(leaveDialog).getByRole('button', {
              name: 'Keep playing',
            }),
          ).toHaveFocus(),
        );
        await tap(14);
        expect(
          within(leaveDialog).getByRole('button', {
            name: 'Leave game',
          }),
        ).toHaveFocus();
        await tap(1);
        await waitFor(() => expect(menuItem('Quit game')).toHaveFocus());

        await tap(9);
        expect(
          screen.queryByRole('dialog', {
            name: 'Paused',
          }),
        ).not.toBeInTheDocument();
        expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
      } finally {
        focused.mockRestore();
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('keeps controller remapping inside the paused shell, with confirmation and layered Back', async () => {
      const { frames, tap } = connectPad();
      try {
        const { emit, frame } = await startShellSession();
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            type: 'bindings',
            pads: [
              0,
            ],
            touch: null,
            players: Array.from(
              {
                length: 4,
              },
              (_, player) => ({
                slot: player === 0 ? 0 : null,
                rows: [
                  {
                    id: 8,
                    name: 'A',
                    key: 'z',
                    pad: {
                      kind: 'button',
                      index: 0,
                    },
                  },
                  {
                    id: 0,
                    name: 'B',
                    key: 'x',
                    pad: {
                      kind: 'button',
                      index: 1,
                    },
                  },
                ],
              }),
            ),
          }),
        );
        emit('menu-requested');
        await frames();
        await tap(13);
        expect(menuItem('Controls')).toHaveFocus();
        await tap(0);
        const pane = within(
          screen.getByRole('region', {
            name: 'Controls',
          }),
        );
        expect(menuItem('Controls')).toHaveAttribute('aria-expanded', 'true');
        expect(bridgeHarness.control).not.toHaveBeenCalledWith('open-controls');
        expect(bridgeHarness.setShell).toHaveBeenLastCalledWith('menu', false);
        const test = pane.getByRole('button', {
          name: 'Test controller',
        });
        await tap(12);
        expect(test).toHaveFocus();
        await tap(0);
        const tester = pane.getByRole('region', {
          name: 'Controller test',
        });
        for (const input of [
          1,
          9,
          5,
          0,
        ])
          await tap(input);
        expect(tester).toBeVisible();
        const done = within(tester).getByRole('button', {
          name: 'Done',
        });
        expect(
          fireEvent.keyDown(done, {
            key: 'z',
            keyCode: 90,
          }),
        ).toBe(false);
        const hardware = pane.getByRole('img', {
          name: 'SNES controller, A highlighted',
        });
        expect(hardware).toBeVisible();
        fireEvent.keyUp(done, {
          key: 'z',
          keyCode: 90,
        });
        expect(hardware).toHaveAccessibleName('SNES controller');
        expect(bridgeHarness.changeBinding).not.toHaveBeenCalled();
        expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: 'Escape',
        });
        expect(test).toHaveFocus();
        await tap(5);
        expect(
          pane.getByRole('button', {
            name: 'Player 2',
          }),
        ).toHaveFocus();
        await tap(4);
        await tap(13);
        await tap(0);
        expect(
          pane.getByRole('button', {
            name: /Controller 1 Current/,
          }),
        ).toHaveFocus();
        await tap(1);
        await tap(13);
        await tap(13);
        await tap(12);
        const first = pane.getByRole('button', {
          name: /^A Bottom/,
        });
        const highlighted = () =>
          pane.getByRole('img', {
            name: 'SNES controller, A highlighted',
          });
        expect(highlighted().querySelector('use')?.getAttribute('href')).toMatch(/#a$/);
        expect(first).toHaveFocus();
        await tap(0);
        expect(
          pane.getByRole('button', {
            name: 'Cancel',
          }),
        ).toHaveFocus();
        await tap(1);
        expect(first).toHaveFocus();
        await tap(0);
        expect(highlighted()).toBeVisible();
        await tap(3);
        expect(highlighted()).toBeVisible();
        expect(
          pane.getByRole('button', {
            name: 'Apply',
          }),
        ).toHaveFocus();
        expect(bridgeHarness.changeBinding).not.toHaveBeenCalled();
        await tap(0);
        expect(bridgeHarness.changeBinding).toHaveBeenCalledExactlyOnceWith({
          action: 'map',
          player: 0,
          id: 8,
          input: {
            kind: 'button',
            index: 3,
          },
        });
        expect(first).toHaveFocus();
        fireEvent.click(first);
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: 'k',
          keyCode: 75,
        });
        fireEvent.click(
          pane.getByRole('button', {
            name: 'Apply',
          }),
        );
        expect(bridgeHarness.changeBinding).toHaveBeenLastCalledWith({
          action: 'map',
          player: 0,
          id: 8,
          input: {
            kind: 'key',
            code: 75,
          },
        });
        fireEvent.click(
          pane.getByRole('button', {
            name: 'Restore defaults',
          }),
        );
        expect(
          pane.getByRole('button', {
            name: 'Cancel',
          }),
        ).toHaveFocus();
        await tap(1);
        expect(bridgeHarness.changeBinding).toHaveBeenCalledTimes(2);
        await tap(1);
        expect(menuItem('Controls')).toHaveFocus();
        await tap(1);
        expect(frame).toHaveFocus();
        expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
      } finally {
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('names the active save target and returns to the same system mappings after an override', async () => {
      const { emit } = await startShellSession();
      const report = (code: number) =>
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            type: 'bindings',
            pads: [],
            touch: null,
            players: Array.from(
              {
                length: 4,
              },
              () => ({
                slot: null,
                rows: [
                  {
                    id: 8,
                    name: 'A',
                    key: String.fromCharCode(code),
                    pad: null,
                  },
                ],
              }),
            ),
            layout: Array.from(
              {
                length: 4,
              },
              () => [
                {
                  id: 8,
                  code,
                  pad: null,
                },
              ],
            ),
          }),
        );
      report(90);
      emit('menu-requested');
      fireEvent.click(menuItem('Controls'));
      const pane = within(
        screen.getByRole('region', {
          name: 'Controls',
        }),
      );
      const click = (name: string | RegExp) =>
        fireEvent.click(
          pane.getByRole('button', {
            name,
          }),
        );
      const bind = (key: string, save: string) => {
        click(/^A —/);
        fireEvent.keyDown(
          pane.getByRole('button', {
            name: 'Cancel',
          }),
          {
            key,
            keyCode: key.charCodeAt(0),
          },
        );
        click(save);
      };
      expect(pane.getByText('All SNES games')).toBeVisible();
      bind('K', 'Save for SNES');
      expect(bridgeHarness.setLayout.mock.lastCall?.[0][0][0].code).toBe(75);
      report(75);
      click('Customize this game');
      click('Create game controls');
      expect(pane.getByText('This game only')).toBeVisible();
      bind('M', 'Save for this game');
      expect(bridgeHarness.setLayout.mock.lastCall?.[0][0][0].code).toBe(77);
      report(77);
      click('Use system controls');
      click('Use system controls');
      expect(pane.getByText('All SNES games')).toBeVisible();
      expect(bridgeHarness.setLayout.mock.lastCall?.[0][0][0].code).toBe(75);
      expect(bridgeHarness.changeBinding).not.toHaveBeenCalled();
      expect(bridgeHarness.create).toHaveBeenCalledOnce();
    });

    const reportSound = (volume: number, muted: boolean) =>
      act(() =>
        bridgeHarness.create.mock.calls[0][3]({
          type: 'sound',
          volume,
          muted,
        }),
      );
    const audioPane = () =>
      screen.getByRole('region', {
        name: 'Audio',
      });
    const volumeBar = () =>
      within(audioPane()).getByRole('slider', {
        name: 'Volume',
      });
    const muteSwitch = () =>
      within(audioPane()).getByRole('switch', {
        name: 'Mute',
      });

    it('keeps one game heading in the session toolbar', async () => {
      await startShellSession();
      const toolbar = screen.getByRole('toolbar', {
        name: 'Player',
      });
      expect(toolbar).toContainElement(
        screen.getByRole('heading', {
          name: 'Super Metroid',
        }),
      );
      expect(screen.getAllByText('Super Metroid')).toHaveLength(1);
    });

    it('exposes toolbar shortcuts only when available and returns input to the game after muting', async () => {
      const { frame } = await startShellSession();
      const toolbar = within(
        screen.getByRole('toolbar', {
          name: 'Player',
        }),
      );
      expect(
        toolbar.queryByRole('button', {
          name: 'Mute',
        }),
      ).toBeNull();
      expect(
        toolbar.queryByRole('button', {
          name: 'Rewind',
        }),
      ).toBeNull();
      reportSound(0.65, false);
      fireEvent.click(
        toolbar.getByRole('button', {
          name: 'Mute',
        }),
      );
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.65, true);
      expect(frame).toHaveFocus();
      fireEvent.click(
        toolbar.getByRole('button', {
          name: 'Unmute',
        }),
      );
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.65, false);
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('pause');

      const reportTransport = (rewind: boolean) =>
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            type: 'transport',
            rewindMode: 'auto',
            rewind,
            fastForward: true,
            speeding: false,
          }),
        );
      reportTransport(false);
      expect(
        toolbar.queryByRole('button', {
          name: 'Rewind',
        }),
      ).toBeNull();
      reportTransport(true);
      fireEvent.click(
        toolbar.getByRole('button', {
          name: 'Rewind',
        }),
      );
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'open-timeline',
      });
    });

    it('returns from a pane by pointer without resuming or losing the selected item', async () => {
      const { emit } = await startShellSession();
      reportSound(0.6, false);
      emit('menu-requested');
      fireEvent.click(menuItem(/^Audio/));
      expect(volumeBar()).toHaveFocus();
      fireEvent.click(
        within(audioPane()).getByRole('button', {
          name: 'Back to pause menu',
        }),
      );
      expect(menuItem(/^Audio/)).toHaveFocus();
      expect(menuItem(/^Audio/)).toHaveAttribute('aria-expanded', 'false');
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
    });

    it('offers Audio once the player reports its sound, and steps back out of its pane before resuming', async () => {
      const { emit } = await startShellSession();
      emit('menu-requested');
      expect(
        within(pausedMenu()).queryByRole('button', {
          name: /^Audio/,
        }),
      ).not.toBeInTheDocument();

      reportSound(0.6, false);
      expect(menuItem(/^Audio/)).toHaveTextContent('60%');
      expect(menuItem(/^Audio/)).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(menuItem(/^Audio/));
      expect(menuItem(/^Audio/)).toHaveAttribute('aria-expanded', 'true');
      expect(volumeBar()).toHaveFocus();
      expect(volumeBar()).toHaveValue('60');
      expect(within(audioPane()).getByText('60%')).toBeInTheDocument();
      expect(within(pausedMenu()).getByText('Adjust')).toBeInTheDocument();

      fireEvent.keyDown(volumeBar(), {
        key: 'ArrowDown',
      });
      expect(muteSwitch()).toHaveFocus();
      fireEvent.keyDown(muteSwitch(), {
        key: 'ArrowLeft',
      });
      expect(
        screen.queryByRole('region', {
          name: 'Audio',
        }),
      ).not.toBeInTheDocument();
      expect(menuItem(/^Audio/)).toHaveFocus();

      fireEvent.keyDown(menuItem(/^Audio/), {
        key: 'ArrowRight',
      });
      expect(volumeBar()).toHaveFocus();
      fireEvent.keyDown(volumeBar(), {
        key: 'Escape',
      });
      expect(menuItem(/^Audio/)).toHaveFocus();
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
      fireEvent.keyDown(menuItem(/^Audio/), {
        key: 'Escape',
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('sends volume and mute changes to the player', async () => {
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSound(0.6, false);
      fireEvent.click(menuItem(/^Audio/));

      fireEvent.click(muteSwitch());
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.6, true);
      expect(muteSwitch()).toBeChecked();
      // The bar keeps the level an unmute will restore.
      expect(volumeBar()).toHaveValue('60');
      expect(menuItem(/^Audio/)).toHaveTextContent('Muted');
      expect(within(audioPane()).getByText('Muted')).toBeInTheDocument();
      fireEvent.click(muteSwitch());
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.6, false);

      fireEvent.change(volumeBar(), {
        target: {
          value: '25',
        },
      });
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.25, false);
      fireEvent.change(volumeBar(), {
        target: {
          value: '0',
        },
      });
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0, true);
      // Unmuting a level of zero has to land somewhere audible.
      fireEvent.click(muteSwitch());
      expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.5, false);
    });

    it('opens Audio, changes the volume and backs out with a controller', async () => {
      const { frames, tap } = connectPad();
      try {
        const { emit } = await startShellSession();
        emit('menu-requested');
        reportSound(0.5, false);
        await frames();

        menuItem(/^Audio/).focus();
        await tap(15);
        expect(volumeBar()).toHaveFocus();
        await tap(15);
        expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.6, false);
        await tap(14);
        await tap(14);
        expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.4, false);

        await tap(13);
        expect(muteSwitch()).toHaveFocus();
        await tap(0);
        expect(bridgeHarness.setSound).toHaveBeenLastCalledWith(0.4, true);
        await tap(1);
        expect(menuItem(/^Audio/)).toHaveFocus();
        expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
      } finally {
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    const reportSaves = (
      states: Array<{
        slot: string;
        savedAt: number | null;
      }>,
      gameSave = {
        exists: false,
        backupSavedAt: null as number | null,
      },
    ) =>
      act(() =>
        bridgeHarness.create.mock.calls[0][3]({
          type: 'saves',
          states,
          gameSave,
        }),
      );
    const savesSucceed = (result = {}) =>
      bridgeHarness.requestSaves.mockResolvedValue({
        ok: true,
        ...result,
      });
    const savesPane = () =>
      screen.getByRole('region', {
        name: 'Saves',
      });
    const slotRow = (name: RegExp) =>
      within(savesPane()).getByRole('button', {
        name,
      });
    const slotAction = (name: string) =>
      within(savesPane()).getByRole('button', {
        name,
      });

    it('keeps the paused game on a failed checkpoint and waits for the separate slot on retry', async () => {
      const user = userEvent.setup();
      const { emit } = await startShellSession();
      reportSaves([]);
      emit('menu-requested');
      emit('paused');
      fireEvent.click(menuItem('Quit game'));
      const checkpoint = await screen.findByRole('button', {
        name: 'Save & quit',
      });
      bridgeHarness.requestSaves.mockResolvedValueOnce({
        ok: false,
      });
      const keep = screen.getByRole('button', {
        name: 'Keep playing',
      });
      await waitFor(() => expect(keep).toHaveFocus());
      await user.keyboard('{ArrowLeft}{Enter}');
      expect(await screen.findByRole('alert')).toHaveTextContent('Your game is still open');
      expect(checkpoint).toHaveAccessibleName('Retry save & quit');
      expect(checkpoint).toHaveFocus();
      expect(bridgeHarness.shutdown).not.toHaveBeenCalled();
      expect(bridgeHarness.requestSaves).toHaveBeenCalledWith({
        action: 'save-state',
        slot: 'resume',
      });
      savesSucceed();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(bridgeHarness.shutdown).toHaveBeenCalledOnce());
    });

    it('offers Saves once the player reports its states, and saves to an empty slot at once', async () => {
      savesSucceed();
      const { emit } = await startShellSession();
      emit('menu-requested');
      expect(
        within(pausedMenu()).queryByRole('button', {
          name: 'Saves',
        }),
      ).not.toBeInTheDocument();

      reportSaves([]);
      fireEvent.click(menuItem('Saves'));
      expect(slotRow(/^Quick save/)).toHaveFocus();
      expect(slotRow(/^Quick save/)).toHaveTextContent('Empty');
      expect(
        within(savesPane()).getByRole('heading', {
          name: 'Game save',
        }),
      ).toBeInTheDocument();
      expect(
        within(savesPane()).queryByRole('button', {
          name: /^Earlier save state/,
        }),
      ).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(slotRow(/^Slot 2/));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'save-state',
        slot: '2',
      });
      expect(within(savesPane()).getByText('Saved to Slot 2.')).toBeInTheDocument();
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
    });

    it('opens a filled slot into Load, Overwrite and Delete, and resumes after loading', async () => {
      savesSucceed();
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([
        {
          slot: '1',
          savedAt: Date.UTC(2026, 11, 9, 12),
        },
        {
          slot: 'earlier',
          savedAt: null,
        },
      ]);
      fireEvent.click(menuItem('Saves'));
      expect(slotRow(/^Slot 1/)).toHaveTextContent('2026');
      fireEvent.click(slotRow(/^Slot 1/));
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();
      expect(slotRow(/^Slot 1/)).toHaveAttribute('aria-expanded', 'true');
      expect(slotAction('Load')).toHaveFocus();

      // Left and Right move along the actions; Up and Down leave the row.
      fireEvent.keyDown(slotAction('Load'), {
        key: 'ArrowRight',
      });
      expect(slotAction('Overwrite')).toHaveFocus();
      fireEvent.keyDown(slotAction('Overwrite'), {
        key: 'ArrowDown',
      });
      expect(slotRow(/^Slot 2/)).toHaveFocus();
      fireEvent.keyDown(slotRow(/^Slot 2/), {
        key: 'ArrowUp',
      });
      expect(slotAction('Delete')).toHaveFocus();
      fireEvent.keyDown(slotAction('Delete'), {
        key: 'ArrowLeft',
      });
      expect(slotAction('Download')).toHaveFocus();
      fireEvent.keyDown(slotAction('Download'), {
        key: 'ArrowUp',
      });
      expect(slotRow(/^Slot 1/)).toHaveFocus();

      // Esc closes the actions, then the pane, before it resumes the game.
      fireEvent.click(slotRow(/^Slot 1/));
      fireEvent.click(slotRow(/^Slot 1/));
      fireEvent.keyDown(slotAction('Load'), {
        key: 'Escape',
      });
      expect(slotRow(/^Slot 1/)).toHaveFocus();
      expect(slotRow(/^Slot 1/)).toHaveAttribute('aria-expanded', 'false');

      // The state the old toolbar made can only be loaded.
      fireEvent.click(slotRow(/^Earlier save state/));
      expect(slotAction('Load')).toHaveFocus();
      expect(
        within(savesPane()).queryByRole('button', {
          name: 'Overwrite',
        }),
      ).not.toBeInTheDocument();
      await act(async () => {
        fireEvent.click(slotAction('Load'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'load-state',
        slot: 'earlier',
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('says so and stays paused when a state cannot be loaded', async () => {
      bridgeHarness.requestSaves.mockResolvedValue({
        ok: false,
      });
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([
        {
          slot: 'quick',
          savedAt: 1,
        },
      ]);
      fireEvent.click(menuItem('Saves'));
      fireEvent.click(slotRow(/^Quick save/));
      await act(async () => {
        fireEvent.click(slotAction('Load'));
      });
      expect(within(savesPane()).getByText("Couldn't load Quick save.")).toBeInTheDocument();
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
      expect(slotRow(/^Quick save/)).toHaveFocus();
    });

    it('saves, overwrites and backs out of Saves with a controller', async () => {
      savesSucceed();
      const { frames, tap } = connectPad();
      try {
        const { emit } = await startShellSession();
        emit('menu-requested');
        reportSaves([
          {
            slot: 'quick',
            savedAt: 1,
          },
        ]);
        await frames();

        menuItem('Saves').focus();
        await tap(15);
        expect(slotRow(/^Quick save/)).toHaveFocus();
        await tap(0);
        expect(slotAction('Load')).toHaveFocus();
        await tap(15);
        await tap(0);
        expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
          action: 'save-state',
          slot: 'quick',
        });
        expect(slotRow(/^Quick save/)).toHaveFocus();

        await tap(13);
        await tap(0);
        expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
          action: 'save-state',
          slot: '1',
        });
        await tap(1);
        expect(menuItem('Saves')).toHaveFocus();
        expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
      } finally {
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    /** Stands in for the browser's file picker, which a test cannot open. */
    function pickingFile(file: File) {
      return vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
        this: HTMLInputElement,
      ) {
        Object.defineProperty(this, 'files', {
          value: [
            file,
          ],
        });
        this.dispatchEvent(new Event('change'));
      });
    }
    /** Captures the name a download is saved under. */
    function downloads() {
      const names: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        names.push(this.download);
      });
      return names;
    }

    it('downloads a save state under the game and slot name, and loads one from a file', async () => {
      const names = downloads();
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([
        {
          slot: '1',
          savedAt: 1,
        },
      ]);
      fireEvent.click(menuItem('Saves'));
      fireEvent.click(slotRow(/^Slot 1/));
      savesSucceed({
        file: new Blob([
          'state',
        ]),
      });
      await act(async () => {
        fireEvent.click(slotAction('Download'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'export-state',
        slot: '1',
      });
      expect(names).toEqual([
        'Super Metroid - Slot 1.state',
      ]);
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');

      const file = new File(
        [
          'state',
        ],
        'elsewhere.state',
      );
      pickingFile(file);
      await act(async () => {
        fireEvent.click(slotAction('Load from file'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'import-state',
        file,
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('says so when a file is not a save state for this game', async () => {
      bridgeHarness.requestSaves.mockResolvedValue({
        ok: false,
      });
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([]);
      fireEvent.click(menuItem('Saves'));
      pickingFile(
        new File(
          [
            'not a state',
          ],
          'notes.txt',
        ),
      );
      await act(async () => {
        fireEvent.click(slotAction('Load from file'));
      });
      expect(
        within(savesPane()).getByText("That file isn't a save state for this game."),
      ).toBeInTheDocument();
      expect(bridgeHarness.control).not.toHaveBeenCalledWith('resume');
      expect(slotAction('Load from file')).toHaveFocus();
    });

    it('keeps the game save apart: downloads it, and asks before replacing it from a file', async () => {
      const names = downloads();
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([]);
      fireEvent.click(menuItem('Saves'));
      expect(within(savesPane()).getByText(/hasn't saved yet/)).toBeInTheDocument();
      expect(
        within(savesPane()).queryByRole('button', {
          name: 'Download',
        }),
      ).not.toBeInTheDocument();
      expect(
        within(savesPane()).queryByRole('button', {
          name: 'Restore previous',
        }),
      ).not.toBeInTheDocument();

      reportSaves([], {
        exists: true,
        backupSavedAt: null,
      });
      savesSucceed({
        file: new Blob([
          'save',
        ]),
        fileName: 'romd-v2-abc.srm',
      });
      await act(async () => {
        fireEvent.click(slotAction('Download'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'export-game-save',
      });
      expect(names).toEqual([
        'Super Metroid.srm',
      ]);

      const file = new File(
        [
          'save',
        ],
        'card.srm',
      );
      pickingFile(file);
      bridgeHarness.requestSaves.mockClear();
      fireEvent.click(slotAction('Insert save file'));
      expect(within(savesPane()).getByText(/Replace the game save with card\.srm\?/)).toBeVisible();
      expect(slotAction('Replace and restart')).toHaveFocus();
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();

      fireEvent.click(slotAction('Cancel'));
      expect(slotAction('Insert save file')).toHaveFocus();
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();

      fireEvent.click(slotAction('Insert save file'));
      await act(async () => {
        fireEvent.click(slotAction('Replace and restart'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'insert-game-save',
        file,
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('offers to put the previous game save back once there is one', async () => {
      savesSucceed();
      const { emit } = await startShellSession();
      emit('menu-requested');
      reportSaves([], {
        exists: true,
        backupSavedAt: Date.UTC(2026, 11, 9, 12),
      });
      fireEvent.click(menuItem('Saves'));
      fireEvent.click(slotAction('Restore previous'));
      expect(within(savesPane()).getByText(/Put back the game save from .*2026/)).toBeVisible();
      await act(async () => {
        fireEvent.click(slotAction('Replace and restart'));
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'restore-game-save',
      });
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
    });

    it('quick saves and quick loads from a controller shortcut while the game runs', async () => {
      savesSucceed();
      const { emit } = await startShellSession();
      // Without save states the shortcut does nothing.
      emit('quick-save-requested');
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();

      reportSaves([]);
      emit('quick-load-requested');
      expect(screen.getByText('No quick save yet')).toBeInTheDocument();
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();

      await act(async () => {
        emit('quick-save-requested');
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'save-state',
        slot: 'quick',
      });
      expect(screen.getByText('Quick saved')).toBeInTheDocument();

      reportSaves([
        {
          slot: 'quick',
          savedAt: 1,
        },
      ]);
      await act(async () => {
        emit('quick-load-requested');
      });
      expect(bridgeHarness.requestSaves).toHaveBeenLastCalledWith({
        action: 'load-state',
        slot: 'quick',
      });
      expect(screen.getByText('Quick save loaded')).toBeInTheDocument();
      expect(bridgeHarness.control).not.toHaveBeenCalled();

      // Not while the menu is open: the menu has its own Saves pane.
      bridgeHarness.requestSaves.mockClear();
      emit('menu-requested');
      emit('quick-save-requested');
      expect(bridgeHarness.requestSaves).not.toHaveBeenCalled();
    });

    it('scrubs one checkpoint with the first D-pad Left press and jumps with a shoulder', async () => {
      const { frames, tap } = connectPad(false);
      try {
        await startShellSession();
        const image = new Blob(
          [
            'preview',
          ],
          {
            type: 'image/png',
          },
        );
        act(() =>
          bridgeHarness.create.mock.calls[0][3]({
            type: 'timeline',
            moments: [
              8000,
              5700,
              1100,
            ].map((agoMs) => ({
              agoMs,
              image,
            })),
          }),
        );
        await frames();
        const rail = screen.getByRole('slider', {
          name: 'Recent gameplay',
        });
        await tap(14);
        expect(rail).toHaveAttribute('aria-valuetext', '1 second ago, moment 3 of 3');
        await tap(4);
        expect(rail).toHaveAttribute('aria-valuetext', '6 seconds ago, moment 2 of 3');
        await tap(15);
        expect(rail).toHaveAttribute('aria-valuetext', '1 second ago, moment 3 of 3');
      } finally {
        Reflect.deleteProperty(navigator, 'getGamepads');
      }
    });

    it('opens the timeline from the menu, previews with the keyboard, cancels and resumes a selected point', async () => {
      const { emit, frame } = await startShellSession();
      const report = (data: unknown) => act(() => bridgeHarness.create.mock.calls[0][3](data));
      report({
        type: 'transport',
        rewindMode: 'auto',
        rewind: true,
        fastForward: true,
        speeding: false,
      });
      emit('menu-requested');
      fireEvent.click(menuItem(/Settings/));
      const recording = () =>
        screen.getByRole('switch', {
          name: 'Rewind recording',
        });
      expect(recording()).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(recording());
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'set-rewind',
        mode: 'off',
      });
      report({
        type: 'transport',
        rewindMode: 'off',
        rewind: false,
        fastForward: true,
        speeding: false,
      });
      // The action keeps its place and says why it has nothing to offer.
      expect(menuItem(/Rewind.*Recording is off/)).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(menuItem(/Rewind.*Recording is off/));
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'set-rewind',
        mode: 'off',
      });
      expect(recording()).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(recording());
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'set-rewind',
        mode: 'auto',
      });
      report({
        type: 'transport',
        rewindMode: 'auto',
        rewind: false,
        fastForward: true,
        speeding: false,
      });
      expect(menuItem(/Rewind.*Nothing recorded yet/)).toHaveAttribute('aria-disabled', 'true');
      report({
        type: 'transport',
        rewind: false,
        fastForward: true,
        speeding: false,
      });
      expect(menuItem(/Rewind.*Not available/)).toHaveAttribute('aria-disabled', 'true');
      expect(
        screen.queryByRole('button', {
          name: /Settings/,
        }),
      ).not.toBeInTheDocument();
      report({
        type: 'transport',
        rewindMode: 'auto',
        rewind: true,
        fastForward: true,
        speeding: false,
      });
      expect(menuItem('Rewind')).not.toHaveAttribute('aria-disabled');
      fireEvent.click(menuItem('Rewind'));
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'open-timeline',
      });
      const image = new Blob(
        [
          'png',
        ],
        {
          type: 'image/png',
        },
      );
      const opened = {
        type: 'timeline',
        moments: [
          {
            agoMs: 17000,
            image,
          },
          {
            agoMs: 2000,
            image,
          },
        ],
      };
      report(opened);
      const rail = screen.getByRole('slider', {
        name: 'Recent gameplay',
      });
      expect(rail).toHaveFocus();
      fireEvent.keyDown(rail, {
        key: 'ArrowLeft',
      });
      expect(rail).toHaveAttribute('aria-valuetext', '2 seconds ago, moment 2 of 2');
      expect(
        within(
          screen.getByRole('dialog', {
            name: 'Rewind',
          }),
        ).getByRole('presentation'),
      ).toBeVisible();
      fireEvent.keyDown(rail, {
        key: 'Escape',
      });
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'finish-timeline',
        index: null,
      });
      // Cancelling goes back to where the player came from: the menu.
      bridgeHarness.control.mockClear();
      emit('timeline-closed');
      expect(menuItem('Rewind')).toHaveFocus();
      expect(bridgeHarness.control).not.toHaveBeenCalled();
      emit('menu-requested');
      expect(frame).toHaveFocus();
      // Opened with the controller shortcut, it goes back to the game.
      emit('timeline-requested');
      report(opened);
      fireEvent.keyDown(screen.getByRole('slider'), {
        key: 'Escape',
      });
      emit('timeline-closed');
      expect(bridgeHarness.control).toHaveBeenLastCalledWith('resume');
      expect(frame).toHaveFocus();
      emit('timeline-requested');
      report(opened);
      expect(
        screen.getByRole('button', {
          name: 'Resume',
        }),
      ).toBeVisible();
      fireEvent.keyDown(screen.getByRole('slider'), {
        key: 'PageDown',
      });
      expect(screen.getByRole('slider')).toHaveAttribute(
        'aria-valuetext',
        '2 seconds ago, moment 2 of 2',
      );
      fireEvent.keyDown(screen.getByRole('slider'), {
        key: 'PageDown',
      });
      expect(screen.getByRole('slider')).toHaveAttribute(
        'aria-valuetext',
        '17 seconds ago, moment 1 of 2',
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Rewind 17 s',
        }),
      );
      const rewind = within(
        screen.getByRole('dialog', {
          name: 'Rewind',
        }),
      );
      expect(rewind.getByRole('status')).toHaveTextContent('Rewinding…');
      expect(bridgeHarness.transport).toHaveBeenLastCalledWith({
        type: 'finish-timeline',
        index: 0,
      });
      emit('timeline-failed');
      expect(rewind.getByRole('alert')).toHaveTextContent(
        "Couldn't back up your game save. Nothing was changed.",
      );
      expect(
        screen.getByRole('button', {
          name: 'Cancel',
        }),
      ).toBeEnabled();
      report({
        type: 'transport',
        rewind: true,
        fastForward: true,
        speeding: true,
      });
      emit('timeline-closed');
      expect(screen.getByLabelText('Fast-forward')).toHaveTextContent('2×');
    });

    it('shows the controller shortcuts while the player holds its shortcut layer open', async () => {
      const { emit } = await startShellSession();
      const strip = () =>
        screen.queryByRole('list', {
          name: 'Controller shortcuts',
        });
      expect(strip()).not.toBeInTheDocument();

      // Without save states only the menu shortcut is on.
      emit('shortcuts-shown');
      const hints = within(
        screen.getByRole('list', {
          name: 'Controller shortcuts',
        }),
      );
      expect(hints.getByRole('listitem')).toHaveAccessibleName('Top button: Menu');
      expect(within(screen.getByTestId('player-stage')).queryByText(/^hold\b/i)).toBeNull();

      reportSaves([]);
      const items = hints.getAllByRole('listitem');
      expect(items).toHaveLength(3);
      const [menu, save, load] = items;
      expect(menu).toHaveAccessibleName('Top button: Menu');
      expect(save).toHaveAccessibleName('Right shoulder: Quick save');
      expect(within(save).getByText('R')).toBeVisible();
      expect(load).toHaveAccessibleName('Left shoulder: Quick load');
      expect(within(load).getByText('L')).toBeVisible();

      // The binding that was just used lights up.
      savesSucceed();
      await act(async () => {
        emit('quick-save-requested');
      });
      expect(save).toHaveAttribute('data-fired');
      expect(menu).not.toHaveAttribute('data-fired');
      expect(load).not.toHaveAttribute('data-fired');

      emit('shortcuts-hidden');
      expect(strip()).not.toBeInTheDocument();

      // The menu takes the layer's place.
      emit('shortcuts-shown');
      emit('menu-requested');
      expect(strip()).not.toBeInTheDocument();
      emit('menu-requested');
      expect(strip()).not.toBeInTheDocument();
    });

    it('says so when the browser refuses full screen', async () => {
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: true,
      });
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
        configurable: true,
        value: vi.fn().mockRejectedValue(new TypeError('needs a user gesture')),
      });
      try {
        const { emit } = await startShellSession();
        emit('menu-requested');
        fireEvent.click(menuItem('Full screen'));
        expect(await within(pausedMenu()).findByRole('status')).toHaveTextContent(
          'needs a click or a key press',
        );
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
        Reflect.deleteProperty(document, 'fullscreenEnabled');
      }
    });

    it('falls back to the header controls when the player withdraws the shell', async () => {
      const { emit } = await startShellSession();
      emit('menu-requested');
      emit('shell-unavailable');
      expect(
        screen.queryByRole('dialog', {
          name: 'Paused',
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('toolbar', {
          name: 'Player',
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', {
          name: 'Quit',
        }),
      ).toBeInTheDocument();
    });
  });
});

function TitleDestination() {
  const location = useLocation();
  return <output data-testid="title-destination">{JSON.stringify(location.state)}</output>;
}

function renderPlayer(state?: unknown, pathname = '/titles/title-1/releases/release-1/play') {
  return render(
    <Routes>
      <Route
        path="/titles/:titleId"
        element={<TitleDestination />}
      />
      <Route
        path="/titles/:titleId/releases/:releaseId/play"
        element={<BrowserPlayer />}
      />
    </Routes>,
    {
      withAuth: false,
      routerOptions: {
        initialEntries: [
          {
            pathname,
            state,
          },
        ],
      },
    },
  );
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

function createTitle(): ConsumerTitleDetail {
  return {
    id: 'title-1',
    system: {
      key: 'snes',
      name: 'Super Nintendo Entertainment System',
      compactLabel: 'SNES',
    },
    name: 'Super Metroid',
    description: null,
    publisher: null,
    developer: null,
    genre: null,
    releaseDate: null,
    players: null,
    rating: null,
    media: [],
    releases: [
      {
        id: 'release-1',
        name: 'Super Metroid',
        revision: null,
        regions: [
          'US',
        ],
        languages: [
          'en',
        ],
        sizeBytes: '5',
        isComplete: true,
      },
    ],
    defaultReleaseId: 'release-1',
  };
}

function createManifest(): ConsumerReleaseManifest {
  return {
    isDeliveryComplete: true,
    serverInstanceId: '11111111-1111-4111-8111-111111111111',

    releaseId: 'release-1',
    titleId: 'title-1',

    systemKey: 'snes',
    name: 'Super Metroid',
    revision: null,
    isComplete: true,
    runtime: {
      contentType: 'application/octet-stream',
      launch: {
        type: 'file',
        relativePath: 'SNES/Super Metroid.sfc',
      },
      packaging: 'singleFile',
      minimumInstallBytes: '5',
    },
    items: [
      {
        provenance: 'Original' as const,
        formats: [
          {
            format: 'original' as const,
            label: 'Original',
            state: 'available' as const,
            relativePath: 'SNES/Super Metroid.sfc',
            filename: 'SNES/Super Metroid.sfc'.split('/').at(-1),
            sizeBytes: '5',
            sha256: helloSha256,
            contentGrant: {
              downloadUrl: '/delivery/content/signed-token',
              expiresAt: '2026-06-05T12:00:00Z',
            },
            profileVersion: 'identity/v1',
            runtimeApplicability: [],
          },
        ],

        relativePath: 'SNES/Super Metroid.sfc',
        role: 'rom',
        sizeBytes: '5',
        sha256: helloSha256,
        isAvailable: true,
        contentGrant: {
          downloadUrl: '/delivery/content/signed-token',
          expiresAt: '2026-06-05T12:00:00Z',
        },
      },
    ],
  };
}

function prepareColeco(items: ConsumerPlatformBiosItem[], game = 1) {
  const title = createTitle();
  title.system.key = 'coleco';
  title.id = `title-${game}`;
  title.name = `Example ${game}`;
  title.releases[0].id = `release-${game}`;
  title.defaultReleaseId = title.releases[0].id;
  const manifest = createManifest();
  manifest.systemKey = 'coleco';
  manifest.titleId = title.id;
  manifest.releaseId = title.releases[0].id;
  manifest.items[0].relativePath = `Game-${game}.col`;
  if (game === 2)
    manifest.items[0].sha256 = 'd9298a10d1b0735837dc4bd85dac641b0f3cef27a47e5d53a54f2f3f5b2fcffa';
  preparePlayable(title, manifest, 'gearcoleco', game === 2 ? 'other' : 'hello');
  vi.mocked(fetch).mockResolvedValueOnce(
    jsonResponse({
      systemKey: 'coleco',
      items,
    }),
  );
  return `/titles/${title.id}/releases/${manifest.releaseId}/play`;
}

function preparePlayable(
  title = createTitle(),
  manifest = createManifest(),
  core = 'snes9x',
  content = 'hello',
  discMedia = true,
) {
  const issue = vi.fn().mockResolvedValue(manifest);
  vi.mocked(useTitleDetail).mockReturnValue({
    data: title,
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useTitleDetail>);
  vi.mocked(issueReleaseManifest).mockImplementation(issue);
  queuePlayerResponses(core, content, discMedia);
  return issue;
}

function queuePlayerConfig(core: string, discMedia: boolean) {
  vi.mocked(fetch)
    .mockResolvedValueOnce(
      jsonResponse({
        playerOrigin: 'http://player.localhost:5175',
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse({
        schemaVersion: 1,
        protocol: 2,
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
        },
        discMedia: discMedia || undefined,
        cores: [
          core,
        ],
        allowedParents: [
          window.location.origin,
        ],
      }),
    );
}

function queuePlayerResponses(core: string, content: string, discMedia: boolean) {
  queuePlayerConfig(core, discMedia);
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(new TextEncoder().encode(content), {
      status: 200,
      headers: {
        'Content-Length': '5',
        'Content-Type': 'application/octet-stream',
      },
    }),
  );
}
