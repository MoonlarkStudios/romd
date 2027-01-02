import { ActionIcon, Button, Group, Modal, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import type { CollectionItem } from '@romd/admin-api-client';
import { IconArrowDown, IconArrowUp, IconNote, IconPin, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { MoveToPosition, ReorderHandle, type ReorderList } from '../../components/Reorder';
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
  order?: ReorderList;
  pageIndex: number;
  filtered: boolean;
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
  order,
  pageIndex,
  filtered,
  onMove,
  decide,
}: MemberProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const row = order?.row(pageIndex);
  const location = useLocation();
  const name = item.titleName;

  function nudge(direction: -1 | 1) {
    const target = pageIndex + direction;
    if (order && !order.disabled && target >= 0 && target < order.size) {
      order.move(pageIndex, target);
      return;
    }
    // At a page boundary the adjacent game is outside this list.
    void onMove(item, index + 1 + direction).catch(() => undefined);
  }
  return (
    <li
      {...row}
      className={row ? `${classes.member} ${row.className}` : classes.member}
    >
      {order ? (
        <ReorderHandle
          order={order}
          showGrip={!filtered && order.size > 1}
          index={pageIndex}
          position={filtered ? undefined : index + 1}
          name={name}
          onClick={() => setMoving(true)}
          disabled={busy}
        />
      ) : filtered ? null : (
        <Text
          size="sm"
          c="dimmed"
          className={classes.rank}
        >
          {index + 1}
        </Text>
      )}
      <GameCover url={item.posterUrl} />
      <div className={classes.memberName}>
        <Text
          component={Link}
          className={classes.gameName}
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
            {!managed && (item.isAutomatic ? ' · Rule match' : ' · Handpicked')}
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
      {canEdit && !(order && filtered) && (
        <Group
          gap={4}
          className={classes.memberActions}
        >
          {order ? (
            <>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                disabled={index <= 0 || busy}
                aria-label={`Move ${name} up`}
                onClick={() => nudge(-1)}
              >
                <IconArrowUp size={17} />
              </ActionIcon>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                disabled={index + 1 >= total || busy}
                aria-label={`Move ${name} down`}
                onClick={() => nudge(1)}
              >
                <IconArrowDown size={17} />
              </ActionIcon>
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
      {order && moving && (
        <MoveToPosition
          name={name}
          position={filtered ? undefined : index + 1}
          total={total}
          noun="game"
          onMove={(to) => onMove(item, to)}
          onClose={() => setMoving(false)}
          disabled={busy}
        />
      )}
    </li>
  );
}
