import { Blob as NativeBlob } from 'node:buffer';
import type {
  ConsumerReleaseManifest,
  ConsumerReleaseManifestItem,
} from '@romd/consumer-api-client';
import { parseDiscCue } from '@romd/player-protocol';
import { IDBFactory, IDBOpenDBRequest } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyBrowserMedia } from './browserMedia';
import type { BrowserPlaybackCandidate } from './browserPlayback';
import { discContentIdentity } from './browserSaveIdentity';
import { gameCacheForPlayback, gameCacheUsage } from './gameCache';

// jsdom does not implement Blob.text().
Blob.prototype.text ??= function text(this: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(this);
  });
};

async function entry(name: string, body: string): Promise<ConsumerReleaseManifestItem> {
  const bytes = new TextEncoder().encode(body);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return {
    relativePath: `Disc/${name}`,
    role: 'rom',
    provenance: 'Original',
    formats: [],
    isAvailable: true,
    sizeBytes: String(bytes.length),
    sha256: Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join(''),
    contentGrant: {
      downloadUrl: `/delivery/content/${name}`,
      expiresAt: '2099-01-01',
    },
  };
}

describe('disc downloads', () => {
  const sheet =
    'FILE "one.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00\nFILE "two.bin" BINARY\nTRACK 02 AUDIO\nINDEX 01 00:00:00';
  const controller = new AbortController();
  const fetchMock = vi.fn<typeof fetch>();
  const response = (body: string) => new Response(new TextEncoder().encode(body));
  async function candidate(): Promise<BrowserPlaybackCandidate> {
    return {
      systemName: 'PlayStation',
      core: 'pcsx_rearmed',
      item: await entry('game.cue', sheet),
      sizeBytes: sheet.length + 9,
      disc: {
        system: 'psx',
        tracks: [
          await entry('two.bin', 'music'),
          await entry('one.bin', 'data'),
        ],
      },
    };
  }
  function grants(game: BrowserPlaybackCandidate) {
    const manifest: ConsumerReleaseManifest = {
      serverInstanceId: 'server',
      titleId: 'title',
      releaseId: 'release',
      systemKey: 'psx',
      name: 'Game',
      isComplete: true,
      isDeliveryComplete: true,
      runtime: {
        packaging: 'direct_files',
        contentType: 'unknown',
        minimumInstallBytes: String(game.sizeBytes),
        launch: {
          type: 'file',
          relativePath: game.item.relativePath,
        },
      },
      items: [
        game.item,
        ...(game.disc?.tracks ?? []),
      ],
    };
    const next: ConsumerReleaseManifest = {
      ...manifest,
      runtime: {
        ...manifest.runtime,
      },
      items: manifest.items
        .map((item) => ({
          ...item,
          contentGrant: {
            downloadUrl: `${item.contentGrant?.downloadUrl}-fresh`,
            expiresAt: '2099-02-01',
          },
        }))
        .reverse(),
    };
    const issue = vi.fn().mockResolvedValue(next);
    return {
      renewal: {
        manifest,
        issue,
      },
      next,
    };
  }
  const expired = () =>
    new Response(null, {
      status: 401,
    });
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock.mockReset().mockResolvedValueOnce(response(sheet)));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:disc');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reuses a verified sheet and tracks with new grants and fetches only changed bytes', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('Blob', NativeBlob);
    const game = await candidate();
    const options = {
      account: 'player',
    };
    fetchMock.mockResolvedValueOnce(response('data')).mockResolvedValueOnce(response('music'));
    const cold = await verifyBrowserMedia(game, controller.signal, options);
    if (cold.status !== 'verified' || !game.disc) throw new Error('Expected disc');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const { next } = grants(game);
    const refreshed = {
      ...game,
      item: next.items[2],
      disc: {
        ...game.disc,
        tracks: next.items.slice(0, 2),
      },
    };
    const warm = await verifyBrowserMedia(refreshed, controller.signal, options);
    expect(warm).toMatchObject({
      status: 'verified',
      file: {
        contentSha256: cold.file.contentSha256,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    game.disc.tracks[0] = await entry('two.bin', 'remix');
    fetchMock.mockResolvedValueOnce(response('remix'));
    const changed = await verifyBrowserMedia(game, controller.signal, options);
    if (changed.status !== 'verified') throw new Error('Expected replacement');
    expect(changed.file.contentSha256).not.toBe(cold.file.contentSha256);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][0]).toContain('two.bin');
  });

  it('repairs bad cached bytes and never uses a cache hit without a grant', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('Blob', NativeBlob);
    const game = await candidate();
    const cache = await gameCacheForPlayback('player', game.sizeBytes);
    if (!cache || !game.item.sha256) throw new Error('Expected cache');
    const options = {
      account: 'player',
    };
    await cache.write(
      game.item.sha256,
      new Blob([
        'x'.repeat(sheet.length),
      ]),
    );
    fetchMock.mockResolvedValueOnce(response('data')).mockResolvedValueOnce(response('music'));
    expect((await verifyBrowserMedia(game, controller.signal, options)).status).toBe('verified');
    expect(await (await cache.read(game.item.sha256))?.text()).toBe(sheet);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    game.item.contentGrant = null;
    expect((await verifyBrowserMedia(game, controller.signal, options)).status).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not cache a failed download', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('Blob', NativeBlob);
    fetchMock.mockReset().mockResolvedValueOnce(response('x'.repeat(sheet.length)));
    const result = await verifyBrowserMedia(await candidate(), controller.signal, {
      account: 'player',
    });
    expect(result.status).toBe('failed');
    expect((await gameCacheUsage()).usedBytes).toBe(0);
  });

  it('downloads and verifies a stored GameCube image after a cache open timeout', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.spyOn(indexedDB, 'open').mockReturnValue(new IDBOpenDBRequest());
    const game: BrowserPlaybackCandidate = {
      systemName: 'GameCube',
      core: 'dolphin',
      item: await entry('disc.iso', 'original'),
      sizeBytes: 5,
      disc: {
        system: 'gc',
        tracks: [],
        storedImage: await entry('disc.rvz', 'image'),
      },
    };
    fetchMock.mockReset().mockResolvedValueOnce(response('image'));
    vi.useFakeTimers();
    const launch = verifyBrowserMedia(game, controller.signal, {
      account: 'player',
    });
    vi.advanceTimersByTime(5_000);
    expect(await launch).toMatchObject({
      status: 'verified',
      file: {
        sha256: game.disc?.storedImage?.sha256,
        contentSha256: game.item.sha256,
      },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain('disc.rvz');
  });

  it('cancels a pending cache open before attempting a download', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.spyOn(indexedDB, 'open').mockReturnValue(new IDBOpenDBRequest());
    const cancel = new AbortController();
    const launch = verifyBrowserMedia(await candidate(), cancel.signal, {
      account: 'player',
    });
    cancel.abort();
    await expect(launch).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('verifies stored bytes but shares the original disc save identity', async () => {
    const original = await entry('disc.iso', 'original');
    const image = await entry('disc.rvz', 'image');
    const game: BrowserPlaybackCandidate = {
      systemName: 'GameCube',
      core: 'dolphin',
      item: original,
      sizeBytes: 5,
      disc: {
        system: 'gc',
        tracks: [],
        storedImage: image,
      },
    };
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(response('image'))
      .mockResolvedValueOnce(response('original'));
    const encoded = await verifyBrowserMedia(game, controller.signal);
    expect(encoded).toMatchObject({
      status: 'verified',
      file: {
        relativePath: image.relativePath,
        sha256: image.sha256,
        contentSha256: original.sha256,
      },
    });
    const plain = await verifyBrowserMedia(
      {
        ...game,
        sizeBytes: 8,
        disc: {
          system: 'gc',
          tracks: [],
        },
      },
      controller.signal,
    );
    expect(plain).toMatchObject({
      status: 'verified',
      file: {
        sha256: original.sha256,
        contentSha256: original.sha256,
      },
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual([
      'disc.rvz',
      'disc.iso',
    ]);
  });

  it('rejects a corrupt stored image without silently switching grants', async () => {
    fetchMock.mockReset().mockResolvedValueOnce(response('other'));
    const result = await verifyBrowserMedia(
      {
        systemName: 'GameCube',
        core: 'dolphin',
        item: await entry('disc.iso', 'other'),
        sizeBytes: 5,
        disc: {
          system: 'gc',
          tracks: [],
          storedImage: await entry('disc.rvz', 'image'),
        },
      },
      controller.signal,
    );
    expect(result.status).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('uses sheet order for downloads, anonymous tracks and content identity', async () => {
    const game = await candidate();
    fetchMock.mockResolvedValueOnce(response('data')).mockResolvedValueOnce(response('music'));
    const result = await verifyBrowserMedia(game, controller.signal);
    if (result.status !== 'verified') throw new Error(result.failure.message);
    expect(fetchMock.mock.calls.map((call) => String(call[0]).split('/').pop())).toEqual([
      'game.cue',
      'one.bin',
      'two.bin',
    ]);
    expect(result.file.disc?.tracks.map((blob) => blob.size)).toEqual([
      4,
      5,
    ]);
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    const hashes = game.disc?.tracks.map((item) => String(item.sha256)) ?? [];
    const hash = String(game.item.sha256);
    const layout = parseDiscCue(sheet).sheet;
    expect(result.file.contentSha256).not.toBe(await discContentIdentity('psx', layout, hashes));
    hashes.reverse();
    expect(result.file.previousContentSha256).toBe(await discContentIdentity('psx', hash, hashes));
    expect(result.file.contentSha256).toBe(await discContentIdentity('psx', layout, hashes));
    expect(result.file.contentSha256).not.toBe(
      await discContentIdentity('psx', layout, [
        hashes[0],
        'c'.repeat(64),
      ]),
    );
  });
  it('keeps saves across equivalent descriptors while verifying the exact descriptor each time', async () => {
    async function verify(text: string) {
      const game = await candidate();
      game.item = await entry('game.cue', text);
      fetchMock
        .mockReset()
        .mockResolvedValueOnce(response(text))
        .mockResolvedValueOnce(response('data'))
        .mockResolvedValueOnce(response('music'));
      const result = await verifyBrowserMedia(game, controller.signal);
      if (result.status !== 'verified') throw new Error(result.failure.message);
      expect(result.file.sha256).toBe(game.item.sha256);
      return result.file;
    }
    const original = await verify(sheet);
    const equivalent = await verify(`REM Exact descriptor\r\n${sheet.replaceAll('\n', '\r\n')}`);
    expect(equivalent.contentSha256).toBe(original.contentSha256);
    expect(equivalent.previousContentSha256).not.toBe(original.previousContentSha256);
    const different = await verify(sheet.replace('00:00:00', '00:02:00'));
    expect(different.contentSha256).not.toBe(original.contentSha256);
  });
  it.each([
    0,
    1,
  ])('renews an expired grant after %i tracks and uses fresh grants for remaining files', async (complete) => {
    const game = await candidate();
    const { renewal } = grants(game);
    if (complete) fetchMock.mockResolvedValueOnce(response('data'));
    fetchMock.mockResolvedValueOnce(expired());
    if (!complete) fetchMock.mockResolvedValueOnce(response('data'));
    fetchMock.mockResolvedValueOnce(response('music'));
    const result = await verifyBrowserMedia(game, controller.signal, {
      renewal,
    });
    expect(result.status).toBe('verified');
    expect(renewal.issue).toHaveBeenCalledExactlyOnceWith('release');
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual([
      'game.cue',
      'one.bin',
      complete ? 'two.bin' : 'one.bin-fresh',
      'two.bin-fresh',
    ]);
  });
  it('stops after a second rejection for the same file', async () => {
    const game = await candidate();
    const { renewal } = grants(game);
    fetchMock.mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired());
    expect(
      await verifyBrowserMedia(game, controller.signal, {
        renewal,
      }),
    ).toMatchObject({
      status: 'failed',
      failure: {
        httpStatus: 401,
      },
    });
    expect(renewal.issue).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });
  const changes: Record<string, (manifest: ConsumerReleaseManifest) => void> = {
    installation: (m) => {
      m.serverInstanceId = 'another';
    },
    release: (m) => {
      m.releaseId = 'another';
    },
    title: (m) => {
      m.titleId = 'another';
    },
    system: (m) => {
      m.systemKey = 'saturn';
    },
    target: (m) => {
      m.runtime.launch = null;
    },
    packaging: (m) => {
      m.runtime.packaging = 'archive';
    },
    delivery: (m) => {
      m.isDeliveryComplete = false;
    },
    size: (m) => {
      m.items[0].sizeBytes = '1';
    },
    digest: (m) => {
      m.items[0].sha256 = 'd'.repeat(64);
    },
    path: (m) => {
      m.items[0].relativePath = 'other.bin';
    },
    availability: (m) => {
      m.items[0].isAvailable = false;
    },
    provenance: (m) => {
      m.items[0].provenance = 'Derived';
    },
    role: (m) => {
      m.items[0].role = 'disk';
    },
    missing: (m) => {
      m.items.pop();
    },
  };
  it.each(
    Object.entries(changes),
  )('refuses to mix snapshots when %s changes during renewal', async (_, change) => {
    const game = await candidate();
    const { renewal, next } = grants(game);
    change(next);
    fetchMock.mockResolvedValueOnce(response('data')).mockResolvedValueOnce(expired());
    await expect(
      verifyBrowserMedia(game, controller.signal, {
        renewal,
      }),
    ).rejects.toThrow(/disc changed/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });
  it('does not resume if cancelled while renewing', async () => {
    const game = await candidate();
    const { renewal, next } = grants(game);
    const cancel = new AbortController();
    renewal.issue.mockImplementationOnce(async () => {
      cancel.abort();
      return next;
    });
    fetchMock.mockResolvedValueOnce(expired());
    await expect(
      verifyBrowserMedia(game, cancel.signal, {
        renewal,
      }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });
  it('checks the entire sheet against the manifest before fetching any tracks', async () => {
    const game = await candidate();
    game.disc?.tracks.pop();
    await expect(verifyBrowserMedia(game, controller.signal)).rejects.toThrow(/does not match/);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });
  it('cancels between tracks without issuing another grant request', async () => {
    const cancel = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      cancel.abort();
      return response('data');
    });
    await expect(verifyBrowserMedia(await candidate(), cancel.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });

  it('stops on an invalid digest and releases the sheet', async () => {
    fetchMock.mockResolvedValueOnce(response('oops'));
    const game = await candidate();
    const { renewal } = grants(game);
    const result = await verifyBrowserMedia(game, controller.signal, {
      renewal,
    });
    expect(renewal.issue).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'failed',
      failure: {
        message: expect.stringMatching(/SHA-256/),
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:disc');
  });
});
