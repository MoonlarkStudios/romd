import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { findResume, ResumePreviewError } from '../services/browserResume';
import type { PlayerCapabilityResult } from '../services/playerBridge';
import type { ConsumerTitleDetail } from '../types/consumerTitle';

export function useTitleResume(
  title: ConsumerTitleDetail | undefined,
  release: string | null,
  player: PlayerCapabilityResult | undefined,
) {
  const { user, isAuthenticated } = useAuth();
  const userId = isAuthenticated ? user?.id : undefined;
  const capability = player?.status === 'available' ? player.capability : undefined;
  const result = useQuery({
    queryKey: [
      'consumer',
      'resume',
      userId,
      title?.id,
      release,
      capability?.playerOrigin,
      capability?.emulatorJs.version,
      capability?.cores,
      capability?.discMedia,
      capability?.dolphin,
      title?.releases.map((item) => [
        item.id,
        item.originalRom?.sha1,
        item.isComplete,
      ]),
    ],
    enabled: !!(userId && title && capability),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    staleTime: 0,
    queryFn: ({ signal }) =>
      userId && title && capability ? findResume(title, release, userId, capability, signal) : null,
  });
  return {
    resume: result.data ?? null,
    failedReleaseId:
      result.error instanceof ResumePreviewError ? result.error.releaseId : undefined,
    checking: result.isFetching,
    retry: result.isError ? () => void result.refetch() : undefined,
  };
}
