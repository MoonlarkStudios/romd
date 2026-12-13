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
      const preview = previewSave(capability, 'snes9x', hash, new AbortController().signal);
      expect(document.querySelector('iframe')).toBeTruthy();
      vi.advanceTimersByTime(4000);
      await expect(preview).rejects.toThrow('Unable to check');
      expect(document.querySelector('iframe')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('previews the latest played version in an isolated frame and never persists a thumbnail', async () => {
    const account = await controlAccount('server', 'user');
    rememberSave(account, title.releases[0], 'b'.repeat(64), 10);
    rememberSave(account, title.releases[1], hash, 50);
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
    const check = findResume(title, null, 'user', capability, new AbortController().signal);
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
