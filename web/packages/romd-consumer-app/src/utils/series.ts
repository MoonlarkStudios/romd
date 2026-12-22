import type { ConsumerCollectionTitle, RecentlyPlayedTitle } from '@romd/consumer-api-client';

// A recorded play is a place to return to, never evidence of finishing a game.
// The API orders recents newest first and collection members in curator order.
export function seriesPosition(
  games: ConsumerCollectionTitle[],
  recent: RecentlyPlayedTitle[],
  hasMore = false,
) {
  const positions = new Map(
    games.map((game, i) => [
      game.id,
      i,
    ]),
  );
  for (const title of recent) {
    const i = positions.get(title.id);
    if (i !== undefined)
      return {
        last: games[i],
        next: games[i + 1],
      };
    // The newer title could be on a page we haven't seen yet.
    if (hasMore) break;
  }
  return undefined;
}
