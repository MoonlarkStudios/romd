import { ActionIcon, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconChevronRight, IconHistory, IconStack2 } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCatalogSearch, useCollections } from '../../hooks/useConsumerLibrary';
import { ArtworkFallback } from '../library/ArtworkFallback';
import { ArtworkImage } from '../library/ArtworkImage';
import { gameCount } from '../library/CollectionCards';
import { TitleLink } from '../navigation/TitleLink';
import { StatusState } from '../status/StatusState';
import { fold, matchingCollections, quickMatches } from './collectionSearch';
import classes from './SearchResults.module.css';
import type { useRecentSearches } from './useRecentSearches';

export function Recents({
  history,
  select,
}: {
  history: ReturnType<typeof useRecentSearches>;
  select: (term: string) => void;
}) {
  if (!history.items.length) return null;
  return (
    <Group
      gap="xs"
      aria-label="Recent searches"
      role="group"
    >
      {history.items.map((term) => (
        <Button
          key={term}
          variant="default"
          radius="xl"
          size="sm"
          maw="100%"
          leftSection={<IconHistory size={16} />}
          onClick={() => select(term)}
        >
          {term}
        </Button>
      ))}
      <Button
        color="gray"
        variant="subtle"
        size="sm"
        onClick={history.clear}
      >
        Clear recent searches
      </Button>
    </Group>
  );
}

export function CollectionMatches({
  term,
  onSelect,
  limit = 4,
  compact = false,
}: {
  term: string;
  onSelect: () => void;
  limit?: number;
  compact?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const collections = useCollections();
  const failure = collections.isError && (
    <StatusState
      kind="error"
      message="Collections could not be searched."
      onRetry={() => void collections.refetch()}
      retrying={collections.isRefetching}
    />
  );
  const all = matchingCollections(collections.data ?? [], term);
  const matches = all.sort(
    (a, b) => Number(fold(b.name).includes(fold(term))) - Number(fold(a.name).includes(fold(term))),
  );
  if (!failure && !matches.length) return null;
  const search = `?q=${encodeURIComponent(term)}`;
  const results = failure || (
    <section aria-label="Matching collections">
      <Group
        justify="space-between"
        mb="xs"
      >
        <span className="romd-eyebrow">Collections</span>
        {matches.length > limit && (
          <Link
            className={classes.more}
            to={`/collections${search}`}
            onClick={onSelect}
          >
            All {matches.length} collections
          </Link>
        )}
      </Group>
      <div className={classes.matches}>
        {matches.slice(0, limit).map((c) => (
          <Link
            key={c.id}
            to={`/collections/${c.id}`}
            state={{
              collectionsSearch: search,
            }}
            className={classes.match}
            onClick={onSelect}
          >
            <IconStack2
              size={20}
              aria-hidden
            />
            <span>
              <span className="romd-card-title">{c.name}</span>
              {c.itemCount != null && (
                <span className="romd-metadata">{gameCount(c.itemCount)}</span>
              )}
            </span>
            <IconChevronRight
              size={17}
              aria-hidden
            />
          </Link>
        ))}
      </div>
    </section>
  );
  if (!compact) return results;
  const label = failure
    ? 'Search collections'
    : `${matches.length} matching ${matches.length === 1 ? 'collection' : 'collections'}`;
  return (
    <>
      <ActionIcon
        variant="light"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => setOpened(true)}
      >
        <IconStack2 size={18} />
      </ActionIcon>
      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        centered
        title="Matching collections"
      >
        {results}
      </Modal>
    </>
  );
}

export function InstantSearch({
  query,
  open,
  select,
  history,
}: {
  query: string;
  open: () => void;
  select: (term: string) => void;
  history: ReturnType<typeof useRecentSearches>;
}) {
  const [term] = useDebouncedValue(query.trim(), 220);
  if (!query.trim())
    return (
      <Recents
        history={history}
        select={select}
      />
    );
  if (!term || query.trim() !== term)
    return (
      <Text
        size="sm"
        c="dimmed"
      >
        Searching…
      </Text>
    );
  return (
    <QuickResults
      term={term}
      open={open}
      select={select}
    />
  );
}

function QuickResults({
  term,
  open,
  select,
}: {
  term: string;
  open: () => void;
  select: (term: string) => void;
}) {
  const query = useCatalogSearch(
    {
      query: term,
      sortBy: 'relevance',
    },
    {
      limit: 36,
    },
  );
  const titles = query.data?.pages[0]?.items ?? [];
  return (
    <Stack gap="md">
      <CollectionMatches
        term={term}
        onSelect={open}
        limit={2}
      />
      <section aria-label="Matching games">
        <span className="romd-eyebrow">Games</span>
        {query.isError ? (
          <StatusState
            kind="error"
            message="Games could not be searched."
            onRetry={() => void query.refetch()}
            retrying={query.isRefetching}
          />
        ) : query.isLoading ? (
          <StatusState
            kind="loading"
            label="Searching games"
          />
        ) : !titles.length ? (
          <Text
            size="sm"
            c="dimmed"
          >
            No matching games
          </Text>
        ) : (
          quickMatches(titles, term).map((game) => (
            <TitleLink
              key={game.id}
              to={`/titles/${game.id}`}
              className={classes.game}
              onClick={open}
            >
              <ArtworkImage
                artwork={game.artwork}
                style={{
                  width: '2.5rem',
                  height: '3rem',
                  flexShrink: 0,
                }}
                fullImagePosition="center"
                fallback={
                  <ArtworkFallback
                    name={game.name}
                    fontSize={14}
                  />
                }
              />
              <span>
                <span className="romd-card-title">{game.name}</span>
                <span className="romd-metadata">
                  {game.system.compactLabel}
                  {game.matchedName && ` · Matched as ${game.matchedName}`}
                </span>
              </span>
            </TitleLink>
          ))
        )}
      </section>
      <Button
        variant="light"
        onClick={() => select(term)}
      >
        See all results and filters
      </Button>
    </Stack>
  );
}
