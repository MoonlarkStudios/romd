import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Modal,
  Skeleton,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type {
  ApplyGameSelectionRequest,
  CatalogGameCapture,
  CatalogSelection,
  CatalogSelectionScope,
  CatalogTitle,
  GameSelectionItem,
  LiveSelectionPage,
} from '@romd/admin-api-client';
import {
  IconArrowLeft,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconPlus,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useAuth } from '../../contexts/AuthContext';
import { collectionKeys } from '../../hooks/api/useCollectionManagement';
import { ApiClientError, invalidateLibraries } from '../../hooks/api/useLibraryManagement';
import { usePermissions } from '../../hooks/usePermissions';
import { createRequestId } from '../../utils/requestId';
import { captureMatches } from '../Catalog/useCatalogSelection';
import classes from './AddTo.module.css';
import { type CollectionMode, CollectionModePicker, canUseAllTitles } from './CollectionModePicker';
import { DestinationPicker } from './DestinationPicker';
import { ExceptionReview, refusedGames } from './ExceptionReview';
import { type Drill, Impact } from './GameSelectionReview';
import { labels } from './selectionLabels';
import { type Destination, destinationKey, recentDestinationsKey } from './singleGameSelection';
import { applyReviewedSelection, pickLimit, previewSelection } from './useLibraryPicks';
import { addToSuccessId, gamesLabel, useSelectionSave } from './useSelectionSave';

type Game = Pick<CatalogTitle, 'id' | 'name' | 'systemKey'>;
type Props = {
  games: Game[];
  capture?: CatalogGameCapture;
  live?: LiveSelectionPage;
  scope: CatalogSelectionScope;
  exceptions: Game[];
  onClose: (skipped: ReadonlyMap<string, Game>) => void;
  onSaved: () => void;
  onRecapture?: () => void;
  initialName?: string;
  onBack?: () => void;
};
const actions: Record<string, string> = {
  Automatic: 'Already follows a rule',
  AlreadyPicked: 'Already picked',
  Blocked: 'Saved exception kept',
  Omit: 'Skipped',
  CatalogOnly: 'Outside this library',
};

function filterLabel(scope: CatalogSelectionScope) {
  return (
    [
      scope.systemKey?.toUpperCase(),
      scope.genre,
      scope.query && `“${scope.query}”`,
      scope.tracked === 'tracked'
        ? 'Tracked only'
        : scope.tracked === 'untracked'
          ? 'Untracked only'
          : null,
      scope.localFilesOnly && 'Local files',
      scope.releaseCompleteness,
      scope.releaseReview,
      scope.enrichmentStatus,
      ...(scope.enrichment ?? []),
      scope.artworkStatus,
    ]
      .filter((s) => s && s !== 'all')
      .join(' · ') || 'Entire catalog'
  );
}
export function ReviewGame({
  item,
  locked,
  toggle,
}: {
  item: GameSelectionItem;
  locked: boolean;
  toggle: (game: Game) => void;
}) {
  const omitted = item.ruleAction === 'Omit';
  const reason =
    (item.ruleAction && actions[item.ruleAction]) ||
    (item.reason && (labels[item.reason] ?? item.reason));
  return (
    <Group
      wrap="nowrap"
      gap="sm"
    >
      <GameCover
        url={item.coverUrl}
        className={classes.thumb}
      />
      <div className={classes.copy}>
        <Text
          fw={550}
          size="sm"
        >
          {item.name}
        </Text>
        <Text
          size="xs"
          c="dimmed"
        >
          {item.system.compactLabel || item.system.name}
          {reason && ` · ${reason}`}
        </Text>
      </div>
      <Button
        size="compact-sm"
        variant="subtle"
        disabled={locked}
        aria-label={(omitted ? 'Restore ' : 'Skip ') + item.name}
        onClick={() =>
          toggle({
            id: item.id,
            name: item.name,
            systemKey: item.system.key,
          })
        }
      >
        {omitted ? 'Restore' : 'Skip'}
      </Button>
    </Group>
  );
}

export function BulkAddTo({
  games,
  live,
  capture: original,
  scope: originalScope,
  exceptions,
  onClose,
  onSaved,
  onRecapture,
  initialName,
  onBack,
}: Props) {
  const { canManageUsers } = usePermissions();
  const actor = useAuth().user?.id;
  const compact = useMediaQuery('(max-width: 36em)');
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [destination, choose] = useState<Destination>();
  const [creating, setCreating] = useState(initialName !== undefined);
  const [name, setName] = useState(initialName ?? '');
  const [mode, setMode] = useState<CollectionMode>('once');
  const [requestId] = useState(createRequestId);
  const [originalSkips, setOriginalSkips] = useState(
    () =>
      new Map(
        exceptions.map((g) => [
          g.id,
          g,
        ]),
      ),
  );
  const [showSkips, expand] = useState(false);
  const [drill, setDrill] = useState<Drill>({});
  const [pages, setPages] = useState<string[]>([]);
  const [attempt, recheck] = useState(0);
  // Dynamic rules never track a title's tracking state. Only an explicit
  // choice can expand a captured selection. Preserve the original basket
  // and its exclusions when returning to Curated or closing the dialog.
  const expandable =
    !!original && !live && !original.canKeepUpdated && canUseAllTitles(originalScope);
  const expanded = expandable && creating && mode === 'dynamic';
  const scope = expanded
    ? {
        ...originalScope,
        tracked: 'all',
      }
    : originalScope;
  const [ruleSkips, setRuleSkips] = useState<Map<string, Game>>();
  const skips = expanded ? (ruleSkips ?? originalSkips) : originalSkips;
  function setSkips(next: Map<string, Game>) {
    if (expanded) setRuleSkips(next);
    else {
      setOriginalSkips(next);
      setRuleSkips(undefined);
    }
  }
  const allTitles = useQuery({
    queryKey: [
      'collection-all-titles',
      actor,
      scope,
      requestId,
    ],
    enabled: canManageUsers && expanded,
    queryFn: ({ signal }) =>
      captureMatches({
        scope,
        signal,
      }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    networkMode: 'always',
  });
  const capture = expanded ? allTitles.data : original;
  const checked =
    !expanded || (!!capture?.canKeepUpdated && allTitles.isSuccess && !allTitles.isFetching);
  const count = live?.selected ?? (capture?.count ?? games.length) - skips.size;
  const canFollow = live ? !!live.dynamicScope : !!original?.canKeepUpdated;
  const liveSummary =
    live &&
    [
      live.libraryName,
      live.excluded && `${live.excluded.toLocaleString()} excluded`,
      live.outside && `${live.outside.toLocaleString()} outside these filters`,
    ]
      .filter(Boolean)
      .join(' · ');
  const selection: CatalogSelection = {
    target: destination?.target ?? 'Collection',
    targetId: creating ? undefined : destination?.id,
    titles: capture || live ? [] : games.map((g) => g.id),
    live: live?.libraryId
      ? {
          libraryId: live.libraryId,
          version: live.revision,
        }
      : undefined,
    scope: capture ? scope : undefined,
    matchKey: capture?.matchKey,
    except: [
      ...skips.keys(),
    ],
    create: creating
      ? {
          name: name.trim(),
          requestId,
          behavior: mode === 'dynamic' ? 'Smart' : 'Curated',
          keepUpdated: mode !== 'once',
        }
      : undefined,
  };
  const collection = selection.target === 'Collection';
  const reviewing = !!destination;
  const cursor = pages.at(-1);
  const query = useQuery({
    queryKey: [
      'catalog-review',
      actor,
      selection,
      drill,
      cursor,
      attempt,
    ],
    enabled: canManageUsers && checked && reviewing && (!creating || !!name.trim()),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      previewSelection(
        {
          selection: null,
          catalog: selection,
          review: true,
          ...drill,
          cursor,
        },
        signal,
      ),
  });
  const preview = query.data;
  const summary = preview?.catalog;
  const added = preview?.addCount ?? 0;
  const blocked = collection
    ? []
    : refusedGames(preview?.audiences.flatMap((a) => a.exceptions ?? []));
  const savedName = summary?.destination ?? destination?.name ?? '';
  const save = useMutation({
    mutationFn: (body: ApplyGameSelectionRequest) => applyReviewedSelection(body),
    retry: false,
    networkMode: 'always',
    onSuccess: (result) => {
      const targetId = result.sourceCollectionId ?? destination?.id;
      if (!targetId) return;
      const recent: Destination = {
        id: targetId,
        target: selection.target,
        name: savedName,
        detail: collection ? 'Collection' : 'Library',
      };
      cache.setQueryData<Destination[]>(recentDestinationsKey(actor), (previous) =>
        [
          recent,
          ...(previous ?? []).filter((item) => destinationKey(item) !== destinationKey(recent)),
        ].slice(0, 3),
      );
      void invalidateLibraries(cache);
      if (collection)
        void cache.invalidateQueries({
          queryKey: collectionKeys.all,
        });
      const id = notifications.show({
        id: addToSuccessId,
        color: 'teal',
        icon: <IconCheck size={17} />,
        title: (creating ? 'Created ' : 'Added to ') + savedName + (collection ? '' : ' draft'),
        message: (
          <Group gap="xs">
            <Text size="sm">
              {gamesLabel(added)}
              {skips.size > 0 && ` · ${skips.size} skipped`}
              {mode === 'dynamic' && ' · Updates automatically'}
              {mode === 'review' && ' · Review future matches'}
            </Text>
            <Anchor
              component="button"
              size="sm"
              onClick={() => {
                notifications.hide(id);
                void navigate(
                  collection
                    ? `/collections/${targetId}?tab=games`
                    : `/libraries/${targetId}?tab=exceptions`,
                );
              }}
            >
              {collection ? 'View collection' : 'Review draft'}
            </Anchor>
          </Group>
        ),
      });
      onSaved();
    },
  });
  const error = save.error ?? query.error;
  const uncertain =
    save.isError &&
    creating &&
    (!(save.error instanceof ApiClientError) || !save.error.status || save.error.status >= 500);
  const { pending, slow, buttonProps, submit } = useSelectionSave(save);
  const locked = pending || uncertain;
  function reset(next: Drill = {}) {
    setPages([]);
    setDrill(next);
    save.reset();
  }
  function toggle(game: Game) {
    if (locked) return;
    const next = new Map(skips);
    if (next.has(game.id)) next.delete(game.id);
    else next.set(game.id, game);
    setSkips(next);
    if (!next.size) expand(false);
    if (drill.outcome) reset();
    else save.reset();
  }
  function reviewDescription() {
    if (!collection)
      return 'Allow these games for everyone assigned to this library, even outside audience limits. Existing exclusions stay in place.';
    if (!creating)
      return live
        ? 'Append as handpicks in selection order. Existing games, rules and exceptions stay in place.'
        : 'Append in title order. Existing order, notes and exceptions stay in place.';
    if (mode === 'dynamic')
      return live
        ? `${filterLabel(scope)} · Follows the full catalog and remembers exclusions. No libraries linked.`
        : 'New matches join automatically. Games that stop matching leave. Skips stay in place.';
    if (mode === 'review') return 'Review future matches and keep skips.';
    return live
      ? 'Add once in selection order. No libraries linked.'
      : 'Add once in title order. No libraries linked.';
  }
  function back() {
    reset();
    expand(false);
    if (live && !(creating && reviewing)) setSkips(new Map());
    if (reviewing) choose(undefined);
    else if (onBack) onBack();
    else {
      setCreating(false);
      setMode('once');
    }
  }
  if (!canManageUsers) return null;
  return (
    <Modal
      opened
      centered
      fullScreen={compact}
      closeOnClickOutside={!locked}
      closeOnEscape={!locked}
      size="lg"
      title={
        reviewing
          ? creating
            ? 'Review collection'
            : 'Review addition'
          : creating
            ? 'New collection'
            : 'Add to'
      }
      classNames={{
        body: classes.body,
      }}
      closeButtonProps={{
        disabled: pending,
      }}
      onClose={() => {
        if (!pending) onClose(originalSkips);
      }}
    >
      <Group
        justify="space-between"
        gap="xs"
        className={classes.game}
      >
        <div className={classes.copy}>
          <Text
            fw={650}
            aria-live="polite"
          >
            {!checked
              ? allTitles.isFetching
                ? 'Checking all titles…'
                : 'Could not confirm matches'
              : `${Math.max(0, count).toLocaleString()} selected`}
            {skips.size > 0 && ` · ${skips.size.toLocaleString()} skipped`}
          </Text>
          <Text
            size="sm"
            c="dimmed"
            lineClamp={2}
          >
            {expanded
              ? filterLabel(scope) === 'Entire catalog'
                ? 'All titles'
                : `All titles · ${filterLabel(scope)}`
              : live
                ? liveSummary
                : capture
                  ? filterLabel(scope)
                  : games.length <= 2
                    ? games.map((g) => g.name).join(' · ')
                    : 'Individually selected games'}
          </Text>
        </div>
        {skips.size > 0 && (
          <Button
            size="compact-sm"
            variant="subtle"
            aria-expanded={showSkips}
            onClick={() => expand(!showSkips)}
          >
            {showSkips ? 'Hide skipped' : 'Review skipped'}
          </Button>
        )}
      </Group>
      {showSkips && (
        <Stack
          className={classes.review}
          mah="25dvh"
          gap="xs"
        >
          {[
            ...skips.values(),
          ].map((game) => (
            <Group
              key={game.id}
              justify="space-between"
              wrap="nowrap"
            >
              <div className={classes.copy}>
                <Text size="sm">{game.name}</Text>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {game.systemKey.toUpperCase()}
                </Text>
              </div>
              <Button
                disabled={locked}
                size="compact-sm"
                variant="light"
                aria-label={`Restore skipped ${game.name}`}
                onClick={() => toggle(game)}
              >
                Restore
              </Button>
            </Group>
          ))}
        </Stack>
      )}
      {!onBack && (
        <DestinationPicker
          allowExceptions={!capture && !live}
          hidden={creating || reviewing}
          actor={actor}
          choose={(d) => {
            expand(false);
            choose(d);
          }}
          onCreate={(suggestion) => {
            setName(suggestion);
            setCreating(true);
            expand(false);
          }}
        />
      )}
      {(creating || reviewing) && (
        <Button
          size="compact-sm"
          variant="subtle"
          className={classes.back}
          disabled={locked}
          color="gray"
          onClick={back}
          leftSection={<IconArrowLeft size={15} />}
        >
          {reviewing && creating ? 'Edit collection' : 'Change destination'}
        </Button>
      )}
      {creating && !reviewing && (
        <form
          className={`${classes.review} ${classes.creation}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && checked && (!expanded || count > 0))
              choose({
                target: 'Collection',
                id: '',
                name: name.trim(),
                detail: 'New collection',
              });
          }}
        >
          <Stack gap="md">
            <TextInput
              required
              data-autofocus
              label="Collection name"
              value={name}
              maxLength={200}
              placeholder="SNES racers"
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <CollectionModePicker
              mode={mode}
              onChange={(next) => {
                if (live && next !== mode) setSkips(new Map());
                setMode(next);
              }}
              canFollow={canFollow}
              live={!!live}
              scope={originalScope}
              filter={filterLabel(originalScope)}
              reason={live?.dynamicUnavailableReason ?? original?.reason}
              expandable={expandable}
            />
            {expanded &&
              original &&
              (allTitles.isError || (allTitles.isSuccess && !allTitles.data.canKeepUpdated) ? (
                <Alert
                  color="orange"
                  role="alert"
                >
                  {allTitles.error?.message ??
                    allTitles.data?.reason ??
                    'This filter cannot update automatically.'}
                  <Button
                    variant="subtle"
                    size="compact-sm"
                    onClick={() => void allTitles.refetch()}
                  >
                    Retry
                  </Button>
                </Alert>
              ) : (
                checked &&
                capture && (
                  <Text
                    size="sm"
                    role="status"
                  >
                    {capture.count.toLocaleString()} {capture.count === 1 ? 'match' : 'matches'}{' '}
                    across All titles before skips.
                    {capture.count !== original.count &&
                      ` Previously ${original.count.toLocaleString()} ${originalScope.tracked}.`}
                  </Text>
                )
              ))}
            <Button
              {...workspaceActionProps}
              type="submit"
              disabled={!name.trim() || !checked || (expanded && count < 1)}
            >
              Review collection
            </Button>
          </Stack>
        </form>
      )}
      {reviewing && (
        <>
          <div
            className={classes.copy}
            style={{
              flex: 'none',
            }}
          >
            <Group gap="xs">
              <Badge variant="light">
                {creating
                  ? mode === 'dynamic'
                    ? 'Dynamic'
                    : 'Curated'
                  : collection
                    ? 'Collection'
                    : 'Library exceptions'}
              </Badge>
              <Text
                fw={650}
                lineClamp={2}
              >
                {savedName}
              </Text>
            </Group>
            <Text
              size="sm"
              c="dimmed"
              mt={4}
            >
              {reviewDescription()}
            </Text>
          </div>
          <Stack
            className={classes.review}
            gap="sm"
            key={cursor ?? drill.outcome ?? 'all'}
          >
            {error && (
              <Alert
                color="orange"
                title={uncertain ? 'Save unconfirmed' : 'Check your selection'}
              >
                {uncertain
                  ? 'Retry this exact request to recover the saved collection without creating it twice.'
                  : error.message}
                {!uncertain && (
                  <Group
                    gap="xs"
                    mt="xs"
                  >
                    <Button
                      size="compact-sm"
                      variant="light"
                      onClick={() => {
                        reset();
                        recheck((x) => x + 1);
                      }}
                    >
                      Review again
                    </Button>
                    {expanded && (
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        onClick={() => {
                          back();
                          void allTitles.refetch();
                        }}
                      >
                        Check all titles again
                      </Button>
                    )}
                    {!expanded && capture && onRecapture && (
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        onClick={onRecapture}
                      >
                        Check matches again and clear skips
                      </Button>
                    )}
                  </Group>
                )}
              </Alert>
            )}
            {query.isPending && <Skeleton height={120} />}
            {preview && summary && (
              <>
                {live && !!summary.catalogOnly && (
                  <Alert
                    color="orange"
                    title={`${gamesLabel(summary.catalogOnly)} outside ${live.libraryName}`}
                  >
                    Extra matches appear first. Skip them here or choose Curated for just your
                    picks.
                  </Alert>
                )}
                {summary.alreadyPicked + summary.automatic + summary.blocked > 0 && (
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    {[
                      summary.alreadyPicked && `${summary.alreadyPicked} already picked`,
                      summary.automatic && `${summary.automatic} following rules`,
                      summary.blocked && `${summary.blocked} blocked by saved exceptions`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                )}
                {preview.audiences.length > 0 && (
                  <Text size="sm">Access and shelves change when each library is published.</Text>
                )}
                {!collection && (
                  <ExceptionReview
                    exceptions={preview.audiences.flatMap((a) => a.exceptions ?? [])}
                  />
                )}
                {blocked.length > 0 && blocked.length < added && (
                  <Button
                    variant="light"
                    disabled={locked}
                    onClick={() => {
                      const next = new Map(skips);
                      for (const game of games)
                        if (blocked.some((b) => b.id === game.id)) next.set(game.id, game);
                      setSkips(next);
                      reset();
                    }}
                  >
                    Skip games with refused classifications
                  </Button>
                )}
                {preview.audiences.map((a) => (
                  <Impact
                    key={a.id}
                    audience={a}
                    collection={collection}
                    drill={drill}
                    onDrill={(next) => {
                      if (!locked) reset(next);
                    }}
                  />
                ))}
                <Group justify="space-between">
                  <Text className="romd-eyebrow">
                    {drill.outcome
                      ? (labels[drill.outcome] ?? drill.outcome)
                      : 'Selected games and skips'}
                  </Text>
                  {drill.outcome && (
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      disabled={locked}
                      onClick={() => reset()}
                    >
                      See all
                    </Button>
                  )}
                </Group>
                {preview.items.items.map((item) => (
                  <ReviewGame
                    key={item.id}
                    item={item}
                    toggle={toggle}
                    locked={locked || (skips.size >= pickLimit && !skips.has(item.id))}
                  />
                ))}
                {(cursor || preview.items.hasNextPage) && (
                  <Group justify="space-between">
                    <Button
                      size="compact-sm"
                      disabled={!cursor || locked}
                      variant="default"
                      leftSection={<IconChevronLeft size={14} />}
                      onClick={() => setPages(pages.slice(0, -1))}
                    >
                      Previous
                    </Button>
                    <Button
                      size="compact-sm"
                      disabled={!preview.items.nextCursor || locked}
                      variant="default"
                      rightSection={<IconChevronRight size={14} />}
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
            justify="space-between"
            gap="xs"
            className={classes.footer}
          >
            <Text
              size="sm"
              fw={600}
              flex={1}
              aria-live="polite"
            >
              {slow
                ? creating
                  ? `Creating ${mode === 'dynamic' ? 'Dynamic' : 'Curated'} collection with ${gamesLabel(added)}…`
                  : `Adding ${gamesLabel(added)}…`
                : preview
                  ? added
                    ? `+${gamesLabel(added)}`
                    : 'Nothing new to add'
                  : 'Checking games…'}
            </Text>
            {uncertain ? (
              <Button
                {...workspaceActionProps}
                {...buttonProps}
                disabled={pending}
                onClick={() => submit(save.variables)}
              >
                Retry save
              </Button>
            ) : (
              <Button
                {...workspaceActionProps}
                {...buttonProps}
                disabled={
                  !checked ||
                  pending ||
                  !preview?.reviewKey ||
                  !added ||
                  !!error ||
                  blocked.length > 0
                }
                leftSection={<IconPlus size={16} />}
                onClick={() => {
                  if (preview?.reviewKey)
                    submit({
                      selection: null,
                      catalog: selection,
                      reviewKey: preview.reviewKey,
                    });
                }}
              >
                {creating
                  ? 'Create collection'
                  : collection
                    ? 'Add games'
                    : `Allow in ${savedName}`}
              </Button>
            )}
          </Group>
        </>
      )}
    </Modal>
  );
}
