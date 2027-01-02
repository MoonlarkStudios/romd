import { ActionIcon, Alert, Button, Group, Select, Stack, Text, Tooltip } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { CollectionItem } from '@romd/admin-api-client';
import { IconArrowsSort, IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_DataRouterContext, useLocation, useSearchParams } from 'react-router';
import {
  useDraftGuard,
  useDraftNavigationPending,
} from '../../components/Administration/DraftGuard';
import { useReorder } from '../../components/Reorder';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  type CollectionDetailView,
  useMemberPage,
  useMoveCollectionItem,
} from '../../hooks/api/useCollectionManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { useRestoreCatalogPosition } from '../Catalog/catalogNavigation';
import { GameSearch } from '../Catalog/GameBrowserControls';
import { CollectionItemRow } from './CollectionItemRow';
import classes from './Collections.module.css';
import { type Decision, MemberDecision } from './MemberDecision';

const pageSize = 50;

export function CollectionGames({
  collection,
  refreshing,
  stale,
  canEdit,
  canReview,
}: {
  collection: CollectionDetailView;
  refreshing: boolean;
  stale: boolean;
  canEdit: boolean;
  canReview: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const guard = useDraftGuard();
  const location = useLocation();
  const { state } = location;
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const navigationPending = useDraftNavigationPending();
  const activeLocation = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeLocation.current = navigationPending ? null : location.key;
    return () => {
      activeLocation.current = null;
    };
  }, [
    location.key,
    navigationPending,
  ]);
  const pages: string[] = Array.isArray(state?.memberPages) ? state.memberPages : [];
  const cursor = pages.at(-1);
  const search = params.get('gameFind') ?? '';
  const [term] = useDebouncedValue(search.trim(), 240);
  const scope = params.get('membership') ?? 'all';
  const automatic = scope === 'automatic' ? true : scope === 'handpicked' ? false : undefined;
  const filtered = !!term || automatic !== undefined;
  const members = useMemberPage(collection.id, term, cursor, automatic);
  const first = !cursor && !filtered;
  const items = first ? collection.items : (members.data?.items ?? []);
  const nextCursor = first ? collection.nextCursor : members.data?.nextCursor;
  const total = collection.itemCount ?? collection.items.length;
  const arranging = canEdit && total > 1 && params.get('arrange') === '1';
  const pageStart = pages.length * pageSize;
  const [decision, setDecision] = useState<Decision>();
  const [notice, setNotice] = useState<string>();
  const move = useMoveCollectionItem();
  const systems = usePlatforms();
  const top = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  function showPage() {
    toolbar.current?.focus({
      preventScroll: true,
    });
    top.current?.scrollIntoView?.({
      block: 'start',
    });
  }
  useRestoreCatalogPosition(location.pathname + location.search, !!items.length);
  function update(key: string | undefined, value: string | null, history: string[]) {
    const next = new URLSearchParams(params);
    if (key) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setNotice(undefined);
    move.reset();
    setParams(next, {
      state: {
        ...state,
        memberPages: history,
      },
      replace: true,
      preventScrollReset: true,
    });
    if (!key) showPage();
  }
  async function onMove(item: CollectionItem, position: number) {
    setNotice(undefined);
    await move.mutateAsync({
      collectionId: collection.id,
      titleId: item.titleId,
      position,
    });
    // A link, tab change or pending route takes precedence over resetting our old cursor.
    if (
      activeLocation.current !== location.key ||
      (router &&
        (router.state.navigation.state !== 'idle' || router.state.location.key !== location.key))
    )
      return;
    setNotice(`${item.titleName} moved to position ${position.toLocaleString()}.`);
    // Reordering across the current keyset boundary invalidates every later cursor.
    if (cursor && (filtered || position <= pageStart)) {
      guard.navigateWithinEditor(() =>
        setParams(params, {
          state: {
            ...state,
            memberPages: filtered ? [] : pages.slice(0, Math.floor((position - 1) / pageSize)),
          },
          replace: true,
          preventScrollReset: true,
        }),
      );
      showPage();
    }
  }
  const waiting = term !== search.trim() || (!first && members.isPending);
  // The mutation completes before the refreshed order arrives. Keep the old
  // rows visible but never issue a second move against a stale position.
  const orderBusy =
    move.isPending ||
    refreshing ||
    stale ||
    (!first && (members.fetchStatus !== 'idle' || members.isError));
  const order = useReorder({
    ids: items.map((item) => item.titleId),
    disabled: !arranging || filtered || waiting || orderBusy,
    scope: JSON.stringify([
      collection.id,
      cursor,
      term,
      scope,
      total,
    ]),
    onMove: (from, to) => {
      void onMove(items[from], pageStart + to + 1).catch(() => undefined);
    },
  });
  const paginated = !!cursor || !!nextCursor;
  function orderHint() {
    if (move.isPending) return 'Saving order…';
    if (refreshing || (!first && members.isFetching)) return 'Refreshing order…';
    if (stale) return 'Refresh the collection before moving another game.';
    if (notice) return notice;
    if (filtered)
      return 'Clear filters to drag. Choose Move to set a position in the full collection.';
    if (items.length < 2)
      return 'Choose a position in the full collection. Moves save immediately.';
    return 'Drag on this page or tap a position. Moves save immediately.';
  }
  return (
    <Stack gap="sm">
      <div className={classes.gameFilters}>
        <GameSearch
          disabled={move.isPending}
          label="Search collection games"
          placeholder="Title name"
          value={search}
          busy={waiting}
          onChange={(value) => update('gameFind', value, [])}
        />
        {!collection.isSystem && (
          <Select
            disabled={move.isPending}
            label="Membership"
            allowDeselect={false}
            value={scope}
            onChange={(v) => update('membership', v === 'all' ? null : v, [])}
            data={[
              {
                value: 'all',
                label: 'All games',
              },
              {
                value: 'handpicked',
                label: 'Handpicked',
              },
              {
                value: 'automatic',
                label: 'Rule match',
              },
            ]}
          />
        )}
      </div>
      <div
        className={classes.pageTop}
        ref={top}
        aria-hidden="true"
      />
      <div
        className={classes.gameToolbar}
        data-order-toolbar=""
        ref={toolbar}
        tabIndex={-1}
      >
        <Text
          className={classes.range}
          role="status"
          size="sm"
          c="dimmed"
        >
          {filtered || !items.length || waiting
            ? `Page ${(pages.length + 1).toLocaleString()}`
            : `${(pageStart + 1).toLocaleString()}–${(pageStart + items.length).toLocaleString()} of ${total.toLocaleString()}`}
        </Text>
        <Group
          gap="xs"
          wrap="nowrap"
        >
          {canEdit && total > 1 && (
            <Button
              {...workspaceActionProps}
              variant={arranging ? 'filled' : 'light'}
              aria-pressed={arranging}
              leftSection={<IconArrowsSort size={16} />}
              disabled={move.isPending}
              onClick={() => update('arrange', arranging ? null : '1', pages)}
            >
              {arranging ? 'Done' : 'Arrange'}
            </Button>
          )}
          {paginated && (
            <Group
              gap={4}
              wrap="nowrap"
            >
              <Tooltip label="Previous page">
                <ActionIcon
                  variant="default"
                  aria-label="Previous page"
                  disabled={!cursor || waiting || move.isPending}
                  onClick={() => update(undefined, null, pages.slice(0, -1))}
                >
                  <IconChevronLeft size={16} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label="Next page">
                <ActionIcon
                  variant="default"
                  aria-label="Next page"
                  disabled={!nextCursor || waiting || orderBusy}
                  onClick={() =>
                    nextCursor &&
                    update(undefined, null, [
                      ...pages,
                      nextCursor,
                    ])
                  }
                >
                  <IconChevronRight size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
          )}
        </Group>
        {move.error && (
          <Alert
            color="red"
            w="100%"
            role="alert"
          >
            {move.error.message}
          </Alert>
        )}
      </div>
      {arranging && (
        <Text
          size="sm"
          c="dimmed"
          role="status"
        >
          {orderHint()}
        </Text>
      )}
      {waiting ? (
        <Text role="status">Loading games…</Text>
      ) : !first && members.isError ? (
        <Alert color="red">
          {members.error.message}{' '}
          <Button
            variant="subtle"
            onClick={() => members.refetch()}
          >
            Retry
          </Button>
          <Button
            variant="subtle"
            onClick={() => update(undefined, null, [])}
          >
            First page
          </Button>
        </Alert>
      ) : !items.length ? (
        <Text
          c="dimmed"
          py="lg"
        >
          {cursor
            ? 'No more games on this page.'
            : filtered
              ? 'No games in this collection match these filters.'
              : canEdit
                ? 'No games yet. Add games from the catalog to start this collection.'
                : 'No games in this collection yet.'}
        </Text>
      ) : (
        <ol
          ref={order.listRef}
          className={classes.list}
          aria-label="Collection games"
          aria-busy={arranging && orderBusy}
        >
          {items.map((item, n) => (
            <CollectionItemRow
              key={item.titleId}
              collectionId={collection.id}
              item={item}
              // Merges can leave gaps in sortOrder. Only the unfiltered page has exact ranks.
              index={pageStart + n}
              pageIndex={n}
              filtered={filtered}
              total={total}
              systemName={
                systems.data?.find((s) => s.key === item.systemKey)?.compactLabel || item.systemKey
              }
              canReview={canReview}
              canEdit={canEdit}
              managed={!!collection.isSystem}
              order={arranging ? order : undefined}
              busy={arranging && orderBusy}
              onMove={onMove}
              decide={setDecision}
            />
          ))}
        </ol>
      )}
      {decision && (
        <MemberDecision
          collectionId={collection.id}
          dynamic={collection.behavior === 'Smart'}
          decision={decision}
          canReview={canReview}
          close={() => setDecision(undefined)}
        />
      )}
    </Stack>
  );
}
