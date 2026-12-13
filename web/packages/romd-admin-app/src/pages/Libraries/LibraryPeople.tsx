import { Alert, Badge, Button, Group, Select, Skeleton, Stack, Text, Title } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { Library, User } from '@romd/admin-api-client';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  AccountAccess,
  LibraryAssignmentDialog,
  type LibraryChange,
} from '../../components/Users/LibraryAssignment';
import { useLibraries } from '../../hooks/api/useLibraryManagement';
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
  const [search, setSearch] = useState('');
  const [term] = useDebouncedValue(search.trim(), 250);
  const matches = useUserDirectory(
    {
      search: term,
      limit: 20,
    },
    term.length >= 2,
  );
  const libraries = useLibraries();
  const [selected, setSelected] = useState<User>();
  const [change, setChange] = useState<LibraryChange>();
  const [notice, setNotice] = useState<string>();
  const [checking, setChecking] = useState<User>();
  const waitingForSearch = term !== search.trim() || matches.isFetching;
  const candidates = waitingForSearch
    ? []
    : (matches.data?.items ?? []).filter((user) => user.libraryId !== library.id);
  const options =
    selected && !candidates.some((user) => user.id === selected.id)
      ? [
          selected,
          ...candidates,
        ]
      : candidates;
  const libraryName = (id?: string | null) =>
    libraries.data?.find((item) => item.id === id)?.name ?? 'the current library';
  const clearSelection = () => {
    setChange(undefined);
    setSelected(undefined);
    setSearch('');
  };
  const startChange = (account: User, destination: Library | null) => {
    setNotice(undefined);
    setChange({
      account,
      currentLibrary: destination ? libraryName(account.libraryId) : library.name,
      destination,
    });
  };
  const state = (user: User) => {
    if (user.isSuspended) return 'Suspended';
    if (user.requiresActivation) return 'Activation required';
    if (library.configurationState !== 'Valid') return 'Library unavailable';
    if (!library.lastMaterializedAt) return 'Awaiting publication';
    return 'Active';
  };

  return (
    <Stack
      className={classes.panel}
      gap="md"
    >
      <Title
        order={3}
        className={classes.sectionHeading}
      >
        People in this audience
      </Title>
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
          Could not load audience members.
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
        <Text size="sm">
          {pages.length === 1 ? 'No one is assigned to this library.' : 'No accounts on this page.'}
        </Text>
      )}
      {roster.data?.items.map((user) => (
        <Group
          key={user.id}
          justify="space-between"
          gap="xs"
        >
          <Group gap="xs">
            <Text
              size="sm"
              style={{
                overflowWrap: 'anywhere',
              }}
            >
              {user.email}
            </Text>
            <Badge
              variant="light"
              color={state(user) === 'Active' ? 'teal' : 'gray'}
            >
              {state(user)}
            </Badge>
          </Group>
          <Group gap="xs">
            <Button
              size="compact-sm"
              variant="light"
              onClick={() => setChecking(user)}
            >
              Check access
            </Button>
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              disabled={!user.assignmentRevision}
              onClick={() => startChange(user, null)}
            >
              Unassign
            </Button>
          </Group>
        </Group>
      ))}
      {(pages.length > 1 || roster.data?.nextCursor) && (
        <Group>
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
      <Group align="end">
        <Select
          flex={1}
          searchable
          label="Assign a person"
          placeholder="Search by email"
          searchValue={search}
          onSearchChange={setSearch}
          value={selected?.id ?? null}
          filter={({ options: results }) => results}
          nothingFoundMessage={
            search.trim().length < 2
              ? 'Type at least two characters'
              : waitingForSearch
                ? 'Searching…'
                : 'No matching accounts'
          }
          data={options.map((user) => ({
            value: user.id,
            label: user.libraryId ? `${user.email} · ${libraryName(user.libraryId)}` : user.email,
          }))}
          onChange={(id) => setSelected(options.find((user) => user.id === id))}
        />
        <Button
          disabled={!selected?.assignmentRevision || library.configurationState !== 'Valid'}
          onClick={() => {
            if (selected) startChange(selected, library);
          }}
        >
          Assign
        </Button>
      </Group>
      {matches.isError && (
        <Alert color="red">
          Could not search for accounts.{' '}
          <Button
            variant="subtle"
            onClick={() => void matches.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      <Button
        component={Link}
        to="/users"
        variant="subtle"
        w="fit-content"
      >
        Manage people and roles
      </Button>
      {checking && (
        <AccountAccess
          showAccountLink
          account={checking}
          close={() => setChecking(undefined)}
        />
      )}
      {change && (
        <LibraryAssignmentDialog
          change={change}
          close={() => setChange(undefined)}
          reviewCurrent={() => {
            clearSelection();
            setNotice('The assignment changed. Check the refreshed list or search again.');
          }}
          saved={(account) => {
            clearSelection();
            setNotice(
              account.libraryId
                ? `${account.email} assigned to ${library.name}.`
                : `${account.email} removed from ${library.name}.`,
            );
          }}
        />
      )}
    </Stack>
  );
}
