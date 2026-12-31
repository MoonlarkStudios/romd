import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  NativeSelect,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import type { CollectionSummary, Library, LibraryBundle } from '@romd/admin-api-client';
import {
  IconBooks,
  IconChevronDown,
  IconChevronRight,
  IconDeviceGamepad2,
  IconDots,
  IconLayersLinked,
  IconStack2,
  IconStarFilled,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import classes from './BundlePicker.module.css';
import { draftDelta, useDraftPreview } from './LibraryGames';
import { type LibraryFormState, toConfiguration } from './libraryForm';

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
            label={lost.length === 1 ? 'Keep the shelf' : 'Keep all ' + lost.length + ' shelves'}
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
  id,
  bundle,
}: Props & {
  review?: (edit: Edit) => void;
  id: string;
  bundle?: LibraryBundle;
}) {
  const item = byId.get(id);
  const name = item?.name ?? 'Unavailable collection';
  const shelf = form.shelves.find((s) => s.collectionId === id);
  const display = shelf?.isFeatured ? 'featured' : shelf ? 'shelf' : 'games';
  const skipped = bundle?.skippedCollectionIds?.includes(id);
  const remaining = [
    ...(bundle && form.sourceCollectionIds.includes(id)
      ? [
          'added directly',
        ]
      : []),
    ...sourcePaths(form, id, bundle?.id).map((b) => 'in ' + b),
  ];
  const active = !skipped || remaining.length > 0;
  const kind = item?.isSystem ? 'System' : collectionBehaviorLabel(item?.behavior);
  const total = (item?.itemCount ?? 0).toLocaleString();
  const detail = [
    skipped ? 'Skipped here' : kind,
    active &&
      item &&
      (eligible?.[id] != null
        ? `${eligible[id].toLocaleString()} of ${total} eligible`
        : `${total} ${item.itemCount === 1 ? 'game' : 'games'}`),
    remaining.length > 0 && (skipped ? 'Still ' : 'Also ') + remaining.join(' · '),
  ]
    .filter(Boolean)
    .join(' · ');
  const updateDisplay = (value: string) => {
    const placement = {
      collectionId: id,
      isFeatured: value === 'featured',
      confirmSmart: item?.behavior === 'Smart',
    };
    const shelves =
      value === 'games'
        ? form.shelves.filter((s) => s !== shelf)
        : shelf
          ? form.shelves.map((s) => (s === shelf ? placement : s))
          : [
              ...form.shelves,
              placement,
            ];
    onChange({
      ...form,
      shelves,
    });
  };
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
        (remaining.length
          ? 'Still ' + remaining.join(' · ') + '.'
          : 'Other libraries stay unchanged.'),
      next,
    });
  };
  const Action =
    display === 'games' ? IconDeviceGamepad2 : display === 'shelf' ? IconBooks : IconStarFilled;
  return (
    <div className={classes.row + ' ' + classes.member}>
      {!review && !bundle ? (
        <Text
          size="xs"
          c="dimmed"
          className={classes.description}
        >
          Display in {library.name}
        </Text>
      ) : (
        <div className={classes.content}>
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
              {detail}
            </Text>
          </div>
        </div>
      )}
      {active && (
        <NativeSelect
          className={classes.display}
          classNames={{
            input: classes.displayInput,
          }}
          data-display={display}
          size="sm"
          aria-label={`${name} display in ${library.name}${bundle ? ' via ' + bundle.name : ''}`}
          value={display}
          onChange={(event) => updateDisplay(event.currentTarget.value)}
          leftSection={
            <Action
              size={16}
              className={display === 'featured' ? classes.icon : undefined}
            />
          }
          data={[
            {
              label: 'Games only',
              value: 'games',
            },
            {
              label: 'Browsable shelf',
              value: 'shelf',
            },
            {
              label: 'Featured on Home',
              value: 'featured',
            },
          ]}
        />
      )}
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
              aria-label={`Options for ${name}${bundle ? ' in ' + bundle.name : ''}`}
              id={bundle ? undefined : 'linked-source-' + id}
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
  const { form, onChange, byId } = props;
  const covers = [
    ...new Set(bundle.collectionIds.flatMap((id) => byId.get(id)?.coverUrl ?? [])),
  ].slice(0, 3);
  const active = bundle.collectionIds.filter((id) => !bundle.skippedCollectionIds?.includes(id));
  const next = {
    ...form,
    bundles: form.bundles.filter((b) => b.id !== bundle.id),
  };
  return (
    <li>
      <div className={classes.row}>
        <UnstyledButton
          className={classes.content + ' ' + classes.expand}
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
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
                  aria-label={'Remove ' + name}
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
