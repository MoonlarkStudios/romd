import type { CollectionSummary, LibraryAttachmentRequest } from '@romd/admin-api-client';
import { type DragEvent, useState } from 'react';
import type { LibraryFormState } from './libraryForm';

export const maxShelves = 500;
const dragType = 'application/x-romd-collection';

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
) {
  const { shelves } = form;
  const [drag, setDrag] = useState<{
    id: string;
    form: LibraryFormState;
  }>();
  const [target, setTarget] = useState<{
    id: string;
    reveal: boolean;
  }>();
  const positions = new Map(
    shelves.map((s, index) => [
      s.collectionId,
      index,
    ]),
  );
  const dragging = !disabled && drag?.form === form ? drag.id : undefined;

  function show(id: string, reveal: boolean) {
    showAll();
    setTarget({
      id,
      reveal,
    });
  }

  function add(ids: string[]) {
    if (disabled) return;
    const missing = [
      ...new Set(ids),
    ].filter((id) => !positions.has(id));
    if (!missing.length || shelves.length + missing.length > maxShelves) return;
    const additions: LibraryAttachmentRequest[] = [];
    for (const id of missing) {
      const collection = byId.get(id);
      if (!collection) return;
      additions.push(newShelf(collection));
    }
    show(missing[0], false);
    onChange({
      ...form,
      shelves: [
        ...shelves,
        ...additions,
      ],
    });
  }

  function start(event: DragEvent, id: string) {
    event.dataTransfer.setData(dragType, id);
    event.dataTransfer.effectAllowed = positions.has(id) ? 'move' : 'copy';
    setDrag({
      id,
      form,
    });
  }

  function end() {
    setDrag(undefined);
  }

  // Only accept a drag that began in this editor against this exact draft.
  function drop(event: DragEvent, line: number) {
    end();
    if (!dragging || event.dataTransfer.getData(dragType) !== dragging) return;
    const collection = byId.get(dragging);
    if (!collection || line < 0 || line > shelves.length) return;
    const from = positions.get(dragging);
    const next = [
      ...shelves,
    ];
    if (from === undefined) {
      if (next.length >= maxShelves) return;
      next.splice(line, 0, newShelf(collection));
    } else {
      const to = line > from ? line - 1 : line;
      if (from === to) return;
      next.splice(to, 0, ...next.splice(from, 1));
    }
    show(dragging, false);
    onChange({
      ...form,
      shelves: next,
    });
  }

  return {
    disabled,
    positions,
    dragging,
    start,
    end,
    drop,
    add,
    show,
    target,
  };
}
