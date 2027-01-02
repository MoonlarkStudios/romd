import type { GameSelection, LibraryPickGame, LibraryPickPage } from '@romd/admin-api-client';
import { listCollectionPicks, listLibraryPicks } from '@romd/admin-api-client';
import { ApiClientError } from '../../hooks/api/useLibraryManagement';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import { previewSelection } from './useLibraryPicks';

export type Destination = {
  target: GameSelection['target'];
  id: string;
  name: string;
  detail: string;
  cover?: string | null;
  readOnly?: boolean;
};

export const recentDestinationsKey = (actor: string | undefined) =>
  [
    'add-to',
    'recent',
    actor,
  ] as const;

export function destinationKey(destination: Destination) {
  return `${destination.target}:${destination.id}`;
}

function singleGameChoice(destination: Destination, page: LibraryPickPage, game: LibraryPickGame) {
  const { target, id: targetId } = destination;
  const collection = target === 'Collection';
  const dynamic = page.collectionBehavior === 'Smart';
  const permanent = game.isPicked && !game.isAutomatic;
  const restoring = game.isSkipped || game.isExcluded;
  const saved = permanent && !restoring;
  const supplied = game.selection?.selected || game.isAutomatic;
  const ids = [
    game.id,
  ];
  const selection: GameSelection = {
    target,
    targetId,
    revision: page.revision,
    add: game.isAutomatic || permanent ? [] : ids,
    remove: [],
    except: [],
    filters: [],
    ...(restoring || game.isAutomatic
      ? {
          rules: {
            skip: [],
            restore: game.isSkipped ? ids : [],
            pin: game.isAutomatic ? ids : [],
            ...(game.isExcluded
              ? {
                  clearExclusion: ids,
                }
              : {}),
          },
        }
      : {}),
  };
  const action = !collection
    ? saved
      ? 'Already allowed'
      : `Allow in ${page.name}`
    : saved
      ? 'Already handpicked'
      : restoring
        ? permanent
          ? 'Clear exclusion'
          : 'Restore and add'
        : collection
          ? game.isAutomatic
            ? 'Pin to keep'
            : dynamic
              ? 'Pin game'
              : 'Add game'
          : 'Add game';
  const origins =
    game.selection?.collections
      .map((origin) =>
        page.summary?.collections.find((source) => source.id === origin.collectionId),
      )
      .filter((source) => source?.role === 'Include')
      .map((source) => source?.name) ?? [];
  const from = [
    ...origins,
    game.selection?.fromAllTitles && 'All titles',
    game.selection?.fromAllTrackedGames && 'All tracked games',
    (game.isAutomatic || game.selection?.matchesBuilder) && 'a saved rule',
    ...(game.selection?.libraryInputs
      .filter((i) => i.endsWith(' · matched'))
      .map((i) => i.split(' · ')[0]) ?? []),
  ]
    .filter(Boolean)
    .join(', ');
  const explanation = !collection
    ? saved
      ? 'Already allowed in this library. Manage exceptions in Edit library.'
      : `${restoring ? 'This replaces the current exclusion. ' : supplied ? `Already included${from ? ` through ${from}` : ''}. ` : ''}Allow this game for everyone assigned to ${page.name} after publication, even outside its collections and audience limits.`
    : saved
      ? 'This game is already in the collection. Its position and notes will stay the same.'
      : restoring
        ? 'Clear the saved skip and keep this game as a handpick.'
        : game.isAutomatic
          ? 'A rule already includes this game. Pin it to keep its position even if it stops matching.'
          : dynamic
            ? 'Add this game to the end and keep it through future rule changes.'
            : 'Add this game to the end of the collection.';
  return {
    game,
    selection,
    saved,
    action,
    explanation,
    name: page.name,
    kind: collection ? collectionBehaviorLabel(page.collectionBehavior) : 'Library exception',
  };
}

// Inspect one title only after a destination is chosen. Never fetch the full
// collection or send a separate membership request for every search result.
export async function reviewSingleGame(
  destination: Destination,
  titleId: string,
  signal: AbortSignal,
) {
  const query = {
    scope: 'Inspect' as const,
    titleId,
    limit: 1,
  };
  const result =
    destination.target === 'Collection'
      ? await listCollectionPicks({
          path: {
            collectionId: destination.id,
          },
          query,
          signal,
        })
      : await listLibraryPicks({
          path: {
            libraryId: destination.id,
          },
          query,
          signal,
        });
  const page = result.data;
  const game = page?.titles.items.find((item) => item.id === titleId);
  if (!page || !game)
    throw new ApiClientError(
      result.error?.detail ?? 'This game or destination is no longer available.',
      result.response?.status,
    );
  const choice = singleGameChoice(destination, page, game);
  if (choice.saved)
    return {
      ...choice,
      preview: null,
    };
  const preview = await previewSelection(
    {
      selection: choice.selection,
      review: true,
    },
    signal,
  );
  if (
    !preview.reviewKey ||
    preview.items.items.length !== 1 ||
    preview.items.items[0].id !== titleId
  )
    throw new Error('The game changed. Check it again before saving.');
  return {
    ...choice,
    preview,
  };
}
