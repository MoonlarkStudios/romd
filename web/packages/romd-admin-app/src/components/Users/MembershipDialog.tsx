import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Radio,
  Skeleton,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type {
  Library,
  LibraryAccessAction,
  User,
  UserLibraryAccess,
  UserLibraryMembership,
} from '@romd/admin-api-client';
import { IconChevronRight, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { ApiClientError, useLibraries } from '../../hooks/api/useLibraryManagement';
import {
  useChangeLibraryAccess,
  useUserDirectory,
  useUserLibraryAccess,
} from '../../hooks/api/useUsers';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './Memberships.module.css';

type Target = Pick<UserLibraryMembership, 'libraryId' | 'name' | 'state'>;
export function libraryTarget(library: Library): Target {
  return {
    libraryId: library.id,
    name: library.name,
    state:
      library.configurationState !== 'Valid'
        ? 'InvalidRules'
        : library.needsMaterialization && !library.lastMaterializedAt
          ? 'NeedsPublication'
          : 'Available',
  };
}
export function publicationLabel(state: string) {
  return state === 'Available'
    ? 'Published'
    : state === 'NeedsPublication'
      ? 'Awaiting publication'
      : 'Unavailable';
}

export type MembershipChange =
  | {
      action: 'Add';
      account: User;
      library?: undefined;
    }
  | {
      action: 'Add';
      account?: undefined;
      library: Target;
    }
  | {
      action: 'Remove' | 'SetStarting';
      account: User;
      library: Target;
    };

function ChoosePerson({ library, choose }: { library: Target; choose: (account: User) => void }) {
  const [search, setSearch] = useState('');
  const [term] = useDebouncedValue(search.trim(), 250);
  const [pages, setPages] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const matches = useUserDirectory({
    search: term,
    cursor: pages.at(-1),
    limit: 10,
  });
  return (
    <Stack gap="sm">
      <Text size="sm">
        Choose someone to add to <strong>{library.name}</strong>.
      </Text>
      <TextInput
        data-autofocus
        leftSection={<IconSearch size={16} />}
        aria-label="Search by email"
        placeholder="Search by email"
        value={search}
        onChange={(event) => {
          setSearch(event.currentTarget.value);
          setPages([
            undefined,
          ]);
        }}
      />
      {matches.isError ? (
        <Alert color="red">
          Could not search accounts.{' '}
          <Button
            variant="subtle"
            onClick={() => void matches.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : search.trim() !== term || matches.isPending ? (
        <Skeleton h={52} />
      ) : (
        <>
          <div className={classes.choices}>
            {!matches.data.items.length && (
              <Text
                size="sm"
                c="dimmed"
              >
                No matching accounts.
              </Text>
            )}
            {matches.data.items.map((person) => {
              const member =
                person.libraryId === library.libraryId ||
                person.additionalLibraryIds?.includes(library.libraryId);
              return (
                <UnstyledButton
                  key={person.id}
                  className={classes.choice}
                  disabled={member}
                  onClick={() => choose(person)}
                >
                  <Text size="sm">{person.email}</Text>
                  {member ? (
                    <Badge
                      variant="light"
                      color="gray"
                    >
                      Member
                    </Badge>
                  ) : (
                    <IconChevronRight size={16} />
                  )}
                </UnstyledButton>
              );
            })}
          </div>
          {(pages.length > 1 || matches.data.nextCursor) && (
            <Group justify="space-between">
              <Button
                variant="default"
                size="compact-sm"
                disabled={pages.length === 1}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                Previous
              </Button>
              <Button
                variant="default"
                size="compact-sm"
                disabled={!matches.data.nextCursor}
                onClick={() =>
                  setPages([
                    ...pages,
                    matches.data.nextCursor ?? undefined,
                  ])
                }
              >
                Next
              </Button>
            </Group>
          )}
        </>
      )}
    </Stack>
  );
}

function ChooseLibrary({
  access,
  choose,
}: {
  access: UserLibraryAccess;
  choose: (library: Target) => void;
}) {
  const libraries = useLibraries();
  const [search, setSearch] = useState('');
  const available = (libraries.data ?? []).filter(
    (library) => !access.memberships.some((item) => item.libraryId === library.id),
  );
  const matches = available.filter((library) =>
    library.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <Stack gap="sm">
      <Text size="sm">
        Choose a library for <strong>{access.email}</strong>.
      </Text>
      <TextInput
        data-autofocus
        leftSection={<IconSearch size={16} />}
        aria-label="Search libraries"
        placeholder="Search libraries"
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      {libraries.isError ? (
        <Alert color="red">
          Could not load libraries.{' '}
          <Button
            variant="subtle"
            onClick={() => void libraries.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : libraries.isPending ? (
        <Skeleton h={52} />
      ) : (
        <div className={classes.choices}>
          {!matches.length && (
            <Text
              size="sm"
              c="dimmed"
            >
              {available.length ? 'No matching libraries.' : 'No more libraries to add.'}
            </Text>
          )}
          {matches.map((library) => {
            const target = libraryTarget(library);
            return (
              <UnstyledButton
                key={library.id}
                className={classes.choice}
                disabled={target.state === 'InvalidRules'}
                onClick={() => choose(target)}
              >
                <div>
                  <Text
                    size="sm"
                    fw={500}
                  >
                    {library.name}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {publicationLabel(target.state)}
                  </Text>
                </div>
                <IconChevronRight size={16} />
              </UnstyledButton>
            );
          })}
        </div>
      )}
    </Stack>
  );
}

export function MembershipDialog({
  change,
  close,
  saved,
}: {
  change: MembershipChange;
  close: () => void;
  saved: (notice: string) => void;
}) {
  const [account, setAccount] = useState(change.account);
  const [library, setLibrary] = useState(change.library);
  const [review, setReview] = useState(0);
  // A previous dialog can leave a cached set while the new request is in flight.
  // Only freeze a review after this dialog has received its own read.
  const access = useUserLibraryAccess(account?.id);
  const mutation = useChangeLibraryAccess();
  const title =
    change.action === 'Remove'
      ? 'Remove from this library'
      : change.action === 'SetStarting'
        ? 'Change starting library'
        : change.account
          ? 'Add library'
          : 'Add person';

  return (
    <Modal
      opened
      centered
      title={title}
      onClose={close}
      closeOnClickOutside={!mutation.isPending}
      closeOnEscape={!mutation.isPending}
      withCloseButton={!mutation.isPending}
    >
      <div className={classes.content}>
        {!account && library ? (
          <ChoosePerson
            library={library}
            choose={setAccount}
          />
        ) : !access.data || !access.isFetchedAfterMount || access.isError ? (
          access.isError ? (
            <Alert color="red">
              {access.error.message}{' '}
              <Button
                variant="subtle"
                onClick={() => void access.refetch()}
              >
                Retry
              </Button>
            </Alert>
          ) : (
            <Skeleton h={80} />
          )
        ) : !library ? (
          <ChooseLibrary
            access={access.data}
            choose={setLibrary}
          />
        ) : (
          <MembershipReview
            key={review}
            action={change.action}
            initial={access.data}
            target={library}
            mutation={mutation}
            close={close}
            saved={saved}
            refresh={async () => {
              const result = await access.refetch();
              if (result.isError) return false;
              mutation.reset();
              setReview((value) => value + 1);
              return true;
            }}
          />
        )}
      </div>
    </Modal>
  );
}

function MembershipReview({
  action,
  initial,
  target,
  mutation,
  close,
  saved,
  refresh,
}: {
  action: LibraryAccessAction;
  initial: UserLibraryAccess;
  target: Target;
  mutation: ReturnType<typeof useChangeLibraryAccess>;
  close: () => void;
  saved: (notice: string) => void;
  refresh: () => Promise<boolean>;
}) {
  // Keep the displayed set and If-Match together until an explicit new review.
  const [access] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const existing = access.memberships.find((item) => item.libraryId === target.libraryId);
  const library = existing ?? target;
  const removing = action === 'Remove';
  const adding = action === 'Add';
  const after = removing
    ? access.memberships.filter((item) => item !== existing)
    : adding
      ? [
          ...access.memberships,
          library,
        ]
      : access.memberships;
  const needsReplacement = removing && existing?.isStarting && after.length > 0;
  const [replacement, setReplacement] = useState<string | null>(
    needsReplacement && after.length === 1 ? after[0].libraryId : null,
  );
  const start = needsReplacement
    ? replacement
    : action === 'SetStarting' || !access.memberships.length
      ? library.libraryId
      : access.memberships.find((item) => item.isStarting)?.libraryId;
  const stale = mutation.error instanceof ApiClientError && mutation.error.status === 412;
  const obsolete = adding
    ? !!existing
    : !existing || (action === 'SetStarting' && existing.isStarting);
  const label = removing ? 'Remove access' : adding ? 'Add access' : 'Make starting';
  if (obsolete)
    return (
      <Stack>
        <Text size="sm">
          {adding
            ? 'This person already belongs to this library.'
            : !existing
              ? 'This person no longer belongs to this library.'
              : 'This is already the starting library.'}
        </Text>
        <Button
          variant="default"
          onClick={close}
        >
          Close
        </Button>
      </Stack>
    );

  return (
    <Stack gap="md">
      <Text size="sm">
        {removing ? (
          <>
            Remove <strong>{access.email}</strong> from <strong>{library.name}</strong>?
          </>
        ) : adding ? (
          <>
            Add <strong>{access.email}</strong> to <strong>{library.name}</strong>?
          </>
        ) : (
          <>
            Start <strong>{access.email}</strong> in <strong>{library.name}</strong> on new devices?
          </>
        )}
      </Text>
      {after.length === 0 ? (
        <Alert color="red">They will lose access to all libraries.</Alert>
      ) : needsReplacement ? (
        <Radio.Group
          label="New starting library"
          description={
            after.length > 1
              ? 'Choose one of the remaining libraries.'
              : 'This is their only remaining library.'
          }
          value={replacement ?? ''}
          onChange={setReplacement}
        >
          <ul className={classes.summary}>
            {after.map((item) => (
              <li key={item.libraryId}>
                <Radio
                  disabled={mutation.isPending || stale}
                  value={item.libraryId}
                  label={item.name}
                  description={
                    item.state === 'Available' ? undefined : publicationLabel(item.state)
                  }
                />
              </li>
            ))}
          </ul>
        </Radio.Group>
      ) : (
        <div>
          <Text
            size="sm"
            fw={600}
            mb="xs"
          >
            {removing ? 'Remaining libraries' : 'Libraries after this change'}
          </Text>
          <ul className={classes.summary}>
            {after.map((item) => (
              <li key={item.libraryId}>
                <div>
                  <Text size="sm">{item.name}</Text>
                  {item.state !== 'Available' && (
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {publicationLabel(item.state)}
                    </Text>
                  )}
                </div>
                {item.libraryId === start && <Badge variant="light">Starting</Badge>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!removing && library.state === 'NeedsPublication' && (
        <Alert color="yellow">{library.name} will be available after its first publication.</Alert>
      )}
      {needsReplacement &&
        after.some((item) => item.libraryId === start && item.state !== 'Available') && (
          <Alert color="yellow">The new starting library is currently unavailable.</Alert>
        )}
      <Text
        size="sm"
        c="dimmed"
      >
        They’ll need to sign in again.{' '}
        {removing
          ? `WebDAV connections to ${library.name} will be revoked.`
          : access.memberships.length
            ? 'Existing WebDAV connections stay with their original library.'
            : 'WebDAV connections created without a library will be revoked.'}
      </Text>
      {mutation.isError && (
        <Alert color={stale ? 'yellow' : 'red'}>
          {refreshFailed
            ? 'Could not refresh memberships. Try again.'
            : stale
              ? 'Library access changed during review. Check the latest memberships before saving.'
              : mutation.error.message}
        </Alert>
      )}
      <Group
        justify="end"
        gap="xs"
      >
        <Button
          variant="default"
          disabled={mutation.isPending || refreshing}
          onClick={close}
        >
          Cancel
        </Button>
        {stale ? (
          <Button
            loading={refreshing}
            onClick={async () => {
              setRefreshing(true);
              if (!(await refresh())) {
                setRefreshFailed(true);
                setRefreshing(false);
              }
            }}
          >
            Review current access
          </Button>
        ) : (
          <Button
            {...workspaceActionProps}
            color={removing ? 'red' : undefined}
            loading={mutation.isPending}
            disabled={!!needsReplacement && !replacement}
            onClick={() =>
              mutation.mutate(
                {
                  userId: access.userId,
                  revision: access.revision,
                  change: {
                    action,
                    libraryId: library.libraryId,
                    ...(needsReplacement
                      ? {
                          replacementLibraryId: replacement,
                        }
                      : {}),
                  },
                },
                {
                  onSuccess: () =>
                    saved(
                      removing
                        ? `${access.email} removed from ${library.name}.`
                        : adding
                          ? `${access.email} added to ${library.name}.`
                          : `${library.name} is now the starting library.`,
                    ),
                },
              )
            }
          >
            {label}
          </Button>
        )}
      </Group>
    </Stack>
  );
}
