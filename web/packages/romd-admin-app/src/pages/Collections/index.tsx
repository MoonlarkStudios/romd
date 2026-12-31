import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPackages, IconPlus, IconSearch, IconStack2 } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { DraftGuardProvider } from '../../components/Administration/DraftGuard';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { useLibraries } from '../../hooks/api/useLibraryManagement';
import { usePermissions } from '../../hooks/usePermissions';
import { BundleDirectory, CollectionViews } from './BundleDirectory';
import { BundleEditor } from './BundleEditor';
import { CollectionFormModal } from './CollectionFormModal';
import { collectionRole } from './CollectionImpact';
import classes from './Collections.module.css';
import { collectionBehaviorLabel } from './collectionBehavior';
import { collectionDirectory, collectionTab } from './collectionNavigation';

export function Collections() {
  const { canManageUsers } = usePermissions();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const bundles = canManageUsers && params.get('view') === 'bundles';
  const bundleId = bundles ? (params.get('bundle') ?? undefined) : undefined;
  function closeBundle(saved: boolean) {
    setCreating(false);
    if (saved) setSelected([]);
    if (bundleId || saved) {
      const next =
        bundles && !saved
          ? new URLSearchParams(params)
          : new URLSearchParams({
              view: 'bundles',
            });
      next.delete('bundle');
      setParams(next, {
        replace: true,
        preventScrollReset: true,
      });
    }
  }
  return (
    <DraftGuardProvider>
      {bundles ? (
        <div className={classes.page}>
          <Group
            className={classes.header}
            justify="space-between"
          >
            <Title
              order={1}
              className={classes.heading}
            >
              Collections
            </Title>
            <Button
              {...workspaceActionProps}
              leftSection={<IconPlus size={17} />}
              onClick={() => setCreating(true)}
            >
              New bundle
            </Button>
          </Group>
          <CollectionViews bundles />
          <BundleDirectory />
        </div>
      ) : (
        <CollectionList
          selected={selected}
          setSelected={setSelected}
          onBundle={() => setCreating(true)}
        />
      )}
      {canManageUsers && (creating || bundleId) && (
        <BundleEditor
          key={bundleId}
          bundleId={bundleId}
          initialIds={bundles ? undefined : selected}
          onClose={() => closeBundle(false)}
          onSaved={() => closeBundle(true)}
        />
      )}
    </DraftGuardProvider>
  );
}

function CollectionList({
  selected,
  setSelected,
  onBundle,
}: {
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  onBundle: () => void;
}) {
  const { canUploadRoms, canManageUsers } = usePermissions();
  const query = useCollections();
  const libraries = useLibraries(canManageUsers, true);
  const [params, setParams] = useSearchParams();
  const { search, suffix } = collectionDirectory(params);
  const { state } = useLocation();
  const origin = state?.collectionId;
  const returnRow = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (origin && query.isSuccess) returnRow.current?.focus();
  }, [
    origin,
    query.isSuccess,
  ]);
  const navigate = useNavigate();
  function setSearch(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set('q', value);
    else next.delete('q');
    setParams(next, {
      replace: true,
      preventScrollReset: true,
    });
  }
  const [opened, setOpened] = useState(false);
  if (params.get('collection'))
    return (
      <Navigate
        replace
        to={`/collections/${params.get('collection')}${suffix}`}
      />
    );
  const filtered = (query.data ?? []).filter((c) =>
    `${c.name} ${c.description ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const associationsAvailable =
    libraries.isSuccess && libraries.data.every((l) => l.collectionIds != null);
  return (
    <div className={classes.page}>
      <Group
        className={classes.header}
        justify="space-between"
      >
        <Group gap="xs">
          <Title
            order={1}
            className={classes.heading}
          >
            Collections
          </Title>
          <CurationHelp concept="Collections" />
        </Group>
        <Group gap="xs">
          {canManageUsers && selected.length > 0 && (
            <>
              <Button
                variant="subtle"
                onClick={() => setSelected([])}
              >
                Clear selection
              </Button>
              <Button
                {...workspaceActionProps}
                variant="light"
                leftSection={<IconPackages size={16} />}
                onClick={onBundle}
              >
                Create bundle
              </Button>
              <Button
                {...workspaceActionProps}
                component={Link}
                to="/libraries"
                state={{
                  buildFromCollections: selected,
                }}
              >
                Build library from {selected.length}
              </Button>
            </>
          )}
          {canUploadRoms && (
            <Button
              {...workspaceActionProps}
              leftSection={<IconPlus size={17} />}
              onClick={() => setOpened(true)}
            >
              New collection
            </Button>
          )}
        </Group>
      </Group>
      {canManageUsers && <CollectionViews bundles={false} />}
      <Group
        justify="space-between"
        mt={canManageUsers ? 'md' : undefined}
        mb="md"
      >
        <Text
          size="sm"
          c="dimmed"
        >
          {query.isSuccess
            ? `${filtered.length} ${filtered.length === 1 ? 'collection' : 'collections'}`
            : 'Collections'}
        </Text>
        <TextInput
          aria-label="Find a collection"
          placeholder="Find a collection"
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          leftSection={<IconSearch size={16} />}
        />
      </Group>
      {canManageUsers && query.isSuccess && query.data.length > 0 && (
        <Text
          size="sm"
          c="dimmed"
          mb="sm"
          aria-live="polite"
        >
          {selected.length >= 500
            ? 'You can choose up to 500 collections.'
            : 'Select collections to create a bundle or build a library. Overlapping games count once.'}
        </Text>
      )}
      {query.isError ? (
        <Alert color="red">
          Could not load collections.{' '}
          <Button
            variant="subtle"
            onClick={() => query.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : query.isPending ? (
        <Stack>
          {[
            1,
            2,
            3,
          ].map((id) => (
            <Skeleton
              key={id}
              h={80}
            />
          ))}
        </Stack>
      ) : filtered.length === 0 ? (
        <Stack
          py="xl"
          align="flex-start"
        >
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            {search ? 'No matching collections' : 'No collections yet'}
          </Title>
          {search && (
            <Button
              variant="subtle"
              onClick={() => setSearch('')}
            >
              Clear search
            </Button>
          )}
        </Stack>
      ) : (
        <ul className={classes.list}>
          {filtered.map((collection) => {
            const placements = (libraries.data ?? []).filter((l) =>
              l.collectionIds?.includes(collection.id),
            );
            const sources = (libraries.data ?? []).filter((l) => collectionRole(l, collection.id));
            const checked = selected.includes(collection.id);
            const count = Number(collection.itemCount ?? 0);
            return (
              <li
                key={collection.id}
                className={classes.listRow}
              >
                {canManageUsers && (
                  <Checkbox
                    checked={checked}
                    aria-label={`Select ${collection.name} for a library or bundle`}
                    disabled={!checked && selected.length >= 500}
                    onChange={() =>
                      setSelected((ids) =>
                        checked
                          ? ids.filter((id) => id !== collection.id)
                          : [
                              ...ids,
                              collection.id,
                            ],
                      )
                    }
                  />
                )}
                <Link
                  ref={collection.id === origin ? returnRow : undefined}
                  to={`/collections/${collection.id}${suffix}`}
                  className={classes.collectionLink}
                >
                  {collection.coverUrl ? (
                    <img
                      src={collection.coverUrl}
                      alt=""
                      className={classes.art}
                    />
                  ) : (
                    <span className={classes.art}>
                      <IconStack2 size={22} />
                    </span>
                  )}
                  <div className={classes.rowContent}>
                    <Group gap="xs">
                      <Text
                        fw={600}
                        size="sm"
                      >
                        {collection.name}
                      </Text>
                      {!collection.isSystem && (
                        <Badge
                          color="teal"
                          size="xs"
                          variant="light"
                        >
                          {collectionBehaviorLabel(collection.behavior)}
                        </Badge>
                      )}
                      {collection.isSystem && (
                        <Badge
                          color="gray"
                          size="xs"
                        >
                          System
                        </Badge>
                      )}
                    </Group>
                    {collection.description && (
                      <Text
                        size="sm"
                        c="dimmed"
                        lineClamp={2}
                      >
                        {collection.description}
                      </Text>
                    )}
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {count.toLocaleString()} {count === 1 ? 'title' : 'titles'}
                      {!collection.coverUrl ? ' · No artwork' : ''}
                      {!!collection.ruleCount &&
                        ` · ${collection.ruleCount} ${collection.ruleCount === 1 ? 'rule' : 'rules'}`}
                      {collection.behavior === 'Smart'
                        ? collection.refreshState === 'Failed'
                          ? ' · Refresh failed'
                          : collection.refreshState === 'Pending'
                            ? ' · Waiting for refresh'
                            : ' · Automatic updates on'
                        : !!collection.ruleCount &&
                          !(collection.pendingAddCount || collection.pendingRemoveCount) &&
                          ' · Up to date'}
                    </Text>
                  </div>
                </Link>
                {canManageUsers && !collection.isSystem && (
                  <Group gap="xs">
                    <Button
                      component={Link}
                      {...workspaceActionProps}
                      size="compact-sm"
                      variant="subtle"
                      aria-label={`Manage rules for ${collection.name}`}
                      to={`/collections/${collection.id}?${collectionTab(params, 'selection')}`}
                    >
                      {collection.refreshState === 'Failed' ? 'Review refresh' : 'Rules'}
                    </Button>
                    {collection.behavior !== 'Smart' &&
                      !!(collection.pendingAddCount || collection.pendingRemoveCount) && (
                        <Button
                          component={Link}
                          variant="light"
                          color="orange"
                          size="compact-sm"
                          aria-label={`Review updates for ${collection.name}`}
                          to={`/collections/${collection.id}?${collectionTab(params, 'selection')}&choice=Updates`}
                        >
                          {collection.pendingAddCount ?? 0} arriving ·{' '}
                          {collection.pendingRemoveCount ?? 0} leaving
                        </Button>
                      )}
                    <Button
                      component={Link}
                      size="compact-sm"
                      variant="light"
                      aria-label={`Add games to ${collection.name}`}
                      to={`/collections/${collection.id}?${collectionTab(params, 'picks')}&from=directory`}
                    >
                      Add games
                    </Button>
                  </Group>
                )}
                {canManageUsers && (
                  <div className={classes.placements}>
                    {libraries.isError ? (
                      <Button
                        variant="subtle"
                        size="compact-xs"
                        onClick={() => libraries.refetch()}
                      >
                        Retry library associations
                      </Button>
                    ) : !associationsAvailable ? (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        {libraries.isPending
                          ? 'Loading libraries...'
                          : 'Library associations unavailable'}
                      </Text>
                    ) : placements.length || sources.length ? (
                      <Stack gap={4}>
                        {[
                          {
                            label: 'Supplies games to',
                            tab: 'sources',
                            links: sources.filter(
                              (l) => collectionRole(l, collection.id) === 'Includes',
                            ),
                          },
                          {
                            label: 'Required by',
                            tab: 'sources',
                            links: sources.filter(
                              (l) => collectionRole(l, collection.id) === 'Requires',
                            ),
                          },
                          {
                            label: 'Excluded by',
                            tab: 'sources',
                            links: sources.filter(
                              (l) => collectionRole(l, collection.id) === 'Excludes',
                            ),
                          },
                          {
                            label: 'Shown as a shelf in',
                            tab: 'collections',
                            links: placements,
                          },
                        ].map(
                          ({ label, tab, links }) =>
                            links.length > 0 && (
                              <Group
                                key={label}
                                gap="xs"
                              >
                                <Text
                                  size="xs"
                                  c="dimmed"
                                >
                                  {label}
                                </Text>
                                {links.map((library) => (
                                  <Text
                                    key={library.id}
                                    component={Link}
                                    to={`/libraries/${library.id}?tab=${tab}`}
                                    size="xs"
                                    className={classes.relationshipLink}
                                  >
                                    {library.name}
                                  </Text>
                                ))}
                              </Group>
                            ),
                        )}
                      </Stack>
                    ) : (
                      <Text
                        component={Link}
                        to={`/collections/${collection.id}?${collectionTab(params, 'audiences')}`}
                        size="xs"
                        className={classes.relationshipLink}
                      >
                        Not used in a library
                      </Text>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CollectionFormModal
        opened={opened}
        onClose={() => setOpened(false)}
        collection={null}
        onSaved={(id) => navigate(`/collections/${id}?${collectionTab(params, 'build')}`)}
      />
    </div>
  );
}
