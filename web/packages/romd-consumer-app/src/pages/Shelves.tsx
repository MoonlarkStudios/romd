import { Stack, Title, VisuallyHidden } from '@mantine/core';
import type { ConsumerCollection, ConsumerTitleCard } from '@romd/consumer-api-client';
import { IconArrowRight } from '@tabler/icons-react';
import { Link } from 'react-router';
import { HomeBackdrops } from '../components/library/GameBackdrop';
import {
  SpotlightCarousel,
  SpotlightCarouselSkeleton,
} from '../components/library/SpotlightCarousel';
import { TitleRail, TitleRailSkeleton } from '../components/library/TitleRail';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { LoadingAnnouncement, StatusState } from '../components/status/StatusState';
import {
  useCatalogSearch,
  useCollections,
  useCollectionTitles,
  useCurrentLibrary,
} from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRefreshLibrary } from '../hooks/useLibraryRefresh';
import { useRecentlyPlayed } from '../hooks/usePlayActivity';
import { usePlayLaterTitles } from '../hooks/usePlayLater';
import { ConsumerLibraryUnavailableError } from '../services/libraryErrors';

function CollectionsLink({ count }: { count: number }) {
  return (
    <Link
      className="romd-all-collections"
      data-controller-directory
      to="/collections"
    >
      {count === 1 ? 'All collections' : `All ${count} collections`}
      <IconArrowRight
        size={18}
        aria-hidden
      />
    </Link>
  );
}

function useShelf(collection?: ConsumerCollection) {
  const query = useCollectionTitles(collection?.id);
  if (!collection) return undefined;
  return {
    collection,
    query,
    games: query.data?.pages[0]?.items ?? [],
  };
}

type FeaturedShelf = NonNullable<ReturnType<typeof useShelf>>;
function Shelf({
  shelf: { collection, query, games },
  collectionCount,
}: {
  shelf: FeaturedShelf;
  collectionCount?: number;
}) {
  const directory = collectionCount && <CollectionsLink count={collectionCount} />;
  if (!games.length) {
    return (
      <>
        {query.isLoading && <TitleRailSkeleton />}
        {query.isError && (
          <StatusState
            kind="error"
            message={`Games in ${collection.name} could not be loaded.`}
            onRetry={() => void query.refetch()}
            retrying={query.isRefetching}
          />
        )}
        {directory}
      </>
    );
  }
  return (
    <TitleRail
      title={collection.name}
      collectionId={collection.id}
      subtitle={collection.description}
      seeAllTo={`/collections/${collection.id}`}
      titles={games}
      action={directory}
    />
  );
}

function featuredGames(shelves: FeaturedShelf[]) {
  // Give each featured collection a turn before drawing a second game from any one of them.
  const selected = new Map<
    string,
    ConsumerTitleCard & {
      collection: ConsumerCollection;
    }
  >();
  for (let round = 0; round < 3 && selected.size < 3; round++) {
    for (const { collection, games } of shelves) {
      const next = games.find((game) => !selected.has(game.id));
      if (next)
        selected.set(next.id, {
          ...next,
          collection,
        });
      if (selected.size === 3) break;
    }
  }
  return [
    ...selected.values(),
  ];
}

export function Shelves() {
  const libraryQuery = useCurrentLibrary();
  useDocumentTitle('Home');
  const refresh = useRefreshLibrary();
  const available = !!libraryQuery.data;
  const collectionsQuery = useCollections(undefined, available);
  const readyToPlayQuery = useCatalogSearch(
    {
      completeness: 'complete',
    },
    {
      limit: 18,
      enabled: available,
    },
  );
  const topRatedQuery = useCatalogSearch(
    {
      sortBy: 'rating',
    },
    {
      limit: 18,
      enabled: available,
    },
  );
  const recentlyPlayedQuery = useRecentlyPlayed(18, available);
  const playLaterQuery = usePlayLaterTitles(available);

  const library = libraryQuery.data;
  const collections = collectionsQuery.data ?? [];
  const emptyLibrary = library?.counts.ownedTitleCount === 0;
  // Only fetch game pages for the five promoted shelves, never the whole directory.
  const picks =
    available && !emptyLibrary
      ? collections.filter((c) => c.isFeatured !== false && c.itemCount !== 0).slice(0, 5)
      : [];
  const shelves = [
    useShelf(picks[0]),
    useShelf(picks[1]),
    useShelf(picks[2]),
    useShelf(picks[3]),
    useShelf(picks[4]),
  ].filter((shelf) => shelf !== undefined);
  const spotlightsFrom = shelves.slice(0, 3);
  const featured = featuredGames(spotlightsFrom);
  // The lead collection opens the hero. Show a different set of covers directly below it.
  const [lead, ...others] = shelves;
  const [firstRow, ...remainingRows] =
    lead && others.length
      ? [
          ...others,
          lead,
        ]
      : shelves;
  const playLaterTitles = playLaterQuery.data?.pages[0]?.items ?? [];
  const readyToPlay = readyToPlayQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const topRated = topRatedQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const recentlyPlayedIds = new Set((recentlyPlayedQuery.data ?? []).map((title) => title.id));
  const ranked = topRated
    .filter((title) => title.rating != null && Number.isFinite(Number(title.rating)))
    .slice(0, 3);
  const spotlights = featured.length ? featured : ranked;
  const promotedIds = new Set([
    ...spotlights.map((title) => title.id),
    ...shelves.flatMap((shelf) => shelf.games.map((game) => game.id)),
    ...playLaterTitles.map((title) => title.id),
  ]);
  const distinctTopRated = topRated.filter(
    (title) =>
      !readyToPlay.some((ready) => ready.id === title.id) &&
      !recentlyPlayedIds.has(title.id) &&
      !promotedIds.has(title.id),
  );
  const exploreTitles = readyToPlay.filter(
    (title) => !recentlyPlayedIds.has(title.id) && !promotedIds.has(title.id),
  );

  const loadingSpotlight =
    !emptyLibrary &&
    (libraryQuery.isLoading ||
      collectionsQuery.isLoading ||
      spotlightsFrom.some((shelf) => shelf.query.isLoading) ||
      (!featured.length && topRatedQuery.isLoading));
  const loadingExplore = !emptyLibrary && (libraryQuery.isLoading || readyToPlayQuery.isLoading);
  if (libraryQuery.isError) {
    if (libraryQuery.error instanceof ConsumerLibraryUnavailableError)
      return <LibraryUnavailable />;
    return (
      <StatusState
        kind="error"
        message="Your library could not be loaded."
        onRetry={() => void refresh()}
      />
    );
  }

  return (
    <HomeBackdrops>
      <VisuallyHidden>
        <Title order={1}>Your games</Title>
      </VisuallyHidden>

      {(loadingSpotlight || loadingExplore) && <LoadingAnnouncement label="Loading your games" />}
      {loadingSpotlight ? (
        <SpotlightCarouselSkeleton />
      ) : (
        spotlights.length > 0 && (
          <SpotlightCarousel
            key={spotlights.map((title) => title.id).join(':')}
            titles={spotlights}
          />
        )
      )}

      <Stack
        gap="var(--romd-page-gap)"
        className="romd-home-shelves"
        data-home-shelves
      >
        {firstRow ? (
          <Shelf
            shelf={firstRow}
            collectionCount={collections.length}
          />
        ) : (
          available &&
          !emptyLibrary &&
          collections.length > 0 && <CollectionsLink count={collections.length} />
        )}
        {collectionsQuery.isError && (
          <StatusState
            kind="error"
            message="Your collections could not be loaded."
            onRetry={() => void collectionsQuery.refetch()}
          />
        )}

        {available && !playLaterQuery.isError && playLaterTitles.length > 0 && (
          <TitleRail
            title="Play Later"
            seeAllTo="/play-later"
            seeAllLabel="See all"
            titles={playLaterTitles}
          />
        )}

        {available && (recentlyPlayedQuery.data?.length ?? 0) > 0 && (
          <TitleRail
            title="Recently Played"
            seeAllTo="/activity"
            titles={recentlyPlayedQuery.data ?? []}
          />
        )}

        {recentlyPlayedQuery.isError && (
          <StatusState
            kind="error"
            message="Your recently played games could not be loaded."
            onRetry={() => void recentlyPlayedQuery.refetch()}
          />
        )}
        {remainingRows.map((shelf) => (
          <Shelf
            key={shelf.collection.id}
            shelf={shelf}
          />
        ))}

        {readyToPlayQuery.isError && (
          <StatusState
            kind="error"
            message="Your games could not be loaded."
            onRetry={() => void readyToPlayQuery.refetch()}
          />
        )}
        {emptyLibrary && (
          <StatusState
            kind="empty"
            title="No games in your library yet"
            message="Games will appear after they are published to your library."
          />
        )}
        {loadingExplore ? (
          <TitleRailSkeleton />
        ) : (
          exploreTitles.length > 0 && (
            <TitleRail
              title="Explore your games"
              seeAllTo="/library"
              titles={exploreTitles}
            />
          )
        )}

        {topRatedQuery.isError && (
          <StatusState
            kind="error"
            message="Top rated games could not be loaded."
            onRetry={() => void topRatedQuery.refetch()}
          />
        )}

        {loadingSpotlight || loadingExplore ? (
          <TitleRailSkeleton />
        ) : (
          distinctTopRated.length > 0 && (
            <TitleRail
              title="Top Rated"
              seeAllTo="/library?sortBy=rating"
              titles={distinctTopRated}
            />
          )
        )}
      </Stack>
    </HomeBackdrops>
  );
}
