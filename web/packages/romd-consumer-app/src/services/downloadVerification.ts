import type { ConsumerReleaseManifestItem } from '@romd/consumer-api-client';
import { fetchDownloadContent } from '@romd/delivery';
import { consumerServerOrigin } from '../api/server';
import type { GameCache } from './gameCache';

const chunkedHashThreshold = 64 * 1024 * 1024;

export type DownloadVerificationStatus =
  | 'idle'
  | 'downloading'
  | 'verified'
  | 'failed'
  | 'unavailable';

interface VerifiedContent {
  sizeBytes: number;
  sha256: string;
  blob: Blob;
  contentType: string;
}

export interface VerifiedDownload extends VerifiedContent {
  relativePath: string;
  objectUrl: string;
}

export interface DownloadFailure {
  message: string;
  retryRequiresManifest: boolean;
  httpStatus?: number;
}

export type DownloadVerificationResult<TFile = VerifiedDownload> =
  | {
      status: 'verified';
      file: TFile;
    }
  | {
      status: 'failed';
      failure: DownloadFailure;
    }
  | {
      status: 'unavailable';
      failure: DownloadFailure;
    };

export function parseSizeBytes(value: string): number {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error(`Invalid byte count: ${value}`);
  }

  return size;
}

export function getDownloadFileName(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/');
  const segments = normalized.split('/').filter(Boolean);

  return segments.at(-1) ?? 'download.bin';
}

export function saveVerifiedDownload(file: VerifiedDownload): void {
  const link = document.createElement('a');
  link.href = file.objectUrl;
  link.download = getDownloadFileName(file.relativePath);
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}

export function revokeVerifiedDownload(file: VerifiedDownload): void {
  URL.revokeObjectURL(file.objectUrl);
}

export type DownloadableFile = Pick<
  ConsumerReleaseManifestItem,
  'relativePath' | 'isAvailable' | 'contentGrant' | 'sha256' | 'sizeBytes'
>;

export async function verifyManifestItemDownload(
  item: DownloadableFile,
  signal?: AbortSignal,
  cache?: GameCache,
): Promise<DownloadVerificationResult> {
  const result = await verifyContentDownload(item, signal, cache);
  if (result.status !== 'verified') return result;
  return {
    status: 'verified',
    file: {
      ...result.file,
      relativePath: item.relativePath,
      objectUrl: URL.createObjectURL(result.file.blob),
    },
  };
}

/** Verify a content or BIOS grant before exposing the bytes to the player. */
export async function verifyContentDownload(
  item: Pick<ConsumerReleaseManifestItem, 'isAvailable' | 'contentGrant' | 'sha256' | 'sizeBytes'>,
  signal?: AbortSignal,
  cache?: GameCache,
): Promise<DownloadVerificationResult<VerifiedContent>> {
  if (!item.isAvailable || !item.contentGrant?.downloadUrl || !item.sha256) {
    return {
      status: 'unavailable',
      failure: {
        message: 'This manifest item is not available for download.',
        retryRequiresManifest: false,
      },
    };
  }

  let expectedSize: number;
  try {
    expectedSize = parseSizeBytes(item.sizeBytes);
  } catch {
    return {
      status: 'unavailable',
      failure: {
        message: 'This file is too large for full-object browser download verification.',
        retryRequiresManifest: false,
      },
    };
  }

  try {
    if (cache) {
      const sha256 = item.sha256.toLowerCase();
      const cached = await verifiedCachedFile(cache, sha256, expectedSize, signal);
      signal?.throwIfAborted();
      if (cached)
        return {
          status: 'verified',
          file: cached,
        };
    }
    const response = await fetchDownloadContent(
      item.contentGrant.downloadUrl,
      signal,
      consumerServerOrigin(),
    );

    if (!response.ok || response.status !== 200) {
      return failedGrant(`Download grant returned ${response.status}.`, response.status);
    }

    const contentLength = response.headers.get('Content-Length');
    if (contentLength !== null && parseSizeBytes(contentLength) !== expectedSize) {
      return failedGrant('Download size header does not match the manifest.');
    }

    // Keep large media in a browser-managed Blob. A contiguous ArrayBuffer
    // and WebCrypto's digest copy can otherwise each cost a full GameCube disc.
    const data =
      expectedSize > chunkedHashThreshold ? await response.blob() : await response.arrayBuffer();
    const actualSize = 'byteLength' in data ? data.byteLength : data.size;
    if (actualSize !== expectedSize) {
      return failedGrant('Downloaded byte count does not match the manifest.');
    }

    const actualSha256 =
      'byteLength' in data
        ? await computeSha256Hex(data)
        : await computeBlobSha256Hex(data, signal);
    if (actualSha256.toLowerCase() !== item.sha256.toLowerCase()) {
      return failedGrant('Downloaded SHA-256 digest does not match the manifest.');
    }

    const contentType = response.headers.get('Content-Type') ?? 'application/octet-stream';
    const blob =
      'byteLength' in data
        ? new Blob(
            [
              data,
            ],
            {
              type: contentType,
            },
          )
        : data;

    if (cache && !signal?.aborted) {
      await cache.write(actualSha256, blob);
      signal?.throwIfAborted();
    }

    return {
      status: 'verified',
      file: {
        sizeBytes: expectedSize,
        sha256: actualSha256,
        blob,
        contentType,
      },
    };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return {
        status: 'failed',
        failure: {
          message: 'Download was cancelled.',
          retryRequiresManifest: false,
        },
      };
    }

    return failedGrant('Download failed. Request a fresh manifest and try again.');
  }
}

// IndexedDB is an untrusted source. Check the same size and digest as a fresh
// download before using the Blob, and replace bad entries on a successful fetch.
async function verifiedCachedFile(
  cache: GameCache,
  sha256: string,
  sizeBytes: number,
  signal?: AbortSignal,
): Promise<VerifiedContent | undefined> {
  try {
    const blob = await cache.read(sha256);
    if (!blob || blob.size !== sizeBytes || signal?.aborted) return;
    const digest =
      sizeBytes > chunkedHashThreshold
        ? await computeBlobSha256Hex(blob, signal)
        : await computeSha256Hex(await blob.arrayBuffer());
    if (digest === sha256)
      return {
        blob,
        sha256,
        sizeBytes,
        contentType: blob.type,
      };
  } catch {
    // The browser may have evicted the underlying file since the lookup.
  }
}

export function getDownloadVerificationUnavailableReason(): string | null {
  if (!globalThis.crypto?.subtle) {
    return 'Browser playback requires SHA-256 verification, which is unavailable in this insecure browser context.';
  }
  return null;
}

async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function computeBlobSha256Hex(blob: Blob, signal?: AbortSignal): Promise<string> {
  const { createSHA256 } = await import('hash-wasm');
  const hash = await createSHA256();
  const chunkBytes = 2 * 1024 * 1024;
  for (let offset = 0; offset < blob.size; offset += chunkBytes) {
    signal?.throwIfAborted();
    const chunk = await blob.slice(offset, offset + chunkBytes).arrayBuffer();
    signal?.throwIfAborted();
    hash.update(new Uint8Array(chunk));
  }
  return hash.digest('hex');
}

function failedGrant(message: string, httpStatus?: number): DownloadVerificationResult<never> {
  return {
    status: 'failed',
    failure: {
      message,
      retryRequiresManifest: true,
      httpStatus,
    },
  };
}
