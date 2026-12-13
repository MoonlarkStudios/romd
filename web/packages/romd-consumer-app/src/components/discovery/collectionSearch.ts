import type { ConsumerCollection, ConsumerTitleCard } from '@romd/consumer-api-client';
export const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function matchingCollections(collections: ConsumerCollection[], query: string) {
  const terms = fold(query).split(' ');
  return collections.filter((c) => {
    const text = fold(
      [
        c.name,
        c.description,
        c.system?.name,
        c.system?.compactLabel,
      ].join(' '),
    );
    return terms.every((term) => text.includes(term));
  });
}

// The server also finds credits and alternate titles. In the compact list,
// put literal name matches first and preserve relevance within a tier.
export function quickMatches(games: ConsumerTitleCard[], term: string) {
  const search = fold(term);
  const rank = (game: ConsumerTitleCard) => {
    const name = fold(game.name);
    if (name === search) return 0;
    if (name.startsWith(search)) return 1;
    if (name.includes(search)) return 2;
    if (game.matchedName && fold(game.matchedName).includes(search)) return 3;
    return 4;
  };
  return [
    ...games,
  ]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 4);
}
