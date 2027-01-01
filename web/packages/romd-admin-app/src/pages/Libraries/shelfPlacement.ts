import type { CollectionSummary, LibraryAttachmentRequest } from '@romd/admin-api-client';
import { useState } from 'react';
import { moveItem, positionAtLine } from '../../components/Reorder';
import { useListTransfer } from '../../components/Reorder/useListTransfer';
import type { LibraryFormState } from './libraryForm';

export const maxShelves = 500;
type ShelfSource =
  | {
      kind: 'collection';
      id: string;
    }
  | {
      kind: 'bundle';
      id: string;
      ids: string[];
    };

export function newShelf(collection: CollectionSummary): LibraryAttachmentRequest {
  return {
    collectionId: collection.id,
    isFeatured: false,
    ...(collection.behavior === 'Smart'
      ? {
          confirmSmart: true,
        }
      : {}),
  };
}

export type ShelfPlacement = ReturnType<typeof useShelfPlacement>;

export function useShelfPlacement(
  form: LibraryFormState,
  byId: Map<string, CollectionSummary>,
  disabled: boolean,
  onChange: (next: LibraryFormState) => void,
  showAll: () => void,
  filtered: boolean,
) {
  const { shelves } = form;
  const [target, setTarget] = useState<{
    id: string;
    reveal: boolean;
    count: number;
  }>();
  const positions = new Map(
    shelves.map((s, index) => [
      s.collectionId,
      index,
    ]),
  );

  function effect(source: ShelfSource) {
    return source.kind === 'collection' && positions.has(source.id) ? 'move' : 'copy';
  }

  function show(id: string, reveal: boolean, count = 1) {
    showAll();
    setTarget({
      id,
      reveal,
      count,
    });
  }

  function planAddition(ids: string[]) {
    const missing = [
      ...new Set(ids),
    ].filter((id) => !positions.has(id));
    const available = missing.flatMap((id) => byId.get(id) ?? []);
    const allowed =
      !disabled &&
      missing.length > 0 &&
      missing.length === available.length &&
      shelves.length + missing.length <= maxShelves;
    return {
      missing,
      available,
      allowed,
    };
  }

  // A bundle inserts its missing members together. Never move a shelf that already exists.
  function add(ids: string[], line = shelves.length) {
    const { available, allowed } = planAddition(ids);
    if (!allowed) return;
    show(available[0].id, false, available.length);
    onChange({
      ...form,
      shelves: [
        ...shelves.slice(0, line),
        ...available.map(newShelf),
        ...shelves.slice(line),
      ],
    });
  }

  const transfer = useListTransfer<ShelfSource>(form, disabled || filtered, effect, drop);

  function drop(dragging: ShelfSource, line: number) {
    if (line < 0 || line > shelves.length) return;
    if (dragging.kind === 'bundle') return add(dragging.ids, line);

    const { id } = dragging;
    if (!byId.has(id)) return;
    const from = positions.get(id);
    if (from === undefined)
      return add(
        [
          id,
        ],
        line,
      );
    const to = positionAtLine(from, line);
    if (from === to) return;
    show(id, false);
    onChange({
      ...form,
      shelves: moveItem(shelves, from, to),
    });
  }

  return {
    disabled,
    positions,
    transfer,
    planAddition,
    add,
    show,
    target,
  };
}
