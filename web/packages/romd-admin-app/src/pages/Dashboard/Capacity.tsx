import { Anchor, Button, Group, Skeleton, Text } from '@mantine/core';
import { IconDatabase } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useOperationalDiagnostics } from '../../hooks/api/useOperationalDiagnostics';
import { formatBytes } from '../../utils/format';
import classes from './Dashboard.module.css';

export function Capacity() {
  const [requested, setRequested] = useState(false);
  const snapshot = useOperationalDiagnostics(requested);
  const storage = snapshot.data?.storage;
  return (
    <Group
      className={classes.capacity}
      gap="xs"
      justify="space-between"
    >
      <Anchor
        component={Link}
        to="/storage"
        size="sm"
      >
        <Group gap={6}>
          <IconDatabase size={16} />
          Storage
        </Group>
      </Anchor>
      {!requested ? (
        <Button
          variant="subtle"
          size="compact-sm"
          onClick={() => setRequested(true)}
        >
          Check free space
        </Button>
      ) : snapshot.isPending ? (
        <Skeleton
          height={18}
          width={115}
        />
      ) : snapshot.isError ||
        storage?.dataVolumeAvailability !== 'Available' ||
        storage.dataVolumeFreeBytes == null ? (
        <Group gap="xs">
          <Text
            size="xs"
            c="dimmed"
          >
            Capacity unavailable
          </Text>
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={() => void snapshot.refetch()}
          >
            Retry
          </Button>
        </Group>
      ) : (
        <Text
          size="xs"
          c="dimmed"
        >
          {formatBytes(storage.dataVolumeFreeBytes)} free ·{' '}
          {new Date(snapshot.data.generatedAt).toLocaleTimeString()}
        </Text>
      )}
    </Group>
  );
}
