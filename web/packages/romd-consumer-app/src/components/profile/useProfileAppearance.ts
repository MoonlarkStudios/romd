import {
  type ConsumerProfile,
  getConsumerProfile,
  getConsumerProfileAppearance,
  type ProfileAppearanceLook,
  replaceConsumerProfile,
} from '@romd/consumer-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bindAccountRequest } from '../../auth/userManager';
import { appearanceSelection } from './profileAppearance';

class ProfileSaveError extends Error {
  constructor(
    message: string,
    readonly conflict: boolean,
  ) {
    super(message);
  }
}

export function useProfileAppearance(
  accountId: string | undefined,
  editing: boolean,
  onSaved: () => void,
) {
  const cache = useQueryClient();
  const profileKey = [
    'consumer',
    'profile',
    accountId,
  ] as const;
  const profile = useQuery({
    queryKey: profileKey,
    enabled: Boolean(accountId),
    queryFn: async ({ signal }) => {
      const { data } = await getConsumerProfile({
        signal,
        fetch: bindAccountRequest(accountId ?? '').fetch,
      });
      if (!data) throw new Error('Your profile could not be loaded.');
      return data;
    },
  });
  const catalog = useQuery({
    queryKey: [
      'consumer',
      'profile-appearance',
      accountId,
    ],
    enabled: Boolean(accountId) && editing,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await getConsumerProfileAppearance({
        signal,
        fetch: bindAccountRequest(accountId ?? '').fetch,
      });
      if (!data) throw new Error('The appearance catalog could not be loaded.');
      return data;
    },
  });
  const save = useMutation({
    mutationFn: async ({ look, revision }: { look: ProfileAppearanceLook; revision: string }) => {
      const { data, error, response } = await replaceConsumerProfile({
        body: appearanceSelection(look),
        headers: {
          'If-Match': `"${revision}"`,
        },
        fetch: bindAccountRequest(accountId ?? '').fetch,
      });
      if (!data)
        throw new ProfileSaveError(
          error?.detail ?? 'Your appearance could not be saved. Try again.',
          response?.status === 412,
        );
      return data;
    },
    onSuccess: async (saved: ConsumerProfile) => {
      await cache.cancelQueries({
        queryKey: profileKey,
        exact: true,
      });
      cache.setQueryData(profileKey, saved);
      onSaved();
    },
  });
  return {
    profile,
    catalog,
    save,
    conflict: save.error instanceof ProfileSaveError && save.error.conflict,
  };
}
