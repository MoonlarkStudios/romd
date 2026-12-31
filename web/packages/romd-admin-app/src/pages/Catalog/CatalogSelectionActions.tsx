import { ActionIcon, Button, Group, Text, Tooltip } from '@mantine/core';
import type { CatalogTitle } from '@romd/admin-api-client';
import { IconBookmark, IconBookmarkOff, IconPlus, IconX } from '@tabler/icons-react';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import classes from './Catalog.module.css';
import { selectionLimit, type useCatalogSelection } from './useCatalogSelection';

interface CatalogSelectionActionsProps {
  selected: CatalogTitle[];
  trackedOnly: boolean;
  busy: boolean;
  onTrack: () => void;
  onUntrack: () => void;
  onClear: () => void;
  bulk?: ReturnType<typeof useCatalogSelection>['bulk'] & {
    total?: number;
  };
}

export function CatalogSelectionActions({
  selected,
  trackedOnly,
  busy,
  onTrack,
  onUntrack,
  onClear,
  bulk,
}: CatalogSelectionActionsProps) {
  const matching = bulk?.matching;
  const skipped = bulk?.skipped ?? 0;
  const count = matching == null ? selected.length : matching - skipped;
  const active = !!selected.length || matching != null || !!bulk?.capturing || !!bulk?.error;
  const disabled = busy || bulk?.capturing;
  const overLimit = matching == null && count > selectionLimit;
  return (
    <section
      className={classes.selectionActions}
      data-empty={!active || undefined}
      aria-label="Selection actions"
      aria-hidden={!active}
    >
      <Group gap="xs">
        <Text
          size="sm"
          fw={600}
          className={classes.selectionCount}
          aria-live="polite"
        >
          {count.toLocaleString()} selected
          {matching != null &&
            (skipped ? ` · ${skipped.toLocaleString()} skipped` : ' · All matches')}
        </Text>
        {bulk && matching == null && bulk.total != null && bulk.total > 0 && (
          <Button
            {...workspaceActionProps}
            variant="subtle"
            size="compact-sm"
            disabled={disabled}
            loading={bulk.capturing}
            onClick={bulk.onCapture}
          >
            Select all {bulk.total.toLocaleString()} {bulk.total === 1 ? 'match' : 'matches'}
          </Button>
        )}
        {bulk && matching != null && (bulk.error || bulk.capturing) && (
          <Button
            {...workspaceActionProps}
            size="compact-sm"
            variant="subtle"
            disabled={disabled}
            loading={bulk.capturing}
            onClick={bulk.onCapture}
          >
            Check matches again
          </Button>
        )}
        {bulk && skipped > 0 && (
          <Button
            {...workspaceActionProps}
            variant="subtle"
            size="compact-xs"
            disabled={disabled}
            onClick={bulk.onRestore}
          >
            Restore skipped
          </Button>
        )}
      </Group>
      <Group
        gap="xs"
        className={classes.selectionTools}
      >
        {matching == null && (
          <>
            {!trackedOnly && (
              <Button
                {...workspaceActionProps}
                size="xs"
                variant="default"
                leftSection={<IconBookmark size={15} />}
                disabled={disabled || !selected.some((item) => !item.isTracked)}
                onClick={onTrack}
              >
                Track
              </Button>
            )}
            <Button
              size="xs"
              variant="default"
              leftSection={<IconBookmarkOff size={15} />}
              disabled={disabled || !selected.some((item) => item.isTracked)}
              onClick={onUntrack}
            >
              Untrack
            </Button>
          </>
        )}
        {bulk && (
          <Button
            {...workspaceActionProps}
            size="xs"
            leftSection={<IconPlus size={15} />}
            disabled={disabled || !count || overLimit || (matching != null && !!bulk.error)}
            onClick={bulk.onAdd}
          >
            Add to…
          </Button>
        )}
        <Tooltip label="Clear selection">
          <ActionIcon
            aria-label="Clear selection"
            variant="subtle"
            color="gray"
            disabled={!active || busy}
            onClick={onClear}
          >
            <IconX size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      {bulk?.refreshed && !bulk.error && (
        <Text
          role="status"
          size="xs"
          w="100%"
        >
          New matches checked. Previous skips cleared. Review your selection before adding.
        </Text>
      )}
      {bulk && (bulk.error || overLimit || skipped >= selectionLimit) && (
        <Text
          role="alert"
          size="xs"
          c={bulk.error ? 'red' : 'dimmed'}
          w="100%"
        >
          {bulk.error ??
            (overLimit
              ? 'Choose up to 1,000 individual games for Add to, or select all matches.'
              : 'You can skip up to 1,000 games. Restore a game to skip another.')}
        </Text>
      )}
    </section>
  );
}
