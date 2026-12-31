import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { BundleDetail, LibraryBundle } from '@romd/admin-api-client';
import {
  IconChevronDown,
  IconChevronRight,
  IconLayersLinked,
  IconSearch,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import { useBundle, useBundles } from '../Collections/useBundles';
import classes from './BundlePicker.module.css';

type Props = {
  bundles: LibraryBundle[];
  onChange: (bundles: LibraryBundle[]) => void;
  onUnpack?: (bundle: LibraryBundle) => void;
};

function snapshot(detail: BundleDetail): LibraryBundle {
  return {
    id: detail.id,
    name: detail.name,
    version: detail.revision,
    collectionIds: detail.collections.map((c) => c.id),
  };
}

function LinkedBundle({
  bundle,
  remove,
  refresh,
  onUnpack,
}: {
  bundle: LibraryBundle;
  remove: () => void;
  refresh: (current: LibraryBundle) => void;
  onUnpack?: Props['onUnpack'];
}) {
  const [open, toggle] = useState(false);
  const { data: collections } = useCollections();
  const detail = useBundle(bundle.id);
  const current = detail.data;
  const changed = current && current.revision !== bundle.version;
  const covers = (collections ?? [])
    .filter((c) => bundle.collectionIds.includes(c.id) && c.coverUrl)
    .slice(0, 3);
  return (
    <section
      className={classes.link}
      aria-label={`${bundle.name} bundle`}
    >
      <UnstyledButton
        className={classes.row}
        type="button"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <span className={classes.stack}>
          {covers.length ? (
            covers.map((c) => (
              <img
                key={c.id}
                src={c.coverUrl ?? undefined}
                alt=""
                loading="lazy"
              />
            ))
          ) : (
            <IconLayersLinked size={24} />
          )}
        </span>
        <div className={classes.description}>
          <Text
            fw={650}
            size="sm"
          >
            {bundle.name}
          </Text>
          <Text
            size="xs"
            c="dimmed"
          >
            {bundle.collectionIds.length} collections
            {current && !changed && ` · ${current.gameCount.toLocaleString()} distinct games`}
          </Text>
        </div>
        <Badge variant="light">Bundle</Badge>
        {open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
      </UnstyledButton>
      {changed && (
        <Alert color="orange">
          The shared bundle changed. Check its new lineup before saving.
          <Button
            size="compact-sm"
            type="button"
            variant="light"
            onClick={() => refresh(snapshot(current))}
          >
            Use updated bundle
          </Button>
        </Alert>
      )}
      {open && (
        <Stack
          gap="xs"
          mt="xs"
        >
          {detail.isPending && <Loader size="sm" />}
          {detail.isError && (
            <Text
              c="orange"
              size="sm"
            >
              Could not verify this bundle.{' '}
              <Button
                type="button"
                variant="subtle"
                size="compact-sm"
                onClick={() => detail.refetch()}
              >
                Retry
              </Button>
            </Text>
          )}
          {current?.collections.map((c) => (
            <Group
              key={c.id}
              gap="xs"
              justify="space-between"
            >
              <Text size="sm">{c.name}</Text>
              <Text
                size="xs"
                c="dimmed"
              >
                {collectionBehaviorLabel(c.behavior)} · {c.gameCount.toLocaleString()} games
              </Text>
            </Group>
          ))}
          <Text
            size="xs"
            c="dimmed"
          >
            Bundle edits update every linked draft. Removing this link keeps direct collections and
            shelf placements.
            {onUnpack && ' Unpack keeps the current collections as individual links.'}
          </Text>
          <Group gap="xs">
            <Button
              type="button"
              variant="default"
              size="compact-sm"
              onClick={remove}
            >
              Remove from this library
            </Button>
            {onUnpack && (
              <Button
                type="button"
                variant="default"
                size="compact-sm"
                disabled={!!changed || !current}
                onClick={() => onUnpack(bundle)}
              >
                Unpack
              </Button>
            )}
            {current && (
              <Button
                component={Link}
                to={`/collections?view=bundles&bundle=${bundle.id}`}
                size="compact-sm"
                variant="subtle"
              >
                Edit bundle · {current.libraries.length}{' '}
                {current.libraries.length === 1 ? 'library' : 'libraries'}
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </section>
  );
}

export function BundlePicker({ bundles, onChange, onUnpack }: Props) {
  const [open, toggle] = useState(false);
  const [text, setText] = useState('');
  const [term] = useDebouncedValue(text.trim(), 200);
  const [candidate, inspect] = useState<string>();
  const query = useBundles(term, open);
  const detail = useBundle(candidate);
  const selected = detail.data;
  const available =
    query.data?.pages
      .flatMap((p) => p.items)
      .filter((b) => !bundles.some((item) => item.id === b.id)) ?? [];
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text
          fw={600}
          size="sm"
        >
          Bundles · {bundles.length} linked
        </Text>
        <Button
          type="button"
          variant="subtle"
          size="compact-sm"
          aria-expanded={open}
          onClick={() => {
            toggle(!open);
            inspect(undefined);
          }}
        >
          {open ? 'Done choosing bundles' : 'Add bundle'}
        </Button>
      </Group>
      {open && (
        <Stack
          gap="xs"
          className={classes.link}
        >
          {!candidate ? (
            <>
              <TextInput
                type="search"
                leftSection={<IconSearch size={16} />}
                placeholder="Find a bundle"
                aria-label="Find a bundle"
                value={text}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                onChange={(e) => setText(e.currentTarget.value)}
              />
              {query.isPending ? (
                <Loader size="sm" />
              ) : query.isError ? (
                <Button
                  type="button"
                  variant="light"
                  onClick={() => query.refetch()}
                >
                  Retry loading bundles
                </Button>
              ) : (
                <>
                  <div className={classes.options}>
                    {available.map((b) => (
                      <UnstyledButton
                        key={b.id}
                        className={classes.row}
                        type="button"
                        onClick={() => inspect(b.id)}
                      >
                        <IconLayersLinked size={19} />
                        <div className={classes.description}>
                          <Text
                            size="sm"
                            fw={600}
                          >
                            {b.name}
                          </Text>
                          <Text
                            size="xs"
                            c="dimmed"
                          >
                            {b.collectionCount} collections · {b.gameCount.toLocaleString()}{' '}
                            distinct games
                          </Text>
                        </div>
                        <IconChevronRight size={16} />
                      </UnstyledButton>
                    ))}
                    {query.hasNextPage ? (
                      <Button
                        size="compact-sm"
                        type="button"
                        loading={query.isFetchingNextPage}
                        variant="light"
                        onClick={() => query.fetchNextPage()}
                      >
                        More bundles
                      </Button>
                    ) : (
                      !available.length && (
                        <Text
                          size="sm"
                          c="dimmed"
                        >
                          No more matching bundles.
                        </Text>
                      )
                    )}
                  </div>
                  <Button
                    variant="subtle"
                    size="compact-sm"
                    component={Link}
                    to="/collections?view=bundles"
                  >
                    Manage bundles in Collections
                  </Button>
                </>
              )}
            </>
          ) : (
            <>
              {detail.isPending ? (
                <Loader size="sm" />
              ) : detail.isError ? (
                <Alert color="orange">Could not load the bundle.</Alert>
              ) : (
                selected && (
                  <>
                    <Text
                      size="sm"
                      fw={650}
                    >
                      {selected.name} · {selected.gameCount.toLocaleString()} distinct games
                    </Text>
                    <Text
                      size="sm"
                      className={classes.options}
                    >
                      {selected.collections.map((c) => c.name).join(' · ')}
                    </Text>
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      This draft will follow the shared lineup. Overlapping games count once.
                      Display and access limits stay local.
                    </Text>
                  </>
                )
              )}
              <Group>
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  onClick={() => inspect(undefined)}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  size="compact-sm"
                  disabled={!selected || detail.isError || detail.isFetching}
                  onClick={() => {
                    if (selected) {
                      onChange([
                        ...bundles,
                        snapshot(selected),
                      ]);
                      inspect(undefined);
                      toggle(false);
                      setText('');
                    }
                  }}
                >
                  Link bundle
                </Button>
              </Group>
            </>
          )}
        </Stack>
      )}
      {bundles.map((b) => (
        <LinkedBundle
          key={b.id}
          bundle={b}
          remove={() => onChange(bundles.filter((item) => item.id !== b.id))}
          refresh={(current) =>
            onChange(bundles.map((item) => (item.id === current.id ? current : item)))
          }
          onUnpack={onUnpack}
        />
      ))}
    </Stack>
  );
}
