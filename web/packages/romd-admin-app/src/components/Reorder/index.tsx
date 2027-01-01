import { ActionIcon, Button, Group, Modal, NumberInput, Stack, Tooltip } from '@mantine/core';
import { IconGripVertical } from '@tabler/icons-react';
import { useState } from 'react';
import { useDraft } from '../Administration/DraftGuard';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './Reorder.module.css';
import type { ReorderList } from './useReorder';

export { insertionLine, moveItem, positionAtLine } from './geometry';
export { type ReorderList, useReorder } from './useReorder';

export function ReorderHandle({
  order,
  index,
  position,
  name,
  onClick,
  disabled,
  showGrip = true,
  id,
}: {
  order: ReorderList;
  index: number;
  position: number | undefined;
  name: string;
  onClick: () => void;
  disabled?: boolean;
  showGrip?: boolean;
  id?: string;
}) {
  const draggable = showGrip && !disabled && !order.disabled;
  const tip = draggable ? 'Drag, use ↑ ↓ or choose a position' : 'Choose a position';
  return (
    <Tooltip
      label={tip}
      openDelay={450}
      disabled={order.active !== undefined || disabled}
    >
      <ActionIcon
        variant={showGrip ? 'subtle' : 'light'}
        color="gray"
        size="lg"
        id={id}
        className={classes.handle}
        data-order-handle=""
        data-grip={draggable || undefined}
        aria-label={`Move ${name} to position`}
        aria-description={
          position === undefined ? tip : `Position ${position.toLocaleString()}. ${tip}.`
        }
        aria-keyshortcuts={draggable ? 'ArrowUp ArrowDown Home End' : undefined}
        disabled={disabled}
        {...order.handle(index, onClick)}
      >
        {showGrip && (
          <IconGripVertical
            size={16}
            aria-hidden
          />
        )}
        <span>{position === undefined ? 'Move' : position.toLocaleString()}</span>
      </ActionIcon>
    </Tooltip>
  );
}

export function MoveToPosition({
  name,
  position,
  total,
  noun,
  onMove,
  onClose,
  disabled = false,
}: {
  name: string;
  position: number | undefined;
  total: number;
  noun: 'game' | 'shelf' | 'disc';
  onMove: (position: number) => void | Promise<void>;
  onClose: () => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState<string | number>(position ?? '');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const valid =
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= total;
  useDraft(value !== (position ?? ''), `This ${noun} has not moved yet.`, saving);
  function change(next: number | string) {
    setError(undefined);
    setValue(next);
  }
  return (
    <Modal
      opened
      centered
      size="sm"
      title={`Move ${name}`}
      onClose={() => {
        if (!saving) onClose();
      }}
      closeButtonProps={{
        disabled: saving,
      }}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!valid || disabled || saving || value === position) return;
          try {
            setSaving(true);
            const result = onMove(value);
            if (result) await result;
            onClose();
          } catch (e) {
            setError(e instanceof Error ? e.message : `Could not move this ${noun}.`);
          } finally {
            setSaving(false);
          }
        }}
      >
        <Stack>
          <NumberInput
            data-autofocus
            label="Move to position"
            description={`Choose 1–${total.toLocaleString()}${noun === 'game' ? ' in the full collection' : ''}.`}
            min={1}
            max={total}
            clampBehavior="none"
            allowDecimal={false}
            value={value}
            disabled={disabled || saving}
            error={
              error ??
              (!valid && value !== ''
                ? `Choose a position from 1 to ${total.toLocaleString()}.`
                : undefined)
            }
            onChange={change}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Group justify="space-between">
            <Button
              type="button"
              size="compact-sm"
              variant="subtle"
              disabled={disabled || saving}
              onClick={() => change(1)}
            >
              First
            </Button>
            <Button
              type="button"
              size="compact-sm"
              variant="subtle"
              disabled={disabled || saving}
              onClick={() => change(total)}
            >
              Last
            </Button>
          </Group>
          <Group justify="flex-end">
            <Button
              type="button"
              variant="default"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              {...workspaceActionProps}
              type="submit"
              loading={saving}
              disabled={disabled || !valid || value === position}
            >
              Move {noun}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
