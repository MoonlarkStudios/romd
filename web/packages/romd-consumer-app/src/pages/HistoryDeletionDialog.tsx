import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useClearPlaySessions, useDeletePlaySession } from '../hooks/usePlayActivity';

export type HistoryDeletion =
  | {
      kind: 'session';
      sessionId: string;
    }
  | {
      kind: 'all';
    };

export function HistoryDeletionDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: HistoryDeletion | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const remove = useDeletePlaySession();
  const clear = useClearPlaySessions();
  const pending = remove.isPending || clear.isPending;
  const [failedTarget, setFailedTarget] = useState<HistoryDeletion | null>(null);
  const all = target?.kind === 'all';
  async function confirm() {
    if (pending || !target) return;
    setFailedTarget(null);
    try {
      if (all) await clear.mutateAsync();
      else await remove.mutateAsync(target.sessionId);
    } catch {
      setFailedTarget(target);
      return;
    }
    onClose();
    onDeleted?.();
  }

  return (
    <Modal
      opened={target !== null}
      centered
      onClose={() => {
        if (!pending) onClose();
      }}
      title={all ? 'Clear play history?' : 'Remove this session?'}
      closeOnClickOutside={!pending}
      closeOnEscape={!pending}
      withCloseButton={!pending}
    >
      <Stack>
        <Text>
          {all
            ? 'This permanently removes all sessions from your ROMD play history across every library. Your games, saves, and local device history will stay unchanged.'
            : 'This permanently removes this session from your ROMD play history. Your game, saves, and local device history will stay unchanged.'}
        </Text>
        {target && failedTarget === target && (
          <Alert color="red">Your history could not be updated. Please try again.</Alert>
        )}
        <Group justify="flex-end">
          <Button
            data-autofocus
            variant="default"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            color="red"
            loading={pending}
            onClick={() => void confirm()}
          >
            {all ? 'Clear history' : 'Remove session'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
