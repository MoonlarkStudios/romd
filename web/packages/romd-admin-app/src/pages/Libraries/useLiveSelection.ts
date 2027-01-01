import {
  type EditLiveSelectionRequest,
  editLiveSelection,
  inspectLiveSelection,
  type LiveSelectionAction,
  type LiveSelectionSection,
} from '@romd/admin-api-client';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { LibraryBrowserState } from './useLibraryBrowser';

type Confirmation = {
  title: string;
  detail: string;
  label: string;
  accept: () => void;
};
type Review = {
  section: LiveSelectionSection;
  history: string[];
  revision: string;
};

export function useLiveSelection(browser: LibraryBrowserState, actor: string) {
  const { data, filters, order, libraryId, definition } = browser;
  const [confirm, setConfirm] = useState<Confirmation>();
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState('');
  const [anchor, setAnchor] = useState<{
    id: string;
    scope: string;
    name?: string;
  }>();
  const client = useQueryClient();
  const prefix = [
    'live-selection',
    actor,
  ];
  const titleIds = data?.titles.items.map((t) => t.id) ?? [];
  const observation = data?.observationId;
  const scope = JSON.stringify([
    observation,
    order,
  ]);
  const from = anchor?.scope === scope ? anchor : undefined;
  const enabled = !!actor && !!data?.publishedAt;
  const summary = useQuery({
    queryKey: [
      ...prefix,
      libraryId,
      filters,
      observation,
      titleIds,
    ],
    enabled,
    retry: false,
    gcTime: 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const { data, error } = await inspectLiveSelection({
        query: {
          libraryId,
          ...filters,
          titleIds,
          limit: 3,
        },
        signal,
      });
      if (!data || error) throw new Error(error?.errorCode);
      return data;
    },
  });
  const basket = summary.data;
  const local = basket?.libraryId === libraryId;
  const occupied = !!basket?.libraryId;
  const mismatch =
    !!basket && !!data && !summary.isPlaceholderData && basket.observationId !== observation;
  const ready =
    enabled &&
    !!basket &&
    !summary.isPlaceholderData &&
    !summary.isError &&
    !mismatch &&
    !browser.pending;
  const checked = new Set(
    local && !summary.isPlaceholderData && !mismatch && !summary.isError ? basket.checkedIds : [],
  );
  const section = review?.section ?? 'Selected';
  const revision = basket?.revision;
  const history = review?.revision === revision ? (review?.history ?? []) : [];
  const cursor = history.at(-1);
  const details = useQuery({
    queryKey: [
      ...prefix,
      libraryId,
      'review',
      observation,
      filters,
      revision,
      section,
      cursor,
    ],
    enabled: ready && local && !!review && review.revision === revision,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data, error } = await inspectLiveSelection({
        query: {
          libraryId,
          ...filters,
          section,
          cursor,
          limit: 24,
        },
        signal,
      });
      if (error || !data || data.revision !== revision || data.observationId !== observation)
        throw new Error('Review changed');
      return data;
    },
  });

  const edit = useMutation({
    mutationFn: async ({ body, tag }: { body: EditLiveSelectionRequest; tag: string }) => {
      const { data, error } = await editLiveSelection({
        body,
        headers: {
          'If-Match': `"${tag}"`,
        },
      });
      if (error || !data) throw new Error(error?.errorCode);
      return data;
    },
    onSettled: () =>
      client.invalidateQueries({
        queryKey: prefix,
      }),
  });
  const busy = !ready || edit.isPending;
  const expires = basket?.expiresAt;
  useEffect(() => {
    if (!expires) return;
    const timer = window.setTimeout(
      () => {
        setReview(undefined);
        setConfirm(undefined);
        setAnchor(undefined);
        setNotice('Your selection expired after 30 minutes without edits. Select games again.');
        void client.invalidateQueries({
          queryKey: [
            'live-selection',
            actor,
          ],
        });
      },
      Math.max(0, Date.parse(expires) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [
    expires,
    client,
    actor,
  ]);
  const outside = local && ready ? basket.outside : 0;
  const count = basket?.selected ?? 0;
  const remaining = count - outside;
  const trim =
    'Keep ' +
    remaining.toLocaleString() +
    ' matching ' +
    (remaining === 1 ? 'game' : 'games') +
    ' · remove ' +
    outside.toLocaleString();
  const impact =
    count.toLocaleString() +
    ' selected' +
    (outside ? `, ${outside.toLocaleString()} outside these filters` : '') +
    (basket?.excluded ? `, ${basket.excluded.toLocaleString()} excluded` : '') +
    '.';
  function askBeforeSwitch(go: () => void) {
    if (!local || !occupied) {
      go();
      return;
    }
    setConfirm({
      title: 'Switch views?',
      detail: `${impact} Your selection will stay in its original order. New picks will be added to it.`,
      label: 'Keep selection and switch',
      accept: go,
    });
  }
  function change(action: LiveSelectionAction, ids?: string[]) {
    if (busy || !basket || !observation) return;
    const replace = occupied && (!local || basket.stale || action === 'All') && action !== 'Clear';
    const accept = () => {
      setNotice('');
      edit.mutate(
        {
          tag: basket.revision,
          body: {
            libraryId,
            definition,
            action,
            titleIds: ids,
            observationId: observation,
            replace,
          },
        },
        {
          onSuccess: (receipt) => {
            // A late acknowledgement must not reopen a drawer that the curator dismissed.
            if (review)
              setReview(
                (current) =>
                  current && {
                    ...current,
                    history: [],
                    revision: receipt.revision,
                  },
              );
            const id = ids?.at(-1);
            if (!review)
              setAnchor(
                id && (action === 'Include' || action === 'Range')
                  ? {
                      id,
                      scope,
                    }
                  : undefined,
              );
            if (action === 'Clear' || action === 'KeepMatching' || replace) setReview(undefined);
          },
          onError: (err) => {
            setReview(undefined);
            setAnchor(undefined);
            setNotice(
              err.message === 'Libraries.BrowseExpired'
                ? 'Live games changed. Review the updated list and select again.'
                : err.message === 'Libraries.PreconditionFailed'
                  ? 'Your selection changed or expired. Review it before trying again.'
                  : 'Couldn’t confirm your selection. Check the latest games and try again.',
            );
          },
        },
      );
    };
    if (replace) {
      setConfirm({
        title: 'Replace selection?',
        detail:
          (local ? '' : `In ${basket.libraryName} · `) +
          impact +
          ' This replaces the entire selection, including exclusions, with ' +
          (action === 'All'
            ? browser.total === 1
              ? 'the only match.'
              : `all ${browser.total?.toLocaleString()} matches.`
            : 'your new picks.'),
        label: 'Replace selection',
        accept,
      });
    } else if (action === 'KeepMatching') {
      setConfirm({
        title: 'Keep only these matches?',
        detail:
          impact +
          ' Games and exclusions outside these filters will be removed from the selection.',
        label: trim,
        accept,
      });
    } else if (action === 'Clear') {
      setConfirm({
        title: 'Clear selection?',
        detail: `${impact} This clears your picks and exclusions.`,
        label: 'Clear selection',
        accept,
      });
    } else accept();
  }
  function toggle(id: string, shift = false) {
    if ((shift || from?.name) && from && from.id !== id)
      change('Range', [
        from.id,
        id,
      ]);
    else
      change(checked.has(id) ? 'Exclude' : 'Include', [
        id,
      ]);
  }
  const open = (section: LiveSelectionSection = 'Selected', trail: string[] = []) => {
    if (revision)
      setReview({
        section,
        history: trail,
        revision,
      });
  };
  return {
    basket,
    checked,
    busy,
    local,
    occupied,
    ready,
    remaining,
    outside,
    trim,
    change,
    toggle,
    from,
    askBeforeSwitch,
    confirm,
    setConfirm,
    range: (id: string, name: string) => {
      if (from?.name && from.id !== id)
        change('Range', [
          from.id,
          id,
        ]);
      else
        setAnchor({
          id,
          name,
          scope,
        });
    },
    cancelRange: () => setAnchor(undefined),
    error: summary.isError
      ? 'Couldn’t check your selection.'
      : mismatch
        ? 'The Live list changed. Refresh games before selecting.'
        : notice,
    refresh: () => {
      setNotice('');
      setReview(undefined);
      browser.refresh();
      void summary.refetch();
    },
    finishAddition: (saved: boolean) => {
      if (saved) setAnchor(undefined);
      void client.invalidateQueries({
        queryKey: prefix,
      });
    },
    review,
    open,
    close: () => setReview(undefined),
    details,
    section,
    history,
    reviewingChange: !!review && review.revision !== revision,
    saving: edit.isPending,
    retryReview: () => {
      open(section);
      void summary.refetch();
      if (review?.revision === revision) void details.refetch();
    },
  };
}
export type LiveSelectionState = ReturnType<typeof useLiveSelection>;
