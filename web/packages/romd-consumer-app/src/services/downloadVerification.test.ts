import { Blob as NativeBlob } from 'node:buffer';
import type { ConsumerReleaseManifestItem } from '@romd/consumer-api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getDownloadFileName,
  getDownloadVerificationUnavailableReason,
  parseSizeBytes,
  verifyManifestItemDownload,
} from './downloadVerification';

const helloSha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';

describe('verifyManifestItemDownload', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:verified');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('downloads a full object and verifies byte count and SHA-256', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(
      new Response(new TextEncoder().encode('hello'), {
        status: 200,
        headers: {
          'Content-Length': '5',
          'Content-Type': 'application/octet-stream',
        },
      }),
    );

    const result = await verifyManifestItemDownload(createItem());

    expect(fetchMock).toHaveBeenCalledWith(
      `${window.location.origin}/delivery/content/signed-token`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
      }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has('Range')).toBe(false);
    expect(result.status).toBe('verified');
    if (result.status === 'verified') {
      expect(result.file.relativePath).toBe('Nintendo/Mario.rom');
      expect(result.file.sizeBytes).toBe(5);
      expect(result.file.objectUrl).toBe('blob:verified');
    }
  });

  it('hashes large media in bounded chunks and hands off the same Blob', async () => {
    // Reuse one backing buffer to exercise the threshold and final partial chunk.
    const block = new NativeBlob([
      new Uint8Array(1024 * 1024),
    ]);
    const image = new NativeBlob([
      ...Array(64).fill(block),
      new Uint8Array(1),
    ]);
    const fullImage = vi.spyOn(image, 'arrayBuffer');
    const response = new Response();
    vi.spyOn(response, 'blob').mockResolvedValue(image);
    vi.mocked(fetch).mockResolvedValue(response);
    const result = await verifyManifestItemDownload({
      ...createItem(),
      sizeBytes: String(image.size),
      sha256: '91990977345985aaf03af1358f4f989d7eaf985b58529efb72f613c588f6599a',
    });
    expect(result.status).toBe('verified');
    if (result.status === 'verified') expect(result.file.blob).toBe(image);
    expect(fullImage).not.toHaveBeenCalled();
  });

  it('rechecks a large cached image in chunks without downloading or rewriting it', async () => {
    const block = new NativeBlob([
      new Uint8Array(1024 * 1024),
    ]);
    const image = new NativeBlob([
      ...Array(64).fill(block),
      new Uint8Array(1),
    ]);
    const fullImage = vi.spyOn(image, 'arrayBuffer');
    const cache = {
      read: vi.fn().mockResolvedValue(image),
      write: vi.fn(),
    };
    const result = await verifyManifestItemDownload(
      {
        ...createItem(),
        sizeBytes: String(image.size),
        sha256: '91990977345985aaf03af1358f4f989d7eaf985b58529efb72f613c588f6599a',
      },
      undefined,
      cache,
    );
    expect(result.status).toBe('verified');
    expect(fullImage).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.write).not.toHaveBeenCalled();
  });

  it('does not fall back to downloading when a cache read is cancelled', async () => {
    const cancel = new AbortController();
    const cache = {
      read: async () => {
        cancel.abort();
        return undefined;
      },
      write: vi.fn(),
    };
    const result = await verifyManifestItemDownload(createItem(), cancel.signal, cache);
    expect(result).toMatchObject({
      status: 'failed',
      failure: {
        message: 'Download was cancelled.',
      },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('never creates a player URL if cancelled while writing verified media', async () => {
    const cancel = new AbortController();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('hello'));
    const cache = {
      read: vi.fn().mockResolvedValue(undefined),
      write: async () => cancel.abort(),
    };
    expect(await verifyManifestItemDownload(createItem(), cancel.signal, cache)).toMatchObject({
      status: 'failed',
      failure: {
        message: 'Download was cancelled.',
      },
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('cancels large-file verification between chunks without exposing a URL', async () => {
    const cancel = new AbortController();
    const block = new NativeBlob([
      new Uint8Array(1024 * 1024),
    ]);
    const image = new NativeBlob(Array(65).fill(block));
    const slice = image.slice.bind(image);
    vi.spyOn(image, 'slice').mockImplementation((...args) => {
      cancel.abort();
      return slice(...args);
    });
    const response = new Response();
    vi.spyOn(response, 'blob').mockResolvedValue(image);
    vi.mocked(fetch).mockResolvedValue(response);
    const result = await verifyManifestItemDownload(
      {
        ...createItem(),
        sizeBytes: String(image.size),
      },
      cancel.signal,
    );
    expect(result).toMatchObject({
      status: 'failed',
      failure: {
        message: expect.stringMatching(/cancelled/),
      },
    });
    expect(image.slice).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('fails when the byte count does not match the manifest', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(new TextEncoder().encode('hello!'), {
        status: 200,
        headers: {
          'Content-Length': '6',
        },
      }),
    );

    const result = await verifyManifestItemDownload(createItem());

    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.failure.retryRequiresManifest).toBe(true);
      expect(result.failure.message).toMatch(/size header/i);
    }
  });

  it('fails when the SHA-256 digest does not match the manifest', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(new TextEncoder().encode('hullo'), {
        status: 200,
        headers: {
          'Content-Length': '5',
        },
      }),
    );

    const result = await verifyManifestItemDownload(createItem());

    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.failure.message).toMatch(/sha-256/i);
    }
  });

  it('marks unavailable manifest items without fetching a grant', async () => {
    const result = await verifyManifestItemDownload({
      provenance: 'Original' as const,
      formats: [
        {
          format: 'original' as const,
          label: 'Original',
          state: 'unsupported' as const,
          relativePath: 'Nintendo/Missing.rom',
          filename: 'Nintendo/Missing.rom'.split('/').at(-1),
          sizeBytes: '10',
          sha256: null,
          contentGrant: null,
          profileVersion: 'identity/v1',
          runtimeApplicability: [],
        },
      ],

      relativePath: 'Nintendo/Missing.rom',
      role: 'rom',
      sizeBytes: '10',
      isAvailable: false,
      sha256: null,
      contentGrant: null,
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(result.status).toBe('unavailable');
  });

  it('marks valid Int64 sizes above browser precision unavailable without fetching', async () => {
    const result = await verifyManifestItemDownload({
      ...createItem(),
      sizeBytes: '9007199254740992',
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(result.status).toBe('unavailable');
    if (result.status === 'unavailable') {
      expect(result.failure.message).toMatch(/too large/i);
      expect(result.failure.retryRequiresManifest).toBe(false);
    }
  });

  it('reports when Web Crypto SHA-256 is unavailable for playback preflight', () => {
    vi.stubGlobal('crypto', {});

    expect(getDownloadVerificationUnavailableReason()).toMatch(/insecure browser context/i);
  });
});

describe('download helpers', () => {
  it('parses safe byte counts', () => {
    expect(parseSizeBytes('42')).toBe(42);
    expect(() => parseSizeBytes('-1')).toThrow(/invalid byte count/i);
  });

  it('uses the final relative path segment as the browser download name', () => {
    expect(getDownloadFileName('Nintendo/SNES/Super Metroid.sfc')).toBe('Super Metroid.sfc');
    expect(getDownloadFileName('Nintendo\\NES\\Mario.nes')).toBe('Mario.nes');
  });
});

function createItem(): ConsumerReleaseManifestItem {
  return {
    provenance: 'Original' as const,
    formats: [
      {
        format: 'original' as const,
        label: 'Original',
        state: 'available' as const,
        relativePath: 'Nintendo/Mario.rom',
        filename: 'Nintendo/Mario.rom'.split('/').at(-1),
        sizeBytes: '5',
        sha256: helloSha256,
        contentGrant: {
          downloadUrl: '/delivery/content/signed-token',
          expiresAt: '2026-06-04T12:00:00Z',
        },
        profileVersion: 'identity/v1',
        runtimeApplicability: [],
      },
    ],

    relativePath: 'Nintendo/Mario.rom',
    role: 'rom',
    sizeBytes: '5',
    sha256: helloSha256,
    isAvailable: true,
    contentGrant: {
      downloadUrl: '/delivery/content/signed-token',
      expiresAt: '2026-06-04T12:00:00Z',
    },
  };
}
