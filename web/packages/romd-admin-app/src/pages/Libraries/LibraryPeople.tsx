import { Alert, Anchor, Button, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { IconUserPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { MembershipRow } from '../../components/Users/LibraryMemberships';
import {
  libraryTarget,
  type MembershipChange,
  MembershipDialog,
} from '../../components/Users/MembershipDialog';
import rows from '../../components/Users/Memberships.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useUserDirectory } from '../../hooks/api/useUsers';
import classes from './Libraries.module.css';

export function LibraryPeople({ library }: { library: Library }) {
  const [pages, setPages] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const roster = useUserDirectory({
    libraryId: library.id,
    cursor: pages.at(-1),
    limit: 25,
  });
  const [change, setChange] = useState<MembershipChange>();
  const [notice, setNotice] = useState<string>();
  const target = libraryTarget(library);
  return (
    <Stack
      className={classes.panel}
      gap="md"
    >
      <Group justify="space-between">
        <Title
          order={3}
          className={classes.sectionHeading}
        >
          People
        </Title>
        <Button
          {...workspaceActionProps}
          leftSection={<IconUserPlus size={16} />}
          disabled={target.state === 'InvalidRules'}
          onClick={() =>
            setChange({
              action: 'Add',
              library: target,
            })
          }
        >
          Add person
        </Button>
      </Group>
      {target.state === 'InvalidRules' && (
        <Alert color="yellow">Repair the library rules before adding people.</Alert>
      )}
      {target.state === 'NeedsPublication' && (
        <Text
          size="sm"
          c="dimmed"
        >
          People can open this library after its first publication.
        </Text>
      )}
      {notice && (
        <Text
          size="sm"
          role="status"
        >
          {notice}
        </Text>
      )}
      {roster.isError && (
        <Alert color="red">
          Could not load library members.{' '}
          <Button
            variant="subtle"
            onClick={() => void roster.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      {roster.isPending && <Skeleton h={60} />}
      {roster.isSuccess && !roster.data.items.length && (
        <Text
          size="sm"
          c="dimmed"
        >
          {pages.length === 1 ? 'No one belongs to this library yet.' : 'No accounts on this page.'}
        </Text>
      )}
      {!!roster.data?.items.length && (
        <ul className={rows.list}>
          {roster.data.items.map((user) => (
            <MembershipRow
              key={user.id}
              account={user}
              showPerson
              membership={{
                ...target,
                isStarting: user.libraryId === library.id,
              }}
              change={setChange}
            />
          ))}
        </ul>
      )}
      <Group justify="space-between">
        <Anchor
          component={Link}
          to="/users"
          size="sm"
        >
          Manage people and roles
        </Anchor>
        {(pages.length > 1 || roster.data?.nextCursor) && (
          <Group gap="xs">
            <Button
              size="compact-sm"
              variant="default"
              disabled={pages.length === 1}
              onClick={() => setPages((current) => current.slice(0, -1))}
            >
              Previous people
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              disabled={!roster.data?.nextCursor}
              onClick={() =>
                setPages((current) => [
                  ...current,
                  roster.data?.nextCursor ?? undefined,
                ])
              }
            >
              Next people
            </Button>
          </Group>
        )}
      </Group>
      {change && (
        <MembershipDialog
          change={change}
          close={() => setChange(undefined)}
          saved={(message) => {
            if (change.action === 'Remove' && roster.data?.items.length === 1 && pages.length > 1)
              setPages(pages.slice(0, -1));
            setChange(undefined);
            setNotice(message);
          }}
        />
      )}
    </Stack>
  );
}
