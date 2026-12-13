import { Badge, Divider, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { Link, useLocation } from 'react-router';
import { useDashboardStatusBar } from '../../hooks/api/useDashboardStatusBar';
import { usePermissions } from '../../hooks/usePermissions';
import { workspaceSections } from './destinations';

export function Navbar({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const sections = workspaceSections(usePermissions());
  const stats = useDashboardStatusBar();
  const attention = stats.isSuccess
    ? Number(stats.data.health.unroutedCount) + Number(stats.data.health.unidentifiedCount)
    : undefined;
  return (
    <ScrollArea
      h="100%"
      type="hover"
      offsetScrollbars
    >
      <Stack
        gap={0}
        p="sm"
        pb={42}
      >
        {sections.map((section, index) => (
          <div key={section.title ?? 'dashboard'}>
            {section.title && (
              <>
                {index > 0 && <Divider my={8} />}
                <Text
                  size="xs"
                  c="dimmed"
                  fw={500}
                  tt="uppercase"
                  pl="sm"
                  pb={5}
                >
                  {section.title}
                </Text>
              </>
            )}
            {section.items.map((item) => {
              const active =
                pathname === item.path ||
                (item.path !== '/' && pathname.startsWith(`${item.path}/`)) ||
                (item.path === '/catalog' && pathname.startsWith('/titles/'));
              return (
                <NavLink
                  component={Link}
                  to={item.path}
                  key={item.path}
                  label={item.label}
                  leftSection={
                    <item.icon
                      size={18}
                      stroke={1.7}
                    />
                  }
                  rightSection={
                    item.path === '/roms' && attention !== undefined && attention > 0 ? (
                      <Badge
                        size="xs"
                        color="orange"
                        aria-label={`${attention.toLocaleString()} files needing attention`}
                      >
                        {attention.toLocaleString()}
                      </Badge>
                    ) : undefined
                  }
                  active={active}
                  aria-current={active ? 'page' : undefined}
                  onClick={onNavigate}
                  style={{
                    borderRadius: 'var(--mantine-radius-sm)',
                    paddingBlock: 6,
                  }}
                />
              );
            })}
          </div>
        ))}
      </Stack>
    </ScrollArea>
  );
}
