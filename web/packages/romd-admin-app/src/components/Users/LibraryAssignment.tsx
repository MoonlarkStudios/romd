import { Alert, Button, Group, Modal, Skeleton, Stack, Text } from '@mantine/core';
import { getLibraryAccountAccess, type Library, type User } from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiClientError } from '../../hooks/api/useLibraryManagement';
import { useAssignUserLibrary, userKeys } from '../../hooks/api/useUsers';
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
  close,
  showAccountLink = false,
}: {
  account: User;
  close: () => void;
  showAccountLink?: boolean;
}) {
  const [titleId, setTitleId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: [
      ...userKeys.all,
      'library-access',
      account.id,
      titleId,
    ],
    queryFn: async ({ signal }) => {
      const result = await getLibraryAccountAccess({
        path: {
          userId: account.id,
        },
        query: {
          titleId: titleId ?? undefined,
        },
        signal,
      });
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
              ? 'This game is visible to this account.'
              : 'This game is hidden from this account.'}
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
              to={`/users/${account.id}`}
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

export type LibraryChange = {
  account: User;
  currentLibrary?: string;
  destination: Library | null;
};

export function LibraryAssignmentDialog({
  change,
  close,
  saved,
  reviewCurrent,
}: {
  change: LibraryChange;
  close: () => void;
  saved: (account: User) => void;
  reviewCurrent: () => void;
}) {
  const { account, currentLibrary, destination } = change;
  const assign = useAssignUserLibrary();
  const conflict = assign.error instanceof ApiClientError && assign.error.status === 412;
  const cancel = conflict ? reviewCurrent : close;
  const source = currentLibrary ?? 'the current library';
  return (
    <Modal
      opened
      onClose={cancel}
      title={
        destination
          ? account.libraryId
            ? 'Move to another library'
            : 'Assign library'
          : 'Unassign library'
      }
      closeOnClickOutside={!assign.isPending}
      closeOnEscape={!assign.isPending}
      withCloseButton={!assign.isPending}
      centered
    >
      <Stack gap="sm">
        <Text
          size="sm"
          style={{
            overflowWrap: 'anywhere',
          }}
        >
          {destination
            ? account.libraryId
              ? `Move ${account.email} from ${source} to ${destination.name}.`
              : `Assign ${account.email} to ${destination.name}.`
            : `Remove ${account.email} from ${source}. They will have no library access.`}
        </Text>
        {destination && !destination.lastMaterializedAt && (
          <Alert color="yellow">This person will get access after the library is published.</Alert>
        )}
        <Text size="sm">
          Any active sessions for this account will end. The person will need to sign in again.
        </Text>
        {assign.isError && (
          <Alert color="red">
            {conflict
              ? 'The assignment changed. Review the current library before trying again.'
              : assign.error.message}
          </Alert>
        )}
        <Group justify="end">
          <Button
            variant="default"
            disabled={assign.isPending}
            onClick={cancel}
          >
            Cancel
          </Button>
          {conflict ? (
            <Button
              {...workspaceActionProps}
              onClick={reviewCurrent}
            >
              Review current assignment
            </Button>
          ) : (
            <Button
              {...workspaceActionProps}
              color={destination ? undefined : 'red'}
              loading={assign.isPending}
              onClick={() =>
                assign.mutate(
                  {
                    userId: account.id,
                    libraryId: destination?.id ?? null,
                    expectedRevision: account.assignmentRevision,
                  },
                  {
                    onSuccess: saved,
                  },
                )
              }
            >
              {destination
                ? account.libraryId
                  ? 'Move account'
                  : 'Assign account'
                : 'Unassign account'}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
