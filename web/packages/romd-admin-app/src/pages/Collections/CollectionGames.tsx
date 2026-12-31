import { Alert, Button, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { CollectionItem } from '@romd/admin-api-client';
import { IconArrowsSort, IconChevronLeft, IconChevronRight, IconSearch } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  type CollectionDetailView,
  useMemberPage,
  useMoveCollectionItem,
} from '../../hooks/api/useCollectionManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { useRestoreCatalogPosition } from '../Catalog/catalogNavigation';
import { CollectionItemRow } from './CollectionItemRow';
import classes from './Collections.module.css';
import { type Decision, MemberDecision } from './MemberDecision';

export function CollectionGames({
  collection,
  canEdit,
  canReview,
  shelves,
}: {
  collection: CollectionDetailView;
  canEdit: boolean;
  canReview: boolean;
  shelves?: string;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { state } = location;
  const pages: string[] = Array.isArray(state?.memberPages) ? state.memberPages : [];
  const cursor = pages.at(-1);
  const search = params.get('gameFind') ?? '';
  const [term] = useDebouncedValue(search.trim(), 240);
  const scope = params.get('membership') ?? 'all';
  const automatic = scope === 'automatic' ? true : scope === 'handpicked' ? false : undefined;
  const filtered = !!term || automatic !== undefined;
  const arranging = canEdit && params.get('arrange') === '1';
  const members = useMemberPage(collection.id, term, cursor, automatic);
  const first = !cursor && !filtered;
  const items = first ? collection.items : (members.data?.items ?? []);
  const nextCursor = first ? collection.nextCursor : members.data?.nextCursor;
  const total = collection.itemCount ?? collection.items.length;
  const [decision, setDecision] = useState<Decision>();
  const [notice, setNotice] = useState<string>();
  const move = useMoveCollectionItem();
  const systems = usePlatforms();
  const top = useRef<HTMLInputElement>(null);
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
    if (!key) top.current?.focus();
  }
  async function onMove(item: CollectionItem, position: number) {
    setNotice(undefined);
    await move.mutateAsync({
      collectionId: collection.id,
      titleId: item.titleId,
      position,
    });
    setNotice(`${item.titleName} moved to position ${position.toLocaleString()}.`);
    // Reordering across the current keyset boundary invalidates every later cursor.
    if (cursor && (filtered || position <= pages.length * 50)) {
      setParams(params, {
        state: {
          ...state,
          memberPages: filtered ? [] : pages.slice(0, Math.floor((position - 1) / 50)),
        },
        replace: true,
        preventScrollReset: true,
      });
      top.current?.focus();
    }
  }
  const waiting = term !== search.trim() || (!first && members.isPending);
  return (
    <Stack gap="sm">
      <Group gap="sm">
        <TextInput
          disabled={move.isPending}
          ref={top}
          className={classes.gameSearch}
          aria-label="Search collection games"
          placeholder="Search games"
          leftSection={<IconSearch size={17} />}
          value={search}
          onChange={(e) => update('gameFind', e.currentTarget.value, [])}
        />
        {!collection.isSystem && (
          <Select
            disabled={move.isPending}
            aria-label="Membership"
            allowDeselect={false}
            className={classes.memberFilter}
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
                label: 'Automatic',
              },
            ]}
          />
        )}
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
      </Group>
      {arranging && (
        <Text
          size="sm"
          c="dimmed"
        >
          Positions follow the complete collection order.
          {shelves ? ` Changes apply to the draft shelves in ${shelves}.` : ''}
        </Text>
      )}
      {notice && (
        <Text
          size="sm"
          role="status"
        >
          {notice}
        </Text>
      )}
      {move.error && <Alert color="red">{move.error.message}</Alert>}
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
          className={classes.list}
          aria-label="Collection games"
        >
          {items.map((item, n) => (
            <CollectionItemRow
              key={item.titleId}
              collectionId={collection.id}
              item={item}
              index={filtered ? (item.sortOrder ?? n) : pages.length * 50 + n}
              total={total}
              systemName={
                systems.data?.find((s) => s.key === item.systemKey)?.compactLabel || item.systemKey
              }
              canReview={canReview}
              canEdit={canEdit}
              managed={!!collection.isSystem}
              arranging={arranging}
              busy={move.isPending}
              onMove={onMove}
              decide={setDecision}
            />
          ))}
        </ol>
      )}
      {(pages.length > 0 || !!nextCursor) && (
        <Group
          justify="space-between"
          gap="xs"
        >
          <Button
            {...workspaceActionProps}
            variant="subtle"
            disabled={!cursor || move.isPending}
            onClick={() => update(undefined, null, pages.slice(0, -1))}
            leftSection={<IconChevronLeft size={15} />}
          >
            Previous
          </Button>
          <Text
            size="sm"
            c="dimmed"
          >
            Page {pages.length + 1}
            {!filtered && total ? ` of ${Math.ceil(total / 50).toLocaleString()}` : ''}
          </Text>
          <Button
            {...workspaceActionProps}
            variant="light"
            disabled={!nextCursor || waiting || move.isPending}
            onClick={() =>
              nextCursor &&
              update(undefined, null, [
                ...pages,
                nextCursor,
              ])
            }
            rightSection={<IconChevronRight size={15} />}
          >
            Next
          </Button>
        </Group>
      )}
      {decision && (
        <MemberDecision
          collectionId={collection.id}
          decision={decision}
          canReview={canReview}
          close={() => setDecision(undefined)}
        />
      )}
    </Stack>
  );
}
