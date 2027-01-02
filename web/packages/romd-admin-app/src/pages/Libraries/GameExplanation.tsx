import { Anchor, Badge, Button, Group, Modal, Skeleton, Stack, Text, Title } from '@mantine/core';
import {
  type LibraryPickPage,
  listCollectionPicks,
  listLibraryPicks,
} from '@romd/admin-api-client';
import { IconArrowRight } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type MouseEvent, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { rememberCatalogPosition } from '../Catalog/catalogNavigation';
import { ruleLabel } from './SelectionRules';
import classes from './SelectionWorkspace.module.css';
import { labels } from './selectionLabels';

type Target = {
  targetId: string;
  collection?: boolean;
  gameId: string;
};

function Explanation({
  page,
  collection,
  targetId,
  gameId,
  inside,
}: Target & {
  page: LibraryPickPage;
  inside: boolean;
}) {
  const game = page.titles.items[0];
  const detail = game?.selection;
  const summary = page.summary;
  if (!game || !detail || !summary) return <Text>This game is no longer available.</Text>;
  const rules = page.rules.filter((r) => detail.ruleKeys.includes(r.key));
  const limits = new Set([
    ...detail.limits,
    ...(detail.draftReason
      ? [
          detail.draftReason,
        ]
      : []),
  ]);
  const policy = summary.ratings;
  const manual = game.isPicked && !game.isAutomatic;
  const destination = collection ? 'Rules' : 'Sources';
  const state = {
    selectionOrigin: page.name,
  };
  const title = encodeURIComponent(gameId);
  return (
    <Stack gap="md">
      <Group wrap="nowrap">
        <GameCover url={game.coverUrl} />
        <div>
          <Title
            order={3}
            size="md"
          >
            {game.name}
          </Title>
          <Text
            c="dimmed"
            size="sm"
          >
            {game.system.name}
          </Text>
        </div>
      </Group>
      <div className={classes.verdict}>
        <Text
          size="sm"
          fw={650}
        >
          {page.name} · {detail.selected ? 'Selected' : 'Outside selection'}
        </Text>
        {!collection && (
          <>
            <Group
              gap="xs"
              my="xs"
            >
              <Badge
                color={game.isLive ? 'teal' : 'gray'}
                variant="light"
              >
                Live · {game.isLive ? 'Included' : 'Absent'}
              </Badge>
              <Badge
                color={detail.draftReason ? 'orange' : 'teal'}
                variant="light"
              >
                Draft · {detail.draftReason ? 'Hidden' : 'Included'}
              </Badge>
            </Group>
            <Text
              size="xs"
              c="dimmed"
            >
              Reasons reflect the saved Draft. Live shows published access.
            </Text>
          </>
        )}
        {collection && (
          <Text size="sm">Shared collection · Each library applies its own limits.</Text>
        )}
      </div>
      <Stack gap="xs">
        <Text
          fw={650}
          size="sm"
        >
          {collection ? 'Membership' : 'Draft sources'}
        </Text>
        {manual && (
          <Text size="sm">
            {rules.length
              ? 'Pinned · Stays if the rules stop matching.'
              : 'Handpicked individually.'}
          </Text>
        )}
        {detail.hasNote && (
          <Text size="sm">A private note is saved. It does not affect membership.</Text>
        )}
        {game.isSkipped && (
          <Text size="sm">Skipped across all ongoing rules, including future matches.</Text>
        )}
        {game.isExcluded && (
          <Text size="sm">Excluded from this library only, across all sources.</Text>
        )}
        {rules.map((r) => (
          <Text
            key={r.key}
            size="sm"
          >
            {ruleLabel(r)} · {game.isSkipped ? 'Skipped' : 'Matches'}
          </Text>
        ))}
        {collection && game.isAutomatic && !rules.length && (
          <Text size="sm">No rule still matches. Pin to keep it on the next update.</Text>
        )}
        {collection && !game.isPicked && rules.length > 0 && !game.isSkipped && (
          <Text size="sm">Waiting for review before joining this collection.</Text>
        )}
        {game.isSkipped && !rules.length && <Text size="sm">No rules currently match.</Text>}
        {detail.fromAllTrackedGames && <Text size="sm">All tracked games</Text>}
        {detail.matchesBuilder && (
          <Text size="sm">
            {page.selectionMode === 'Rules'
              ? 'Library rules'
              : 'Matching games in the library builder'}
          </Text>
        )}
        {detail.libraryInputs.map((input) => (
          <Text
            size="sm"
            key={input}
          >
            {input}
          </Text>
        ))}
        {summary.collections.map((source) => {
          const membership = detail.collections.find((s) => s.collectionId === source.id);
          if (!membership && source.role !== 'Require') return null;
          return (
            <div
              key={source.id}
              className={classes.origin}
            >
              <Text
                size="sm"
                fw={600}
              >
                {source.name} · {source.role}
              </Text>
              {source.bundleNames?.map((name, index) => (
                <Text
                  size="sm"
                  key={name + String(index)}
                >
                  Via bundle · {name}
                </Text>
              ))}
              {source.direct && !!source.bundleNames?.length && (
                <Text size="sm">Also linked directly</Text>
              )}
              {!membership ? (
                <Text size="sm">Missing from this required collection.</Text>
              ) : (
                <>
                  {membership.handpicked && !source.isSystem && <Text size="sm">Handpicked</Text>}
                  {!membership.handpicked && !membership.rules.length && (
                    <Text size="sm">Automatic · Leaving on update</Text>
                  )}
                  {membership.rules.map((rule) => (
                    <Text
                      size="sm"
                      key={rule}
                    >
                      {rule}
                    </Text>
                  ))}
                </>
              )}
              {!source.isSystem && (
                <Anchor
                  size="sm"
                  component={Link}
                  state={state}
                  to={`/collections/${source.id}?tab=selection&choiceGame=${title}`}
                >
                  Open collection rules →
                </Anchor>
              )}
            </div>
          );
        })}
      </Stack>
      {!collection && (
        <Stack gap={4}>
          <Text
            size="sm"
            fw={650}
          >
            Audience limits
          </Text>
          {[
            ...limits,
          ].map((reason) => (
            <Text
              size="sm"
              key={reason}
              c="orange"
            >
              {labels[reason] ?? reason}
            </Text>
          ))}
          <Text size="sm">
            {policy?.maxMinimumAge == null
              ? 'No age limit'
              : `Ratings up to ${policy.maxMinimumAge}+`}{' '}
            ·{' '}
            {policy?.unknownRatingPolicy === 'Allow'
              ? 'Unrated allowed'
              : policy?.unknownRatingPolicy === 'Hide'
                ? 'Unrated hidden'
                : 'Unrated held for review'}
          </Text>
          <Text size="sm">
            {page.includeUntrackedTitles ? 'Untracked games allowed' : 'Tracked games only'}
          </Text>
        </Stack>
      )}
      {!inside && (
        <Button
          component={Link}
          state={state}
          to={`/${collection ? 'collections' : 'libraries'}/${targetId}?tab=${collection ? 'selection' : 'sources'}&choiceGame=${title}`}
          rightSection={<IconArrowRight size={16} />}
          {...workspaceActionProps}
        >
          Manage in {destination}
        </Button>
      )}
    </Stack>
  );
}

function ReadExplanation(
  props: Target & {
    inside: boolean;
  },
) {
  const { collection, targetId, gameId } = props;
  const request = useQuery({
    queryKey: [
      'selection-why',
      collection,
      targetId,
      gameId,
    ],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const query = {
        scope: 'Inspect' as const,
        titleId: gameId,
        limit: 1,
      };
      const response = collection
        ? await listCollectionPicks({
            path: {
              collectionId: targetId,
            },
            query,
            signal,
          })
        : await listLibraryPicks({
            path: {
              libraryId: targetId,
            },
            query,
            signal,
          });
      if (!response.data)
        throw new Error(response.error?.detail ?? 'Could not check the saved selection.');
      return response.data;
    },
  });
  if (request.error)
    return (
      <Text c="red">
        {request.error.message}{' '}
        <Anchor
          component="button"
          onClick={() => void request.refetch()}
        >
          Retry
        </Anchor>
      </Text>
    );
  return request.data ? (
    <Explanation
      {...props}
      page={request.data}
    />
  ) : (
    <Skeleton h={170} />
  );
}

export function GameExplanation({
  targetId,
  gameId,
  collection = false,
  inside = false,
  compact = false,
  name,
}: Target & {
  name: string;
  inside?: boolean;
  compact?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const location = useLocation();
  const trigger = {
    id: `why-${gameId}`,
    'aria-label': `Why is ${name} here?`,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      rememberCatalogPosition(location.pathname + location.search, event);
      setOpened(true);
    },
  };
  return (
    <>
      {compact ? (
        <Anchor
          component="button"
          size="xs"
          {...trigger}
        >
          Why?
        </Anchor>
      ) : (
        <Button
          {...workspaceActionProps}
          variant="light"
          {...trigger}
        >
          Why is this here?
        </Button>
      )}
      {opened && (
        <Modal
          opened
          title="Why is this here?"
          centered
          onClose={() => setOpened(false)}
        >
          <ReadExplanation
            targetId={targetId}
            gameId={gameId}
            collection={collection}
            inside={inside}
          />
        </Modal>
      )}
    </>
  );
}
