import { Group, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconCircleFilled } from '@tabler/icons-react';
import { Link } from 'react-router';
import { useServerReadiness } from '../../hooks/api/useServerReadiness';
import { usePermissions } from '../../hooks/usePermissions';

export function ServerStatus() {
  const { canManageUsers } = usePermissions();
  const query = useServerReadiness();
  const unavailable = query.isError || !query.data;
  const stale = Boolean(query.data) && (query.isError || query.isStale);
  const status = query.isPending
    ? 'checking'
    : stale
      ? 'stale'
      : unavailable
        ? 'unavailable'
        : query.data?.status;
  const color =
    status === 'ready'
      ? 'green'
      : status === 'unready'
        ? 'red'
        : status === 'degraded'
          ? 'orange'
          : 'gray';
  const details = stale
    ? 'The last readiness result is stale.'
    : unavailable
      ? 'Server readiness could not be established.'
      : query.data?.checks
          .filter((check) => check.status !== 'healthy')
          .map((check) => `${check.name}: ${check.status}`)
          .join('; ') || 'Server readiness checks passed.';

  const label = (
    <Group
      gap={6}
      wrap="nowrap"
    >
      <IconCircleFilled
        size={8}
        color={`var(--mantine-color-${color}-light-color)`}
      />
      <Text
        size="xs"
        c="dimmed"
      >
        Server: {status}
      </Text>
    </Group>
  );
  return (
    <Tooltip label={query.isPending ? 'Checking server readiness.' : details}>
      {canManageUsers ? (
        <UnstyledButton
          component={Link}
          to="/diagnostics"
          px={{
            base: 6,
            xs: 'sm',
          }}
          h="100%"
          aria-label={`Server: ${status}. Open diagnostics`}
          style={{
            display: 'flex',
            alignItems: 'center',
          }}
        >
          {label}
        </UnstyledButton>
      ) : (
        <Group
          px={{
            base: 6,
            xs: 'sm',
          }}
          h="100%"
        >
          {label}
        </Group>
      )}
    </Tooltip>
  );
}
