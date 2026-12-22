import { useQuery } from '@tanstack/react-query';
import { hasBrowserPlaybackPlatform } from '../services/browserPlayback';
import { getDownloadVerificationUnavailableReason } from '../services/downloadVerification';
import { requestPlaybackMetadata } from '../services/playbackMetadata';
import { fetchPlayerCapability } from '../services/playerBridge';

export const browserPlaybackCapabilityQueryKey = [
  'consumer',
  'browser-playback-capability',
] as const;

export function useBrowserPlaybackCapability() {
  return useQuery({
    queryKey: browserPlaybackCapabilityQueryKey,
    queryFn: async ({ signal }) => {
      const result = await requestPlaybackMetadata(signal, fetchPlayerCapability);
      // Only authoritative deployment decisions belong in the one-minute cache.
      if (result.status === 'unavailable' && result.retryable) throw new Error(result.reason);
      return result;
    },
    // Offline pausing or automatic retries would outlive the discovery deadline.
    networkMode: 'always',
    retry: false,
    refetchOnReconnect: true,
    staleTime: 60_000,
  });
}

export function useBrowserPlaybackAvailability(systemKey: string) {
  const query = useBrowserPlaybackCapability();
  const verificationReason = getDownloadVerificationUnavailableReason();
  const capability = query.data;

  if (verificationReason) {
    return {
      available: false,
      reason: verificationReason,
      loading: false,
    } as const;
  }
  if (query.isError) {
    return {
      available: false,
      reason: 'Could not check browser play availability. Try again from game details.',
      loading: false,
    } as const;
  }
  if (query.isLoading || !capability) {
    return {
      available: false,
      reason: 'Checking browser player availability.',
      loading: true,
    } as const;
  }
  if (capability.status === 'unavailable') {
    return {
      available: false,
      reason: capability.reason,
      loading: false,
    } as const;
  }
  if (!hasBrowserPlaybackPlatform(systemKey, capability.capability)) {
    return {
      available: false,
      reason: 'This platform is not mapped to an available browser emulator core.',
      loading: false,
    } as const;
  }

  return {
    available: true,
    reason: null,
    loading: false,
  } as const;
}
