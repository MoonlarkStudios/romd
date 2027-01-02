import {
  ActionIcon,
  Anchor,
  Button,
  Group,
  Menu,
  Modal,
  MultiSelect,
  NativeSelect,
  Stack,
  Text,
  Title,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import type {
  CollectionSummary,
  LibraryAttachmentRequest,
  LibraryPreviewCollection,
} from '@romd/admin-api-client';
import {
  IconArrowMoveUp,
  IconBooks,
  IconDots,
  IconEye,
  IconPlus,
  IconStar,
  IconStarFilled,
  IconUnlink,
} from '@tabler/icons-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useDraft, useDraftGuard } from '../../components/Administration/DraftGuard';
import {
  insertionLine,
  MoveToPosition,
  moveItem,
  ReorderHandle,
  useReorder,
} from '../../components/Reorder';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import classes from './InlineShelves.module.css';
import workspace from './Libraries.module.css';
import type { LibraryFormState } from './libraryForm';
import { previewPath } from './libraryNavigation';
import { maxShelves, newShelf, type ShelfPlacement } from './shelfPlacement';

type Shelf = LibraryAttachmentRequest;
type Sources = Map<string, CollectionSummary>;
const filters = [
  {
    value: 'all',
    label: 'All shelves',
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

export function shelfFilter(params: URLSearchParams) {
  return filters.find((f) => f.value === params.get('placements'))?.value ?? 'all';
}

function matches(filter: string, row?: LibraryPreviewCollection) {
  if (filter === 'all') return true;
  if (row?.draftCount == null) return false;
  switch (filter) {
    case 'featured':
      return row.isFeatured && row.draftCount > 0;
    case 'empty':
      return row.draftCount === 0;
    case 'new':
      return !row.liveCount && row.draftCount > 0;
    case 'emptied':
      return !!row.liveCount && row.draftCount === 0;
    default:
      return true;
  }
}

function AddShelves({
  byId,
  sources,
  shelves,
  disabled,
  close,
  save,
}: {
  byId: Sources;
  sources: Set<string>;
  shelves: Shelf[];
  disabled: boolean;
  close: () => void;
  save: (next: Shelf[]) => void;
}) {
  const [selected, select] = useState<string[]>([]);
  useDraft(selected.length > 0, 'These shelves have not been added yet.');
  const current = new Set(shelves.map((s) => s.collectionId));
  const groups: {
    group: string;
    items: {
      value: string;
      label: string;
    }[];
  }[] = [
    {
      group: 'In this library',
      items: [],
    },
    {
      group: 'Other collections',
      items: [],
    },
  ];
  for (const [value, item] of byId) {
    if (!current.has(value))
      groups[sources.has(value) ? 0 : 1].items.push({
        value,
        label: item.name,
      });
  }
  const suggested = groups[0].items;
  const all = [
    ...new Set([
      ...selected,
      ...suggested.map((item) => item.value),
    ]),
  ];
  const available = maxShelves - shelves.length;
  const chosen = selected.flatMap((id) => byId.get(id) ?? []);
  const dynamic = chosen.filter((item) => item.behavior === 'Smart');
  const invalid = chosen.length !== selected.length || selected.some((id) => current.has(id));
  return (
    <Modal
      opened
      centered
      radius="lg"
      title="Add shelves"
      onClose={close}
    >
      <Stack>
        <Text size="sm">
          Shelves group games this audience can already access. Star a shelf to feature it on Home.
        </Text>
        <MultiSelect
          searchable
          clearable
          hidePickedOptions
          data-autofocus
          label="Collections"
          placeholder={selected.length ? undefined : 'Search collections'}
          nothingFoundMessage="No matching collections"
          data={groups.filter((g) => g.items.length)}
          value={selected}
          maxValues={available}
          onChange={select}
        />
        {suggested.length > 1 && all.length <= available && (
          <Button
            size="compact-sm"
            variant="subtle"
            w="fit-content"
            onClick={() => select(all)}
          >
            Select all {suggested.length} from this library
          </Button>
        )}
        {dynamic.length > 0 && (
          <Text
            size="sm"
            c="dimmed"
          >
            Dynamic shelves update this draft automatically.{' '}
            {dynamic.map((item) => item.name).join(' · ')}
          </Text>
        )}
        {invalid && <Text role="alert">The available shelves changed. Check your selection.</Text>}
        <Group justify="flex-end">
          <Button
            variant="default"
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            {...workspaceActionProps}
            disabled={disabled || !selected.length || invalid || selected.length > available}
            onClick={() => {
              save([
                ...shelves,
                ...chosen.map(newShelf),
              ]);
              close();
            }}
          >
            {selected.length > 1 ? `Add ${selected.length} shelves` : 'Add shelf'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface Props {
  placement?: ShelfPlacement;
  libraryId: string;
  form: LibraryFormState;
  byId: Sources;
  eligible?: Record<string, number> | null;
  disabled: boolean;
  onChange: (next: LibraryFormState) => void;
}

export function InlineShelves({
  placement,
  libraryId,
  form,
  byId,
  eligible,
  disabled,
  onChange,
}: Props) {
  const [params, setParams] = useSearchParams();
  const { pathname, search, state } = useLocation();
  const guard = useDraftGuard();
  const panel = useRef<HTMLElement>(null);
  const jump = params.get('tab') === 'collections';
  const focused = useRef(false);
  useEffect(() => {
    if (!jump) focused.current = false;
    if (jump && !disabled && !focused.current) {
      focused.current = true;
      panel.current?.focus({
        preventScroll: true,
      });
      panel.current?.scrollIntoView?.({
        block: 'nearest',
      });
    }
  }, [
    jump,
    disabled,
  ]);
  const [adding, setAdding] = useState(false);
  const [moving, setMoving] = useState<string>();
  const [announcement, announce] = useState('');
  const { shelves } = form;
  const sources = new Set(form.sourceCollectionIds);
  for (const bundle of form.bundles) {
    for (const id of bundle.collectionIds) {
      if (!bundle.skippedCollectionIds?.includes(id)) sources.add(id);
    }
  }
  const filter = shelfFilter(params);
  const attached = new Set(shelves.map((shelf) => shelf.collectionId));
  const filtered = filter !== 'all';
  const canAppend =
    !filtered &&
    shelves.length < maxShelves &&
    [
      ...sources,
    ].some((id) => byId.has(id) && !attached.has(id));
  // Eligible counts include missing games when allowed, but Home only shows owned games.
  const needsStats =
    filtered ||
    (form.showMissingGames && shelves.length > 0) ||
    shelves.some((s) => !sources.has(s.collectionId));
  const stats = useLibraryPreviewStats(needsStats ? libraryId : undefined);
  const saved = stats.data?.collections;
  const current =
    needsStats &&
    stats.isSuccess &&
    !stats.isFetching &&
    saved?.length === shelves.length &&
    shelves.every(
      (s, index) =>
        saved[index].collectionId === s.collectionId && saved[index].isFeatured === s.isFeatured,
    );
  const details = shelves.map(({ collectionId: id, isFeatured }, index) => {
    const item = byId.get(id);
    const snapshot = current ? saved[index] : undefined;
    return {
      id,
      index,
      isFeatured,
      snapshot,
      name: item?.name ?? snapshot?.name ?? 'Unavailable collection',
      count: snapshot?.draftCount ?? (form.showMissingGames ? undefined : eligible?.[id]),
      cover: item?.coverUrl ?? snapshot?.coverUrl,
    };
  });
  const rows = details.filter((row) => matches(filter, row.snapshot));
  const featured = details.filter((row) => row.isFeatured && row.count !== 0);
  const beyondHome = new Set(
    featured.every((row) => row.count != null) ? featured.slice(5).map((row) => row.id) : [],
  );
  const movingRow = details.find((row) => row.id === moving);
  const reorderable = !filtered && shelves.length > 1;
  const order = useReorder({
    ids: rows.map((row) => row.id),
    scope: libraryId,
    disabled: disabled || !reorderable,
    onMove: move,
  });
  const list = order.listRef;
  const target = placement?.target;
  const handled = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target || target === handled.current || disabled || filtered) return;
    handled.current = target;
    const element = document.getElementById(`shelf-star-${target.id}`);
    const row = element?.closest('li');
    if (!row || !element || !list.current) return;
    if (target.reveal) {
      element.focus({
        preventScroll: true,
      });
      row.scrollIntoView?.({
        block: 'center',
      });
    } else {
      // Keep the page (and the source row on a phone) steady for repeated additions.
      const bounds = row.getBoundingClientRect();
      const viewport = list.current.getBoundingClientRect();
      if (bounds.bottom > viewport.bottom)
        list.current.scrollTop += bounds.bottom - viewport.bottom;
      else if (bounds.top < viewport.top) list.current.scrollTop += bounds.top - viewport.top;
    }
    announce(
      target.count > 1
        ? `${target.count} shelves added at position ${Number(row.dataset.index) + 1}`
        : `${byId.get(target.id)?.name ?? 'Collection'} at shelf ${Number(row.dataset.index) + 1}`,
    );
  }, [
    target,
    disabled,
    filtered,
    byId,
    list,
  ]);
  function save(next: Shelf[]) {
    if (!disabled)
      onChange({
        ...form,
        shelves: next,
      });
  }
  function move(from: number, to: number) {
    if (disabled || !reorderable || from === to || from < 0 || to < 0 || to >= shelves.length)
      return;
    announce(`${details[from].name} moved to position ${to + 1} of ${shelves.length}`);
    save(moveItem(shelves, from, to));
  }
  const transfer = placement?.transfer;
  const dragging = !filtered && !disabled ? transfer?.dragging : undefined;
  const accepting = !!dragging;
  const dropHint =
    dragging?.kind === 'bundle'
      ? `Drop to add ${dragging.ids.length} ${dragging.ids.length === 1 ? 'shelf' : 'shelves'}`
      : dragging?.kind === 'collection'
        ? placement?.positions.has(dragging.id)
          ? 'Drop to move this shelf'
          : 'Drop to add this shelf'
        : form.bundles.length
          ? 'Drag a collection or bundle here'
          : 'Drag a collection here';

  function dropLine(event: DragEvent<HTMLElement>) {
    if (!accepting || !(event.target instanceof Element)) return;
    if (
      event.target.closest('[data-shelf-append]') ||
      (!shelves.length && event.target === event.currentTarget)
    )
      return shelves.length;
    const element = list.current;
    if (!element?.contains(event.target)) return;
    return insertionLine(element, event.clientY, event.target);
  }

  function setFilter(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'all') next.delete('placements');
    else next.set('placements', value);
    guard.navigateWithinEditor(() =>
      setParams(next, {
        state,
        replace: true,
        preventScrollReset: true,
      }),
    );
  }

  return (
    <section
      ref={panel}
      className={classes.section}
      id="library-shelves"
      tabIndex={-1}
      aria-labelledby="shelves-title"
      data-accepts={accepting || undefined}
      {...transfer?.target(dropLine)}
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Title
          id="shelves-title"
          order={2}
          className={workspace.sectionHeading}
        >
          Shelves
        </Title>
        <Button
          {...workspaceActionProps}
          leftSection={<IconPlus size={16} />}
          variant="light"
          disabled={
            disabled ||
            shelves.length >= maxShelves ||
            ![
              ...byId.keys(),
            ].some((id) => !attached.has(id))
          }
          onClick={() => setAdding(true)}
        >
          Add shelf
        </Button>
      </Group>
      {(filtered || shelves.length > 5) && (
        <Group
          gap="xs"
          justify="space-between"
        >
          <NativeSelect
            aria-label="Show shelves"
            data={filters}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          {filtered ? (
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => setFilter('all')}
            >
              Show all to reorder
            </Button>
          ) : (
            <Text
              size="sm"
              c="dimmed"
            >
              {shelves.length.toLocaleString()} shelves
            </Text>
          )}
        </Group>
      )}
      {!shelves.length ? (
        <div
          data-shelf-append
          className={classes.empty}
        >
          <IconBooks size={28} />
          <Text
            size="sm"
            fw={600}
          >
            No shelves yet
          </Text>
          <Text
            size="sm"
            c="dimmed"
          >
            {canAppend
              ? accepting || form.bundles.length
                ? dropHint
                : 'Drag a collection here or choose + Shelf.'
              : 'Choose Add shelf to display games this audience can access.'}
          </Text>
        </div>
      ) : filtered && !current ? (
        stats.isFetching ? (
          <Text role="status">Checking shelf counts…</Text>
        ) : (
          <Text role="status">
            Shelf counts unavailable.{' '}
            <Anchor
              component="button"
              onClick={stats.refresh}
            >
              Retry
            </Anchor>
          </Text>
        )
      ) : !rows.length ? (
        <Text role="status">No shelves match this filter.</Text>
      ) : (
        <>
          <ol
            ref={list}
            className={classes.list}
            aria-label="Shelf order"
          >
            {rows.map(({ id, index, name, count, cover, isFeatured, snapshot }) => {
              const overflow = beyondHome.has(id);
              const description = [
                !sources.has(id) && 'Shelf only',
                count === 0
                  ? 'Omitted from draft'
                  : count != null && `${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}`,
                overflow && 'Beyond first five',
              ]
                .filter(Boolean)
                .join(' · ');
              const starLabel = isFeatured ? `Unfeature ${name}` : `Feature ${name} on Home`;
              const attrs = order.row(index, transfer?.line);
              return (
                <li
                  {...attrs}
                  className={`${attrs.className} ${classes.row}`}
                  key={id}
                  data-index={index}
                >
                  {reorderable ? (
                    <ReorderHandle
                      order={order}
                      id={`shelf-move-${id}`}
                      name={name}
                      index={index}
                      position={index + 1}
                      disabled={disabled}
                      onClick={() => setMoving(id)}
                    />
                  ) : (
                    <span className={classes.rank}>{index + 1}</span>
                  )}
                  {cover && (
                    <img
                      className={classes.cover}
                      src={cover}
                      alt=""
                      loading="lazy"
                    />
                  )}
                  <div className={classes.details}>
                    <Text
                      size="sm"
                      fw={600}
                    >
                      {name}
                    </Text>
                    {!filtered && (
                      <Text
                        size="xs"
                        c={count === 0 || overflow ? 'orange' : 'dimmed'}
                      >
                        {description}
                      </Text>
                    )}
                    {filtered && snapshot && (
                      <Group gap="xs">
                        <Anchor
                          size="xs"
                          component={Link}
                          to={previewPath(params, {
                            mode: 'Draft',
                            section: 'shelf',
                            shelf: id,
                          })}
                          state={state}
                          aria-label={`Preview ${name} in Draft, ${snapshot.draftCount} of ${snapshot.totalCount}`}
                        >
                          Draft {snapshot.draftCount} of {snapshot.totalCount}
                        </Anchor>
                        {!!snapshot.liveCount && (
                          <Anchor
                            size="xs"
                            component={Link}
                            state={state}
                            to={previewPath(params, {
                              mode: 'Live',
                              section: 'shelf',
                              shelf: id,
                            })}
                          >
                            Live {snapshot.liveCount} visible
                          </Anchor>
                        )}
                        {count === 0 && (
                          <Text
                            size="xs"
                            c="orange"
                          >
                            Omitted from draft
                          </Text>
                        )}
                      </Group>
                    )}
                  </div>
                  <Tooltip label={isFeatured ? 'Remove from Home' : 'Feature on Home'}>
                    <ActionIcon
                      id={`shelf-star-${id}`}
                      data-shelf-action
                      aria-label={starLabel}
                      aria-pressed={isFeatured}
                      disabled={disabled}
                      variant="subtle"
                      color={isFeatured ? undefined : 'gray'}
                      size="lg"
                      onClick={() =>
                        save(
                          shelves.map((s) =>
                            s.collectionId === id
                              ? {
                                  ...s,
                                  isFeatured: !s.isFeatured,
                                }
                              : s,
                          ),
                        )
                      }
                    >
                      {isFeatured ? <IconStarFilled size={18} /> : <IconStar size={18} />}
                    </ActionIcon>
                  </Tooltip>
                  <Menu position="bottom-end">
                    <Menu.Target>
                      <ActionIcon
                        variant="subtle"
                        size="lg"
                        color="gray"
                        aria-label={`Shelf options for ${name}`}
                        disabled={disabled}
                      >
                        <IconDots size={17} />
                      </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      {reorderable && (
                        <Menu.Item
                          leftSection={<IconArrowMoveUp size={16} />}
                          onClick={() => setMoving(id)}
                        >
                          Move to position
                        </Menu.Item>
                      )}
                      <Menu.Item
                        component={Link}
                        leftSection={<IconEye size={16} />}
                        state={state}
                        to={previewPath(params, {
                          mode: 'Draft',
                          section: 'shelf',
                          shelf: id,
                        })}
                      >
                        Preview shelf
                      </Menu.Item>
                      <Menu.Item
                        component={Link}
                        to={`/collections/${id}`}
                        state={{
                          libraryReturnTo: pathname + search,
                        }}
                      >
                        Edit shared collection
                      </Menu.Item>
                      <Menu.Divider />
                      <Menu.Item
                        color="red"
                        disabled={disabled}
                        leftSection={<IconUnlink size={17} />}
                        onClick={() => save(shelves.filter((s) => s.collectionId !== id))}
                      >
                        Remove shelf only
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                </li>
              );
            })}
          </ol>
          {canAppend && (
            <div
              data-shelf-append
              className={classes.drop}
              aria-hidden="true"
            >
              <IconBooks size={17} /> {dropHint}
            </div>
          )}
          <Text
            size="xs"
            c="dimmed"
            className={classes.hint}
          >
            {shelves.length === maxShelves && 'Shelf limit reached. '}
            {!details.some((row) => row.isFeatured)
              ? 'Star a shelf to feature it on Home.'
              : !featured.length
                ? 'Starred shelves need games this audience can see.'
                : 'Home shows up to 5 starred shelves with games. The first leads the spotlight.'}
            {reorderable && ' Drag to reorder.'}
          </Text>
        </>
      )}
      {!filtered && needsStats && stats.isError && (
        <Text
          size="xs"
          c="dimmed"
        >
          Shelf counts unavailable.{' '}
          <Anchor
            component="button"
            size="xs"
            onClick={stats.refresh}
          >
            Retry
          </Anchor>
        </Text>
      )}
      <VisuallyHidden role="status">{announcement}</VisuallyHidden>
      {adding && (
        <AddShelves
          byId={byId}
          sources={sources}
          shelves={shelves}
          disabled={disabled}
          close={() => setAdding(false)}
          save={save}
        />
      )}
      {movingRow && (
        <MoveToPosition
          name={movingRow.name}
          position={movingRow.index + 1}
          total={shelves.length}
          noun="shelf"
          onClose={() => setMoving(undefined)}
          onMove={(to) => order.move(movingRow.index, to - 1)}
          disabled={disabled || !reorderable}
        />
      )}
    </section>
  );
}
