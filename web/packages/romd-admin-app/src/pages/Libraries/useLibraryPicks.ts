import { useDebouncedValue } from '@mantine/hooks';
import {
  type ApplyGameSelectionRequest,
  applyGameSelection,
  type CollectionRuleGroup,
  type GameSelection,
  type GameSelectionFilter,
  type GameSelectionItem,
  type LibraryPickGame,
  type LibraryPickPage,
  type LibraryPickScope,
  listCollectionPicks,
  listLibraryPicks,
  type PreviewGameSelectionRequest,
  previewGameSelection,
  type SavedGameRule,
} from '@romd/admin-api-client';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDraft } from '../../components/Administration/DraftGuard';
import { collectionKeys } from '../../hooks/api/useCollectionManagement';
import {
  ApiClientError,
  invalidateLibraries,
  libraryManagementKeys,
} from '../../hooks/api/useLibraryManagement';

export const pickLimit = 1000;
export const pickPageSize = 24;
export type PickFilters = {
  ruleKey?: string;
  sourceId?: string;
  titleId?: string;
  scope: LibraryPickScope;
  search: string;
  systemKey?: string;
  genre?: string;
  localFilesOnly: boolean;
};
const initial: PickFilters = {
  scope: 'Available',
  search: '',
  localFilesOnly: false,
};
type Capture = {
  filter: GameSelectionFilter;
  label: string;
  count: number;
};
type ExceptionGame = Pick<LibraryPickGame, 'id' | 'name' | 'system' | 'coverUrl'>;
export type Choice = 'release' | 'exclude' | 'clearExclusion';
export type CollectionBehavior = 'Smart' | 'Curated';
type Basket = {
  behavior?: CollectionBehavior;
  choices?: Map<string, Choice>;
  revision: string;
  captures: Capture[];
  pins: Map<string, ExceptionGame>;
  sync?: boolean;
  stop?: SavedGameRule;
  groups?: CollectionRuleGroup[];
  originalRules?: SavedGameRule[];
  manual: Map<string, LibraryPickGame>;
  exceptions: Map<string, ExceptionGame>;
};

export async function previewSelection(body: PreviewGameSelectionRequest, signal: AbortSignal) {
  const response = await previewGameSelection({
    body,
    signal,
  });
  if (response.error || !response.data)
    throw new ApiClientError(
      response.error?.detail ?? 'Could not check the selection.',
      response.response?.status,
    );
  return response.data;
}

export async function applySelection(selection: GameSelection, reviewKey: string) {
  return applyReviewedSelection({
    selection,
    reviewKey,
  });
}

export async function applyReviewedSelection(body: ApplyGameSelectionRequest) {
  const response = await applyGameSelection({
    body,
  });
  if (response.error || !response.data)
    throw new ApiClientError(
      response.error?.detail ?? 'Could not save. Your changes are still here.',
      response.response?.status,
    );
  return response.data;
}

export function useLibraryPicks(
  targetId: string,
  origin: URLSearchParams,
  collection = false,
  management?: {
    filters: PickFilters;
    pages: string[];
  },
) {
  const cache = useQueryClient();
  const [filters, setFilters] = useState<PickFilters>(
    () =>
      management?.filters ?? {
        ...initial,
        scope: !collection && origin.get('picks') === 'selected' ? 'Picked' : 'Available',
        search: origin.get('find') ?? '',
        systemKey: origin.get('systemKey') || undefined,
        genre: origin.get('genre') || undefined,
      },
  );
  const [search] = useDebouncedValue(filters.search.trim(), 250);
  const waiting = search !== filters.search.trim();
  const [pages, setPages] = useState<string[]>(management?.pages ?? []);
  const [basket, setBasket] = useState<Basket>();
  const [sourceName, setSourceName] = useState<string>();
  const [sourceBehavior, setSourceBehavior] = useState<CollectionBehavior>('Smart');
  const [reuse, setReuse] = useState(false);
  const [existingId, setExistingId] = useState<string | null>(null);
  function resetSource() {
    setSourceName(undefined);
    setSourceBehavior('Smart');
    setReuse(false);
    setExistingId(null);
  }
  const [checkingSources, setCheckingSources] = useState(false);
  const [saved, setSaved] = useState<string>();
  const { scope, systemKey, genre, localFilesOnly } = filters;
  const query = {
    scope,
    ...(management
      ? {
          sourceId: filters.sourceId,
          ruleKey: filters.ruleKey,
          titleId: filters.titleId,
        }
      : {}),
    query: search || undefined,
    systemKey,
    genre,
    localFilesOnly,
    cursor: pages.at(-1),
    limit: pickPageSize,
  };
  const result = useQuery<LibraryPickPage>({
    queryKey: [
      ...(collection ? collectionKeys.all : libraryManagementKeys.all),
      'picks',
      targetId,
      query,
    ],
    enabled: !waiting,
    refetchInterval: (query) => {
      const saved = query.state.data;
      if (!management || basket || pages.length || saved?.collectionBehavior !== 'Smart')
        return false;
      return saved.refreshState === 'Current' ? 30000 : 5000;
    },
    gcTime: 0,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = collection
        ? await listCollectionPicks({
            path: {
              collectionId: targetId,
            },
            query,
            signal,
          })
        : await listLibraryPicks({
            path: {
              libraryId: targetId,
            },
            query,
            signal,
          });
      if (response.error || !response.data)
        throw new ApiClientError(
          response.error?.detail ?? 'Could not load games.',
          response.response?.status,
        );
      return response.data;
    },
  });
  const page = result.data;
  const smart = page?.collectionBehavior === 'Smart';
  const behavior = basket?.behavior;
  const busy = waiting || (result.isFetching && !smart) || result.isPlaceholderData;
  const games = busy || result.isError ? [] : (page?.titles.items ?? []);
  const changes = Array.from(basket?.manual.values() ?? []);
  const added = changes.filter((g) => !g.isPicked && !g.isAutomatic && !g.isSkipped);
  const removed = changes.filter((g) => g.isPicked && !g.isAutomatic && !g.isSkipped);
  const skip = changes.filter((g) => g.isAutomatic).map((g) => g.id);
  const restoreSaved = changes.filter((g) => g.isSkipped).map((g) => g.id);
  const pins = Array.from(basket?.pins.keys() ?? []);
  const captures = basket?.captures ?? [];
  const exceptions = Array.from(basket?.exceptions.values() ?? []);
  const sync = !!basket?.sync;
  const stop = basket?.stop;
  const groups = basket?.groups;
  const updating = sync || !!stop || !!behavior;
  const choices = basket?.choices ?? new Map<string, Choice>();
  const chosen = (kind: Choice) =>
    Array.from(choices)
      .filter(([, choice]) => choice === kind)
      .map(([id]) => id);
  const edits = !!(updating || choices.size || pins.length || skip.length || restoreSaved.length);
  const following = captures.filter((c) => c.filter.keepUpdated);
  const rules = page?.rules ?? [];
  const inline = !collection && !management && page?.selectionMode === 'Builder';
  const creating = inline && origin.get('create') === '1';
  const source: GameSelection['source'] =
    inline && following.length
      ? {
          behavior: sourceBehavior,
          ...(reuse
            ? {
                collectionId: existingId ?? '',
              }
            : {
                name:
                  sourceName ??
                  following
                    .map((c) => c.label)
                    .join(' + ')
                    .slice(0, 200),
              }),
        }
      : undefined;
  const sourceReady = !source || (!edits && !!(source.collectionId || source.name?.trim()));
  const bulk = captures.length > 0 || edits;
  const selection: GameSelection | undefined = basket
    ? {
        target: collection ? 'Collection' : 'Library',
        targetId,
        revision: basket.revision,
        ...(source
          ? {
              source,
            }
          : {}),
        filters: captures.map((c) => c.filter),
        add: added.map((g) => g.id),
        remove: removed.map((g) => g.id),
        except: exceptions.map((g) => g.id),
        ...(edits
          ? {
              rules: {
                skip,
                restore: restoreSaved,
                pin: pins,
                sync,
                stopKey: stop?.key,
                ...(behavior
                  ? {
                      behavior,
                    }
                  : {}),
                ...(groups
                  ? {
                      replaceGroups: groups,
                    }
                  : {}),
                ...(choices.size
                  ? {
                      release: chosen('release'),
                      exclude: chosen('exclude'),
                      clearExclusion: chosen('clearExclusion'),
                    }
                  : {}),
              },
            }
          : {}),
      }
    : undefined;
  const addable = (game: LibraryPickGame) =>
    !game.isPicked && !game.isExcluded && !game.isAutomatic && !game.isSkipped;
  const visibleIds = (source ? games.filter(addable) : games).map((g) => g.id);
  // Count the proposed collection across the full catalog. The current matches are
  // independent of the name, refresh policy and eventual choice to reuse a list.
  // Only the review compares that destination and can produce an apply receipt.
  const countSource =
    source && !edits
      ? {
          behavior: 'Curated',
          name: following[0].label.slice(0, 200),
        }
      : undefined;
  // One-time and ongoing groups can overlap. Only the server knows which side
  // a skip belongs to in a mixed basket. Other skips stay local and instant.
  const mixed = !!countSource && following.length !== captures.length;
  const union = selection
    ? {
        ...selection,
        source: countSource,
        except: mixed ? selection.except : [],
      }
    : undefined;
  const matches = useQuery({
    queryKey: [
      'selection-matches',
      union,
      visibleIds,
    ],
    gcTime: 0,
    retry: false,
    enabled: bulk && !busy && !result.isError && basket?.revision === page?.revision,
    queryFn: ({ signal }) => {
      if (!union) throw new Error('Missing selection');
      return previewSelection(
        {
          selection: union,
          review: false,
          visibleIds,
        },
        signal,
      );
    },
  });
  const checking = bulk && !matches.data && !matches.isError;
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (reviewKey: string) => {
      if (!selection || !sourceReady) throw new Error('Missing selection');
      return applySelection(selection, reviewKey);
    },
    onSuccess: (data) => {
      resetSource();
      setBasket(undefined);
      setPages([]);
      if (
        management &&
        filters.ruleKey &&
        (stop?.key === filters.ruleKey ||
          (groups && !groups.some((g) => g.key === filters.ruleKey)))
      )
        setFilters({
          ...filters,
          scope: 'Selected',
          ruleKey: undefined,
        });
      setSaved(
        data.sourceCollectionId
          ? undefined
          : behavior === 'Smart'
            ? 'Saved as Dynamic · Live access unchanged'
            : behavior === 'Curated'
              ? groups?.length === 0
                ? 'Saved as Curated · All games are now handpicked'
                : 'Saved as Curated · New matches wait for review'
              : smart && updating
                ? 'Dynamic collection updated · Automatic updates are on'
                : groups
                  ? groups.length
                    ? 'Rules saved · Future changes wait for review'
                    : 'Rules saved · No ongoing rules remain'
                  : management
                    ? collection
                      ? 'Collection saved'
                      : 'Draft saved · Live access unchanged'
                    : following.length || edits
                      ? collection
                        ? 'Collection saved · Rules updated'
                        : 'Draft saved · Rules updated'
                      : collection
                        ? `Collection saved · ${data.pickedCount.toLocaleString()} ${data.pickedCount === 1 ? 'game' : 'games'}`
                        : `Draft saved · ${data.pickedCount.toLocaleString()} handpicked`,
      );
      if (collection || data.sourceCollectionId)
        void cache.invalidateQueries({
          queryKey: collectionKeys.all,
        });
      void invalidateLibraries(cache);
    },
    onError: () => {
      void result.refetch();
    },
  });
  useDraft(
    !!basket,
    'Your game selection has not been saved. Stay here to finish, or discard it.',
    save.isPending,
  );
  const stale = !!(
    basket &&
    ((page && page.revision !== basket.revision) ||
      (save.error instanceof ApiClientError && save.error.status === 412) ||
      (matches.error instanceof ApiClientError && matches.error.status === 409))
  );
  const filter = (patch: Partial<PickFilters>) => {
    setFilters({
      ...filters,
      ...patch,
    });
    setPages([]);
  };
  const clearFilters = () => {
    setFilters({
      ...initial,
      scope,
    });
    setPages([]);
  };
  const staged = (game: LibraryPickGame) =>
    !!(
      basket?.manual.has(game.id) ||
      basket?.pins.has(game.id) ||
      (matches.data?.visibleMatches.includes(game.id) && !basket?.exceptions.has(game.id))
    );
  function update(
    manual: Basket['manual'],
    exceptions: Basket['exceptions'],
    nextCaptures = captures,
    nextPins = new Map(basket?.pins),
    nextChoices = choices,
  ) {
    const revision = basket?.revision ?? page?.revision;
    if (
      !revision ||
      save.isPending ||
      manual.size + nextPins.size + nextChoices.size > pickLimit ||
      exceptions.size > pickLimit ||
      stale
    )
      return;
    setSaved(undefined);
    save.reset();
    setBasket(
      manual.size || nextCaptures.length || nextPins.size || nextChoices.size || updating
        ? {
            revision,
            manual,
            exceptions,
            choices: nextChoices,
            captures: nextCaptures,
            pins: nextPins,
            sync,
            stop,
            groups,
            originalRules: basket?.originalRules,
            behavior,
          }
        : undefined,
    );
  }
  function reviewGroups(next: CollectionRuleGroup[], skipped: string[], activate = false) {
    if (!collection || !page || busy || save.isPending || (basket && !groups)) return;
    setSaved(undefined);
    save.reset();
    const freeze = smart && next.length === 0;
    setBasket({
      revision: page.revision,
      captures: [],
      manual: new Map(),
      exceptions: new Map(
        exceptions
          .filter((g) => skipped.includes(g.id))
          .map((g) => [
            g.id,
            g,
          ]),
      ),
      pins:
        !freeze && basket && basket.revision === page.revision ? new Map(basket.pins) : new Map(),
      sync: !freeze,
      behavior: freeze ? 'Curated' : activate && !smart ? 'Smart' : undefined,
      groups: next,
      originalRules: rules,
    });
  }
  function beginRuleReview(stopRule?: SavedGameRule, nextBehavior?: CollectionBehavior) {
    if (!page || busy || basket || save.isPending) return;
    if (smart && stopRule && rules.length === 1) return reviewGroups([], []);
    setSaved(undefined);
    save.reset();
    setBasket({
      revision: page.revision,
      captures: [],
      manual: new Map(),
      exceptions: new Map(),
      pins: new Map(),
      sync: !stopRule && nextBehavior !== 'Curated',
      behavior: nextBehavior,
      stop: stopRule,
    });
  }
  function pin(game: ExceptionGame) {
    const next = new Map(basket?.pins);
    if (next.has(game.id)) next.delete(game.id);
    else next.set(game.id, game);
    const manual = new Map(basket?.manual);
    manual.delete(game.id);
    update(manual, new Map(basket?.exceptions), captures, next);
  }
  function stage(items: LibraryPickGame[], undo = false) {
    if (!page || busy || checking || matches.isError) return;
    const manual = new Map(basket?.manual);
    const except = new Map(basket?.exceptions);
    const nextPins = new Map(basket?.pins);
    for (const game of items) {
      if (
        (game.isExcluded && !game.isPicked && !game.isSkipped) ||
        (collection && game.isPicked && !game.isAutomatic)
      )
        continue;
      nextPins.delete(game.id);
      const matched = matches.data?.visibleMatches.includes(game.id);
      manual.delete(game.id);
      except.delete(game.id);
      if (undo && matched) except.set(game.id, game);
      if (!undo && !matched) manual.set(game.id, game);
    }
    update(manual, except, captures, nextPins);
  }
  function choose(id: string, action?: Choice) {
    const next = new Map(choices);
    if (action) next.set(id, action);
    else next.delete(id);
    update(
      new Map(basket?.manual),
      new Map(basket?.exceptions),
      captures,
      new Map(basket?.pins),
      next,
    );
  }
  function skipsMatch(item: Pick<GameSelectionItem, 'id' | 'matched' | 'ruleAction'>) {
    // A separate manual choice can be undone without changing the shared rule.
    // When two filter captures overlap, a skip applies to both.
    return (
      item.matched && !(item.ruleAction?.startsWith('SourceAnd') && basket?.manual.has(item.id))
    );
  }
  function undo(
    item: Pick<GameSelectionItem, 'id' | 'name' | 'system' | 'coverUrl' | 'ruleAction' | 'matched'>,
  ) {
    if (choices.has(item.id)) return choose(item.id);
    if (item.ruleAction === 'Leaving' || item.ruleAction === 'Pin') return pin(item);
    const manual = new Map(basket?.manual);
    manual.delete(item.id);
    const except = new Map(basket?.exceptions);
    if (skipsMatch(item)) except.set(item.id, item);
    update(manual, except);
  }
  function restore(id: string) {
    const except = new Map(basket?.exceptions);
    except.delete(id);
    update(new Map(basket?.manual), except);
  }
  const captured = captures.some((c) => c.filter.matchKey === page?.matchKey);
  const existingRule = (f: GameSelectionFilter) =>
    !inline &&
    !f.query &&
    rules.some(
      (r) =>
        (r.system?.key ?? null) === f.systemKey &&
        (r.genre ?? null) === f.genre &&
        r.localFilesOnly === f.localFilesOnly,
    );
  const filterInput = {
    query: search || null,
    systemKey: systemKey ?? null,
    genre: genre ?? null,
    localFilesOnly,
  };
  const currentFollowed = existingRule({
    matchKey: '',
    ...filterInput,
  });
  function setKeepUpdated(matchKey: string, keepUpdated: boolean) {
    const next = captures.map((c) =>
      c.filter.matchKey === matchKey
        ? {
            ...c,
            filter: {
              ...c.filter,
              keepUpdated,
            },
          }
        : c,
    );
    update(new Map(basket?.manual), new Map(basket?.exceptions), next);
  }
  function addAll(label: string, keepUpdated = false) {
    if (
      !page ||
      (!page.availableCount && !keepUpdated) ||
      captured ||
      updating ||
      busy ||
      captures.length >= 32
    )
      return;
    const capture = {
      label,
      count: page.availableCount,
      filter: {
        matchKey: page.matchKey,
        ...filterInput,
        ...(keepUpdated
          ? {
              keepUpdated: true,
            }
          : {}),
      },
    };
    update(new Map(basket?.manual), new Map(basket?.exceptions), [
      ...captures,
      capture,
    ]);
  }
  const eligible = games.filter(addable);
  const remaining = eligible.filter((g) => !staged(g));
  const reset = () => {
    resetSource();
    setBasket(undefined);
    save.reset();
    if (stale || result.isError) {
      setPages([]);
      if (!pages.length) void result.refetch();
    }
  };
  return {
    inline,
    completeSinglePick: () => {
      reset();
      setPages([]);
      setSaved('Collection saved');
    },
    checkingSources,
    checkSources: () => {
      reset();
      setCheckingSources(true);
      void invalidateLibraries(cache);
      void cache.invalidateQueries({
        queryKey: collectionKeys.all,
      });
    },
    creating,
    source,
    sourceReady,
    reuse,
    setReuse,
    setSourceBehavior,
    setExistingId,
    setSourceName,
    managing: !!management,
    behavior,
    smart,
    choices,
    choose,
    filters,
    filter,
    clearFilters,
    page,
    stale,
    busy,
    games,
    changes,
    rules,
    skip,
    pins,
    restoreSaved,
    following,
    currentFollowed,
    existingRule,
    edits,
    updating,
    stop,
    sync,
    beginRuleReview,
    reviewGroups,
    groups,
    originalRules: basket?.originalRules,
    reload: result.refetch,
    setKeepUpdated,
    pin,
    staged,
    stage,
    reset,
    save,
    saved,
    collection,
    selection,
    bulk,
    captures,
    exceptions,
    captured,
    addAll,
    skipsMatch,
    undo,
    restore,
    checking,
    localAddCount: matches.data?.source?.localAddCount ?? 0,
    addCount: bulk
      ? matches.data
        ? (matches.data.source?.memberCount ?? matches.data.addCount) -
          (mixed ? 0 : exceptions.length)
        : undefined
      : added.length,
    removeCount: matches.data?.removeCount ?? removed.length,
    matchError: matches.error,
    retryMatches: matches.refetch,
    error: result.error,
    retry: () => (pages.length ? setPages([]) : void result.refetch()),
    pages,
    next: () => {
      const cursor = page?.titles.nextCursor;
      if (cursor && !busy)
        setPages([
          ...pages,
          cursor,
        ]);
    },
    previous: () => setPages(pages.slice(0, -1)),
    eligible,
    remaining,
  };
}
export type LibraryPicksState = ReturnType<typeof useLibraryPicks>;
