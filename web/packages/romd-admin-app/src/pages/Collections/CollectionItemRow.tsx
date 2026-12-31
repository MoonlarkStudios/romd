import {
  ActionIcon,
  Button,
  Group,
  Modal,
  NumberInput,
  Stack,
  Text,
  Textarea,
  Tooltip,
} from '@mantine/core';
import type { CollectionItem } from '@romd/admin-api-client';
import {
  IconArrowDown,
  IconArrowUp,
  IconNote,
  IconPin,
  IconSortAscendingNumbers,
  IconTrash,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { titleSectionPath } from '../../components/Title/titleSections';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useUpdateCollectionItemNote } from '../../hooks/api/useCollectionManagement';
import { rememberCatalogPosition } from '../Catalog/catalogNavigation';
import { GameExplanation } from '../Libraries/GameExplanation';
import classes from './Collections.module.css';
import type { Decision } from './MemberDecision';

export function MemberNote({
  collectionId,
  item,
  close,
}: {
  collectionId: string;
  item: CollectionItem;
  close: () => void;
}) {
  const [note, setNote] = useState(item.note ?? '');
  const save = useUpdateCollectionItemNote();
  return (
    <Modal
      opened
      centered
      title={item.titleName}
      onClose={() => {
        if (!save.isPending) close();
      }}
    >
      <Stack gap="sm">
        <Textarea
          label="Note"
          description="Private to the admin workspace. It won’t pin this game. If the game leaves the collection, its note goes with it."
          disabled={save.isPending}
          error={save.error?.message}
          autosize
          minRows={3}
          maxRows={8}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
          data-autofocus
        />
        <Group justify="flex-end">
          <Button
            variant="subtle"
            disabled={save.isPending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            {...workspaceActionProps}
            loading={save.isPending}
            onClick={() =>
              save.mutate(
                {
                  collectionId,
                  titleId: item.titleId,
                  note: note.trim() || null,
                },
                {
                  onSuccess: close,
                },
              )
            }
          >
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

type MemberProps = {
  item: CollectionItem;
  collectionId: string;
  systemName: string;
  index: number;
  total: number;
  canEdit: boolean;
  canReview: boolean;
  managed: boolean;
  busy: boolean;
  arranging: boolean;
  onMove: (item: CollectionItem, position: number) => Promise<void>;
  decide: (decision: Decision) => void;
};

export function CollectionItemRow({
  item,
  collectionId,
  systemName,
  index,
  total,
  canEdit,
  canReview,
  managed,
  busy,
  arranging,
  onMove,
  decide,
}: MemberProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [position, setPosition] = useState<number | string>();
  const [moveError, setMoveError] = useState<string>();
  const location = useLocation();
  const name = item.titleName;
  return (
    <li className={classes.member}>
      <Text
        size="sm"
        c="dimmed"
        className={classes.rank}
      >
        {index + 1}
      </Text>
      <GameCover url={item.posterUrl} />
      <div className={classes.memberName}>
        <Text
          component={Link}
          to={titleSectionPath(item.titleId)}
          size="sm"
          fw={600}
          onClick={(event) => rememberCatalogPosition(location.pathname + location.search, event)}
        >
          {name}
        </Text>
        <Group gap="xs">
          <Text
            size="xs"
            c="dimmed"
          >
            {systemName}
            {!managed && (item.isAutomatic ? ' · Automatic' : ' · Handpicked')}
          </Text>
          {canReview && (
            <GameExplanation
              compact
              collection
              targetId={collectionId}
              gameId={item.titleId}
              name={name}
            />
          )}
        </Group>
        {item.note && (
          <Text
            size="xs"
            c="dimmed"
            lineClamp={1}
          >
            {item.note}
          </Text>
        )}
      </div>
      {canEdit && (
        <Group
          gap={4}
          className={classes.memberActions}
        >
          {arranging ? (
            <>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                disabled={index <= 0 || busy}
                aria-label={`Move ${name} up`}
                onClick={() => void onMove(item, index).catch(() => undefined)}
              >
                <IconArrowUp size={17} />
              </ActionIcon>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                disabled={index + 1 >= total || busy}
                aria-label={`Move ${name} down`}
                onClick={() => void onMove(item, index + 2).catch(() => undefined)}
              >
                <IconArrowDown size={17} />
              </ActionIcon>
              <Button
                variant="light"
                {...workspaceActionProps}
                disabled={busy}
                aria-label={`Move ${name} to position`}
                leftSection={<IconSortAscendingNumbers size={16} />}
                onClick={() => {
                  setMoveError(undefined);
                  setPosition(index + 1);
                }}
              >
                Move to…
              </Button>
              {position !== undefined && (
                <Modal
                  opened
                  onClose={() => {
                    if (!busy) setPosition(undefined);
                  }}
                  centered
                  title={`Move ${name}`}
                >
                  <form
                    onSubmit={async (event) => {
                      event.preventDefault();
                      if (
                        typeof position !== 'number' ||
                        !Number.isInteger(position) ||
                        position < 1 ||
                        position > total
                      ) {
                        setMoveError(`Choose a position from 1 to ${total}.`);
                        return;
                      }
                      try {
                        await onMove(item, position);
                        setPosition(undefined);
                      } catch (e) {
                        setMoveError(e instanceof Error ? e.message : 'Could not move this game.');
                      }
                    }}
                  >
                    <Stack>
                      <NumberInput
                        data-autofocus
                        label="Move to position"
                        description={`Choose 1–${total.toLocaleString()} in the full collection.`}
                        min={1}
                        max={total}
                        allowDecimal={false}
                        value={position ?? ''}
                        disabled={busy}
                        error={moveError}
                        onChange={setPosition}
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      <Group justify="flex-end">
                        <Button
                          variant="subtle"
                          disabled={busy}
                          onClick={() => setPosition(undefined)}
                        >
                          Cancel
                        </Button>
                        <Button
                          {...workspaceActionProps}
                          loading={busy}
                          type="submit"
                        >
                          Move game
                        </Button>
                      </Group>
                    </Stack>
                  </form>
                </Modal>
              )}
            </>
          ) : (
            <>
              {item.isAutomatic && canReview && (
                <Button
                  size="compact-sm"
                  variant="subtle"
                  {...workspaceActionProps}
                  leftSection={<IconPin size={15} />}
                  aria-label={`Pin ${name}`}
                  disabled={busy}
                  onClick={() =>
                    decide({
                      item,
                      action: 'Pin',
                    })
                  }
                >
                  Pin
                </Button>
              )}
              <Tooltip label={item.note ? 'Edit note' : 'Add note'}>
                <ActionIcon
                  id={`note-${item.titleId}`}
                  size="lg"
                  variant="subtle"
                  color={item.note ? 'teal' : 'gray'}
                  aria-label={`Edit note for ${name}`}
                  disabled={busy}
                  onClick={() => setNoteOpen(true)}
                >
                  <IconNote size={18} />
                </ActionIcon>
              </Tooltip>
              {noteOpen && (
                <MemberNote
                  collectionId={collectionId}
                  item={item}
                  close={() => setNoteOpen(false)}
                />
              )}
              {item.isAutomatic ? (
                <Button
                  variant="subtle"
                  size="compact-sm"
                  color="gray"
                  disabled={busy}
                  aria-label={`Skip ${name}`}
                  onClick={() =>
                    decide({
                      item,
                      action: 'Skip',
                    })
                  }
                >
                  Skip
                </Button>
              ) : (
                <Tooltip label="Remove from collection">
                  <ActionIcon
                    size="lg"
                    variant="subtle"
                    color="gray"
                    disabled={busy}
                    aria-label={`Remove ${name}`}
                    onClick={() =>
                      decide({
                        item,
                        action: 'Remove',
                      })
                    }
                  >
                    <IconTrash size={17} />
                  </ActionIcon>
                </Tooltip>
              )}
            </>
          )}
        </Group>
      )}
    </li>
  );
}
