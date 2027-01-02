import { Alert, Anchor, Badge, Button, Group, Modal, Skeleton, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { CatalogTitle, GameSelectionAudience } from '@romd/admin-api-client';
import { IconArrowLeft, IconCheck, IconPinned, IconPlus } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { gamePosterUrl } from '../../components/artworkPresentation';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useAuth } from '../../contexts/AuthContext';
import { collectionKeys } from '../../hooks/api/useCollectionManagement';
import { ApiClientError, invalidateLibraries } from '../../hooks/api/useLibraryManagement';
import { usePermissions } from '../../hooks/usePermissions';
import classes from './AddTo.module.css';
import { BulkAddTo } from './BulkAddTo';
import { DestinationPicker } from './DestinationPicker';
import { ExceptionReview, refusedGames } from './ExceptionReview';
import { labels } from './selectionLabels';
import {
  type Destination,
  destinationKey,
  recentDestinationsKey,
  reviewSingleGame,
} from './singleGameSelection';
import { applySelection } from './useLibraryPicks';
import { addToSuccessId, useSelectionSave } from './useSelectionSave';

export type AddToGame = Pick<
  CatalogTitle,
  'id' | 'name' | 'systemKey' | 'artwork' | 'coverUrl' | 'releaseDate'
> & {
  systemLabel?: string;
  trigger?: HTMLButtonElement | null;
};
type Review = Awaited<ReturnType<typeof reviewSingleGame>>;

function Audience({
  audience,
  collection,
  adding,
}: {
  audience: GameSelectionAudience;
  adding: boolean;
  collection: boolean;
}) {
  const reason = audience.outcomes[0]?.reason;
  const hidden =
    audience.isSource && reason && reason !== 'AlreadyIncluded' && reason !== 'NewlyIncluded';
  const policy = audience.ratings;
  const shelf =
    audience.shelfAdditions > 0
      ? 'Appears on the shelf after publication'
      : adding || reason === 'OutsideDraft'
        ? 'Hidden from this shelf'
        : 'Draft shelf unchanged';
  return (
    <section
      className={classes.impact}
      aria-label={`${audience.name} impact`}
    >
      {collection && (
        <Text
          size="sm"
          fw={600}
        >
          {audience.name}
        </Text>
      )}
      <ExceptionReview exceptions={audience.exceptions} />
      {audience.isShelf && (
        <Text
          size="sm"
          c={audience.shelfAdditions ? 'teal' : 'dimmed'}
        >
          {shelf}
        </Text>
      )}
      {audience.isSource ? (
        <>
          <Text
            size="sm"
            c={hidden || audience.draftLosses ? 'orange' : undefined}
          >
            {audience.draftLosses > 0 &&
              (audience.lossesVsLive ? 'Removed from draft · ' : 'Pending addition cancelled · ')}
            {hidden
              ? `Hidden in draft · ${labels[reason] ?? reason}`
              : audience.draftGains
                ? 'New in draft'
                : 'Already in draft'}
          </Text>
          {policy && (
            <Text
              size="xs"
              c="dimmed"
            >
              {policy.maxMinimumAge == null
                ? 'No age limit'
                : `Ratings up to ${policy.maxMinimumAge}+`}{' '}
              ·{' '}
              {policy.unknownRatingPolicy === 'Allow'
                ? 'Unrated allowed'
                : policy.unknownRatingPolicy === 'Hide'
                  ? 'Unrated hidden'
                  : 'Unrated held for review'}
            </Text>
          )}
          <Text
            size="xs"
            c={audience.lossesVsLive ? 'orange' : 'dimmed'}
          >
            {audience.lossesVsLive
              ? 'Publishing would remove access'
              : audience.gainsVsLive
                ? 'Publishing would grant access'
                : 'Publishing would keep current access'}
          </Text>
        </>
      ) : (
        <Text
          size="xs"
          c="dimmed"
        >
          Shelf only · No change to draft access
        </Text>
      )}
    </section>
  );
}

function ReviewDetails({ review, collection }: { review: Review; collection: boolean }) {
  const audiences = review.preview?.audiences ?? [];
  const losses = audiences.some((a) => a.draftLosses);
  const reason = review.game.selection?.draftReason;
  return (
    <Stack
      className={classes.review}
      gap="sm"
    >
      <div>
        <Group
          gap="xs"
          mb={6}
        >
          <Badge variant="light">{review.kind}</Badge>
          {review.saved && (
            <Badge
              variant="light"
              color="gray"
            >
              {review.action}
            </Badge>
          )}
        </Group>
        <Text className="romd-section-heading">{review.name}</Text>
        <Text
          size="sm"
          mt={4}
        >
          {!collection && audiences.some((a) => refusedGames(a.exceptions).length)
            ? 'This game cannot be allowed in this library.'
            : review.explanation}
        </Text>
      </div>
      {review.saved && !collection && (
        <Text
          size="sm"
          c={reason ? 'orange' : 'dimmed'}
        >
          {reason ? `Hidden in draft · ${labels[reason] ?? reason}` : 'Already in draft'} ·{' '}
          {review.game.isLive ? 'Live now' : 'Outside Live'}
        </Text>
      )}
      {review.preview && (
        <>
          {losses && (
            <Alert color="orange">
              This change removes the game from a library draft. Check the affected audience before
              saving.
            </Alert>
          )}
          {collection && (
            <Text
              size="sm"
              fw={600}
            >
              {audiences.length
                ? `Used by ${audiences.length} ${audiences.length === 1 ? 'library' : 'libraries'}`
                : 'No libraries use this collection yet.'}
            </Text>
          )}
          {audiences.map((a) => (
            <Audience
              key={a.id}
              audience={a}
              adding={!!review.preview?.addCount}
              collection={collection}
            />
          ))}
          <Text
            size="xs"
            c="dimmed"
          >
            Access and shelves change when the library is published. Tracking stays unchanged.
          </Text>
        </>
      )}
    </Stack>
  );
}

type Props = {
  game: AddToGame;
  onClose: () => void;
  preset?: Destination;
  onSaved?: () => void;
};

export function AddTo({ game, onClose, preset, onSaved }: Props) {
  const { canManageUsers } = usePermissions();
  const actor = useAuth().user?.id;
  const compact = useMediaQuery('(max-width: 36em)');
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [creating, setCreating] = useState<string>();
  const [destination, choose] = useState(preset);
  const collection = destination?.target === 'Collection';
  const [attempt, setAttempt] = useState(0);
  const searchRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const inspection = useQuery({
    queryKey: [
      'single-game-review',
      actor,
      game.id,
      destination?.target,
      destination?.id,
      attempt,
    ],
    enabled: canManageUsers && !!destination,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => {
      if (!destination) throw new Error('Choose a destination.');
      return reviewSingleGame(destination, game.id, signal);
    },
  });
  const review = inspection.data;
  function dismiss() {
    onClose();
    queueMicrotask(() =>
      game.trigger?.focus({
        preventScroll: true,
      }),
    );
  }
  function complete(inCollection: boolean) {
    dismiss();
    onSaved?.();
    if (inCollection)
      void cache.invalidateQueries({
        queryKey: collectionKeys.all,
      });
    void invalidateLibraries(cache);
  }
  const save = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async (approved: Review) => {
      if (!approved.preview?.reviewKey) throw new Error('Check the selection again.');
      return applySelection(approved.selection, approved.preview.reviewKey);
    },
    onSuccess: (_, approved) => {
      const { target, targetId } = approved.selection;
      const inCollection = target === 'Collection';
      const recent = {
        target,
        id: targetId,
        name: approved.name,
        detail: approved.kind,
      };
      cache.setQueryData<Destination[]>(recentDestinationsKey(actor), (previous) =>
        [
          recent,
          ...(previous ?? []).filter((item) => destinationKey(item) !== destinationKey(recent)),
        ].slice(0, 3),
      );
      const path = inCollection
        ? `/collections/${targetId}?tab=selection&choiceGame=${game.id}`
        : `/libraries/${targetId}?tab=exceptions&choiceGame=${game.id}`;
      const id = notifications.show({
        id: addToSuccessId,
        color: 'teal',
        icon: <IconCheck size={17} />,
        title: `${approved.game.name} · ${inCollection ? approved.name : `${approved.name} draft`}`,
        message: (
          <Group gap="xs">
            <Text size="sm">
              {inCollection ? (approved.action.startsWith('Pin') ? 'Pinned' : 'Added') : 'Allowed'}
            </Text>
            <Anchor
              component="button"
              size="sm"
              onClick={() => {
                notifications.hide(id);
                void navigate(path);
              }}
            >
              {inCollection ? 'View collection' : 'Review draft'}
            </Anchor>
          </Group>
        ),
      });
      complete(inCollection);
    },
  });
  const { pending, slow, buttonProps, submit } = useSelectionSave(save);
  const current = review?.preview?.items.items[0] ?? review?.game;
  const date = review?.game.releaseDate ?? game.releaseDate;
  const close = () => {
    if (pending) return;
    if (review?.saved) complete(collection);
    else dismiss();
  };
  const error = save.error ?? inspection.error;
  const conflict = error instanceof ApiClientError && error.status === 409;
  useEffect(() => {
    if (destination) backRef.current?.focus();
    else searchRef.current?.querySelector('input')?.focus();
  }, [
    destination,
  ]);
  if (!canManageUsers) return null;
  if (creating !== undefined)
    return (
      <BulkAddTo
        games={[
          game,
        ]}
        scope={{}}
        exceptions={[]}
        initialName={creating}
        onBack={() => setCreating(undefined)}
        onClose={dismiss}
        onSaved={() => complete(true)}
      />
    );
  return (
    <Modal
      opened
      centered
      fullScreen={compact}
      size="md"
      title={destination ? (collection ? 'Review addition' : 'Review library exception') : 'Add to'}
      classNames={{
        body: classes.body,
      }}
      closeButtonProps={{
        disabled: pending,
      }}
      onClose={close}
    >
      <Group
        gap="sm"
        wrap="nowrap"
        className={classes.game}
      >
        <GameCover url={current?.coverUrl ?? gamePosterUrl(game.artwork) ?? game.coverUrl} />
        <div className={classes.copy}>
          <Text
            fw={600}
            lineClamp={2}
          >
            {current?.name ?? game.name}
          </Text>
          <Text
            size="sm"
            c="dimmed"
          >
            {current?.system.compactLabel ||
              current?.system.name ||
              game.systemLabel ||
              game.systemKey.toUpperCase()}
            {date && ` · ${date.slice(0, 4)}`}
          </Text>
        </div>
      </Group>
      {!preset && (
        <div ref={searchRef}>
          <DestinationPicker
            actor={actor}
            hidden={!!destination}
            choose={choose}
            onCreate={setCreating}
          />
        </div>
      )}
      {destination && (
        <>
          {!preset && (
            <Button
              ref={backRef}
              className={classes.back}
              variant="subtle"
              size="compact-sm"
              color="gray"
              px={0}
              disabled={pending}
              leftSection={<IconArrowLeft size={15} />}
              onClick={() => {
                save.reset();
                choose(undefined);
              }}
            >
              Change destination
            </Button>
          )}
          {error ? (
            <Alert
              color={conflict ? 'yellow' : 'red'}
              title={
                conflict
                  ? 'Review required'
                  : save.isError
                    ? 'Check the saved game'
                    : `Could not review ${destination.name}`
              }
            >
              {save.isError &&
              !(error instanceof ApiClientError && error.status && error.status < 500)
                ? 'The save could not be confirmed. Check the current selection before trying again.'
                : error.message}
            </Alert>
          ) : review ? (
            <ReviewDetails
              review={review}
              collection={collection}
            />
          ) : (
            <Stack role="status">
              <Text size="sm">Checking {destination.name}…</Text>
              <Skeleton height={66} />
            </Stack>
          )}
        </>
      )}
      <Group
        justify="flex-end"
        className={classes.footer}
        gap="xs"
      >
        {slow && (
          <Text
            size="sm"
            role="status"
          >
            {collection ? 'Saving to collection…' : 'Saving library exception…'}
          </Text>
        )}
        <Button
          variant="default"
          onClick={close}
          disabled={pending}
        >
          {review?.saved ? 'Done' : 'Cancel'}
        </Button>
        {error ? (
          <Button
            {...workspaceActionProps}
            onClick={() => {
              save.reset();
              setAttempt((n) => n + 1);
            }}
          >
            Review again
          </Button>
        ) : (
          review?.preview && (
            <Button
              {...workspaceActionProps}
              {...buttonProps}
              disabled={
                pending ||
                inspection.isFetching ||
                (!collection &&
                  review.preview.audiences.some((a) => refusedGames(a.exceptions).length > 0))
              }
              onClick={() => submit(review)}
              leftSection={
                review.action.startsWith('Pin') ? <IconPinned size={16} /> : <IconPlus size={16} />
              }
            >
              {review.action}
            </Button>
          )
        )}
      </Group>
    </Modal>
  );
}
