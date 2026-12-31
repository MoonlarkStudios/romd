import { Alert, Button, Group, Modal, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { listCollectionLibraryPlacements } from '@romd/admin-api-client';
import { IconChevronRight, IconPlus, IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { libraryManagementKeys, useLibraries } from '../../hooks/api/useLibraryManagement';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import { collectPages } from '../../utils/collectPages';
import { collectionRole } from './CollectionImpact';
import classes from './Collections.module.css';
import { selectAudience, shelfPreview } from './collectionNavigation';

export function useCollectionPlacements(collectionId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: [
      ...libraryManagementKeys.all,
      'collection-placements',
      collectionId,
    ],
    queryFn: async () => {
      return collectPages(async (cursor) => {
        const response = await listCollectionLibraryPlacements({
          path: {
            collectionId,
          },
          query: {
            cursor,
            limit: 100,
          },
        });
        if (response.error || !response.data)
          throw new Error('Could not load the libraries using this collection.');
        return response.data;
      });
    },
  });
}

function UseInLibrary({ collectionId, close }: { collectionId: string; close: () => void }) {
  const libraries = useLibraries(true, true);
  const [search, setSearch] = useState('');
  const choices = libraries.data?.filter((l) =>
    l.name.toLowerCase().includes(search.toLowerCase().trim()),
  );
  return (
    <Modal
      opened
      title="Use in library"
      onClose={close}
      centered
    >
      <Stack gap="sm">
        <Text
          size="sm"
          c="dimmed"
        >
          Choose a library to review access and display in its draft.
        </Text>
        <TextInput
          aria-label="Find a library"
          placeholder="Find a library"
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          data-autofocus
        />
        {libraries.isError ? (
          <Alert color="red">
            Could not load libraries.{' '}
            <Button
              variant="subtle"
              onClick={() => libraries.refetch()}
            >
              Retry
            </Button>
          </Alert>
        ) : libraries.isPending ? (
          <Text role="status">Loading libraries…</Text>
        ) : (
          <ScrollArea.Autosize mah="45vh">
            {choices?.map((library) => {
              const hasSource = collectionRole(library, collectionId);
              return (
                <Button
                  key={library.id}
                  component={Link}
                  variant="subtle"
                  fullWidth
                  justify="space-between"
                  to={`/libraries/${library.id}?tab=sources${hasSource ? '' : `&addCollection=${collectionId}`}`}
                  rightSection={hasSource ? 'Edit library' : <IconChevronRight size={15} />}
                >
                  {library.name}
                </Button>
              );
            })}
            {!choices?.length && (
              <Text
                size="sm"
                c="dimmed"
              >
                No matching libraries.
              </Text>
            )}
          </ScrollArea.Autosize>
        )}
        <Button
          {...workspaceActionProps}
          component={Link}
          to={`/libraries?new=1&collection=${collectionId}`}
          variant="light"
          leftSection={<IconPlus size={16} />}
        >
          New library…
        </Button>
      </Stack>
    </Modal>
  );
}

export function CollectionAudiences({ collectionId }: { collectionId: string }) {
  const placements = useCollectionPlacements(collectionId);
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const active = params.get('library');
  const [adding, setAdding] = useState(false);
  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Text
          c="dimmed"
          size="sm"
        >
          Access and display change when each library publishes.
        </Text>
        <Button
          {...workspaceActionProps}
          leftSection={<IconPlus size={16} />}
          onClick={() => setAdding(true)}
        >
          Use in library…
        </Button>
      </Group>
      {adding && (
        <UseInLibrary
          collectionId={collectionId}
          close={() => setAdding(false)}
        />
      )}
      {placements.isError ? (
        <Alert color="red">
          {placements.error.message}{' '}
          <Button
            variant="subtle"
            onClick={() => placements.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : placements.isPending ? (
        <Text role="status">Checking libraries…</Text>
      ) : !placements.data.length ? (
        <Text size="sm">No libraries use this collection yet.</Text>
      ) : (
        <ul className={classes.list}>
          {placements.data.map((p) => {
            const expanded = active === p.libraryId;
            const toggle = expanded ? 'Hide counts' : 'Check visibility';
            const access = p.direct || !!p.bundleNames?.length;
            const paths = [
              ...(p.direct
                ? [
                    'Direct',
                  ]
                : []),
              ...(p.bundleNames ?? []).map((name) => `Via ${name}`),
            ];
            const draft = p.hasShelf
              ? p.isFeatured
                ? 'Featured on Home'
                : 'Browsable shelf'
              : access
                ? 'Games only'
                : 'No shelf';
            const live = p.publishedShelf
              ? p.publishedFeatured
                ? 'Featured on Home'
                : 'Browsable shelf'
              : 'No shelf';
            return (
              <li
                className={classes.usageRow}
                key={p.libraryId}
              >
                <div className={classes.usageBody}>
                  <div className={classes.rowContent}>
                    <Text
                      component={Link}
                      fw={600}
                      size="sm"
                      to={`/libraries/${p.libraryId}?tab=sources`}
                    >
                      {p.name}
                    </Text>
                    {p.pendingChanges && (
                      <Text
                        size="xs"
                        c="dimmed"
                      >
                        Unpublished changes
                      </Text>
                    )}
                  </div>
                  <div className={classes.rowContent}>
                    <Text size="sm">
                      {access ? 'Supplies games' : p.hasShelf ? 'Shelf only' : 'Removed from draft'}
                    </Text>
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {access ? paths.join(' · ') : 'No access granted'}
                    </Text>
                  </div>
                  <div className={classes.rowContent}>
                    <Text size="sm">{draft}</Text>
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      Live · {p.liveVisibleCount?.toLocaleString() ?? '—'} visible
                      {live !== draft && p.publishedShelf ? ` · ${live}` : ''}
                    </Text>
                  </div>
                  <Group gap="xs">
                    {p.hasShelf ? (
                      <Button
                        size="compact-sm"
                        variant="light"
                        {...workspaceActionProps}
                        aria-label={`${toggle} for ${p.name}`}
                        aria-expanded={expanded}
                        onClick={() =>
                          setParams(selectAudience(params, expanded ? undefined : p.libraryId), {
                            replace: true,
                            preventScrollReset: true,
                            state,
                          })
                        }
                      >
                        {toggle}
                      </Button>
                    ) : p.publishedShelf ? (
                      <Button
                        size="compact-sm"
                        component={Link}
                        state={state}
                        to={`?${shelfPreview(params, collectionId, p.libraryId, 'Live')}`}
                        variant="light"
                      >
                        View Live
                      </Button>
                    ) : null}
                    <Button
                      variant="subtle"
                      component={Link}
                      size="compact-sm"
                      aria-label={`Edit ${p.name}`}
                      to={`/libraries/${p.libraryId}?tab=sources`}
                    >
                      Edit library
                    </Button>
                  </Group>
                </div>
                {expanded && p.hasShelf && (
                  <PlacementCount
                    libraryId={p.libraryId}
                    collectionId={collectionId}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Stack>
  );
}

function PlacementCount({ libraryId, collectionId }: { libraryId: string; collectionId: string }) {
  const stats = useLibraryPreviewStats(libraryId);
  const [params] = useSearchParams();
  const { state } = useLocation();
  const row = stats.data?.collections.find((shelf) => shelf.collectionId === collectionId);
  const preview = (mode: 'Draft' | 'Live') =>
    `?${shelfPreview(params, collectionId, libraryId, mode)}`;

  if (stats.isPending || stats.restarting)
    return (
      <Text
        role="status"
        size="sm"
        c="dimmed"
      >
        Calculating visibility…
      </Text>
    );
  if (stats.isError || !row || row.draftCount === null)
    return (
      <Alert
        color="yellow"
        title="Draft counts unavailable"
      >
        {stats.error?.message ?? 'Check whether this collection is still attached.'}
        <Group
          gap="xs"
          mt="xs"
        >
          <Button
            {...workspaceActionProps}
            variant="light"
            size="compact-sm"
            onClick={stats.refresh}
          >
            Retry
          </Button>
          <Button
            component={Link}
            {...workspaceActionProps}
            variant="subtle"
            size="compact-sm"
            to={preview('Live')}
            state={state}
          >
            Check live
          </Button>
        </Group>
      </Alert>
    );

  return (
    <Stack
      gap="xs"
      role="status"
    >
      <Group gap="xs">
        <Button
          component={Link}
          {...workspaceActionProps}
          variant="light"
          size="compact-sm"
          to={preview('Draft')}
          state={state}
        >
          Draft {row.draftCount} of {row.totalCount}
        </Button>
        {row.liveCount === null ? (
          <Text
            size="sm"
            c="dimmed"
          >
            Live not published
          </Text>
        ) : (
          <Button
            component={Link}
            {...workspaceActionProps}
            variant="subtle"
            size="compact-sm"
            to={preview('Live')}
            state={state}
          >
            Live {row.liveCount} visible
          </Button>
        )}
      </Group>
      {row.draftCount === 0 && (
        <Text
          size="sm"
          c="dimmed"
        >
          This shelf will be omitted from the draft audience.
        </Text>
      )}
    </Stack>
  );
}
