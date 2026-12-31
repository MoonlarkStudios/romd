import {
  Alert,
  Anchor,
  Button,
  Group,
  Modal,
  Radio,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type {
  ApplyGameSelectionRequest,
  CatalogSelection,
  LibraryPickPage,
} from '@romd/admin-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { collectionKeys } from '../../hooks/api/useCollectionManagement';
import { ApiClientError, invalidateLibraries } from '../../hooks/api/useLibraryManagement';
import { createRequestId } from '../../utils/requestId';
import classes from './AddTo.module.css';
import { ReviewGame } from './BulkAddTo';
import { labels } from './selectionLabels';
import { applyReviewedSelection, pickLimit, previewSelection } from './useLibraryPicks';

interface Props {
  libraryId: string;
  page: LibraryPickPage;
  filtered: boolean;
  onClose: () => void;
  onReload: () => void;
  onSaved: (replace: boolean) => void;
}

// Freeze the visible page and the source revision at the moment the editor opens.
export function HandpickReuse({ libraryId, page, filtered, onClose, onReload, onSaved }: Props) {
  const compact = useMediaQuery('(max-width: 36em)');
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [requestId] = useState(createRequestId);
  const [name, setName] = useState('');
  const [replace, setReplace] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [pages, setPages] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<string>();
  const [skips, setSkips] = useState(new Map<string, string>());
  const [attempt, setAttempt] = useState(0);
  const visible = page.titles.items;
  const total = page.summary?.handpickedCount ?? page.pickedCount;
  const [thisPage, setThisPage] = useState(
    filtered && visible.length > 0 && visible.length < total,
  );
  const cursor = pages.at(-1);
  const catalog: CatalogSelection = {
    target: 'Collection',
    titles: thisPage ? visible.map((game) => game.id) : [],
    except: [
      ...skips.keys(),
    ],
    create: {
      requestId,
      name: name.trim(),
      behavior: 'Curated',
      keepUpdated: false,
    },
    handpicks: {
      libraryId,
      version: page.revision,
      replace,
    },
  };
  const review = useQuery({
    queryKey: [
      'reuse-handpicks',
      catalog,
      cursor,
      outcome,
      attempt,
    ],
    enabled: reviewing,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      previewSelection(
        {
          selection: null,
          catalog,
          review: true,
          audienceId: outcome ? libraryId : undefined,
          outcome,
          cursor,
        },
        signal,
      ),
  });
  const preview = review.data;
  const hidden =
    preview?.audiences
      .find((audience) => audience.id === libraryId)
      ?.outcomes.filter(
        ({ reason }) => reason !== 'AlreadyIncluded' && reason !== 'NewlyIncluded',
      ) ?? [];
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: (body: ApplyGameSelectionRequest) => applyReviewedSelection(body),
    onSuccess: (result) => {
      const id = result.sourceCollectionId;
      void cache.invalidateQueries({
        queryKey: collectionKeys.all,
      });
      if (replace) void invalidateLibraries(cache);
      const receipt = notifications.show({
        title: `Created ${name.trim()}`,
        message: (
          <Group gap="xs">
            <Text size="sm">
              {replace ? 'Linked to draft · Live access unchanged' : 'Copied · Library unchanged'}
            </Text>
            {id && (
              <Anchor
                component="button"
                size="sm"
                onClick={() => {
                  notifications.hide(receipt);
                  void navigate(`/collections/${id}?tab=selection`);
                }}
              >
                View collection
              </Anchor>
            )}
          </Group>
        ),
      });
      onSaved(replace);
    },
  });
  const error = save.error ?? review.error;
  const uncertain =
    save.isError &&
    (!(save.error instanceof ApiClientError) || !save.error.status || save.error.status >= 500);
  const locked = save.isPending || uncertain;
  function filterGames(reason?: string) {
    setPages([]);
    setOutcome(reason);
  }
  function toggle(game: { id: string; name: string }) {
    if (outcome) filterGames();
    save.reset();
    const next = new Map(skips);
    if (!next.delete(game.id)) next.set(game.id, game.name);
    setSkips(next);
  }

  return (
    <Modal
      opened
      centered
      size="lg"
      fullScreen={compact}
      title={reviewing ? 'Review handpicks' : 'Create collection from handpicks'}
      classNames={{
        body: classes.body,
      }}
      closeButtonProps={{
        disabled: save.isPending,
      }}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      {!reviewing ? (
        <form
          className={classes.review}
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) setReviewing(true);
          }}
        >
          <Stack gap="md">
            <TextInput
              required
              data-autofocus
              maxLength={200}
              label="Collection name"
              placeholder={`${page.name} picks`}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            {visible.length > 0 && visible.length < total && (
              <SegmentedControl
                aria-label="Handpicks to copy"
                value={thisPage ? 'page' : 'all'}
                onChange={(value) => {
                  setThisPage(value === 'page');
                  setSkips(new Map());
                }}
                data={[
                  {
                    label: `All ${total.toLocaleString()} handpicks`,
                    value: 'all',
                  },
                  {
                    label: `This page · ${visible.length}`,
                    value: 'page',
                  },
                ]}
              />
            )}
            <Text
              size="sm"
              c="dimmed"
            >
              {thisPage
                ? 'Only the handpicks on this page.'
                : `All ${total.toLocaleString()} handpicks across every page and filter.`}{' '}
              Games hidden by audience limits are included. Skip any games in review.
              {skips.size > 0 && ' Changing scope resets your skips.'}
            </Text>
            {page.selectionMode === 'Builder' ? (
              <Radio.Group
                label="How should this library use the Curated collection?"
                value={replace ? 'replace' : 'copy'}
                onChange={(value) => setReplace(value === 'replace')}
              >
                <Stack
                  gap="sm"
                  mt="xs"
                >
                  <Radio
                    value="copy"
                    label="Copy only"
                    description="Keep every handpick here. The new collection stays separate."
                  />
                  <Radio
                    value="replace"
                    label="Replace these picks with the collection"
                    description="Link the collection to this draft. Future edits to its games will change what the library includes."
                  />
                </Stack>
              </Radio.Group>
            ) : (
              <Text size="sm">
                Create a separate Curated collection. All handpicks stay in this library.
              </Text>
            )}
            <Group justify="flex-end">
              <Button
                variant="default"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                {...workspaceActionProps}
                type="submit"
                disabled={!name.trim()}
              >
                Review handpicks
              </Button>
            </Group>
          </Stack>
        </form>
      ) : (
        <>
          <Group
            justify="space-between"
            gap="xs"
          >
            <Text
              className={classes.copy}
              fw={600}
            >
              {name.trim()} · Curated
            </Text>
            <Button
              size="compact-sm"
              variant="subtle"
              disabled={locked}
              onClick={() => {
                setReviewing(false);
                filterGames();
                save.reset();
              }}
            >
              Edit choices
            </Button>
          </Group>
          <Stack
            gap="sm"
            className={classes.review}
            key={cursor ?? 'start'}
          >
            {error && (
              <Alert
                color="orange"
                title={uncertain ? 'Save unconfirmed' : 'Check your selection'}
              >
                {uncertain
                  ? 'Retry this same request to recover the result without creating a duplicate.'
                  : error.message}
                {!uncertain && (
                  <Group
                    mt="xs"
                    gap="xs"
                  >
                    <Button
                      size="compact-sm"
                      variant="light"
                      onClick={() => {
                        save.reset();
                        filterGames();
                        setAttempt(attempt + 1);
                      }}
                    >
                      Review again
                    </Button>
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      onClick={onReload}
                    >
                      Reload handpicks
                    </Button>
                  </Group>
                )}
              </Alert>
            )}
            <Text size="sm">
              {replace
                ? 'Future collection edits will update this draft. Skipped games stay handpicked. Local exclusions, limits, shelves and Live access stay the same.'
                : 'Copy only. The library keeps all handpicks. Its audience limits do not transfer to the new collection.'}
            </Text>
            {skips.size > 0 && (
              <details className={classes.impact}>
                <summary>{skips.size.toLocaleString()} skipped</summary>
                {[
                  ...skips,
                ].map(([id, title]) => (
                  <Group
                    key={id}
                    justify="space-between"
                    mt="xs"
                  >
                    <Text
                      size="sm"
                      className={classes.copy}
                    >
                      {title}
                    </Text>
                    <Button
                      size="compact-sm"
                      disabled={locked}
                      variant="subtle"
                      aria-label={`Undo skip for ${title}`}
                      onClick={() =>
                        toggle({
                          id,
                          name: title,
                        })
                      }
                    >
                      Restore
                    </Button>
                  </Group>
                ))}
              </details>
            )}
            {review.isPending && <Skeleton height={120} />}
            {preview && (
              <>
                {skips.size >= pickLimit && (
                  <Text size="sm">
                    Up to {pickLimit.toLocaleString()} skips. Restore one to skip another game.
                  </Text>
                )}
                {hidden.length > 0 && (
                  <Group gap="xs">
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      Hidden in this library
                    </Text>
                    {hidden.map(({ reason, count }) => (
                      <Button
                        key={reason}
                        size="compact-xs"
                        variant={outcome === reason ? 'filled' : 'light'}
                        aria-pressed={outcome === reason}
                        disabled={locked}
                        onClick={() => filterGames(outcome === reason ? undefined : reason)}
                      >
                        {labels[reason] ?? reason} · {count.toLocaleString()}
                      </Button>
                    ))}
                    {outcome && (
                      <Button
                        variant="subtle"
                        size="compact-xs"
                        disabled={locked}
                        onClick={() => filterGames()}
                      >
                        See all games
                      </Button>
                    )}
                  </Group>
                )}
                {outcome && (
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    This filter only changes the preview. Every game you keep will be copied.
                  </Text>
                )}
                <Text className="romd-eyebrow">Games · Status in {page.name}</Text>
                {preview.items.items.map((item) => (
                  <ReviewGame
                    key={item.id}
                    item={item}
                    toggle={toggle}
                    locked={
                      locked ||
                      (!skips.has(item.id) && (skips.size >= pickLimit || preview.addCount <= 1))
                    }
                  />
                ))}
                {(cursor || preview.items.hasNextPage) && (
                  <Group justify="space-between">
                    <Button
                      size="compact-sm"
                      variant="default"
                      disabled={!cursor || locked}
                      onClick={() => setPages(pages.slice(0, -1))}
                    >
                      Previous
                    </Button>
                    <Button
                      size="compact-sm"
                      variant="default"
                      disabled={!preview.items.nextCursor || locked}
                      onClick={() => {
                        if (preview.items.nextCursor)
                          setPages([
                            ...pages,
                            preview.items.nextCursor,
                          ]);
                      }}
                    >
                      Next games
                    </Button>
                  </Group>
                )}
              </>
            )}
          </Stack>
          <Group
            className={classes.footer}
            gap="xs"
            justify="space-between"
          >
            <Text
              size="sm"
              fw={600}
              aria-live="polite"
            >
              {preview &&
                `${preview.addCount.toLocaleString()} ${preview.addCount === 1 ? 'game' : 'games'}`}
            </Text>
            <Group gap="xs">
              <Button
                variant="default"
                disabled={save.isPending}
                onClick={onClose}
              >
                Cancel
              </Button>
              {uncertain ? (
                <Button
                  {...workspaceActionProps}
                  onClick={() => save.mutate(save.variables)}
                >
                  Retry save
                </Button>
              ) : (
                <Button
                  {...workspaceActionProps}
                  disabled={!preview?.reviewKey || !preview.addCount || !!error}
                  loading={save.isPending}
                  onClick={() => {
                    if (preview?.reviewKey)
                      save.mutate({
                        selection: null,
                        catalog,
                        reviewKey: preview.reviewKey,
                      });
                  }}
                >
                  {replace ? 'Create and replace' : 'Create collection'}
                </Button>
              )}
            </Group>
          </Group>
        </>
      )}
    </Modal>
  );
}
