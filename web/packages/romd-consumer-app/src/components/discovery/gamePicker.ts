import {
  type ConsumerTitleCard,
  listConsumerCatalog,
  listConsumerCollectionTitles,
} from '@romd/consumer-api-client';
import type { ConsumerCatalogSearchParams } from '../../hooks/useConsumerLibrary';
import { collectConsumerPages } from '../../services/collectConsumerPages';

export type PickSource =
  | {
      collectionId: string;
    }
  | {
      filters: ConsumerCatalogSearchParams;
    };

export function pickScope(source: PickSource) {
  if ('collectionId' in source)
    return [
      'collection',
      source.collectionId,
    ];
  const { query, systemKey, genre } = source.filters;
  return [
    'catalog',
    query?.toLowerCase(),
    systemKey,
    genre,
  ];
}

// Start with the pages the user has already browsed. Fetch the remainder only
// on request so every matching title has a chance, including later letters.
export async function remainingGames(source: PickSource, cursor: string, signal: AbortSignal) {
  return collectConsumerPages<ConsumerTitleCard>(async (next) => {
    const query = {
      cursor: next ?? cursor,
      limit: 100,
    };
    const result =
      'collectionId' in source
        ? await listConsumerCollectionTitles({
            path: {
              collectionId: source.collectionId,
            },
            query,
            signal,
          })
        : await listConsumerCatalog({
            query: {
              ...source.filters,
              ...query,
            },
            signal,
          });
    if (!result.data || result.error) throw new Error('Could not load all games.');
    return result.data;
  });
}

export function chooseGame(games: ConsumerTitleCard[], seen: readonly string[]) {
  const tried = new Set(seen);
  const remaining = games.filter((game) => !tried.has(game.id));
  return remaining[Math.floor(Math.random() * remaining.length)];
}
