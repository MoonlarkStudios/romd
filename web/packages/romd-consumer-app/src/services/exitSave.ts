import type { QueryClient } from '@tanstack/react-query';
import type { TitleResume } from './browserResume';

interface Confirmation {
  saveId: string;
  requestedAt: number;
  confirmedAt: number;
  seconds?: number;
}

// The isolated player owns the snapshot. Keep only a short-lived, single-use
// acknowledgement in the portal, keyed by the account- and file-specific save ID.
const key = [
  'consumer',
  'exitSave',
] as const;
export function confirmExitSave(
  cache: QueryClient,
  saveId: string,
  requestedAt: number,
  seconds?: number,
) {
  cache.setQueryData(key, {
    saveId,
    requestedAt,
    confirmedAt: Date.now(),
    seconds,
  });
}

export function takeExitSave(cache: QueryClient, resume: TitleResume) {
  const confirmation = cache.getQueryData<Confirmation>(key);
  if (!confirmation || confirmation.saveId !== resume.saveId) return;
  cache.removeQueries({
    queryKey: key,
    exact: true,
  });
  if (
    resume.point.slot !== 'resume' ||
    resume.point.savedAt < confirmation.requestedAt ||
    resume.point.savedAt > confirmation.confirmedAt ||
    Date.now() - confirmation.confirmedAt > 15000
  )
    return;
  return confirmation;
}
