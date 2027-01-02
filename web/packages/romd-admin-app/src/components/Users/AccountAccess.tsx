import { Alert, Button, Group, Modal, Skeleton, Stack, Text } from '@mantine/core';
import { getLibraryAccountAccess, type User } from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { userKeys } from '../../hooks/api/useUsers';
import { TitleSearchSelect } from '../TitleSearchSelect';
import { workspaceActionProps } from '../Workspace/workspaceActions';

const unavailableAccess: Record<string, string> = {
  Unassigned: 'This account has no assigned library.',
  NeedsPublication: 'This library is waiting for its first publication.',
  InvalidRules: 'Repair the library rules to restore access.',
  Suspended: 'This account is suspended.',
  ActivationRequired: 'This account still needs to be activated.',
};

export function AccountAccess({
  account,
  libraryId,
  close,
  showAccountLink = false,
}: {
  account: User;
  libraryId?: string;
  close: () => void;
  showAccountLink?: boolean;
}) {
  const [titleId, setTitleId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: [
      ...userKeys.all,
      'library-access',
      account.id,
      libraryId,
      titleId,
    ],
    queryFn: async ({ signal }) => {
      const result = await getLibraryAccountAccess({
        path: {
          userId: account.id,
        },
        query: {
          libraryId,
          titleId: titleId ?? undefined,
        },
        signal,
      });
      if (result.response?.status === 404)
        throw new Error('This membership is no longer available.');
      if (result.error || !result.data) throw new Error('Could not check library access.');
      return result.data;
    },
    staleTime: 0,
  });
  const access = query.isSuccess ? query.data : undefined;
  return (
    <Modal
      opened
      onClose={close}
      title="Check library access"
    >
      <Stack gap="sm">
        <Text fw={600}>{account.email}</Text>
        {query.isPending && (
          <Skeleton
            h={70}
            aria-label="Checking library access"
          />
        )}
        {query.isError && (
          <Alert color="red">
            {query.error.message}
            <Button
              variant="subtle"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </Alert>
        )}
        {access && (
          <>
            {access.libraryName && <Text size="sm">{access.libraryName}</Text>}
            {access.state !== 'Available' ? (
              <Alert>{unavailableAccess[access.state] ?? 'This library is unavailable.'}</Alert>
            ) : (
              <>
                {access.ownedGames != null && (
                  <Text size="sm">
                    {access.ownedGames === 0
                      ? 'Published library with no owned games'
                      : `${access.ownedGames} owned ${access.ownedGames === 1 ? 'game' : 'games'} visible`}
                  </Text>
                )}
                {access.publishedAt && (
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    Published {new Date(access.publishedAt).toLocaleString()}
                  </Text>
                )}
              </>
            )}
          </>
        )}
        {(access?.state === 'Available' || titleId) && (
          <TitleSearchSelect
            label="Check a game"
            placeholder="Search the catalog"
            localFirst
            withinPortal={false}
            value={titleId}
            onChange={setTitleId}
          />
        )}
        {access?.selectedGameVisible != null && (
          <Text
            size="sm"
            role="status"
          >
            {access.selectedGameVisible
              ? `Visible in ${access.libraryName}.`
              : `Hidden in ${access.libraryName}.`}
          </Text>
        )}
        <Group gap="xs">
          {access?.libraryId && titleId && access.state === 'Available' && (
            <Button
              component={Link}
              to={`/libraries/${access.libraryId}?tab=preview&inspect=${encodeURIComponent(titleId)}`}
              variant="light"
              {...workspaceActionProps}
            >
              Inspect game visibility
            </Button>
          )}
          {showAccountLink && (
            <Button
              component={Link}
              to={`/users/${account.id}?tab=access`}
              variant="subtle"
            >
              Open account
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
