import { Stack, Title, VisuallyHidden } from '@mantine/core';
import type { ConsumerCollection } from '@romd/consumer-api-client';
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
  const collections = (collectionsQuery.data ?? []).slice(0, 10);
  const playLaterTitles = playLaterQuery.data?.pages[0]?.items ?? [];
  const readyToPlay = readyToPlayQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const topRated = topRatedQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const recentlyPlayedIds = new Set((recentlyPlayedQuery.data ?? []).map((title) => title.id));
  const spotlights = topRated
    .filter((title) => title.rating != null && Number.isFinite(Number(title.rating)))
    .slice(0, 3);
  const spotlightIds = new Set(spotlights.map((title) => title.id));
  const distinctTopRated = topRated.filter(
    (title) =>
      !readyToPlay.some((ready) => ready.id === title.id) &&
      !recentlyPlayedIds.has(title.id) &&
      !spotlightIds.has(title.id),
  );
  const exploreTitles = readyToPlay.filter(
    (title) => !recentlyPlayedIds.has(title.id) && !spotlightIds.has(title.id),
  );

  const emptyLibrary = library?.counts.ownedTitleCount === 0;
  const loadingSpotlight = !emptyLibrary && (libraryQuery.isLoading || topRatedQuery.isLoading);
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
    <Stack
      gap="var(--romd-page-gap)"
      className="romd-home"
    >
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

      {collectionsQuery.isError && (
        <StatusState
          kind="error"
          message="Your shelves could not be loaded."
          onRetry={() => void collectionsQuery.refetch()}
        />
      )}

      {available && collections.length > 0 && (
        <Stack gap="xl">
          {(collectionsQuery.data ?? [])
            .filter((collection) => collection.isFeatured !== false)
            .slice(0, 5)
            .map((collection) => (
              <CollectionTitleRail
                key={collection.id}
                collection={collection}
              />
            ))}
        </Stack>
      )}
    </Stack>
  );
}

interface CollectionTitleRailProps {
  collection: ConsumerCollection;
}

function CollectionTitleRail({ collection }: CollectionTitleRailProps) {
  const titlesQuery = useCollectionTitles(collection.id);
  const titles = titlesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  if (titles.length === 0) {
    return null;
  }

  return (
    <TitleRail
      title={collection.name}
      subtitle={collection.description ?? null}
      seeAllTo={`/collections/${collection.id}`}
      titles={titles}
    />
  );
}
