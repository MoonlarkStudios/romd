import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  ScrollArea,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { listCollectionLibraryPlacements } from '@romd/admin-api-client';
import { IconSearch, IconUnlink } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  useAttachCollectionToLibraries,
  useSetLibraryAttachments,
} from '../../hooks/api/useLibraryExperience';
import { libraryManagementKeys, useLibraries } from '../../hooks/api/useLibraryManagement';
import { useLibraryPreviewStats } from '../../hooks/api/useLibraryPreview';
import { collectPages } from '../../utils/collectPages';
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
        if (response.error || !response.data) throw new Error('Could not load attached audiences.');
        return response.data;
      });
    },
  });
}

export function CollectionAudiences({
  collectionId,
  smart,
}: {
  collectionId: string;
  smart: boolean;
}) {
  const placements = useCollectionPlacements(collectionId);
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const active = params.get('library');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text fw={600}>Attached audiences</Text>
        <Badge color="teal">{placements.data?.length ?? '—'} libraries</Badge>
      </Group>
      <Text
        size="sm"
        c="dimmed"
      >
        Shelf edits show up immediately for games the audience can access. To use this collection to
        select games, open Sources in the library.
      </Text>
      {placements.isError ? (
        <Alert color="red">{placements.error.message}</Alert>
      ) : (
        placements.data?.map((p) => {
          const expanded = active === p.libraryId;
          const toggle = expanded ? 'Hide counts' : 'Check visibility';
          return (
            <Stack
              key={p.libraryId}
              gap="xs"
            >
              <Group
                justify="space-between"
                gap="xs"
              >
                <Group
                  gap="xs"
                  className={classes.rowContent}
                >
                  <Text
                    component={Link}
                    to={`/libraries/${p.libraryId}?tab=collections`}
                    size="sm"
                    className={classes.relationshipLink}
                  >
                    {p.name}
                  </Text>
                  {p.isFeatured && (
                    <Badge
                      color="gray"
                      size="xs"
                    >
                      Featured
                    </Badge>
                  )}
                </Group>
                <Group gap="xs">
                  <Button
                    {...workspaceActionProps}
                    variant={expanded ? 'subtle' : 'light'}
                    size="compact-sm"
                    aria-expanded={expanded}
                    aria-label={`${toggle} for ${p.name}`}
                    onClick={() => {
                      const next = selectAudience(params, expanded ? undefined : p.libraryId);
                      setParams(next, {
                        replace: true,
                        preventScrollReset: true,
                        state,
                      });
                    }}
                  >
                    {toggle}
                  </Button>
                  <DetachAudience
                    libraryId={p.libraryId}
                    name={p.name}
                    collectionId={collectionId}
                    busy={busy}
                    setBusy={setBusy}
                    setError={setError}
                  />
                </Group>
              </Group>
              {expanded && (
                <PlacementCount
                  libraryId={p.libraryId}
                  collectionId={collectionId}
                />
              )}
            </Stack>
          );
        })
      )}
      {placements.data?.length === 0 && (
        <Text
          c="dimmed"
          size="sm"
        >
          Not attached to an audience yet.
        </Text>
      )}
      {error && <Alert color="red">{error}</Alert>}
      <CollectionAttachmentPicker
        smart={smart}
        collectionId={collectionId}
        disabled={busy}
        onBusyChange={setBusy}
      />
    </Stack>
  );
}

export function CollectionAttachmentDialog({
  collectionId,
  smart,
  opened,
  onClose,
  onAttached,
}: {
  collectionId: string;
  smart: boolean;
  opened: boolean;
  onClose: () => void;
  onAttached: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Add collection to libraries"
      centered
    >
      <CollectionAttachmentPicker
        smart={smart}
        collectionId={collectionId}
        onBusyChange={setBusy}
        onAttached={(message) => {
          onAttached(message);
          onClose();
        }}
      />
    </Modal>
  );
}

function CollectionAttachmentPicker({
  collectionId,
  smart,
  disabled = false,
  onBusyChange,
  onAttached,
}: {
  collectionId: string;
  smart: boolean;
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
  onAttached?: (message: string) => void;
}) {
  const libraries = useLibraries(true, true);
  const placements = useCollectionPlacements(collectionId);
  const attach = useAttachCollectionToLibraries(collectionId, smart);
  const [approval, setApproval] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [failures, setFailures] = useState<
    {
      libraryId: string;
      message: string;
    }[]
  >([]);
  const [message, setMessage] = useState('');
  const options = (libraries.data ?? []).filter(
    (library) => !placements.data?.some((placement) => placement.libraryId === library.id),
  );
  const availableIds = selected.filter((id) => options.some((option) => option.id === id));
  const selectedKey = availableIds.join(',');
  const matching = options.filter((library) =>
    library.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );

  if (libraries.isError || placements.isError) {
    return (
      <Alert
        color="red"
        title="Could not load libraries"
      >
        <Button
          variant="subtle"
          onClick={() => {
            void libraries.refetch();
            void placements.refetch();
          }}
        >
          Try again
        </Button>
      </Alert>
    );
  }

  return (
    <Stack gap="sm">
      {libraries.isPending || placements.isPending ? (
        <Text
          size="sm"
          c="dimmed"
          role="status"
        >
          Loading libraries…
        </Text>
      ) : options.length === 0 ? (
        <Text
          size="sm"
          c="dimmed"
        >
          {libraries.data.length
            ? 'This collection is in every library.'
            : 'Create a library before adding this collection.'}
        </Text>
      ) : (
        <>
          {onAttached && (
            <Text
              size="sm"
              c="dimmed"
            >
              This adds a shelf to each library. Its audience sees only games they already have
              access to.
            </Text>
          )}
          <TextInput
            label="Find libraries"
            placeholder="Search by name"
            data-autofocus={onAttached ? true : undefined}
            disabled={disabled || attach.isPending}
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {matching.length ? (
            <ScrollArea.Autosize
              mah={224}
              type="auto"
            >
              <Stack
                gap="sm"
                p="xs"
                role="group"
                aria-label="Libraries to add"
              >
                {matching.map((library) => (
                  <Checkbox
                    key={library.id}
                    label={library.name}
                    description={!library.lastMaterializedAt ? 'Draft' : undefined}
                    disabled={disabled || attach.isPending}
                    checked={availableIds.includes(library.id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setApproval('');
                      setSelected((current) =>
                        checked
                          ? [
                              ...current,
                              library.id,
                            ]
                          : current.filter((id) => id !== library.id),
                      );
                    }}
                  />
                ))}
              </Stack>
            </ScrollArea.Autosize>
          ) : (
            <Text
              size="sm"
              c="dimmed"
            >
              No libraries match this search.
            </Text>
          )}
          {options.some(
            (library) =>
              availableIds.includes(library.id) && library.configuration?.inheritCollections,
          ) && (
            <Text
              size="sm"
              c="dimmed"
            >
              Adding this collection can preserve the current shelf order and featured settings even
              if the source library changes.
            </Text>
          )}
          {smart && availableIds.length > 0 && (
            <Checkbox
              label="Allow automatic shelf updates"
              description={`This shelf updates automatically for games people can already access. Home can change immediately in ${options
                .filter((o) => availableIds.includes(o.id))
                .map((o) => o.name)
                .join(', ')}.`}
              disabled={disabled || attach.isPending}
              checked={approval === selectedKey}
              onChange={(e) => setApproval(e.currentTarget.checked ? selectedKey : '')}
            />
          )}
          <Group justify="flex-end">
            <Button
              {...workspaceActionProps}
              disabled={
                disabled || availableIds.length === 0 || (smart && approval !== selectedKey)
              }
              loading={attach.isPending}
              onClick={async () => {
                setFailures([]);
                setMessage('');
                onBusyChange(true);
                try {
                  const failed = await attach.mutateAsync(availableIds);
                  const count = availableIds.length - failed.length;
                  setApproval('');
                  setSelected(failed.map(({ libraryId }) => libraryId));
                  setFailures(failed);
                  const confirmation = count
                    ? `Added to ${count} ${count === 1 ? 'library' : 'libraries'}.`
                    : '';
                  setMessage(confirmation);
                  if (!failed.length) onAttached?.(confirmation);
                } finally {
                  onBusyChange(false);
                }
              }}
            >
              {availableIds.length
                ? `Add to ${availableIds.length} ${availableIds.length === 1 ? 'library' : 'libraries'}`
                : 'Show as shelf'}
            </Button>
          </Group>
        </>
      )}
      {message && (
        <Text
          size="sm"
          role="status"
        >
          {message}
        </Text>
      )}
      {failures.length > 0 && (
        <Alert
          color="red"
          title="Some libraries could not be updated"
        >
          {failures.map(({ libraryId, message }) => (
            <Text
              key={libraryId}
              size="sm"
            >
              {libraries.data?.find(({ id }) => id === libraryId)?.name ?? libraryId} · {message}
            </Text>
          ))}
        </Alert>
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
            Live {row.liveCount} of {row.totalCount}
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

function DetachAudience({
  libraryId,
  name,
  collectionId,
  busy,
  setBusy,
  setError,
}: {
  libraryId: string;
  name: string;
  collectionId: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
}) {
  const save = useSetLibraryAttachments(libraryId);
  return (
    <ActionIcon
      variant="subtle"
      color="gray"
      aria-label={`Detach ${name}`}
      title={`Detach ${name}`}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          await save.mutateAsync({
            detach: collectionId,
          });
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not detach collection.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <IconUnlink size={17} />
    </ActionIcon>
  );
}
