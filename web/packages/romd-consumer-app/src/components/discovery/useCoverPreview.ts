import { useDebouncedCallback } from '@mantine/hooks';
import { type FocusEvent, type PointerEvent, useState } from 'react';

// Delegate on the list so the preview doesn't make every cover a separate listener.
export function useCoverPreview(scope: string) {
  const [selection, select] = useState<{
    scope: string;
    id: string;
  }>();
  const settle = useDebouncedCallback(
    (id: string, source: string) =>
      select({
        scope: source,
        id,
      }),
    280,
  );
  function titleId(node: EventTarget | null) {
    return node instanceof Element
      ? node.closest<HTMLElement>('[data-title-card-link]')?.dataset.titleCardLink
      : undefined;
  }
  function enter(event: FocusEvent | PointerEvent) {
    if ('pointerType' in event && event.pointerType === 'touch') return;
    const id = titleId(event.target);
    if (id && id !== titleId(event.relatedTarget)) settle(id, scope);
  }
  function leave(event: FocusEvent | PointerEvent) {
    if (titleId(event.target) !== titleId(event.relatedTarget)) settle.cancel();
  }
  return {
    previewId: selection?.scope === scope ? selection.id : undefined,
    events: {
      onFocus: enter,
      onBlur: leave,
      onPointerOver: enter,
      onPointerOut: leave,
    },
  };
}
