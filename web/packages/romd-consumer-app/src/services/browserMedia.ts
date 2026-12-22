import type {
  ConsumerReleaseManifest,
  ConsumerReleaseManifestItem,
} from '@romd/consumer-api-client';
import { type PlayerDisc, parseDiscCue } from '@romd/player-protocol';
import type { BrowserPlaybackCandidate } from './browserPlayback';
import { discContentIdentity } from './browserSaveIdentity';
import {
  type DownloadVerificationResult,
  getDownloadFileName,
  revokeVerifiedDownload,
  type VerifiedDownload,
  verifyContentDownload,
  verifyManifestItemDownload,
} from './downloadVerification';
import { gameCacheForPlayback } from './gameCache';

export interface VerifiedGame extends VerifiedDownload {
  disc?: PlayerDisc;
  contentSha256: string;
  previousContentSha256?: string;
}

interface VerificationOptions {
  account?: string;
  onFile?: (fileNumber: number) => void;
  renewal?: {
    manifest: ConsumerReleaseManifest;
    issue: (releaseId: string) => Promise<ConsumerReleaseManifest>;
  };
}

// A grant can expire while earlier tracks download. Only the grants may change
// under an in-progress launch. Never combine files from different snapshots.
function renewedItems(original: ConsumerReleaseManifest, next: ConsumerReleaseManifest) {
  const items = new Map(
    next.items.map((item) => [
      item.relativePath,
      item,
    ]),
  );
  if (
    next.serverInstanceId !== original.serverInstanceId ||
    next.titleId !== original.titleId ||
    next.releaseId !== original.releaseId ||
    next.systemKey !== original.systemKey ||
    !next.isDeliveryComplete ||
    next.isComplete !== original.isComplete ||
    next.runtime.packaging !== original.runtime.packaging ||
    next.runtime.launch?.type !== original.runtime.launch?.type ||
    next.runtime.launch?.relativePath !== original.runtime.launch?.relativePath ||
    next.items.length !== original.items.length ||
    !original.items.every((file) => {
      const current = items.get(file.relativePath);
      return (
        current?.isAvailable &&
        current.contentGrant &&
        current.sha256?.toLowerCase() === file.sha256?.toLowerCase() &&
        current.sizeBytes === file.sizeBytes &&
        current.provenance === file.provenance &&
        current.role === file.role
      );
    })
  )
    throw new Error(
      'The disc changed during download. Restart playback to verify the new release.',
    );
  return items;
}

/** Resolve against the approved manifest only. Never use a CUE name as a URL or a filesystem path. */
export async function verifyBrowserMedia(
  candidate: BrowserPlaybackCandidate,
  signal: AbortSignal,
  { account, onFile, renewal }: VerificationOptions = {},
): Promise<DownloadVerificationResult<VerifiedGame>> {
  const cache = account
    ? await gameCacheForPlayback(account, candidate.sizeBytes, signal)
    : undefined;
  signal.throwIfAborted();
  const main = await verifyManifestItemDownload(
    candidate.disc?.storedImage ?? candidate.item,
    signal,
    cache,
  );
  if (main.status !== 'verified') return main;
  const { file } = main;
  let committed = false;
  try {
    signal.throwIfAborted();
    const { disc } = candidate;
    const tracks: Blob[] = [];
    // The verified transport can change as ROMD prepares or retires a stored
    // image. Keep the same logical disc identity for Save and Resume.
    let contentSha256 = disc?.storedImage ? candidate.item.sha256?.toLowerCase() : file.sha256;
    if (!contentSha256) throw new Error('Missing disc identity.');
    let previousContentSha256: string | undefined;
    if (disc?.tracks.length) {
      const { files, sheet } = parseDiscCue(await file.blob.text());
      const byName = new Map(
        disc.tracks.map((item) => [
          getDownloadFileName(item.relativePath),
          item,
        ]),
      );
      if (files.length !== byName.size || files.some((name) => !byName.has(name))) {
        throw new Error('The CUE does not match the BIN files in this release.');
      }
      // Verify sequentially to keep only one full track in the hashing step.
      const hashes: string[] = [];
      let renewed: Map<string, ConsumerReleaseManifestItem> | undefined;
      for (const name of files) {
        signal.throwIfAborted();
        const item = byName.get(name);
        if (!item) throw new Error('Missing disc track.');
        onFile?.(tracks.length + 2);
        let track = await verifyContentDownload(
          renewed?.get(item.relativePath) ?? item,
          signal,
          cache,
        );
        // At most one fresh manifest per track. A second rejection stops the launch.
        if (track.status === 'failed' && track.failure.httpStatus === 401 && renewal) {
          signal.throwIfAborted();
          const next = await renewal.issue(renewal.manifest.releaseId);
          signal.throwIfAborted();
          renewed = renewedItems(renewal.manifest, next);
          const current = renewed.get(item.relativePath);
          if (!current) throw new Error('Missing disc track.');
          track = await verifyContentDownload(current, signal, cache);
        }
        if (track.status !== 'verified') return track;
        tracks.push(track.file.blob);
        hashes.push(track.file.sha256);
      }
      // Hash the layout the player actually mounts. Comments, labels and line
      // endings have no effect on saves. Retain the raw digest for verification.
      contentSha256 = await discContentIdentity(disc.system, sheet, hashes);
      previousContentSha256 = await discContentIdentity(disc.system, file.sha256, hashes);
    }
    signal.throwIfAborted();
    committed = true;
    return {
      status: 'verified',
      file: {
        ...file,
        contentSha256,
        previousContentSha256,
        disc: disc
          ? {
              system: disc.system,
              tracks,
            }
          : undefined,
      },
    };
  } finally {
    if (!committed) revokeVerifiedDownload(file);
  }
}
