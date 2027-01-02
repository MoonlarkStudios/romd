import { ActionIcon, Button, Group, Tooltip } from '@mantine/core';
import { IconPlus, IconX } from '@tabler/icons-react';
import classes from './SelectionActions.module.css';
import { workspaceActionProps } from './workspaceActions';

export function SelectionActions({
  onClear,
  clearDisabled,
  onAdd,
  addDisabled,
}: {
  onClear?: () => void;
  clearDisabled?: boolean;
  onAdd?: () => void;
  addDisabled?: boolean;
}) {
  return (
    <Group
      gap={4}
      wrap="nowrap"
      ms="auto"
    >
      {onClear && (
        <Tooltip label="Clear selection">
          <ActionIcon
            aria-label="Clear selection"
            variant="subtle"
            color="gray"
            size="lg"
            className={classes.clear}
            disabled={clearDisabled}
            onClick={onClear}
          >
            <IconX size={16} />
          </ActionIcon>
        </Tooltip>
      )}
      {onAdd && (
        <Button
          {...workspaceActionProps}
          size="sm"
          className={classes.add}
          leftSection={<IconPlus size={16} />}
          disabled={addDisabled}
          onClick={onAdd}
        >
          Add to…
        </Button>
      )}
    </Group>
  );
}
