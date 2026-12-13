import { useEffect } from 'react';
import {
  useCatalogSearch,
  useCollectionDetail,
  useCollectionTitles,
} from '../../hooks/useConsumerLibrary';
import type { ConsumerTitleDetail } from '../../types/consumerTitle';
import type { ReturnContext } from '../navigation/titleNavigation';
import { TitleRail } from './TitleRail';

/** Keep the curator's order and notes when the player came from a collection.
 * Other entry points use a single catalog page from the same published library. */
export function TitleDiscovery({
  title,
  origin,
}: {
  title: ConsumerTitleDetail;
  origin: ReturnContext;
}) {
  const collectionId =
    origin.section === 'collections'
      ? origin.href.split(/[?#]/)[0].split('/')[2]
      : origin.collectionId;
  return collectionId ? (
    <CollectionGames
      id={collectionId}
      origin={origin}
      title={title}
    />
  ) : (
    <RelatedGames title={title} />
  );
}

function CollectionGames({
  id,
  origin,
  title,
}: {
  id: string;
  origin: ReturnContext;
  title: ConsumerTitleDetail;
}) {
  const collection = useCollectionDetail(id);
  const members = useCollectionTitles(id);
  const games = members.data?.pages.flatMap((page) => page.items) ?? [];
  const currentIndex = games.findIndex((game) => game.id === title.id);
  // The title may be on a later page, or the next game just past a page boundary.
  const { fetchNextPage, hasNextPage, isFetching, isError } = members;
  const windowSize = 13;
  const before = 4;
  const end = Math.max(0, currentIndex - before) + windowSize;
  useEffect(() => {
    if (!hasNextPage || isFetching || isError) return;
    if (currentIndex < 0 || games.length < end) void fetchNextPage();
  }, [
    currentIndex,
    games.length,
    end,
    hasNextPage,
    isFetching,
    isError,
    fetchNextPage,
  ]);

  if (currentIndex < 0) {
    if (isError || (members.data && !hasNextPage)) return <RelatedGames title={title} />;
    return null;
  }
  const fromCollection = origin.section === 'collections';
  const name = collection.data?.name ?? (fromCollection ? origin.label : 'this collection');
  // Long series should keep the games nearest this one within reach.
  const start = Math.max(0, Math.min(currentIndex - before, games.length - windowSize));
  const others = games.slice(start, start + windowSize).filter((game) => game.id !== title.id);
  return (
    <TitleRail
      title={`More from ${name}`}
      titles={others}
      subtitle={collection.data?.description}
      seeAllTo={fromCollection ? origin.href : `/collections/${id}`}
    />
  );
}

function RelatedGames({ title }: { title: ConsumerTitleDetail }) {
  const genre = title.genre?.trim();
  const filter = genre
    ? {
        genre,
      }
    : {
        systemKey: title.system.key,
      };
  const similar = useCatalogSearch(
    {
      ...filter,
      sortBy: 'rating',
    },
    {
      limit: 13,
    },
  );
  const others =
    similar.data?.pages[0]?.items.filter((game) => game.id !== title.id).slice(0, 12) ?? [];
  return (
    <TitleRail
      title={genre ? 'More like this' : `More on ${title.system.compactLabel}`}
      titles={others}
    />
  );
}
