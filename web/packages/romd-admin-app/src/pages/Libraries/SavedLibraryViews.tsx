import {
  ActionIcon,
  Alert,
  Button,
  Drawer,
  Group,
  Menu,
  Modal,
  Stack,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  deleteLibraryView,
  editLibraryView,
  getLibraryView,
  type LibraryViewDefinition,
  listLibraryViews,
  type SavedLibraryView,
  saveLibraryView,
} from '@romd/admin-api-client';
import { IconAlertTriangle, IconBookmark, IconBookmarkPlus, IconDots } from '@tabler/icons-react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { GENRES } from '../Catalog/CatalogFilters';
import classes from './LibraryBrowser.module.css';
import type { LibraryBrowserState } from './useLibraryBrowser';

type Dialog =
  | {
      mode: 'Save view';
    }
  | {
      mode: 'Rename view' | 'Delete view' | 'Update view' | 'Repair view';
      view: SavedLibraryView;
    };

function validateView(view: SavedLibraryView) {
  const { definition } = view;
  if (
    !definition ||
    definition.version !== 1 ||
    (definition.genre && !GENRES.includes(definition.genre))
  )
    return {
      ...view,
      repairReason: 'This view uses an unsupported filter.',
    };
  return view;
}

function matches(view: SavedLibraryView, current: LibraryViewDefinition) {
  const v = view.definition;
  return (
    !view.repairReason &&
    v &&
    v.order === current.order &&
    (v.query ?? '') === (current.query ?? '') &&
    (v.systemKey ?? '') === (current.systemKey ?? '') &&
    (v.genre ?? '') === (current.genre ?? '') &&
    (v.collectionId ?? '') === (current.collectionId ?? '') &&
    (v.completeness ?? 'All') === (current.completeness ?? 'All') &&
    (v.coverage ?? 'All') === (current.coverage ?? 'All')
  );
}

function describe(view: LibraryViewDefinition, shelf?: string) {
  return (
    [
      view.collectionId ? (shelf ?? 'Current shelf') : null,
      view.query && `“${view.query}”`,
      view.systemKey?.toUpperCase(),
      view.genre,
      view.completeness !== 'All' && view.completeness,
      view.coverage === 'Multiple'
        ? 'On multiple shelves'
        : view.coverage === 'Uncovered'
          ? 'Without a shelf'
          : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'All games'
  );
}

export function SavedLibraryViews({
  browser,
  actor,
  compact,
  shelf,
  onOpen,
}: {
  browser: LibraryBrowserState;
  actor: string;
  compact: boolean;
  shelf?: string;
  onOpen: (view: LibraryViewDefinition) => void;
}) {
  const { libraryId, definition } = browser;
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [name, setName] = useState('');
  const views = useInfiniteQuery({
    queryKey: [
      'library-views',
      actor,
      libraryId,
    ],
    // The browser briefly releases its page between filters. Keep the private index
    // across those transitions and always validate an individual view on open.
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
    enabled: !!browser.data?.publishedAt,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal, pageParam }) => {
      const { data, error } = await listLibraryViews({
        query: {
          libraryId,
          limit: 20,
          cursor: pageParam,
        },
        signal,
      });
      if (error || !data) throw new Error('Could not load views.');
      return data;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const pending = browser.pending || !browser.data?.publishedAt;
  function show(next: Dialog) {
    mutation.reset();
    setName('view' in next ? next.view.name : '');
    setDialog(next);
  }
  const open = useMutation({
    mutationFn: async (viewId: string) => {
      const { data, error } = await getLibraryView({
        path: {
          viewId,
        },
      });
      if (error || !data || data.libraryId !== libraryId) throw new Error('View unavailable');
      return data;
    },
  });
  const mutation = useMutation({
    mutationFn: async (input: Dialog) => {
      const body = {
        name: name.trim(),
      };
      if (input.mode === 'Save view') {
        const { error } = await saveLibraryView({
          body: {
            ...body,
            libraryId,
            definition,
          },
        });
        if (error) throw new Error(error.errorCode);
      } else {
        const options = {
          path: {
            viewId: input.view.id,
          },
          headers: {
            'If-Match': `"${input.view.revision}"`,
          },
        };
        const { error } =
          input.mode === 'Delete view'
            ? await deleteLibraryView(options)
            : await editLibraryView({
                ...options,
                body: {
                  ...body,
                  definition: input.mode === 'Rename view' ? undefined : definition,
                },
              });
        if (error) throw new Error(error.errorCode);
      }
    },
  });
  const usingFilters = dialog?.mode !== 'Rename view' && dialog?.mode !== 'Delete view';
  const list = (
    <>
      <Group
        justify="space-between"
        px={4}
        gap={2}
        mb={4}
        mt={compact ? 0 : 'lg'}
      >
        {!compact && (
          <Text
            size="sm"
            fw={650}
          >
            Saved views
          </Text>
        )}
        <Button
          variant="subtle"
          px={2}
          size={compact ? 'sm' : 'compact-xs'}
          leftSection={<IconBookmarkPlus size={15} />}
          disabled={pending}
          onClick={() =>
            show({
              mode: 'Save view',
            })
          }
        >
          Save view
        </Button>
      </Group>
      {(views.isError || open.isError) && (
        <Alert color="orange">
          Couldn’t open saved views.{' '}
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={() => {
              open.reset();
              void views.refetch();
            }}
          >
            Reload
          </Button>
        </Alert>
      )}
      {views.data?.pages
        .flatMap((page) => page.items.map(validateView))
        .map((view) => (
          <Group
            key={view.id}
            wrap="nowrap"
            gap={2}
          >
            <UnstyledButton
              className={classes.scope}
              aria-pressed={!!matches(view, definition)}
              disabled={pending}
              aria-disabled={open.isPending}
              onClick={() => {
                if (open.isPending) return;
                open.mutate(view.id, {
                  onSuccess: (raw) => {
                    const latest = validateView(raw);
                    if (latest.repairReason || !latest.definition) {
                      show({
                        mode: 'Repair view',
                        view: latest,
                      });
                      return;
                    }
                    setDrawer(false);
                    onOpen(latest.definition);
                  },
                  onError: () => void views.refetch(),
                });
              }}
            >
              {view.repairReason ? (
                <Tooltip label={view.repairReason}>
                  <IconAlertTriangle
                    aria-label="Needs repair"
                    size={16}
                  />
                </Tooltip>
              ) : (
                <IconBookmark size={16} />
              )}
              <span>{view.name}</span>
            </UnstyledButton>
            <Menu position="bottom-end">
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={`Manage ${view.name}`}
                >
                  <IconDots size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  onClick={() =>
                    show({
                      mode: 'Rename view',
                      view,
                    })
                  }
                >
                  Rename view
                </Menu.Item>
                <Menu.Item
                  disabled={pending}
                  onClick={() =>
                    show({
                      mode: view.repairReason ? 'Repair view' : 'Update view',
                      view,
                    })
                  }
                >
                  Use current filters
                </Menu.Item>
                <Menu.Item
                  color="red"
                  onClick={() =>
                    show({
                      mode: 'Delete view',
                      view,
                    })
                  }
                >
                  Delete view
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        ))}
      {views.hasNextPage && (
        <Button
          size="compact-xs"
          variant="subtle"
          loading={views.isFetchingNextPage}
          onClick={() => void views.fetchNextPage()}
        >
          More views
        </Button>
      )}
      {compact && views.data?.pages[0]?.items.length === 0 && (
        <Text
          size="sm"
          c="dimmed"
        >
          Save filters and sorting to find these games again.
        </Text>
      )}
    </>
  );
  return (
    <>
      {compact ? (
        <>
          <Button
            variant="default"
            leftSection={<IconBookmark size={16} />}
            onClick={() => setDrawer(true)}
          >
            Saved views
          </Button>
          <Drawer
            opened={drawer}
            onClose={() => setDrawer(false)}
            title="Saved views"
          >
            {list}
          </Drawer>
        </>
      ) : (
        list
      )}
      <Modal
        opened={!!dialog}
        onClose={() => {
          if (!mutation.isPending) setDialog(undefined);
        }}
        title={dialog?.mode}
        centered
      >
        {dialog && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mutation.mutate(dialog, {
                onSuccess: () => {
                  setDialog(undefined);
                  void views.refetch();
                },
                onError: () => void views.refetch(),
              });
            }}
          >
            <Stack gap="sm">
              {dialog.mode === 'Delete view' ? (
                <Text size="sm">
                  Remove “{name}” from your saved views? Your games and selection will stay as they
                  are.
                </Text>
              ) : (
                <>
                  {dialog.mode === 'Repair view' && (
                    <Alert color="orange">
                      {dialog.view.repairReason} Set the filters you want in Live, then replace this
                      view with those filters.
                    </Alert>
                  )}
                  <TextInput
                    data-autofocus
                    required
                    maxLength={80}
                    label="View name"
                    value={name}
                    onChange={(e) => setName(e.currentTarget.value)}
                  />
                  {usingFilters && (
                    <>
                      <div>
                        <Text
                          size="sm"
                          fw={600}
                        >
                          {describe(definition, shelf)}
                        </Text>
                        <Text
                          size="sm"
                          c="dimmed"
                        >
                          {definition.order === 'Shelf'
                            ? 'Shelf order'
                            : definition.order === 'System'
                              ? 'Sorted by system'
                              : 'Title A–Z'}
                        </Text>
                      </div>
                      <Text size="sm">
                        {dialog.mode === 'Save view'
                          ? 'Only you can see this view. It finds the latest Live matches each time you open it.'
                          : 'This replaces the saved filters and sort order with the ones shown here.'}
                      </Text>
                    </>
                  )}
                </>
              )}
              {mutation.isError && (
                <Alert color="orange">
                  Couldn’t save this change. Close and reopen the view to check its latest filters.
                </Alert>
              )}
              <Group justify="end">
                <Button
                  disabled={mutation.isPending}
                  variant="default"
                  onClick={() => setDialog(undefined)}
                >
                  Cancel
                </Button>
                <Button
                  color={dialog.mode === 'Delete view' ? 'red' : undefined}
                  type="submit"
                  loading={mutation.isPending}
                  disabled={!name.trim() || (usingFilters && pending)}
                >
                  {dialog.mode === 'Repair view' ? 'Replace filters' : dialog.mode}
                </Button>
              </Group>
            </Stack>
          </form>
        )}
      </Modal>
    </>
  );
}
