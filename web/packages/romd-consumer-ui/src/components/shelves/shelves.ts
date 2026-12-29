import type { ShelfArtwork } from '../../artwork/delivery';
import type { GameMetadataProps } from '../metadata/GameMetadata';

/** The display fields shared by the portals. Eligibility and actions stay with the host. */
export interface ShelfGame {
  id: string;
  name: string;
  platformName?: string;
  system?: GameMetadataProps['system'] | null;
  releaseDate?: string | null;
  artwork?: readonly ShelfArtwork[];
  coverUrl?: string | null;
}

export interface ShelfCollection {
  id: string;
  name: string;
  description?: string | null;
  coverUrl?: string | null;
  itemCount?: number;
  isFeatured?: boolean;
  system?: {
    compactLabel: string;
  } | null;
}

export interface HomeShelf {
  collection: ShelfCollection;
  games: readonly ShelfGame[];
}

export function featuredCollections<T extends ShelfCollection>(collections: readonly T[]) {
  // Consumer collections may omit optional flags. Exclude only known empty or unfeatured shelves.
  return collections.filter((c) => c.isFeatured !== false && c.itemCount !== 0).slice(0, 5);
}

export function spotlightGames<Game extends ShelfGame, Collection extends ShelfCollection>(
  shelves: readonly {
    collection: Collection;
    games: readonly Game[];
  }[],
) {
  // Give each of the first three picks a turn before drawing a second game from any of them.
  const selected = new Map<
    string,
    Game & {
      collection: Collection;
    }
  >();
  const picks = shelves.slice(0, 3);
  for (let round = 0; round < 3 && selected.size < 3; round++) {
    for (const { collection, games } of picks) {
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

/** Show different covers directly below the lead collection's spotlight. */
export function homeRails<T>(shelves: readonly T[]) {
  const [lead, ...others] = shelves;
  return lead && others.length
    ? [
        ...others,
        lead,
      ]
    : shelves;
}
