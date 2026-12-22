import { getConsumerServerIdentity } from '@romd/consumer-api-client';
import { controlAccount } from '../controls/profiles';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import {
  findResume,
  previewSave,
  rememberSave,
  requestedResume,
  resumeIntent,
} from './browserResume';
import { createBrowserSaveId } from './browserSaveIdentity';

vi.mock('@romd/consumer-api-client', async (original) => ({
  ...(await original<typeof import('@romd/consumer-api-client')>()),
  getConsumerServerIdentity: vi.fn(async () => ({
    data: {
      instanceId: 'server',
    },
  })),
}));

const hash = 'a'.repeat(64);
const title = {
  id: 'title',
  name: 'Test game',
  system: {
    key: 'snes',
    compactLabel: 'SNES',
    name: 'SNES',
  },
  media: [],
  releases: [
    'one',
    'two',
  ].map((id) => ({
    id,
    name: id,
    isComplete: true,
    sizeBytes: 1024,
    regions: [],
    languages: [],
    originalRom: {
      sha1: id,
      sizeBytes: 1024,
      fileExtension: 'sfc',
    },
  })),
} as ConsumerTitleDetail;
const capability = {
  playerOrigin: 'https://player.example',
  cores: [
    'snes9x',
  ],
  emulatorJs: {
    version: '4.2.3',
    source: 'cdn' as const,
    dataPath: '/data/',
  },
};

describe('title resume', () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it('skips unplayed titles and isolates the account, selected version and changed files', async () => {
    const check = (user: string, release: string | null) =>
      findResume(title, release, user, capability, new AbortController().signal);
    expect(await check('user', null)).toBeNull();
    expect(getConsumerServerIdentity).not.toHaveBeenCalled();
    const account = await controlAccount('server', 'user');
    rememberSave(account, title.releases[0], hash, 50);
    expect(await check('user', 'two')).toBeNull();
    expect(getConsumerServerIdentity).not.toHaveBeenCalled();
    expect(await check('other', null)).toBeNull();
    rememberSave(
      account,
      {
        ...title.releases[0],
        originalRom: null,
      },
      hash,
      50,
    );
    expect(await check('user', 'one')).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
  });
  it('treats a stalled player as unavailable and removes the preview frame', async () => {
    vi.useFakeTimers();
    try {
      const entrySha256 = 'e'.repeat(64);
      const preview = previewSave(
        {
          ...capability,
          entrySha256,
        },
        'snes9x',
        hash,
        new AbortController().signal,
      );
      expect(document.querySelector('iframe')?.src).toBe(
        `${capability.playerOrigin}/?v=${entrySha256}`,
      );
      vi.advanceTimersByTime(4000);
      await expect(preview).rejects.toThrow('Unable to check');
      expect(document.querySelector('iframe')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  function mockPreviewChannel() {
    const port = {
      postMessage: vi.fn(),
      close: vi.fn(),
      onmessage: undefined as undefined | ((event: { data: unknown }) => void),
    };
    vi.stubGlobal(
      'MessageChannel',
      class {
        port1 = port;
        port2 = {};
      },
    );
    return port;
  }

  async function greet(port: ReturnType<typeof mockPreviewChannel>) {
    await vi.waitFor(() => expect(document.querySelector('iframe')).toBeTruthy());
    port.onmessage?.({
      data: {
        type: 'hello',
        protocol: 2,
        features: [
          'session-resume',
        ],
        cores: capability.cores,
        emulatorJs: capability.emulatorJs,
      },
    });
  }

  it('skips an empty preview without overriding an explicit version or masking a failed check', async () => {
    const account = await controlAccount('server', 'user');
    rememberSave(account, title.releases[0], 'b'.repeat(64), 10);
    rememberSave(account, title.releases[1], hash, 50);
    const port = mockPreviewChannel();
    const check = (version: string | null) =>
      findResume(title, version, 'user', capability, new AbortController().signal);
    const empty = {
      data: {
        type: 'resume-preview',
        point: null,
      },
    };
    const pinned = check('two');
    await greet(port);
    port.onmessage?.(empty);
    expect(await pinned).toBeNull();

    const failure = check(null);
    await greet(port);
    port.onmessage?.({
      data: {
        type: 'error',
      },
    });
    await expect(failure).rejects.toMatchObject({
      releaseId: 'two',
    });

    const fallback = check(null);
    await greet(port);
    port.onmessage?.(empty);
    await greet(port);
    port.onmessage?.({
      data: {
        type: 'resume-preview',
        point: {
          slot: 'resume',
          savedAt: 10,
        },
      },
    });
    await expect(fallback).resolves.toMatchObject({
      releaseId: 'one',
      saveId: await createBrowserSaveId('server', 'user', 'b'.repeat(64)),
    });
    expect(port.postMessage).toHaveBeenCalledTimes(4);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('previews the latest played version in an isolated frame and never persists a thumbnail', async () => {
    const account = await controlAccount('server', 'user');
    rememberSave(account, title.releases[0], 'b'.repeat(64), 10);
    rememberSave(account, title.releases[1], hash, 50);
    const port = mockPreviewChannel();
    const check = findResume(title, null, 'user', capability, new AbortController().signal);
    await greet(port);
    const saveId = await createBrowserSaveId('server', 'user', hash);
    expect(port.postMessage).toHaveBeenCalledWith({
      type: 'resume-preview',
      core: 'snes9x',
      saveId,
    });
    const point = {
      slot: 'resume',
      savedAt: 50,
      thumbnail: new Blob(
        [
          'png',
        ],
        {
          type: 'image/png',
        },
      ),
    };
    port.onmessage?.({
      data: {
        type: 'resume-preview',
        point,
      },
    });
    const result = await check;
    expect(result).toEqual({
      releaseId: 'two',
      point,
      saveId,
    });
    expect(document.querySelector('iframe')).toBeNull();
    if (!result) throw new Error('Missing preview');
    const state = resumeIntent(result);
    expect(state.resume).not.toHaveProperty('thumbnail');
    expect(requestedResume(state, 'two', saveId)).toEqual({
      slot: 'resume',
      savedAt: 50,
    });
    expect(() => requestedResume(state, 'one', saveId)).toThrow();
    expect(() => requestedResume(state, 'two', 'wrong-file')).toThrow();
    expect(requestedResume({}, 'two', saveId)).toBeUndefined();
  });
});
