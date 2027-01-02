import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Menu,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { User, UserLibraryMembership } from '@romd/admin-api-client';
import { IconBooks, IconDots, IconHome, IconMinus, IconPlus, IconUser } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useUserLibraryAccess } from '../../hooks/api/useUsers';
import workspace from '../Workspace/Workspace.module.css';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import { AccountAccess } from './AccountAccess';
import { type MembershipChange, MembershipDialog, publicationLabel } from './MembershipDialog';
import classes from './Memberships.module.css';
import { accountStatus } from './userPresentation';

export function MembershipRow({
  account,
  membership,
  showPerson = false,
  change,
  disabled,
}: {
  account: User;
  membership: UserLibraryMembership;
  showPerson?: boolean;
  change: (edit: MembershipChange) => void;
  disabled?: boolean;
}) {
  const [checking, setChecking] = useState(false);
  const name = showPerson ? account.email : membership.name;
  const Icon = showPerson ? IconUser : IconBooks;
  const status = showPerson ? accountStatus(account) : publicationLabel(membership.state);
  return (
    <li className={classes.row}>
      <Icon
        aria-hidden
        size={20}
        stroke={1.6}
      />
      <div>
        <Group gap="xs">
          <Anchor
            component={Link}
            to={
              showPerson ? `/users/${account.id}?tab=access` : `/libraries/${membership.libraryId}`
            }
            c="inherit"
            size="sm"
            fw={600}
          >
            {name}
          </Anchor>
          {membership.isStarting && (
            <Badge
              variant="light"
              size="sm"
            >
              Starting
            </Badge>
          )}
        </Group>
        <Text
          size="xs"
          c="dimmed"
        >
          {status}
          {showPerson &&
            membership.state !== 'Available' &&
            ` · ${publicationLabel(membership.state)}`}
        </Text>
      </div>
      <Group
        gap="xs"
        wrap="nowrap"
      >
        <Button
          variant="light"
          size="compact-sm"
          {...workspaceActionProps}
          onClick={() => setChecking(true)}
        >
          Check access
        </Button>
        <Menu
          position="bottom-end"
          shadow="md"
        >
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              aria-label={`Manage ${name}`}
              disabled={disabled}
            >
              <IconDots size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            {!membership.isStarting && (
              <Menu.Item
                leftSection={<IconHome size={16} />}
                onClick={() =>
                  change({
                    action: 'SetStarting',
                    account,
                    library: membership,
                  })
                }
              >
                Make starting library
              </Menu.Item>
            )}
            <Menu.Item
              color="red"
              leftSection={<IconMinus size={16} />}
              onClick={() =>
                change({
                  action: 'Remove',
                  account,
                  library: membership,
                })
              }
            >
              Remove from this library
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
      {checking && (
        <AccountAccess
          account={account}
          libraryId={membership.libraryId}
          showAccountLink={showPerson}
          close={() => setChecking(false)}
        />
      )}
    </li>
  );
}

export function UserLibraries({
  account,
  disabled,
  onSaved,
}: {
  account: User;
  disabled: boolean;
  onSaved: (message: string) => void;
}) {
  const access = useUserLibraryAccess(account.id);
  const [change, setChange] = useState<MembershipChange>();
  return (
    <section className={workspace.panel}>
      <Stack gap="md">
        <Group justify="space-between">
          <Title
            order={2}
            className={workspace.sectionHeading}
          >
            Libraries
          </Title>
          <Button
            {...workspaceActionProps}
            leftSection={<IconPlus size={16} />}
            disabled={disabled || !access.data}
            onClick={() =>
              setChange({
                action: 'Add',
                account,
              })
            }
          >
            Add library
          </Button>
        </Group>
        {access.isPending && <Skeleton h={60} />}
        {access.isError && (
          <Alert color="red">
            {access.error.message}{' '}
            <Button
              variant="subtle"
              onClick={() => void access.refetch()}
            >
              Retry
            </Button>
          </Alert>
        )}
        {access.data &&
          (access.data.memberships.length ? (
            <>
              <ul className={classes.list}>
                {access.data.memberships.map((item) => (
                  <MembershipRow
                    key={item.libraryId}
                    membership={item}
                    account={account}
                    disabled={disabled}
                    change={setChange}
                  />
                ))}
              </ul>
              <Text
                size="sm"
                c="dimmed"
              >
                The starting library opens on new devices. Players can switch libraries from their
                avatar menu.
              </Text>
            </>
          ) : (
            <Text
              size="sm"
              c="dimmed"
            >
              No library access. The first library you add becomes the starting library.
            </Text>
          ))}
        {change && (
          <MembershipDialog
            change={change}
            close={() => setChange(undefined)}
            saved={(message) => {
              setChange(undefined);
              onSaved(message);
            }}
          />
        )}
      </Stack>
    </section>
  );
}
