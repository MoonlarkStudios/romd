import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NativeSelect,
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
  IconArrowUp,
  IconExternalLink,
  IconLink,
  IconPlus,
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
import { CollectionFormModal } from '../Collections/CollectionFormModal';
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
  const [creating, setCreating] = useState(false);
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
      await save.mutateAsync({
        append: id,
        created,
        confirmSmart: confirmed,
      });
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
    save.mutate({
      expected: items,
      collections: [
        ...items,
        ...ids.map((collectionId) => ({
          collectionId,
          isFeatured: true,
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
    [next[index], next[index + direction]] = [
      next[index + direction],
      next[index],
    ];
    save.mutate({
      expected: items,
      collections: next,
    });
  };
  return (
    <Stack gap="lg">
      <Group
        justify="space-between"
        align="flex-start"
      >
        <div>
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            Collections for this audience
          </Title>
          <Text
            c="dimmed"
            mt="xs"
          >
            Arrange the shelves people see. Adding or removing a shelf leaves game access unchanged.
          </Text>
        </div>
        <Group>
          <Button
            variant="subtle"
            {...workspaceActionProps}
            leftSection={<IconPlus size={16} />}
            disabled={unavailable}
            onClick={() => setCreating(true)}
          >
            Create & attach
          </Button>
          <Button
            {...workspaceActionProps}
            leftSection={<IconLink size={16} />}
            disabled={unavailable}
            onClick={() => setAttaching(true)}
          >
            Attach collection
          </Button>
        </Group>
      </Group>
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
            New shelves are featured. You can change their order and feature settings below.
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
          <div
            key={row.collectionId}
            className={classes.shelf}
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
                        {shelf.liveCount === null ? (
                          <Text
                            size="sm"
                            c="dimmed"
                          >
                            Live not published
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
                            aria-label={`Preview ${row.name} in Live, ${shelf.liveCount} of ${shelf.totalCount}`}
                          >
                            Live {shelf.liveCount} of {shelf.totalCount}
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
                  onClick={() =>
                    save.mutate({
                      detach: row.collectionId,
                    })
                  }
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
          </div>
        ))
      )}
      <Text
        c="dimmed"
        size="sm"
      >
        Order applies to this library. Choose all attached collections to reorder. Ottercade shows
        the first five nonempty featured collections. Detaching keeps the shared collection intact.
        Hide an inherited shelf here and use Attach collection to restore it.
      </Text>
      {rows.some((row) => row.isInherited) && (
        <Text
          size="sm"
          c="dimmed"
        >
          Adding a local shelf can keep the current order and featured settings here when the source
          changes.
        </Text>
      )}
      <Modal
        opened={approval.length > 0}
        onClose={() => setApproval([])}
        title={`Attach to ${libraryName ?? 'this library'}?`}
        centered
      >
        <Stack>
          <Text size="sm">
            Dynamic shelves update automatically for games people can already access. Featured
            shelves can change Home immediately. Attaching a shelf does not grant access.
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
      <CollectionFormModal
        opened={creating}
        onClose={() => setCreating(false)}
        collection={null}
        onSaved={(id) => {
          setCreating(false);
          void attach(id, true);
        }}
      />
    </Stack>
  );
}
