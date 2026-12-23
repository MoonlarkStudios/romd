import type { ConsumerRelease } from '@romd/consumer-api-client';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { getBrowserPlaybackPreflight } from '../services/browserPlayback';
import { checkPlaybackManifest, requestPlaybackMetadata } from '../services/playbackMetadata';
import type { PlayerCapabilityResult } from '../services/playerBridge';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { issueReleaseManifest } from './useConsumerLibrary';

// Only Check playability requests a grant. A version or account change
// aborts that request. Cache just the decision, never the grant.
export function useDiscPlayability(
  title: ConsumerTitleDetail | undefined,
  release: ConsumerRelease | null,
  player: PlayerCapabilityResult | undefined,
) {
  const { user, isAuthenticated } = useAuth();
  const accountId = isAuthenticated ? user?.id : undefined;
  const capability = player?.status === 'available' ? player.capability : undefined;
  return useQuery({
    queryKey: [
      'consumer',
      'disc-playability',
      accountId,
      title?.id,
      release?.id,
      capability?.cores,
      capability?.discMedia,
    ],
    enabled: false,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!accountId || !title || !release || !capability)
        throw new Error('Unable to check this release.');
      const manifest = await requestPlaybackMetadata(signal, (requestSignal) =>
        issueReleaseManifest({
          accountId,
          releaseId: release.id,
          signal: requestSignal,
        }),
      );
      checkPlaybackManifest(title, release.id, manifest);
      return getBrowserPlaybackPreflight(title, release, capability, manifest);
    },
  });
}
