import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Modal,
  NativeSelect,
  Stack,
  Text,
} from '@mantine/core';
import type { CollectionSummary, LibraryAttachmentRequest } from '@romd/admin-api-client';
import { IconArrowUpRight, IconStack2, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  useLibraryAttachments,
  useSetLibraryAttachments,
} from '../../hooks/api/useLibraryExperience';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import classes from './Libraries.module.css';

const display = [
  {
    value: 'games',
    label: 'Games only',
  },
  {
    value: 'shelf',
    label: 'Browsable shelf',
  },
  {
    value: 'featured',
    label: 'Featured on Home',
  },
];

type Change = {
  collection: CollectionSummary;
  next: string;
  expected: LibraryAttachmentRequest[];
};

export function SourceCards({
  libraryId,
  libraryName,
  inheriting,
  dirty,
  eligible,
  ids,
  direct = ids,
  paths = () => [],
  byId,
  loading,
  remove,
}: {
  libraryId: string;
  libraryName?: string;
  dirty?: boolean;
  inheriting?: boolean;
  eligible?: Record<string, number> | null;
  ids: string[];
  direct?: string[];
  paths?: (id: string) => string[];
  byId: Map<string, CollectionSummary>;
  loading: boolean;
  remove: (id: string) => void;
}) {
  const shelves = useLibraryAttachments(libraryId);
  const save = useSetLibraryAttachments(libraryId);
  const [change, setChange] = useState<Change>();
  const rows = shelves.data ?? [];
  const placements = new Map(
    rows.map((row) => [
      row.collectionId,
      row,
    ]),
  );
  const close = () => {
    if (!save.isPending) {
      setChange(undefined);
      save.reset();
    }
  };
  function apply() {
    if (!change || dirty || save.isPending) return;
    const { collection, next, expected } = change;
    const id = collection.id;
    const target = {
      collectionId: id,
      isFeatured: next === 'featured',
      ...(collection.behavior === 'Smart'
        ? {
            confirmSmart: true,
          }
        : {}),
    };
    const collections =
      next === 'games'
        ? expected.filter((s) => s.collectionId !== id)
        : expected.some((s) => s.collectionId === id)
          ? expected.map((s) => (s.collectionId === id ? target : s))
          : [
              ...expected,
              target,
            ];
    save.mutate(
      {
        expected,
        collections,
      },
      {
        onSuccess: () => setChange(undefined),
      },
    );
  }
  return (
    <Stack gap="xs">
      <ul
        className={classes.sourceCards}
        aria-label="Selected game sources"
      >
        {ids.map((id) => {
          const c = byId.get(id);
          const row = placements.get(id);
          const bundles = paths(id);
          const name = c?.name ?? (loading ? 'Loading…' : 'Unavailable collection');
          const mode = row ? (row.isFeatured ? 'featured' : 'shelf') : 'games';
          return (
            <li
              className={classes.sourceCard}
              key={id}
            >
              <Group
                wrap="nowrap"
                gap="sm"
              >
                {c?.coverUrl ? (
                  <img
                    className={classes.cardCover}
                    loading="lazy"
                    src={c.coverUrl}
                    alt=""
                  />
                ) : (
                  <div className={classes.cardCover}>
                    <IconStack2
                      size={21}
                      aria-hidden
                    />
                  </div>
                )}
                <div className={classes.sourceName}>
                  {c ? (
                    <Anchor
                      component={Link}
                      id={`linked-source-${id}`}
                      to={`/collections/${id}?tab=selection`}
                      state={{
                        selectionOrigin: libraryName,
                      }}
                      aria-label={`View selection in ${name}`}
                      size="sm"
                      fw={650}
                    >
                      {name}{' '}
                      <IconArrowUpRight
                        size={13}
                        aria-hidden
                      />
                    </Anchor>
                  ) : (
                    <Text
                      size="sm"
                      fw={650}
                    >
                      {name}
                    </Text>
                  )}
                  {bundles.length > 0 && (
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {direct.includes(id) && 'Direct · '}Via {bundles.join(' · ')}
                    </Text>
                  )}
                  {c && (
                    <Group
                      gap="xs"
                      mt={3}
                    >
                      <Badge
                        size="xs"
                        variant="light"
                        color={c.behavior === 'Smart' ? 'violet' : 'teal'}
                      >
                        {c.isSystem ? 'System' : collectionBehaviorLabel(c.behavior)}
                      </Badge>
                      <Text
                        size="xs"
                        c={eligible?.[id] === 0 ? 'orange' : 'dimmed'}
                      >
                        {eligible?.[id] !== undefined
                          ? `${eligible[id].toLocaleString()} of ${(c.itemCount ?? 0).toLocaleString()} eligible`
                          : `${(c.itemCount ?? 0).toLocaleString()} ${c.itemCount === 1 ? 'game' : 'games'}`}
                      </Text>
                    </Group>
                  )}
                </div>
                {direct.includes(id) && (
                  <ActionIcon
                    type="button"
                    variant="subtle"
                    color="gray"
                    disabled={save.isPending}
                    aria-label={
                      bundles.length
                        ? `Remove direct link to ${name}, keep bundle links`
                        : `Remove ${name} as a game source`
                    }
                    onClick={() => remove(id)}
                  >
                    <IconX size={17} />
                  </ActionIcon>
                )}
              </Group>
              <Group
                justify="space-between"
                gap="xs"
                mt="xs"
              >
                {row?.isInherited ? (
                  <Button
                    size="compact-sm"
                    variant="light"
                    component={Link}
                    to="?tab=collections"
                  >
                    Inherited · {row.isFeatured ? 'Featured' : 'Shelf'}
                  </Button>
                ) : (
                  <NativeSelect
                    size="xs"
                    aria-label={`Display ${name}`}
                    data={
                      shelves.data
                        ? display
                        : [
                            shelves.isError ? 'Display unavailable' : 'Checking shelves…',
                          ]
                    }
                    value={
                      shelves.data
                        ? mode
                        : shelves.isError
                          ? 'Display unavailable'
                          : 'Checking shelves…'
                    }
                    disabled={!c || dirty || !shelves.data || shelves.isError || save.isPending}
                    onChange={(e) => {
                      if (c)
                        setChange({
                          collection: c,
                          next: e.currentTarget.value,
                          expected: rows.map(({ collectionId, isFeatured }) => ({
                            collectionId,
                            isFeatured,
                          })),
                        });
                    }}
                  />
                )}
                {!dirty && c && (
                  <Button
                    variant="subtle"
                    size="compact-sm"
                    component={Link}
                    to={`?tab=sources&choiceSource=${id}`}
                  >
                    Games here
                  </Button>
                )}
              </Group>
            </li>
          );
        })}
      </ul>
      {shelves.isError && (
        <Alert color="red">
          Could not load shelves.{' '}
          <Button
            variant="subtle"
            onClick={() => void shelves.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      <Text
        size="xs"
        c="dimmed"
      >
        {dirty
          ? 'Save your draft before changing shelf visibility. Removing a source keeps its shelf.'
          : 'Shelves let people browse a collection. Featured shelves also appear on Home. Display changes take effect immediately.'}
      </Text>
      <Modal
        opened={!!change}
        onClose={close}
        title="Change shelf visibility?"
        centered
      >
        {change && (
          <Stack>
            <Text>
              <strong>{change.collection.name}</strong> in {libraryName} ·{' '}
              {display.find((d) => d.value === change.next)?.label}
            </Text>
            <Text size="sm">
              {change.next === 'games'
                ? 'Remove the shelf and keep the collection as a game source.'
                : 'People can browse games they already have access to.'}{' '}
              This changes the shelf immediately. Game access and publication stay unchanged.
            </Text>
            {eligible?.[change.collection.id] === 0 && change.next !== 'games' && (
              <Alert color="orange">
                No games from this collection qualify in the draft. Empty shelves stay hidden.
              </Alert>
            )}
            {change.collection.behavior === 'Smart' && change.next !== 'games' && (
              <Text size="sm">This Dynamic shelf updates automatically as matches change.</Text>
            )}
            {change.next === 'featured' && (
              <Text size="sm">
                Home shows the first five populated featured shelves, in shelf order.
              </Text>
            )}
            {inheriting && change.next !== 'games' && (
              <Alert color="orange">
                This sets the shelf order locally. New inherited shelves will appear at the end.
              </Alert>
            )}
            {save.isError && <Alert color="red">{save.error.message}</Alert>}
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
                disabled={dirty || save.isError}
                onClick={apply}
              >
                Change shelf now
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
