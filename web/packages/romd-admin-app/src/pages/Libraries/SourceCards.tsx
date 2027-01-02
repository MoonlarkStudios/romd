import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import type { CollectionSummary, Library, LibraryBundle } from '@romd/admin-api-client';
import {
  IconBooks,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconGripVertical,
  IconLayersLinked,
  IconPlus,
  IconStack2,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import classes from './BundlePicker.module.css';
import { draftDelta, useDraftPreview } from './LibraryGames';
import { type LibraryFormState, toConfiguration } from './libraryForm';
import { maxShelves, newShelf, type ShelfPlacement } from './shelfPlacement';

export function collectionGameCount(item: CollectionSummary, eligible?: number, compact = false) {
  const total = (item.itemCount ?? 0).toLocaleString();
  if (eligible == null) return `${total} ${item.itemCount === 1 ? 'game' : 'games'}`;
  return compact
    ? `${eligible.toLocaleString()} / ${total}`
    : `${eligible.toLocaleString()} of ${total} eligible`;
}

export function sourcePaths(form: LibraryFormState, id: string, except?: string) {
  return form.bundles
    .filter(
      (bundle) =>
        bundle.id !== except &&
        bundle.collectionIds.includes(id) &&
        !bundle.skippedCollectionIds?.includes(id),
    )
    .map((bundle) => bundle.name);
}

export function SourceArt({ bundle, covers }: { bundle?: boolean; covers: string[] }) {
  return (
    <span
      className={classes.art}
      aria-hidden
    >
      {covers.length ? (
        covers.slice(0, 3).map((url) => (
          <img
            key={url}
            draggable={false}
            src={url}
            alt=""
            loading="lazy"
          />
        ))
      ) : bundle ? (
        <IconLayersLinked size={26} />
      ) : (
        <IconStack2 size={24} />
      )}
    </span>
  );
}

type Edit = {
  label: string;
  name: string;
  detail: string;
  next: LibraryFormState;
};
type Props = {
  placement?: ShelfPlacement;
  existing?: Set<string>;
  library: Library;
  byId: Map<string, CollectionSummary>;
  form: LibraryFormState;
  eligible?: Record<string, number> | null;
  onChange: (next: LibraryFormState) => void;
};

function ReviewRemoval({
  edit,
  form,
  library,
  onChange,
  close,
}: Pick<Props, 'library' | 'form' | 'onChange'> & {
  edit: Edit;
  close: () => void;
}) {
  const [keep, setKeep] = useState(false);
  const supplied = (f: LibraryFormState, id: string) =>
    f.sourceCollectionIds.includes(id) || sourcePaths(f, id).length > 0;
  const lost = form.shelves.filter(
    ({ collectionId: id }) => supplied(form, id) && !supplied(edit.next, id),
  );
  const next = keep
    ? edit.next
    : {
        ...edit.next,
        shelves: form.shelves.filter((s) => !lost.includes(s)),
      };
  const preview = useDraftPreview(library, toConfiguration(next));
  return (
    <Modal
      opened
      onClose={close}
      centered
      radius="lg"
      title={edit.name}
    >
      <Stack gap="sm">
        <Text size="sm">{edit.detail}</Text>
        <Text
          size="sm"
          fw={600}
          role="status"
        >
          {preview.data
            ? draftDelta(preview.data)
            : preview.isError
              ? preview.error.message
              : 'Checking game access…'}
        </Text>
        {preview.isError && (
          <Button
            variant="subtle"
            onClick={() => void preview.refetch()}
          >
            Retry
          </Button>
        )}
        {!!lost.length && (
          <Checkbox
            label={lost.length === 1 ? 'Keep the shelf' : `Keep all ${lost.length} shelves`}
            checked={keep}
            onChange={(e) => setKeep(e.currentTarget.checked)}
            description="A shelf only shows games this audience can still access."
          />
        )}
        <Group justify="flex-end">
          <Button
            variant="default"
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            disabled={!preview.data}
            onClick={() => {
              onChange(next);
              close();
            }}
          >
            {edit.label}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function CollectionRow({
  library,
  form,
  byId,
  eligible,
  onChange,
  review,
  placement,
  existing,
  id,
  bundle,
}: Props & {
  review?: (edit: Edit) => void;
  id: string;
  bundle?: LibraryBundle;
}) {
  const item = byId.get(id);
  const name = item?.name ?? 'Unavailable collection';
  const shelf = !placement && form.shelves.find((s) => s.collectionId === id);
  const position = placement?.positions.get(id);
  const full = position === undefined && form.shelves.length >= maxShelves;
  const draggable =
    !!placement &&
    !!item &&
    !placement.disabled &&
    !full &&
    !bundle?.skippedCollectionIds?.includes(id);
  const skipped = bundle?.skippedCollectionIds?.includes(id);
  const remaining = [
    ...(bundle && form.sourceCollectionIds.includes(id)
      ? [
          'added directly',
        ]
      : []),
    ...sourcePaths(form, id, bundle?.id).map((b) => `in ${b}`),
  ];
  const active = !skipped || remaining.length > 0;
  const kind = item?.isSystem ? 'System' : collectionBehaviorLabel(item?.behavior);
  const detail = (compact = false) =>
    [
      skipped ? 'Skipped here' : kind,
      active && item && collectionGameCount(item, eligible?.[id], compact),
      remaining.length > 0 && (skipped ? 'Still ' : 'Also ') + remaining.join(' · '),
    ]
      .filter(Boolean)
      .join(' · ');
  const remove = () => {
    const next = bundle
      ? {
          ...form,
          bundles: form.bundles.map((b) =>
            b === bundle
              ? {
                  ...b,
                  skippedCollectionIds: skipped
                    ? (b.skippedCollectionIds ?? []).filter((c) => c !== id)
                    : [
                        ...(b.skippedCollectionIds ?? []),
                        id,
                      ],
                }
              : b,
          ),
        }
      : {
          ...form,
          sourceCollectionIds: form.sourceCollectionIds.filter((c) => c !== id),
        };
    if (skipped || !review) {
      onChange(next);
      return;
    }
    review({
      name,
      label: bundle ? 'Skip here' : 'Remove direct link',
      detail:
        (bundle
          ? `Skip this collection from ${bundle.name} in ${library.name} only. `
          : `Remove this direct link from ${library.name}. `) +
        (remaining.length ? `Still ${remaining.join(' · ')}.` : 'Other libraries stay unchanged.'),
      next,
    });
  };
  const context = bundle ? ` via ${bundle.name}` : '';
  return (
    <div
      className={`${classes.row} ${classes.member}`}
      data-dragging={
        (placement?.transfer.dragging?.kind === 'collection' &&
          placement.transfer.dragging.id === id) ||
        undefined
      }
    >
      {(review || bundle) && (
        <article
          className={classes.content}
          aria-label={name}
          {...placement?.transfer.source(
            {
              kind: 'collection',
              id,
            },
            draggable,
          )}
        >
          <IconGripVertical
            className={classes.grip}
            size={16}
            aria-hidden
          />
          <SourceArt
            covers={
              item?.coverUrl
                ? [
                    item.coverUrl,
                  ]
                : []
            }
          />
          <div className={classes.description}>
            <Text
              fw={600}
              size="sm"
            >
              {name}
            </Text>
            <Text
              size="xs"
              c="dimmed"
            >
              <span className={classes.fullDetail}>{detail()}</span>
              {placement && (
                <span
                  aria-hidden
                  className={classes.shortDetail}
                >
                  {detail(true)}
                </span>
              )}
            </Text>
          </div>
        </article>
      )}
      {active && placement && !skipped && item && (
        <Button
          data-shelf-action
          className={classes.place}
          size="compact-sm"
          variant="subtle"
          color={position === undefined ? undefined : 'gray'}
          disabled={placement.disabled || full}
          leftSection={position === undefined ? <IconPlus size={15} /> : <IconCheck size={15} />}
          aria-label={
            position === undefined
              ? `Add ${name} as a shelf${context}`
              : `Show ${name} at shelf ${position + 1}${context}`
          }
          onClick={() =>
            position === undefined
              ? placement.add([
                  id,
                ])
              : placement.show(id, true)
          }
        >
          {position === undefined ? 'Shelf' : `Shelf ${position + 1}`}
        </Button>
      )}
      {!placement &&
        active &&
        item &&
        (existing?.has(id) ? (
          <Text
            size="xs"
            c="dimmed"
          >
            Already on Shelves
          </Text>
        ) : (
          <Checkbox
            className={classes.also}
            aria-label={`Also add ${name} as a shelf${context}`}
            label="Also add as a shelf"
            checked={!!shelf}
            onChange={() =>
              onChange({
                ...form,
                shelves: shelf
                  ? form.shelves.filter((s) => s !== shelf)
                  : [
                      ...form.shelves,
                      newShelf(item),
                    ],
              })
            }
          />
        ))}
      {skipped && (
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={remove}
          aria-label={`Restore ${name} in ${bundle?.name}`}
        >
          Restore
        </Button>
      )}
      {!review && bundle && !skipped && (
        <Button
          variant="subtle"
          size="compact-sm"
          aria-label={`Skip ${name} from ${bundle.name} here`}
          onClick={remove}
        >
          Skip here
        </Button>
      )}
      {review && (
        <Menu position="bottom-end">
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={`Options for ${name}${bundle ? ` in ${bundle.name}` : ''}`}
              id={bundle ? undefined : `linked-source-${id}`}
            >
              <IconDots size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              component={Link}
              to={`/collections/${id}`}
            >
              Edit shared collection
            </Menu.Item>
            {!skipped && (
              <Menu.Item
                color="red"
                onClick={remove}
              >
                {bundle ? `Skip from ${bundle.name} here` : 'Remove direct link'}
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      )}
    </div>
  );
}

function BundleRow({
  bundle,
  review,
  ...props
}: Props & {
  bundle: LibraryBundle;
  review: (edit: Edit) => void;
}) {
  const [open, toggle] = useState(false);
  const { form, onChange, byId, placement } = props;
  const covers = [
    ...new Set(bundle.collectionIds.flatMap((id) => byId.get(id)?.coverUrl ?? [])),
  ].slice(0, 3);
  const active = bundle.collectionIds.filter((id) => !bundle.skippedCollectionIds?.includes(id));
  const plan = placement?.planAddition(active);
  const next = {
    ...form,
    bundles: form.bundles.filter((b) => b.id !== bundle.id),
  };
  return (
    <li>
      <div
        className={classes.row}
        data-dragging={
          (placement?.transfer.dragging?.kind === 'bundle' &&
            placement.transfer.dragging.id === bundle.id) ||
          undefined
        }
      >
        <UnstyledButton
          className={`${classes.content} ${classes.expand}`}
          {...placement?.transfer.source(
            {
              kind: 'bundle',
              id: bundle.id,
              ids: plan?.missing ?? [],
            },
            !!plan?.allowed,
          )}
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          <IconGripVertical
            className={classes.grip}
            size={16}
            aria-hidden
          />
          <SourceArt
            bundle
            covers={covers}
          />
          <span className={classes.description}>
            <Text
              component="span"
              fw={600}
              size="sm"
            >
              {bundle.name}
            </Text>
            <Text
              component="span"
              size="xs"
              c="dimmed"
            >
              <IconLayersLinked
                size={14}
                aria-hidden
              />{' '}
              Bundle · {bundle.collectionIds.length}{' '}
              {bundle.collectionIds.length === 1 ? 'collection' : 'collections'}
              {active.length !== bundle.collectionIds.length &&
                ` · ${bundle.collectionIds.length - active.length} skipped here`}
            </Text>
          </span>
          {open ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
        </UnstyledButton>
        <Menu position="bottom-end">
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={`Options for ${bundle.name}`}
            >
              <IconDots size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              component={Link}
              to={`/collections?view=bundles&bundle=${bundle.id}`}
            >
              Edit shared bundle
            </Menu.Item>
            {placement && plan && (
              <Menu.Item
                leftSection={<IconBooks size={16} />}
                disabled={!plan.allowed}
                onClick={() => placement.add(plan.missing)}
              >
                {!active.length
                  ? 'All skipped here'
                  : plan.missing.length
                    ? 'Add all as shelves'
                    : 'All on Shelves'}
              </Menu.Item>
            )}
            <Menu.Item
              onClick={() =>
                onChange({
                  ...next,
                  sourceCollectionIds: [
                    ...new Set([
                      ...next.sourceCollectionIds,
                      ...active,
                    ]),
                  ],
                })
              }
            >
              Unpack as direct collections
            </Menu.Item>
            <Menu.Item
              color="red"
              onClick={() =>
                review({
                  name: bundle.name,
                  label: 'Stop following bundle',
                  detail:
                    'Remove this bundle from this library only. Collections supplied directly or through other bundles stay.',
                  next,
                })
              }
            >
              Stop following bundle
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      {open && (
        <div className={classes.members}>
          {bundle.collectionIds.map((id) => (
            <CollectionRow
              key={id}
              id={id}
              bundle={bundle}
              review={review}
              {...props}
            />
          ))}
        </div>
      )}
    </li>
  );
}

export function SourceCards(props: Props) {
  const { form } = props;
  const [edit, review] = useState<Edit>();
  return (
    <>
      <ul
        className={classes.list}
        aria-label="Library collections"
      >
        {form.bundles.map((bundle) => (
          <BundleRow
            key={bundle.id}
            bundle={bundle}
            review={review}
            {...props}
          />
        ))}
        {form.sourceCollectionIds.map((id) => (
          <li key={id}>
            <CollectionRow
              id={id}
              review={review}
              {...props}
            />
          </li>
        ))}
        {(
          [
            'includeAllTrackedGames',
            'includeAllTitles',
          ] as const
        ).map((id) => {
          const name = id === 'includeAllTrackedGames' ? 'All tracked games' : 'All titles';
          return (
            form[id] && (
              <li
                className={classes.row}
                key={id}
              >
                <SourceArt covers={[]} />
                <div className={classes.description}>
                  <Text
                    fw={600}
                    size="sm"
                  >
                    {name}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    Built-in collection · Games only
                  </Text>
                </div>
                <Button
                  variant="subtle"
                  color="gray"
                  size="compact-sm"
                  aria-label={`Remove ${name}`}
                  onClick={() =>
                    review({
                      name,
                      label: 'Remove collection',
                      detail: 'Games supplied through other collections stay.',
                      next: {
                        ...form,
                        [id]: false,
                      },
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            )
          );
        })}
      </ul>
      {edit && (
        <ReviewRemoval
          {...props}
          edit={edit}
          close={() => review(undefined)}
        />
      )}
    </>
  );
}
