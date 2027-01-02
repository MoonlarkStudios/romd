import { Avatar, Menu, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { CurrentUser } from '@romd/consumer-api-client';
import { ProfilePortrait } from '@romd/consumer-ui';
import { romdLayout } from '@romd/foundation';
import {
  IconBooks,
  IconChevronDown,
  IconChevronRight,
  IconDatabase,
  IconDeviceGamepad2,
  IconHistory,
  IconLink,
  IconLogout,
  IconPencil,
  IconShieldLock,
} from '@tabler/icons-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useLibrarySelection } from '../../contexts/LibrarySession';
import { formatBytes } from '../../utils/format';
import { ProfileAccountAvatar, ProfileSpotlight } from '../profile/ProfileSpotlight';
import { appearanceColor } from '../profile/profileAppearance';
import { useProfileAppearance } from '../profile/useProfileAppearance';
import classes from './AccountMenu.module.css';
import { GameCacheDialog, useGameCacheUsage } from './GameCacheDialog';
import { LibrarySwitcher } from './LibrarySwitcher';

function CacheSize() {
  const { data } = useGameCacheUsage();
  if (!data) return null;
  return (
    <span
      className={classes.usage}
      aria-hidden
    >
      {data.limitBytes ? formatBytes(data.usedBytes) : 'Off'}
    </span>
  );
}

export function AccountMenu({
  user,
  onSignOut,
}: {
  user: CurrentUser | null;
  onSignOut: () => void;
}) {
  const libraries = useLibrarySelection();
  const [choosingLibrary, setChoosingLibrary] = useState(false);
  const libraryRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!choosingLibrary) libraryRow.current?.focus();
  }, [
    choosingLibrary,
  ]);
  const [opened, setOpened] = useState(false);
  // Start fresh even if the last close animation hasn't finished yet.
  const [editSession, setEditSession] = useState(0);
  const [cacheOpened, setCacheOpened] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { profile, catalog, save, conflict } = useProfileAppearance(user?.id, opened, () => {
    setOpened(false);
    notifications.show({
      id: 'profile-appearance-saved',
      message: 'Player card saved.',
      color: 'green',
    });
  });

  const look = profile.data?.look;
  const playerName = user?.username || user?.email || 'Local user';

  const openSpotlight = () => {
    save.reset();
    setEditSession((session) => session + 1);
    setOpened(true);
  };

  return (
    <>
      <Menu
        position="bottom-end"
        onOpen={() => {
          setChoosingLibrary(false);
          libraries?.refresh();
        }}
        closeOnEscape={!choosingLibrary}
        width="22rem"
        floatingStrategy="fixed"
        withOverlay
        overlayProps={{
          opacity: 0.4,
          blur: 3,
        }}
        classNames={{
          dropdown: classes.menu,
          item: classes.row,
          label: classes.label,
          itemLabel: classes.itemLabel,
        }}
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
        <Menu.Dropdown
          data-library-chooser={choosingLibrary || undefined}
          aria-label={choosingLibrary ? 'Switch library' : 'Account settings'}
          onKeyDownCapture={(event) => {
            if (choosingLibrary && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
              event.preventDefault();
              event.stopPropagation();
              setChoosingLibrary(false);
            }
          }}
        >
          {choosingLibrary ? (
            <LibrarySwitcher onBack={() => setChoosingLibrary(false)} />
          ) : (
            <>
              {user && (
                <>
                  <Menu.Item
                    className={classes.card}
                    aria-label={`Edit player card for ${playerName}`}
                    data-controller-default
                    onClick={openSpotlight}
                  >
                    {look && (
                      <ProfilePortrait
                        avatar={look.avatar}
                        backdrop={look.backdrop}
                        color={appearanceColor(look)}
                      />
                    )}
                    <span className={classes.info}>
                      <span
                        className={
                          playerName.length > 10 ? 'romd-section-heading' : 'romd-page-heading'
                        }
                        title={playerName}
                      >
                        {playerName}
                      </span>
                      <span className={classes.edit}>
                        <IconPencil
                          size={16}
                          aria-hidden
                        />
                        Edit player card
                      </span>
                    </span>
                  </Menu.Item>
                  {libraries && libraries.choices.length > 1 && (
                    <Menu.Item
                      ref={libraryRow}
                      className={classes.library}
                      aria-label={`Switch library, current library ${libraries.current.name}`}
                      leftSection={<IconBooks size={20} />}
                      rightSection={<IconChevronRight size={16} />}
                      closeMenuOnClick={false}
                      onClick={() => setChoosingLibrary(true)}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowRight') {
                          event.preventDefault();
                          setChoosingLibrary(true);
                        }
                      }}
                    >
                      Library
                      <span
                        className={classes.libraryName}
                        title={libraries.current.name}
                      >
                        {libraries.current.name}
                      </span>
                    </Menu.Item>
                  )}
                  <Menu.Item
                    leftSection={<IconHistory size={20} />}
                    component={Link}
                    to="/activity"
                  >
                    Play history
                  </Menu.Item>
                  <Menu.Label>This browser</Menu.Label>
                  <Menu.Item
                    leftSection={<IconDeviceGamepad2 size={20} />}
                    component={Link}
                    to="/player-controls"
                  >
                    Player controls
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<IconDatabase size={20} />}
                    rightSection={<CacheSize />}
                    onClick={() => setCacheOpened(true)}
                  >
                    Game cache
                  </Menu.Item>
                  <Menu.Label>Account</Menu.Label>
                  <Menu.Item
                    leftSection={<IconShieldLock size={20} />}
                    component={Link}
                    to="/account"
                  >
                    Password &amp; sessions
                  </Menu.Item>
                </>
              )}
              <Menu.Item
                leftSection={<IconLink size={20} />}
                component={Link}
                to="/connections"
              >
                Connections
              </Menu.Item>
              {!user && (
                <>
                  <Menu.Item
                    leftSection={<IconHistory size={20} />}
                    component={Link}
                    to="/activity"
                  >
                    Play history
                  </Menu.Item>
                  <Menu.Item
                    leftSection={<IconShieldLock size={20} />}
                    component={Link}
                    to="/sessions"
                  >
                    Sign-in sessions
                  </Menu.Item>
                </>
              )}
              <Menu.Divider />
              <Menu.Item
                leftSection={<IconLogout size={20} />}
                onClick={onSignOut}
              >
                Sign out
              </Menu.Item>
            </>
          )}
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
          key={`${user.id}-${editSession}`}
          opened={opened}
          playerName={playerName}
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
