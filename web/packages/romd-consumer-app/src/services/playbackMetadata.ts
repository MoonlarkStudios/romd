import type { ConsumerReleaseManifest } from '@romd/consumer-api-client';
import type { ConsumerTitleDetail } from '../types/consumerTitle';

export function checkPlaybackManifest(
  title: Pick<ConsumerTitleDetail, 'id' | 'system'>,
  releaseId: string,
  manifest: ConsumerReleaseManifest,
): void {
  if (
    manifest.titleId !== title.id ||
    manifest.releaseId !== releaseId ||
    typeof manifest.systemKey !== 'string' ||
    manifest.systemKey.toLowerCase() !== title.system.key.toLowerCase()
  )
    throw new Error('Unable to check this release.');
}

// Bound discovery (including player-config.json) and each manifest grant
// separately. The launch's own signal still owns media transfer and hashing.
const metadataTimeoutMs = 15_000;

export async function requestPlaybackMetadata<T>(
  launch: AbortSignal,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  launch.throwIfAborted();
  const deadline = new AbortController();
  const signal = AbortSignal.any([
    launch,
    deadline.signal,
  ]);
  const timer = window.setTimeout(() => deadline.abort(), metadataTimeoutMs);
  let cancel: (() => void) | undefined;
  try {
    // A stalled body reader can ignore the abort. Settle the caller independently.
    const stopped = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, {
        once: true,
      });
    });
    return await Promise.race([
      stopped,
      request(signal),
    ]);
  } catch {
    launch.throwIfAborted();
    // Parallel pages share this signal. A failed request must stop its
    // siblings before the deadline timer is cleared.
    const timedOut = deadline.signal.aborted;
    deadline.abort();
    // Transport errors can contain request URLs or other private details.
    throw new Error(
      timedOut
        ? 'Preparing your game timed out. Check your connection and try again.'
        : 'Could not prepare your game. Check your connection and try again.',
    );
  } finally {
    window.clearTimeout(timer);
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}
