import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NativeSelect,
  NumberInput,
  Select,
  Skeleton,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import type { LibraryPreviewCollection } from '@romd/admin-api-client';
import {
  IconArrowDown,
  IconArrowLeft,
  IconArrowUp,
  IconExternalLink,
  IconLink,
  IconStack2,
  IconUnlink,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import {
  useLibraryAttachments,
  useSetLibraryAttachments,
} from '../../hooks/api/useLibraryExperience';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import classes from './Libraries.module.css';
import { previewPath } from './libraryNavigation';

const placementFilters = [
  {
    value: 'all',
    label: 'All attached collections',
  },
  {
    value: 'featured',
    label: 'Visible featured',
  },
  {
    value: 'empty',
    label: 'Empty in draft',
  },
  {
    value: 'new',
    label: 'Newly visible',
  },
  {
    value: 'emptied',
    label: 'Becoming empty',
  },
];

function matchesPlacement(filter: string, shelf?: LibraryPreviewCollection) {
  if (filter === 'all') return true;
  if (!shelf || shelf.draftCount === null) return false;
  switch (filter) {
    case 'featured':
      return shelf.isFeatured && shelf.draftCount > 0;
    case 'empty':
      return shelf.draftCount === 0;
    case 'new':
      return !shelf.liveCount && shelf.draftCount > 0;
    case 'emptied':
      return !!shelf.liveCount && shelf.draftCount === 0;
    default:
      return false;
  }
}

export function LibraryCollections({
  libraryId,
  libraryName,
  sourceIds = [],
}: {
  libraryId: string;
  libraryName?: string;
  sourceIds?: string[];
}) {
  const query = useLibraryAttachments(libraryId);
  const all = useCollections();
  const save = useSetLibraryAttachments(libraryId);
  const [attaching, setAttaching] = useState(false);
  const [moving, setMoving] = useState<{
    collectionId: string;
    name: string;
  } | null>(null);
  const [position, setPosition] = useState(1);
  const [dragging, setDragging] = useState<string>();
  const [undo, setUndo] = useState<typeof items>();
  const [approval, setApproval] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = query.data ?? [];
  const { pathname, search, state } = useLocation();
  const [params, setParams] = useSearchParams();
  const impact = useLibraryPreviewStats(libraryId);
  // Writes replace the entire ordered list. Never combine newer counts with
  // conflicting placement rows from an earlier visit or another editor.
  const changed =
    query.isSuccess &&
    impact.isSuccess &&
    (rows.length !== impact.data.collections.length ||
      rows.some((row, index) => {
        const current = impact.data.collections[index];
        return current.collectionId !== row.collectionId || current.isFeatured !== row.isFeatured;
      }));
  const unavailable =
    changed ||
    !query.isSuccess ||
    query.fetchStatus !== 'idle' ||
    impact.fetchStatus !== 'idle' ||
    save.isPending;
  const counts = new Map(
    (impact.isSuccess ? impact.data.collections : []).map((s) => [
      s.collectionId,
      s,
    ]),
  );
  const filter = placementFilters.find((f) => f.value === params.get('placements'))?.value ?? 'all';
  const shown = rows
    .map((row, index) => ({
      row,
      index,
      shelf: counts.get(row.collectionId),
    }))
    .filter(({ shelf }) => matchesPlacement(filter, shelf));
  const items = rows.map((r) => ({
    collectionId: r.collectionId,
    isFeatured: r.isFeatured,
  }));
  const options = (all.data ?? [])
    .filter((c) => !rows.some((r) => r.collectionId === c.id))
    .map((c) => ({
      value: c.id,
      label: c.name,
    }));
  const suggestions = options.filter((option) => sourceIds.includes(option.value));
  const smartIds = new Set(all.data?.filter((c) => c.behavior === 'Smart').map((c) => c.id));
  const attach = async (id: string, created = false, confirmed = false) => {
    if (!confirmed && smartIds.has(id)) {
      setAttaching(false);
      setApproval([
        id,
      ]);
      return;
    }
    try {
      const result = await save.mutateAsync({
        append: id,
        created,
        confirmSmart: confirmed,
      });
      const layout = result?.configuration?.shelves;
      setUndo(layout?.filter((shelf) => shelf.collectionId !== id));
      setAttaching(false);
      setSelected(null);
    } catch {
      /* Visible mutation error. */
    }
  };
  const attachMany = (ids: string[], confirmed = false) => {
    if (!confirmed && ids.some((id) => smartIds.has(id))) {
      setApproval(ids);
      return;
    }
    setUndo(items);
    save.mutate({
      expected: items,
      collections: [
        ...items,
        ...ids.map((collectionId) => ({
          collectionId,
          isFeatured: false,
          ...(smartIds.has(collectionId)
            ? {
                confirmSmart: true,
              }
            : {}),
        })),
      ],
    });
  };
  const move = (index: number, direction: number) => {
    const next = [
      ...items,
    ];
    if (direction === 0 || index < 0 || index + direction < 0 || index + direction >= items.length)
      return;
    next.splice(index + direction, 0, ...next.splice(index, 1));
    setUndo(items);
    save.mutate({
      expected: items,
      collections: next,
    });
  };
  return (
    <Stack gap="lg">
      <Group justify="space-between">
        <Button
          component={Link}
          to="?tab=sources"
          variant="subtle"
          color="gray"
          px={0}
          leftSection={<IconArrowLeft size={15} />}
        >
          Back to Edit library
        </Button>
        {save.isPending ? (
          <Text
            size="sm"
            role="status"
          >
            Saving draft…
          </Text>
        ) : (
          save.isSuccess && (
            <Group gap="xs">
              <Text
                size="sm"
                role="status"
              >
                Draft saved
              </Text>
              {undo && save.data?.configuration?.shelves && (
                <Button
                  size="compact-sm"
                  variant="subtle"
                  onClick={() => {
                    save.mutate({
                      expected: save.data?.configuration?.shelves ?? [],
                      collections: undo,
                    });
                    setUndo(undefined);
                  }}
                >
                  Undo
                </Button>
              )}
            </Group>
          )
        )}
      </Group>
      <Group
        justify="space-between"
        align="flex-start"
      >
        <div>
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            Arrange shelves
          </Title>
          <Text
            c="dimmed"
            mt="xs"
          >
            Only games available in {libraryName ?? 'this library'} appear on its shelves. Publish
            to change what people see.
          </Text>
        </div>
        <Group>
          <Button
            {...workspaceActionProps}
            leftSection={<IconLink size={16} />}
            disabled={unavailable}
            onClick={() => setAttaching(true)}
          >
            Add shelf only…
          </Button>
        </Group>
      </Group>
      {impact.isSuccess && rows.length > 0 && (
        <div className={classes.panel}>
          <Text
            fw={600}
            size="sm"
          >
            Featured on Home
          </Text>
          <Text
            size="sm"
            mt={4}
            c="dimmed"
          >
            {rows
              .filter((r) => r.isFeatured && (counts.get(r.collectionId)?.draftCount ?? 0) > 0)
              .slice(0, 5)
              .map((r, i) => `${i + 1}. ${r.name}`)
              .join(' · ') || 'No populated shelves featured in this draft.'}
          </Text>
        </div>
      )}
      {query.isSuccess && suggestions.length > 0 && (
        <Stack gap="xs">
          <Text
            size="sm"
            fw={600}
          >
            Game sources without a shelf
          </Text>
          <Text
            size="xs"
            c="dimmed"
          >
            New shelves are browsable. Feature them individually to show them on Home.
          </Text>
          {suggestions.length > 1 && (
            <Button
              variant="light"
              w="fit-content"
              disabled={unavailable}
              onClick={() => attachMany(suggestions.map(({ value }) => value))}
            >
              Show all {suggestions.length} as shelves
            </Button>
          )}
          <Group
            gap="xs"
            mah="12rem"
            style={{
              overflowY: 'auto',
            }}
          >
            {suggestions.map((option) => (
              <Button
                key={option.value}
                disabled={unavailable}
                variant="light"
                size="xs"
                maw="100%"
                title={option.label}
                onClick={() => attach(option.value)}
              >
                Show {option.label} as a shelf
              </Button>
            ))}
          </Group>
        </Stack>
      )}
      <Group justify="space-between">
        <NativeSelect
          label="Show collections"
          value={filter}
          data={placementFilters}
          onChange={(event) => {
            const next = new URLSearchParams(params);
            next.set('placements', event.currentTarget.value);
            setParams(next, {
              state,
            });
          }}
        />
        {impact.isError ? (
          <Alert color="red">
            Could not check draft counts.{' '}
            <Button
              variant="subtle"
              onClick={impact.refresh}
            >
              Retry
            </Button>
          </Alert>
        ) : (
          <Text
            size="sm"
            role="status"
            c="dimmed"
          >
            {impact.isFetching
              ? 'Checking saved rules…'
              : `${shown.length} of ${rows.length} collections`}
          </Text>
        )}
      </Group>
      {query.isError && (
        <Alert color="red">
          Could not load attached collections.{' '}
          <Button
            variant="subtle"
            onClick={() => query.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      {save.isError && (
        <Alert color="red">
          {save.error.message}{' '}
          {'append' in save.variables && save.variables.created
            ? 'The collection was created. Check its placement before retrying Attach collection.'
            : 'Your last saved placement is unchanged.'}
        </Alert>
      )}
      {changed && !impact.isFetching && !query.isFetching ? (
        <Alert
          color="yellow"
          title="Collection placement changed"
        >
          Reload the latest order and featured settings before editing this library.{' '}
          <Button
            variant="subtle"
            onClick={() => {
              void query.refetch();
              impact.refresh();
            }}
          >
            Reload placements
          </Button>
        </Alert>
      ) : query.isPending || changed ? (
        <Skeleton
          h={180}
          radius="lg"
        />
      ) : !query.isError && rows.length === 0 ? (
        <div className={classes.empty}>
          <IconStack2 size={36} />
          <Title
            order={3}
            mt="md"
          >
            Give them something to discover
          </Title>
          <Text
            c="dimmed"
            mt="sm"
          >
            Attach a shared collection, or curate something new. Your audience’s access rules always
            apply.
          </Text>
        </div>
      ) : !shown.length && impact.isSuccess && query.isSuccess ? (
        <Text role="status">No collections match this filter.</Text>
      ) : (
        shown.map(({ row, index, shelf }) => (
          <fieldset
            key={row.collectionId}
            className={classes.shelf}
            style={{
              minWidth: 0,
              margin: 0,
            }}
            aria-label={row.name}
            draggable={filter === 'all' && !unavailable}
            onDragStart={() => setDragging(row.collectionId)}
            onDragEnd={() => setDragging(undefined)}
            onDragOver={(event) => {
              if (dragging) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              const start = rows.findIndex((r) => r.collectionId === dragging);
              if (filter === 'all' && !unavailable && start >= 0) move(start, index - start);
              setDragging(undefined);
            }}
          >
            <Group
              justify="space-between"
              align="flex-start"
            >
              <Group
                wrap="nowrap"
                align="flex-start"
              >
                {row.coverUrl ? (
                  <img
                    className={classes.shelfArt}
                    src={row.coverUrl}
                    alt=""
                  />
                ) : (
                  <div className={classes.shelfArt}>
                    <IconStack2 size={28} />
                  </div>
                )}
                <Stack gap={5}>
                  <Group gap="xs">
                    <Text
                      fw={650}
                      size="lg"
                    >
                      {row.name}
                    </Text>
                    {row.isSmart && (
                      <Badge
                        variant="light"
                        color="teal"
                      >
                        Dynamic
                      </Badge>
                    )}
                    {sourceIds.includes(row.collectionId) && (
                      <Badge variant="light">Game source</Badge>
                    )}
                    {row.isInherited && <Badge variant="light">Inherited</Badge>}
                    {row.libraryCount > 1 && (
                      <Badge
                        variant="light"
                        color="gray"
                      >
                        Shared · {row.libraryCount} libraries
                      </Badge>
                    )}
                  </Group>
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    {row.description || 'A shared collection of games.'}
                  </Text>
                  <Group gap="xs">
                    {shelf ? (
                      <>
                        <Button
                          {...workspaceActionProps}
                          variant="light"
                          size="compact-sm"
                          id={`draft-${row.collectionId}`}
                          component={Link}
                          to={previewPath(params, {
                            mode: 'Draft',
                            section: 'shelf',
                            shelf: row.collectionId,
                          })}
                          state={state}
                          aria-label={`Preview ${row.name} in Draft, ${shelf.draftCount} of ${shelf.totalCount}`}
                        >
                          Draft {shelf.draftCount} of {shelf.totalCount}
                        </Button>
                        {!shelf.liveCount ? (
                          <Text
                            size="sm"
                            c="dimmed"
                          >
                            {shelf.liveCount == null ? 'Live not published' : 'No games live'}
                          </Text>
                        ) : (
                          <Button
                            {...workspaceActionProps}
                            variant="subtle"
                            size="compact-sm"
                            id={`live-${row.collectionId}`}
                            component={Link}
                            to={previewPath(params, {
                              mode: 'Live',
                              section: 'shelf',
                              shelf: row.collectionId,
                            })}
                            state={state}
                            aria-label={`Preview ${row.name} in Live, ${shelf.liveCount} visible`}
                          >
                            Live {shelf.liveCount} visible
                          </Button>
                        )}
                        {shelf.draftCount === 0 && <Badge color="yellow">Omitted from draft</Badge>}
                      </>
                    ) : (
                      <Text size="sm">{row.totalCount} games in collection</Text>
                    )}
                  </Group>
                </Stack>
              </Group>
              <Group gap={4}>
                <Button
                  size="compact-sm"
                  variant="subtle"
                  color="gray"
                  disabled={filter !== 'all' || unavailable || rows.length < 2}
                  aria-label={`Move ${row.name} to position`}
                  onClick={() => {
                    setPosition(index + 1);
                    setMoving(row);
                  }}
                >
                  Move to position
                </Button>
                <ActionIcon
                  variant="subtle"
                  aria-label={`Move ${row.name} up`}
                  disabled={filter !== 'all' || index === 0 || unavailable}
                  onClick={() => move(index, -1)}
                >
                  <IconArrowUp size={17} />
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  aria-label={`Move ${row.name} down`}
                  disabled={filter !== 'all' || index === rows.length - 1 || unavailable}
                  onClick={() => move(index, 1)}
                >
                  <IconArrowDown size={17} />
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={row.isInherited ? `Hide ${row.name}` : `Detach ${row.name}`}
                  disabled={unavailable}
                  onClick={() => {
                    setUndo(items);
                    save.mutate({
                      expected: items,
                      collections: items.filter((i) => i.collectionId !== row.collectionId),
                    });
                  }}
                >
                  <IconUnlink size={17} />
                </ActionIcon>
              </Group>
            </Group>
            <Group
              justify="space-between"
              mt="lg"
            >
              <Switch
                label="Featured shelf"
                checked={row.isFeatured}
                disabled={unavailable}
                onChange={(e) => {
                  setUndo(items);
                  const featured = e.currentTarget.checked;
                  save.mutate({
                    expected: items,
                    collections: items.map((i) =>
                      i.collectionId === row.collectionId
                        ? {
                            ...i,
                            isFeatured: featured,
                          }
                        : i,
                    ),
                  });
                }}
              />
              <Button
                component={Link}
                to={`/collections/${row.collectionId}`}
                state={{
                  libraryReturnTo: pathname + search,
                }}
                variant="subtle"
                color="gray"
                size="xs"
                rightSection={<IconExternalLink size={14} />}
              >
                Edit shared collection
              </Button>
            </Group>
          </fieldset>
        ))
      )}
      <Text
        c="dimmed"
        size="sm"
      >
        Order applies to this library. Choose all attached collections to reorder. Ottercade shows
        the first five nonempty featured collections. Detaching keeps the shared collection intact.
      </Text>
      <Modal
        opened={moving !== null}
        onClose={() => setMoving(null)}
        title="Move to position"
        centered
      >
        <Stack>
          <NumberInput
            label={moving ? `Position for ${moving.name}` : 'Position'}
            min={1}
            max={rows.length}
            allowDecimal={false}
            value={position}
            onChange={(value) => setPosition(Number(value))}
            data-autofocus
          />
          <Button
            disabled={
              unavailable ||
              !moving ||
              !Number.isInteger(position) ||
              position < 1 ||
              position > rows.length
            }
            onClick={() => {
              const index = rows.findIndex((r) => r.collectionId === moving?.collectionId);
              if (index >= 0) move(index, position - 1 - index);
              setMoving(null);
            }}
          >
            Move shelf
          </Button>
        </Stack>
      </Modal>
      <Modal
        opened={approval.length > 0}
        onClose={() => setApproval([])}
        title={`Attach to ${libraryName ?? 'this library'}?`}
        centered
      >
        <Stack>
          <Text size="sm">
            Dynamic collections update this draft automatically. Attaching a shelf leaves game
            access unchanged. Publish to make it visible.
          </Text>
          <Stack
            gap="xs"
            mah="14rem"
            style={{
              overflowY: 'auto',
            }}
          >
            {approval.map((id) => (
              <Group
                key={id}
                gap="xs"
              >
                <Text
                  size="sm"
                  fw={600}
                >
                  {all.data?.find((c) => c.id === id)?.name}
                </Text>
                {smartIds.has(id) && (
                  <Badge
                    variant="light"
                    color="teal"
                  >
                    Dynamic
                  </Badge>
                )}
              </Group>
            ))}
          </Stack>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => setApproval([])}
            >
              Cancel
            </Button>
            <Button
              {...workspaceActionProps}
              disabled={
                unavailable || approval.some((id) => !options.some((option) => option.value === id))
              }
              onClick={() => {
                if (approval.length === 1) void attach(approval[0], false, true);
                else attachMany(approval, true);
                setApproval([]);
              }}
            >
              {approval.length === 1 ? 'Attach shelf' : `Attach ${approval.length} shelves`}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal
        opened={attaching}
        onClose={() => setAttaching(false)}
        title="Attach a shared collection"
        radius="lg"
        centered
      >
        <Stack>
          <Text
            size="sm"
            c="dimmed"
          >
            The collection remains shared. Only games allowed for this audience will appear.
          </Text>
          {all.isError ? (
            <Alert color="red">Could not load available collections.</Alert>
          ) : (
            <Select
              label="Collection"
              placeholder={all.isPending ? 'Loading collections…' : 'Choose an existing collection'}
              searchable
              data={options}
              value={selected}
              onChange={setSelected}
            />
          )}
          <Button
            {...workspaceActionProps}
            disabled={!selected || unavailable}
            loading={save.isPending}
            onClick={() => {
              if (selected && !unavailable) void attach(selected);
            }}
          >
            Attach collection
          </Button>
        </Stack>
      </Modal>
    </Stack>
  );
}
