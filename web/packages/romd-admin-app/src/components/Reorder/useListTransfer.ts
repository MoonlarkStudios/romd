import { type DragEvent, useCallback, useEffect, useState } from 'react';

// Native cross-list drags carry an ID, never a serialized draft. Accept only
// the source that started in this editor against this revision of its data.
export function useListTransfer<
  T extends {
    kind: string;
    id: string;
  },
>(
  scope: object,
  disabled: boolean,
  effect: (item: T) => 'move' | 'copy',
  insert: (item: T, line: number) => void,
) {
  const [origin, setOrigin] = useState<{
    item: T;
    scope: object;
  }>();
  const [line, setLine] = useState<number>();
  const dragging = !disabled && origin?.scope === scope ? origin.item : undefined;
  const end = useCallback(() => {
    setLine(undefined);
    setOrigin(undefined);
  }, []);
  useEffect(() => {
    if (origin && !dragging) end();
  }, [
    dragging,
    end,
    origin,
  ]);

  function source(item: T, allowed: boolean) {
    const draggable = allowed && !disabled;
    return {
      draggable,
      onDragStart: draggable
        ? (event: DragEvent) => {
            event.dataTransfer.setData(`application/x-romd-${item.kind}`, item.id);
            event.dataTransfer.effectAllowed = effect(item);
            setOrigin({
              item,
              scope,
            });
            setLine(undefined);
          }
        : undefined,
      onDragEnd: end,
    };
  }
  function target(indexAt: (event: DragEvent<HTMLElement>) => number | undefined) {
    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragging) return;
        const index = indexAt(event);
        setLine(index);
        if (index === undefined) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = effect(dragging);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setLine(undefined);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!dragging) return;
        end();
        event.preventDefault();
        const index = indexAt(event);
        if (
          index !== undefined &&
          event.dataTransfer.getData(`application/x-romd-${dragging.kind}`) === dragging.id
        )
          insert(dragging, index);
      },
    };
  }
  return {
    dragging,
    line: dragging ? line : undefined,
    source,
    target,
  };
}
