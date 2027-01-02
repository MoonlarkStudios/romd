import {
  type CatalogGameCapture,
  type CatalogSelectionScope,
  type CatalogTitle,
  captureCatalogGames,
} from '@romd/admin-api-client';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

export const selectionLimit = 1000;

type SkippedGame = Pick<CatalogTitle, 'id' | 'name' | 'systemKey'>;

type Selection =
  | {
      capture?: never;
      ids: Set<string>;
    }
  | {
      capture: CatalogGameCapture;
      skipped: ReadonlyMap<string, SkippedGame>;
      refreshed: boolean;
    };

interface Review {
  scope: CatalogSelectionScope;
  capture?: CatalogGameCapture;
  games: CatalogTitle[];
  exceptions: SkippedGame[];
}

export async function captureMatches({
  scope,
  signal,
}: {
  scope: CatalogSelectionScope;
  signal: AbortSignal;
}) {
  const response = await captureCatalogGames({
    body: {
      scope,
    },
    signal,
  });
  if (response.error || !response.data) {
    throw new Error(response.error?.detail ?? 'Could not check matches. Try again.');
  }
  if (!response.data.count) throw new Error('No games still match. Refresh the results.');
  return response.data;
}

// Tracking and enrichment use checked, loaded titles only. A capture selects
// by server observation, retaining just the titles explicitly skipped here.
export function useCatalogSelection(
  titles: CatalogTitle[],
  scope: CatalogSelectionScope,
  busy: boolean,
  resetTracking: () => void,
) {
  const [selection, setSelection] = useState<Selection>({
    ids: new Set(),
  });
  const [review, setReview] = useState<Review>();
  const request = useRef<AbortController | null>(null);
  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: captureMatches,
    networkMode: 'always',
    retry: false,
  });
  useEffect(() => () => request.current?.abort(), []);
  const clear = useCallback(() => {
    request.current?.abort();
    reset();
    setSelection({
      ids: new Set(),
    });
    setReview(undefined);
  }, [
    reset,
  ]);
  const disabled = busy || isPending;
  const toggle = useCallback(
    (id: string) => {
      if (disabled) return;
      resetTracking();
      if (error && !selection.capture) reset();
      setSelection((current) => {
        if (current.capture) {
          const skipped = new Map(current.skipped);
          if (!skipped.delete(id)) {
            const title = titles.find((item) => item.id === id);
            if (!title || skipped.size >= Math.min(selectionLimit, current.capture.count))
              return current;
            skipped.set(id, title);
          }
          return {
            capture: current.capture,
            skipped,
            refreshed: false,
          };
        }
        const ids = new Set(current.ids);
        if (!ids.delete(id)) ids.add(id);
        return {
          ids,
        };
      });
    },
    [
      disabled,
      error,
      reset,
      resetTracking,
      selection.capture,
      titles,
    ],
  );

  function capture() {
    if (disabled) return;
    resetTracking();
    setReview(undefined);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    mutate(
      {
        scope,
        signal: controller.signal,
      },
      {
        onSuccess: (result) => {
          if (!controller.signal.aborted) {
            setSelection({
              capture: result,
              skipped: new Map(),
              refreshed: !!selection.capture,
            });
          }
        },
      },
    );
  }

  const checkedIds = selection.capture
    ? new Set(titles.filter((title) => !selection.skipped.has(title.id)).map((title) => title.id))
    : selection.ids;
  const selected = selection.capture ? [] : titles.filter((title) => checkedIds.has(title.id));
  return {
    selected,
    checkedIds,
    disabled,
    clear,
    toggle,
    selectLoaded: (checked: boolean) => {
      if (disabled || selection.capture) return;
      resetTracking();
      reset();
      setSelection({
        ids: new Set(checked ? titles.map((title) => title.id) : []),
      });
    },
    review,
    close: (skipped: ReadonlyMap<string, SkippedGame>) => {
      setReview(undefined);
      setSelection((current) => {
        if (current.capture)
          return {
            ...current,
            skipped,
            refreshed: false,
          };
        const ids = new Set(current.ids);
        for (const id of skipped.keys()) ids.delete(id);
        return {
          ids,
        };
      });
    },
    bulk: {
      capturing: isPending,
      matching: selection.capture?.count,
      skipped: selection.capture ? selection.skipped.size : 0,
      refreshed: !!selection.capture && selection.refreshed,
      error: error?.message,
      onCapture: capture,
      onRestore: () => {
        if (selection.capture)
          setSelection({
            capture: selection.capture,
            skipped: new Map(),
            refreshed: false,
          });
      },
      onAdd: () =>
        setReview({
          scope,
          games: selected,
          capture: selection.capture,
          exceptions: selection.capture
            ? [
                ...selection.skipped.values(),
              ]
            : [],
        }),
    },
  };
}
