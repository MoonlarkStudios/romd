import {
  ActionIcon,
  Burger,
  Button,
  Group,
  Kbd,
  Menu,
  Title,
  useMantineColorScheme,
} from '@mantine/core';
import { spotlight } from '@mantine/spotlight';
import { romdLayout } from '@romd/foundation';
import romdWordmark from '@romd/foundation/brand/romd-wordmark.svg';
import romdWordmarkDark from '@romd/foundation/brand/romd-wordmark-cream.svg';
import { IconKey, IconLogout, IconMoon, IconSearch, IconSun, IconUser } from '@tabler/icons-react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../contexts/AuthContext';
import { ActivityCenter } from '../Activity/ActivityCenter';

interface HeaderProps {
  opened: boolean;
  toggle: () => void;
}

export function Header({ opened, toggle }: HeaderProps) {
  const { colorScheme, toggleColorScheme } = useMantineColorScheme();
  const { user, logout } = useAuth();

  const navigate = useNavigate();

  return (
    <Group
      h="100%"
      px={romdLayout.headerPadding}
      justify="space-between"
      wrap="nowrap"
      gap={romdLayout.headerControlGap}
    >
      <Group
        wrap="nowrap"
        gap={romdLayout.headerControlGap}
      >
        <Burger
          opened={opened}
          onClick={toggle}
          hiddenFrom="sm"
          size="sm"
          w={romdLayout.headerControlSize}
          h={romdLayout.headerControlSize}
          aria-label="Toggle navigation"
          aria-expanded={opened}
        />
        <Title
          order={3}
          className="romd-brand"
          aria-label="ROMD"
        >
          <span
            className="romd-brand-icon"
            aria-hidden="true"
          />
          <span
            className="romd-brand-wordmark"
            aria-hidden="true"
          >
            <img
              className="romd-brand-wordmark-light"
              src={romdWordmark}
              alt=""
            />
            <img
              className="romd-brand-wordmark-dark"
              src={romdWordmarkDark}
              alt=""
            />
          </span>
        </Title>
      </Group>
      <Button
        variant="default"
        visibleFrom="sm"
        onClick={() => spotlight.open()}
        aria-label="Search or jump to"
        leftSection={<IconSearch size={16} />}
        rightSection={<Kbd size="xs">{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</Kbd>}
        styles={{
          label: {
            flex: 1,
          },
        }}
        w="min(33vw, 28rem)"
        c="dimmed"
        fw={400}
      >
        Search or jump to…
      </Button>
      <Group
        gap={romdLayout.headerControlGap}
        wrap="nowrap"
      >
        <ActionIcon
          variant="subtle"
          color="gray"
          size={romdLayout.headerControlSize}
          hiddenFrom="sm"
          aria-label="Open search"
          onClick={() => spotlight.open()}
        >
          <IconSearch size={20} />
        </ActionIcon>
        <ActivityCenter />
        <ActionIcon
          variant="subtle"
          color="gray"
          onClick={toggleColorScheme}
          size={romdLayout.headerControlSize}
          aria-label="Toggle color scheme"
        >
          {colorScheme === 'dark' ? <IconSun size={20} /> : <IconMoon size={20} />}
        </ActionIcon>

        <Menu
          shadow="md"
          width={200}
          position="bottom-end"
        >
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size={romdLayout.headerControlSize}
              aria-label="User menu"
            >
              <IconUser size={20} />
            </ActionIcon>
          </Menu.Target>

          <Menu.Dropdown>
            {user && (
              <>
                <Menu.Label>{user.email}</Menu.Label>
                <Menu.Divider />
              </>
            )}
            <Menu.Item
              leftSection={<IconKey size={16} />}
              onClick={() => navigate('/account')}
            >
              My account
            </Menu.Item>
            <Menu.Item
              leftSection={<IconLogout size={16} />}
              onClick={logout}
              color="red"
            >
              Logout
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    </Group>
  );
}
