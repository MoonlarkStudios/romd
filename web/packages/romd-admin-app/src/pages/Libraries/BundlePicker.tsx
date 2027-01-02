import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import {
  type CollectionSummary,
  getBundle,
  type Library,
  type LibraryBundle,
} from '@romd/admin-api-client';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconSearch,
} from '@tabler/icons-react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useDraft } from '../../components/Administration/DraftGuard';
import { useAuth } from '../../contexts/AuthContext';
import { useCollection } from '../../hooks/api/useCollectionManagement';
import { libraryManagementKeys } from '../../hooks/api/useLibraryManagement';
import { CollectionFormModal } from '../Collections/CollectionFormModal';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import { useBundle, useBundles } from '../Collections/useBundles';
import classes from './BundlePicker.module.css';
import { draftDelta, useDraftPreview } from './LibraryGames';
import { type LibraryFormState, toConfiguration } from './libraryForm';
import { CollectionRow, collectionGameCount, SourceArt, sourcePaths } from './SourceCards';
import { type Destination, recentDestinationsKey } from './singleGameSelection';

const builtIns = [
  {
    id: 'includeAllTrackedGames',
    name: 'All tracked games',
    description: 'Includes games you track later.',
  },
  {
    id: 'includeAllTitles',
    name: 'All titles',
    description:
      'Every catalog title, including future additions. Tracking and other audience limits still apply.',
  },
] as const;

type Choice = {
  kind: 'bundle' | 'collection' | 'builtIn';
  id: string;
  name: string;
  detail: string;
  cover?: string | null;
};
const key = (item: Choice) => `${item.kind}:${item.id}`;
function InspectBundle({ id }: { id: string }) {
  const bundle = useBundle(id);
  if (bundle.isPending)
    return (
      <Loader
        size="sm"
        aria-label="Loading bundle"
      />
    );
  if (bundle.isError)
    return (
      <Button
        variant="subtle"
        onClick={() => void bundle.refetch()}
      >
        Retry loading bundle
      </Button>
    );
  return (
    <Stack
      gap="xs"
      pb="sm"
      pl="xl"
    >
      {bundle.data.collections.map((item) => (
        <Text
          key={item.id}
          size="sm"
        >
          {item.name} · {collectionBehaviorLabel(item.behavior)} · {item.gameCount.toLocaleString()}{' '}
          games
        </Text>
      ))}
    </Stack>
  );
}

function InspectCollection({ id }: { id: string }) {
  const collection = useCollection(id);
  if (collection.isPending)
    return (
      <Loader
        size="sm"
        aria-label="Loading games"
      />
    );
  if (collection.isError)
    return (
      <Button
        variant="subtle"
        onClick={() => void collection.refetch()}
      >
        Retry loading games
      </Button>
    );
  const { items, nextCursor } = collection.data;
  return (
    <Stack
      pl="xl"
      pb="sm"
      gap="xs"
    >
      {items.length === 0 && (
        <Text
          size="sm"
          c="dimmed"
        >
          No games yet
        </Text>
      )}
      {items.slice(0, 6).map((game) => (
        <Text
          key={game.titleId}
          size="sm"
        >
          {game.titleName} · {game.systemKey.toUpperCase()}
        </Text>
      ))}
      {(items.length > 6 || nextCursor) && (
        <Button
          component={Link}
          to={`/collections/${id}`}
          variant="subtle"
          size="compact-sm"
          w="fit-content"
        >
          View collection
        </Button>
      )}
    </Stack>
  );
}

export function BundlePicker({
  library,
  form,
  byId,
  initialCollectionId,
  onClose,
  onAdd,
}: {
  library: Library;
  form: LibraryFormState;
  byId: Map<string, CollectionSummary>;
  initialCollectionId?: string;
  onClose: () => void;
  onAdd: (form: LibraryFormState) => void;
}) {
  const prefix = useId();
  const compact = useMediaQuery('(max-width: 38em)');
  const actor = useAuth().user?.id;
  const cache = useQueryClient();
  const [text, setText] = useState('');
  const [term] = useDebouncedValue(text.trim(), 200);
  const [limit, setLimit] = useState(32);
  const [inspect, setInspect] = useState<string>();
  const [creating, setCreating] = useState(false);
  const bundles = useBundles(term);
  const [chosen, choose] = useState<string[]>(() =>
    initialCollectionId && !form.sourceCollectionIds.includes(initialCollectionId)
      ? [
          `collection:${initialCollectionId}`,
        ]
      : [],
  );
  const [selectedOnly, setSelectedOnly] = useState(chosen.length > 0);
  const [skips, setSkips] = useState<Record<string, string[]>>({});
  const [placements, setPlacements] = useState(form.shelves);
  const [bundleNames, setBundleNames] = useState<Record<string, string>>({});
  useDraft(chosen.length > 0, 'Your selections have not been added to this draft yet.');
  const selectedBundles = chosen.filter((id) => id.startsWith('bundle:')).map((id) => id.slice(7));
  const details = useQueries({
    queries: selectedBundles.map((id) => ({
      queryKey: [
        ...libraryManagementKeys.all,
        'bundles',
        'detail',
        id,
      ],
      staleTime: 15_000,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const result = await getBundle({
          path: {
            bundleId: id,
          },
          signal,
        });
        if (result.error || !result.data) throw new Error('Could not load bundle.');
        return result.data;
      },
    })),
  });
  const additions: LibraryBundle[] = details.flatMap(({ data }) =>
    data
      ? [
          {
            id: data.id,
            name: data.name,
            version: data.revision,
            collectionIds: data.collections.map((item) => item.id),
            ...(skips[data.id]
              ? {
                  skippedCollectionIds: skips[data.id].filter((id) =>
                    data.collections.some((item) => item.id === id),
                  ),
                }
              : {}),
          },
        ]
      : [],
  );
  const selectedCollections = chosen
    .filter((id) => id.startsWith('collection:'))
    .map((id) => id.slice(11));
  // Only active candidate paths can change layout. Unchecking a candidate or skipping
  // its last member route must not leave an accidental shelf in the saved draft.
  const active = new Set([
    ...selectedCollections,
    ...additions.flatMap((b) =>
      b.collectionIds.filter(
        (id) =>
          !b.skippedCollectionIds?.includes(id) ||
          form.sourceCollectionIds.includes(id) ||
          sourcePaths(form, id).length > 0,
      ),
    ),
  ]);
  const originals = new Set(form.shelves.map((row) => row.collectionId));
  const shelves = [
    ...form.shelves,
    ...placements.filter((row) => active.has(row.collectionId) && !originals.has(row.collectionId)),
  ];
  const next = {
    ...form,
    shelves,
    sourceCollectionIds: [
      ...form.sourceCollectionIds,
      ...selectedCollections,
    ],
    bundles: [
      ...form.bundles,
      ...additions,
    ],
    includeAllTitles: form.includeAllTitles || chosen.includes('builtIn:includeAllTitles'),
    includeAllTrackedGames:
      form.includeAllTrackedGames || chosen.includes('builtIn:includeAllTrackedGames'),
  };
  const configure = (edit: LibraryFormState) => {
    setPlacements(edit.shelves);
    for (const bundle of edit.bundles) {
      if (additions.some((b) => b.id === bundle.id && b !== bundle)) {
        setSkips({
          ...skips,
          [bundle.id]: bundle.skippedCollectionIds ?? [],
        });
      }
    }
  };
  const distinct = new Set([
    ...next.sourceCollectionIds,
    ...next.bundles.flatMap((b) =>
      b.collectionIds.filter((id) => !b.skippedCollectionIds?.includes(id)),
    ),
    ...next.requiredCollectionIds,
    ...next.excludedCollectionIds,
  ]);
  const tooMany = distinct.size > 500 || next.bundles.length > 100 || shelves.length > 500;
  const missing = selectedCollections.some((id) => !byId.has(id));
  const blocked = details.find((item) => item.isError);
  const ready =
    chosen.length > 0 &&
    !missing &&
    !tooMany &&
    !blocked &&
    details.every((item) => item.isSuccess && !item.isFetching);
  const preview = useDraftPreview(library, toConfiguration(next), ready);
  const rowProps = {
    existing: originals,
    form: next,
    eligible: preview.data?.eligibleByCollection,
    library,
    byId,
    onChange: configure,
  };
  const waiting = text.trim() !== term;
  const matches = (value: string) => value.toLocaleLowerCase().includes(term.toLocaleLowerCase());
  const collectionChoice = (c: CollectionSummary): Choice => ({
    kind: 'collection',
    id: c.id,
    name: c.name,
    cover: c.coverUrl,
    detail: `${c.isSystem ? 'System' : collectionBehaviorLabel(c.behavior)} collection`,
  });
  const options: Choice[] = [
    ...(bundles.data?.pages.flatMap((page) => page.items) ?? []).map(
      (b): Choice => ({
        kind: 'bundle',
        id: b.id,
        name: b.name,
        detail: `Bundle · ${b.collectionCount} ${b.collectionCount === 1 ? 'collection' : 'collections'} · ${b.gameCount.toLocaleString()} distinct ${b.gameCount === 1 ? 'game' : 'games'}`,
      }),
    ),
    ...Array.from(byId.values())
      .filter((item) => matches(`${item.name} ${item.systemKey ?? ''}`))
      .map(collectionChoice),
    ...builtIns
      .filter((item) => matches(item.name))
      .map(
        (item): Choice => ({
          ...item,
          kind: 'builtIn',
          detail: `Built-in collection · ${item.description}`,
        }),
      ),
  ].sort((a, b) => a.name.localeCompare(b.name));
  // Recent links only rank current, available choices. Keep their positions
  // stable as picks are toggled, even when a new bundle contains one of them.
  const recent =
    !actor || term || selectedOnly
      ? []
      : (cache.getQueryData<Destination[]>(recentDestinationsKey(actor)) ?? [])
          .filter(
            (d) =>
              d.target === 'Collection' &&
              !d.readOnly &&
              !form.sourceCollectionIds.includes(d.id) &&
              !sourcePaths(form, d.id).length,
          )
          .flatMap((d) => options.filter((item) => item.kind === 'collection' && item.id === d.id));
  const ranked = recent.length
    ? [
        ...recent,
        ...options.filter((item) => !recent.includes(item)),
      ]
    : options;
  const results = selectedOnly
    ? chosen.map((id): Choice => {
        const item = options.find((item) => key(item) === id);
        if (item) return item;
        if (id.startsWith('bundle:'))
          return {
            kind: 'bundle',
            id: id.slice(7),
            name: bundleNames[id],
            detail: 'Bundle',
          };
        const builtIn = builtIns.find((b) => `builtIn:${b.id}` === id);
        if (builtIn)
          return {
            ...builtIn,
            kind: 'builtIn',
            detail: builtIn.description,
          };
        const c = byId.get(id.slice(11));
        return c
          ? collectionChoice(c)
          : {
              kind: 'collection',
              id: id.slice(11),
              name: 'Unavailable collection',
              detail: 'Collection',
            };
      })
    : ranked.slice(0, limit);
  const pending = !selectedOnly && (waiting || bundles.isPending);
  return (
    <Modal
      opened
      onClose={onClose}
      title={`Add to ${library.name}`}
      size="lg"
      fullScreen={compact}
      classNames={{
        content: classes.picker,
        body: classes.pickerFrame,
      }}
      radius="lg"
      centered
    >
      <Stack
        gap="sm"
        className={classes.pickerBody}
      >
        <TextInput
          data-autofocus
          type="search"
          value={text}
          leftSection={<IconSearch size={16} />}
          aria-label="Search collections and bundles"
          placeholder="Search collections and bundles"
          onChange={(e) => {
            setText(e.currentTarget.value);
            setSelectedOnly(false);
            setLimit(32);
          }}
        />
        <Group
          justify="space-between"
          gap="xs"
        >
          <Button
            variant="subtle"
            size="compact-sm"
            disabled={!chosen.length && !selectedOnly}
            onClick={() => setSelectedOnly(!selectedOnly)}
          >
            {selectedOnly ? 'Show all' : `${chosen.length} selected`}
          </Button>
          <Menu position="bottom-end">
            <Menu.Target>
              <Button
                size="compact-sm"
                variant="subtle"
                leftSection={<IconPlus size={15} />}
              >
                New collection…
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => setCreating(true)}>Start empty</Menu.Item>
              <Menu.Item
                component={Link}
                state={{
                  pickLibraryName: library.name,
                }}
                to="?tab=picks&from=sources&create=1"
                disabled={chosen.length > 0}
              >
                Filter the catalog…
              </Menu.Item>
              {chosen.length > 0 && (
                <Menu.Label>Add your selection before opening the catalog.</Menu.Label>
              )}
            </Menu.Dropdown>
          </Menu>
        </Group>
        {bundles.isError && (
          <Alert color="orange">
            Could not load bundles.{' '}
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => void bundles.refetch()}
            >
              Retry
            </Button>
          </Alert>
        )}
        <div className={classes.options}>
          {pending ? (
            <Loader
              size="sm"
              aria-label="Finding collections and bundles"
            />
          ) : !results.length ? (
            <Text
              c="dimmed"
              p="sm"
            >
              {selectedOnly ? 'No selections.' : 'No matching collections or bundles.'}
            </Text>
          ) : (
            <ul
              className={classes.list}
              aria-label="Collections and bundles"
            >
              {results.map((item, index) => {
                const id = key(item);
                const bundle = item.kind === 'bundle';
                const supplied = item.kind === 'collection' ? sourcePaths(next, item.id) : [];
                const locked = bundle
                  ? form.bundles.some((b) => b.id === item.id)
                  : item.kind === 'collection'
                    ? form.sourceCollectionIds.includes(item.id)
                    : item.id === 'includeAllTitles'
                      ? form.includeAllTitles
                      : form.includeAllTrackedGames;
                const checked = locked || chosen.includes(id);
                const detail = locked
                  ? 'In this library'
                  : supplied.length
                    ? `Also in ${supplied.join(' · ')}`
                    : '';
                const editing = checked && !locked;
                const Option = locked ? 'div' : 'label';
                const collection = item.kind === 'collection' ? byId.get(item.id) : undefined;
                const group =
                  recent.length && index === 0
                    ? 'Recent'
                    : recent.length && index === recent.length
                      ? 'Collections and bundles'
                      : undefined;
                const selectedBundle =
                  bundle && editing ? additions.find((b) => b.id === item.id) : undefined;
                const open = inspect === id;
                const members = bundle
                  ? next.bundles.find((b) => b.id === item.id)?.collectionIds
                  : undefined;
                const covers = members
                  ? [
                      ...new Set(members.flatMap((c) => byId.get(c)?.coverUrl ?? [])),
                    ]
                  : item.cover
                    ? [
                        item.cover,
                      ]
                    : [];
                return (
                  <li key={id}>
                    {group && (
                      <Text
                        className="romd-eyebrow"
                        px="md"
                        pt="sm"
                      >
                        {group}
                      </Text>
                    )}
                    <div
                      className={`${classes.row} ${classes.choice}`}
                      data-chosen={(!locked && checked) || undefined}
                    >
                      <Option
                        className={classes.option}
                        htmlFor={locked ? undefined : prefix + id}
                      >
                        {locked ? (
                          <IconCheck
                            size={20}
                            aria-hidden
                            className={classes.icon}
                          />
                        ) : (
                          <Checkbox
                            id={prefix + id}
                            checked={checked}
                            aria-label={item.name}
                            aria-describedby={`${prefix + id}-detail`}
                            onChange={() => {
                              if (bundle && !checked) setInspect(id);
                              if (bundle)
                                setBundleNames({
                                  ...bundleNames,
                                  [id]: item.name,
                                });
                              choose(
                                checked
                                  ? chosen.filter((c) => c !== id)
                                  : [
                                      ...chosen,
                                      id,
                                    ],
                              );
                            }}
                          />
                        )}
                        <SourceArt
                          bundle={bundle}
                          covers={covers}
                        />
                        <span className={classes.description}>
                          <Text
                            component="span"
                            size="sm"
                            fw={600}
                          >
                            {item.name}
                          </Text>
                          <Text
                            component="span"
                            c="dimmed"
                            id={`${prefix + id}-detail`}
                            size="xs"
                          >
                            {item.detail}
                            {collection &&
                              ` · ${collectionGameCount(collection, editing ? rowProps.eligible?.[item.id] : undefined)}`}
                            {detail && ` · ${detail}`}
                          </Text>
                        </span>
                      </Option>
                      {item.kind !== 'builtIn' && (
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={`${bundle && editing ? 'Configure' : 'Inspect'} ${item.name}`}
                          aria-expanded={open}
                          onClick={() => setInspect(open ? undefined : id)}
                        >
                          {open ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                        </ActionIcon>
                      )}
                    </div>
                    {editing && item.kind === 'collection' && (
                      <CollectionRow
                        {...rowProps}
                        id={item.id}
                      />
                    )}
                    {open &&
                      (selectedBundle ? (
                        <div className={classes.members}>
                          {selectedBundle.collectionIds.map((id) => (
                            <CollectionRow
                              key={id}
                              {...rowProps}
                              id={id}
                              bundle={selectedBundle}
                            />
                          ))}
                        </div>
                      ) : bundle ? (
                        <InspectBundle id={item.id} />
                      ) : (
                        <InspectCollection id={item.id} />
                      ))}
                  </li>
                );
              })}
            </ul>
          )}
          {!selectedOnly && (options.length > limit || bundles.hasNextPage) && (
            <Button
              variant="subtle"
              loading={bundles.isFetchingNextPage}
              onClick={() => {
                setLimit(limit + 32);
                if (bundles.hasNextPage) void bundles.fetchNextPage();
              }}
            >
              Show more
            </Button>
          )}
        </div>
        <div aria-live="polite">
          {tooMany ? (
            <Text
              c="orange"
              size="sm"
            >
              Choose up to 500 distinct collections, 100 bundles and 500 shelves.
            </Text>
          ) : missing ? (
            <Text
              c="orange"
              size="sm"
            >
              A selected collection is unavailable. Check your selection.
            </Text>
          ) : blocked ? (
            <Button
              variant="subtle"
              onClick={() => void blocked.refetch()}
            >
              Retry loading bundle
            </Button>
          ) : chosen.length === 0 ? (
            <Text
              c="dimmed"
              size="sm"
            >
              Collections add games. You can also give each collection a shelf.
            </Text>
          ) : preview.isError ? (
            <Alert color="orange">
              {preview.error.message}{' '}
              <Button
                variant="subtle"
                onClick={() => void preview.refetch()}
              >
                Retry
              </Button>
            </Alert>
          ) : preview.data ? (
            <Text
              size="sm"
              fw={550}
            >
              {(preview.data.removedCount > 0 ||
                preview.data.addedCount !== preview.data.matchingCount) &&
                `${draftDelta(preview.data)} · `}
              {preview.data.matchingCount.toLocaleString()} distinct{' '}
              {preview.data.matchingCount === 1 ? 'game' : 'games'} after limits
            </Text>
          ) : (
            <Text
              size="sm"
              c="dimmed"
            >
              Checking overlap and audience limits…
            </Text>
          )}
        </div>
        <Group justify="flex-end">
          <Button
            variant="default"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            disabled={!preview.data || !ready}
            onClick={() => onAdd(next)}
          >
            {chosen.length ? `Add ${chosen.length} to draft` : 'Add to draft'}
          </Button>
        </Group>
      </Stack>
      {creating && (
        <CollectionFormModal
          opened
          collection={null}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            choose([
              ...chosen,
              `collection:${id}`,
            ]);
            setSelectedOnly(true);
          }}
        />
      )}
    </Modal>
  );
}
