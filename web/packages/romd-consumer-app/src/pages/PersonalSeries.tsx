import { Title } from '@mantine/core';
import type {
  ConsumerCollection,
  ConsumerCollectionTitle,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { IconChevronRight } from '@tabler/icons-react';
import { type InfiniteData, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArtworkFallback } from '../components/library/ArtworkFallback';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { StatusState } from '../components/status/StatusState';
import {
  consumerQueryKeys,
  useCollections,
  useCollectionTitles,
} from '../hooks/useConsumerLibrary';
import { seriesPosition } from '../utils/series';
import classes from './MyGames.module.css';

function Cover({ game }: { game: ConsumerCollectionTitle }) {
  return (
    <div className={classes.box}>
      <ArtworkImage
        artwork={game.artwork}
        fullImagePosition="center"
        style={{
          height: '100%',
        }}
        fallback={<ArtworkFallback name={game.name} />}
      />
    </div>
  );
}

function SeriesLink({
  collection,
  recent,
}: {
  collection: ConsumerCollection;
  recent: RecentlyPlayedTitle[];
}) {
  const query = useCollectionTitles(collection.id);
  const games = query.data?.pages.flatMap((page) => page.items) ?? [];
  const position = seriesPosition(games, recent, query.hasNextPage);
  if (!position || query.isError || games.length < 2) return null;
  const { last, next } = position;
  const behind = next ?? games[games.indexOf(last) - 1];
  return (
    <li>
      <Link
        to={`/collections/${collection.id}`}
        className={classes.seriesLink}
        aria-label={collection.name}
        data-controller-label={collection.name}
        data-controller-select="View collection"
      >
        <div
          aria-hidden
          className={classes.pair}
        >
          {behind && <Cover game={behind} />}
          <Cover game={last} />
        </div>
        <div className={classes.description}>
          <span className="romd-section-heading">
            {collection.name}
            {collection.itemCount != null && (
              <small className="romd-metadata">{collection.itemCount} games</small>
            )}
          </span>
          <span className="romd-metadata">Last played · {last.name}</span>
          {next && <span className="romd-metadata">Next in order · {next.name}</span>}
        </div>
        <IconChevronRight
          size={20}
          aria-hidden
        />
      </Link>
    </li>
  );
}

export function PersonalSeries({ recent }: { recent: RecentlyPlayedTitle[] }) {
  const collections = useCollections();
  const cache = useQueryClient();
  if (collections.isError)
    return (
      <StatusState
        kind="error"
        message="Your collections could not be loaded."
        onRetry={() => void collections.refetch()}
      />
    );
  // The title API doesn't enumerate collections. Prefer known matches from visited
  // shelves, then sample the same five featured collections as Home. Never crawl the catalog.
  const known: ConsumerCollection[] = [];
  const featured: ConsumerCollection[] = [];
  for (const collection of collections.data ?? []) {
    if (collection.itemCount === 0 || collection.itemCount === 1) continue;
    const cached = cache.getQueryData<
      InfiniteData<{
        items: ConsumerCollectionTitle[];
      }>
    >(consumerQueryKeys.collectionTitles(collection.id));
    if (
      cached?.pages.some((page) =>
        page.items.some((game) => recent.some((title) => title.id === game.id)),
      )
    )
      known.push(collection);
    else if (collection.isFeatured !== false) featured.push(collection);
  }
  const candidates = [
    ...known,
    ...featured,
  ].slice(0, 5);
  if (!candidates.length) return null;
  return (
    <section className={classes.series}>
      <Title
        order={2}
        className="romd-section-heading"
      >
        In your series
      </Title>
      <ul className="romd-plain-list">
        {candidates.map((collection) => (
          <SeriesLink
            key={collection.id}
            collection={collection}
            recent={recent}
          />
        ))}
      </ul>
    </section>
  );
}
