import { Avatar, Menu, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { CurrentUser } from '@romd/consumer-api-client';
import { romdLayout } from '@romd/foundation';
import {
  IconChevronDown,
  IconDatabase,
  IconDeviceGamepad2,
  IconLogout,
  IconPalette,
} from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { ProfileAccountAvatar, ProfileSpotlight } from '../profile/ProfileSpotlight';
import { useProfileAppearance } from '../profile/useProfileAppearance';
import { GameCacheDialog } from './GameCacheDialog';

export function AccountMenu({
  user,
  onSignOut,
}: {
  user: CurrentUser | null;
  onSignOut: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [cacheOpened, setCacheOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { profile, catalog, save, conflict } = useProfileAppearance(user?.id, opened, () => {
    setOpened(false);
    notifications.show({
      id: 'profile-appearance-saved',
      message: 'Look saved to your account.',
      color: 'green',
    });
  });

  const openSpotlight = () => {
    save.reset();
    setOpened(true);
  };

  return (
    <>
      <Menu
        position="bottom-end"
        width={240}
        withArrow
      >
        <Menu.Target>
          <UnstyledButton
            ref={trigger}
            type="button"
            aria-label="Account"
            h={romdLayout.headerControlSize}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: romdLayout.headerControlGap,
            }}
          >
            {profile.data ? (
              <ProfileAccountAvatar look={profile.data.look} />
            ) : (
              <Avatar
                size={32}
                radius="xl"
                color="mint"
              >
                {user?.email.at(0)?.toUpperCase() ?? 'U'}
              </Avatar>
            )}
            <IconChevronDown
              size={16}
              color="var(--mantine-color-dark-2)"
              aria-hidden
            />
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          {user && (
            <Menu.Item
              leftSection={<IconPalette size={16} />}
              onClick={openSpotlight}
            >
              Profile appearance
            </Menu.Item>
          )}
          {user && (
            <Menu.Item
              leftSection={<IconDeviceGamepad2 size={16} />}
              component={Link}
              to="/player-controls"
            >
              Player controls
            </Menu.Item>
          )}
          {user && (
            <Menu.Item
              leftSection={<IconDatabase size={16} />}
              onClick={() => setCacheOpened(true)}
            >
              Game cache
            </Menu.Item>
          )}
          <Menu.Item
            component={Link}
            to="/connections"
          >
            Connections
          </Menu.Item>
          <Menu.Item
            component={Link}
            to="/activity"
          >
            Play history
          </Menu.Item>
          <Menu.Item
            component={Link}
            to="/account"
          >
            Account
          </Menu.Item>
          <Menu.Item
            component={Link}
            to="/sessions"
          >
            Sign-in sessions
          </Menu.Item>
          <Menu.Label>{user?.email ?? 'Local user'}</Menu.Label>
          <Menu.Item
            leftSection={<IconLogout size={16} />}
            onClick={onSignOut}
          >
            Sign out
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {user && cacheOpened && (
        <GameCacheDialog
          onClose={() => {
            setCacheOpened(false);
            trigger.current?.focus();
          }}
        />
      )}
      {user && (
        <ProfileSpotlight
          opened={opened}
          playerName={user.username || user.email}
          accountId={user.id}
          profile={profile.data}
          catalog={catalog.data}
          loadFailed={profile.isError || catalog.isError}
          retry={() => {
            void profile.refetch();
            void catalog.refetch();
          }}
          onSave={(look, revision) =>
            save.mutate({
              look,
              revision,
            })
          }
          onClose={() => setOpened(false)}
          onReturnFocus={() => trigger.current?.focus()}
          saving={save.isPending}
          saveError={save.error}
          conflict={conflict}
          reload={async () => {
            const result = await profile.refetch();
            if (result.isError) return undefined;
            save.reset();
            return result.data;
          }}
        />
      )}
    </>
  );
}
