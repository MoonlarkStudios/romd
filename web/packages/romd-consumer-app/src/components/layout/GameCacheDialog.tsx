import { Button, Group, Modal, NativeSelect, Stack, Text } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { gameCacheUsage, updateGameCache } from '../../services/gameCache';
import { formatBytes } from '../../utils/format';
import { StatusState } from '../status/StatusState';

const limits = [
  0,
  256,
  1024,
  2048,
  4096,
  8192,
].map((mib) => ({
  value: String(mib * 1024 ** 2),
  label: mib ? formatBytes(mib * 1024 ** 2) : 'Off',
}));
const queryKey = [
  'consumer',
  'game-cache',
];

export function useGameCacheUsage() {
  return useQuery({
    queryKey,
    queryFn: gameCacheUsage,
    retry: false,
    gcTime: 0,
    networkMode: 'always',
  });
}

export function GameCacheDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<number>();
  const usage = useGameCacheUsage();
  const update = useMutation({
    mutationFn: updateGameCache,
    networkMode: 'always',
    onSuccess: (data) => {
      client.setQueryData(queryKey, data);
      setSelection(undefined);
    },
  });
  const limit = selection ?? usage.data?.limitBytes;
  return (
    <Modal
      opened
      onClose={onClose}
      title="Game cache"
      closeButtonProps={{
        'aria-label': 'Close game cache',
      }}
      centered
    >
      {usage.isError || update.isError ? (
        <StatusState
          kind="error"
          message="Couldn’t access the game cache. You can still play by downloading games."
          onRetry={() => {
            update.reset();
            void usage.refetch();
          }}
        />
      ) : !usage.data ? (
        <StatusState
          kind="loading"
          label="Checking storage…"
        />
      ) : (
        <Stack>
          <Text className="romd-body">
            Keep game files in this browser for faster repeat play. ROMD checks access every time
            you play. Files stay here after sign-out.
          </Text>
          <Text
            role="status"
            fw={600}
          >
            {formatBytes(usage.data.usedBytes)} cached
          </Text>
          <NativeSelect
            label="Storage limit"
            description="This limit applies to all accounts in this browser. ROMD removes the least recently used files first."
            data={limits}
            disabled={update.isPending}
            value={String(limit)}
            onChange={(event) => setSelection(Number(event.currentTarget.value))}
          />
          <Text className="romd-metadata">
            Clearing the cache or turning it off removes cached files for all accounts. Your saves
            and settings stay intact.
          </Text>
          <Group justify="space-between">
            <Button
              variant="subtle"
              disabled={update.isPending}
              onClick={() => update.mutate('clear')}
            >
              Clear cache
            </Button>
            <Button
              disabled={update.isPending || limit === usage.data.limitBytes}
              onClick={() => {
                if (limit !== undefined) update.mutate(limit);
              }}
            >
              {limit === 0 ? 'Turn off' : 'Apply limit'}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
