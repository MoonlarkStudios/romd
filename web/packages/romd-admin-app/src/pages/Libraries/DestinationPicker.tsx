import {
  ActionIcon,
  Button,
  Group,
  Skeleton,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { listCollections, listLibraries } from '@romd/admin-api-client';
import {
  IconBooks,
  IconChevronRight,
  IconLock,
  IconPlus,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import classes from './AddTo.module.css';
import { type Destination, destinationKey } from './singleGameSelection';

export const recentDestinationsKey = (actor: string | undefined) =>
  [
    'add-to',
    'recent',
    actor,
  ] as const;

function useDestinations(
  target: Destination['target'],
  search: string,
  actor: string | undefined,
  enabled: boolean,
) {
  return useInfiniteQuery({
    enabled,
    queryKey: [
      'add-to',
      target,
      actor,
      search,
    ],
    initialPageParam: undefined as string | undefined,
    retry: false,
    gcTime: 0,
    queryFn: async ({ pageParam, signal }) => {
      const query = {
        query: search || undefined,
        cursor: pageParam,
        limit: 6,
      };
      if (target === 'Collection') {
        const { data, error } = await listCollections({
          query,
          signal,
        });
        if (!data || error) throw new Error('Could not load collections.');
        return {
          next: data.nextCursor,
          items: data.items.map(
            (c): Destination => ({
              target,
              id: c.id,
              name: c.name,
              cover: c.coverUrl,
              readOnly: c.isSystem,
              detail: c.isSystem
                ? 'System collection · Read only'
                : `${collectionBehaviorLabel(c.behavior)} · ${games(c.itemCount ?? 0)}`,
            }),
          ),
        };
      }
      const { data, error } = await listLibraries({
        query: {
          ...query,
          setupOnly: true,
        },
        signal,
      });
      if (!data || error) throw new Error('Could not load libraries.');
      return {
        next: data.nextCursor,
        items: data.items.map(
          (l): Destination => ({
            target,
            id: l.id,
            name: l.name,
            readOnly:
              l.configurationState !== 'Valid' || l.configuration?.titleSelectionMode !== 'Builder',
            detail:
              l.configurationState !== 'Valid'
                ? 'Library · Repair settings first'
                : l.configuration?.titleSelectionMode !== 'Builder'
                  ? 'Exceptions unavailable'
                  : l.publishedGameCount == null
                    ? 'Library · Draft'
                    : `Library · ${games(l.publishedGameCount)} live`,
          }),
        ),
      };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

function games(count: number) {
  return `${count.toLocaleString()} ${count === 1 ? 'game' : 'games'}`;
}

function DestinationGroup({
  title,
  items,
  result,
  choose,
}: {
  title: string;
  items: Destination[];
  result?: ReturnType<typeof useDestinations>;
  choose: (destination: Destination) => void;
}) {
  if (!items.length && !result?.isPending && !result?.isError && !result?.hasNextPage) return null;
  return (
    <section aria-label={title}>
      <Text
        className="romd-eyebrow"
        c="dimmed"
        mb={4}
      >
        {title}
      </Text>
      {result?.isPending && <Skeleton height={54} />}
      {items.map((destination) => (
        <UnstyledButton
          key={destinationKey(destination)}
          className={classes.destination}
          disabled={destination.readOnly}
          onClick={() => choose(destination)}
        >
          {destination.target === 'Collection' ? (
            <GameCover
              url={destination.cover}
              className={classes.thumb}
            />
          ) : (
            <span className={classes.library}>
              <IconBooks size={21} />
            </span>
          )}
          <span className={classes.copy}>
            <Text
              component="span"
              className="romd-card-title"
            >
              {destination.name}
            </Text>
            <Text
              component="span"
              size="xs"
              c="dimmed"
            >
              {destination.detail}
            </Text>
          </span>
          {destination.readOnly ? <IconLock size={16} /> : <IconChevronRight size={16} />}
        </UnstyledButton>
      ))}
      {result?.isError ? (
        <Group gap="xs">
          <Text
            role="alert"
            size="sm"
          >
            {result.error.message}
          </Text>
          <Button
            variant="subtle"
            size="compact-sm"
            onClick={() =>
              result.isFetchNextPageError ? void result.fetchNextPage() : void result.refetch()
            }
          >
            Retry
          </Button>
        </Group>
      ) : (
        result?.hasNextPage && (
          <Button
            {...workspaceActionProps}
            size="compact-sm"
            variant="subtle"
            mt={4}
            loading={result.isFetchingNextPage}
            onClick={() => void result.fetchNextPage()}
          >
            More {title.toLowerCase()}
          </Button>
        )
      )}
    </section>
  );
}

export function DestinationPicker({
  choose,
  hidden,
  onCreate,
  allowExceptions = true,
  actor,
}: {
  actor?: string;
  allowExceptions?: boolean;
  choose: (destination: Destination) => void;
  hidden: boolean;
  onCreate?: (suggestion: string) => void;
}) {
  const [text, setText] = useState('');
  const [search] = useDebouncedValue(text.trim(), 200);
  const [exceptions, setExceptions] = useState(false);
  const showDrafts = allowExceptions && exceptions;
  const showLists = !showDrafts;
  const scope = showDrafts ? 'Libraries' : 'Collections';
  const collections = useDestinations('Collection', search, actor, showLists);
  const libraries = useDestinations('Library', search, actor, showDrafts);
  const lists = collections.data?.pages.flatMap((p) => p.items) ?? [];
  const drafts = libraries.data?.pages.flatMap((p) => p.items) ?? [];
  // Store only recent links in this admin's session. Resolve them afresh
  // before every review, including destinations outside the first page.
  const cache = useQueryClient();
  const previous =
    search || showDrafts
      ? []
      : (cache.getQueryData<Destination[]>(recentDestinationsKey(actor)) ?? []);
  const recent = previous
    .map(
      (item) =>
        [
          ...lists,
          ...drafts,
        ].find((d) => destinationKey(d) === destinationKey(item)) ?? item,
    )
    .filter((item) => !item.readOnly && item.target === 'Collection');
  const rest = (d: Destination) =>
    !recent.some((item) => destinationKey(item) === destinationKey(d));
  const empty =
    !recent.length &&
    (!showLists || (!lists.length && collections.isSuccess)) &&
    (!showDrafts || (!drafts.length && libraries.isSuccess));
  return (
    <div hidden={hidden}>
      <TextInput
        data-autofocus
        aria-label={showLists ? 'Search collections' : 'Search libraries'}
        placeholder={showLists ? 'Search collections' : 'Search libraries'}
        leftSection={<IconSearch size={17} />}
        autoComplete="off"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        maxLength={200}
        rightSection={
          text && (
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label="Clear search"
              onClick={() => setText('')}
            >
              <IconX size={15} />
            </ActionIcon>
          )
        }
      />
      {showDrafts && (
        <Text
          mt="sm"
          size="sm"
          c="dimmed"
        >
          Allow individual games in one library, even when they fall outside its audience limits.
        </Text>
      )}
      {showLists && onCreate && (
        <Button
          {...workspaceActionProps}
          mt="xs"
          fullWidth
          variant="light"
          leftSection={<IconPlus size={16} />}
          onClick={() => onCreate(text.trim())}
        >
          New collection
        </Button>
      )}
      <Stack
        key={scope + search}
        className={classes.results}
        gap="md"
        mt="md"
      >
        {text.trim() !== search ? (
          <Skeleton height={55} />
        ) : empty ? (
          <Text
            size="sm"
            c="dimmed"
            role="status"
          >
            {search ? 'No matches. Try a different name.' : `No ${scope.toLowerCase()} yet.`}
          </Text>
        ) : (
          <>
            <DestinationGroup
              title="Recent"
              items={recent}
              choose={choose}
            />
            {showLists && (
              <DestinationGroup
                title="Collections"
                items={lists.filter(rest)}
                result={collections}
                choose={choose}
              />
            )}
            {showDrafts && (
              <DestinationGroup
                title="Libraries"
                items={drafts.filter(rest)}
                result={libraries}
                choose={choose}
              />
            )}
          </>
        )}
      </Stack>
      {allowExceptions && (
        <Button
          variant="subtle"
          color="gray"
          mt="sm"
          fullWidth
          onClick={() => {
            setText('');
            setExceptions(!showDrafts);
          }}
        >
          {showDrafts ? 'Back to collections' : 'Make a library exception…'}
        </Button>
      )}
    </div>
  );
}
