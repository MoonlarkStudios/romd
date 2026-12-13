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
    origin.section === 'collections' ? origin.href.split(/[?#]/)[0].split('/')[2] : undefined;
  return collectionId ? (
    <CollectionGames
      id={collectionId}
      origin={origin}
      current={title.id}
    />
  ) : (
    <RelatedGames title={title} />
  );
}

function CollectionGames({
  id,
  origin,
  current,
}: {
  id: string;
  origin: ReturnContext;
  current: string;
}) {
  const collection = useCollectionDetail(id);
  const members = useCollectionTitles(id);
  const games = members.data?.pages.flatMap((page) => page.items) ?? [];
  const currentIndex = games.findIndex((game) => game.id === current);
  // Long series should keep the games nearest this one within reach.
  const start = Math.max(0, Math.min(currentIndex - 4, games.length - 13));
  const others = games
    .slice(start, start + 13)
    .filter((game) => game.id !== current)
    .slice(0, 12);
  return (
    <TitleRail
      title={`More from ${collection.data?.name ?? origin.label}`}
      titles={others}
      subtitle={collection.data?.description}
      seeAllTo={origin.href}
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
