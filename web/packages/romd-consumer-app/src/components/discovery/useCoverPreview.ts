import { useDebouncedCallback } from '@mantine/hooks';
import { type FocusEvent, type PointerEvent, useEffect, useRef, useState } from 'react';

function titleId(node: EventTarget | null) {
  return node instanceof Element
    ? node.closest<HTMLElement>('[data-title-card-link]')?.dataset.titleCardLink
    : undefined;
}

type Preview = {
  scope: string;
  id: string;
};

// Delegate on the list so the preview doesn't make every cover a separate listener.
export function useCoverPreview(scope: string, { clearOnLeave = false } = {}) {
  const [selection, select] = useState<Preview>();
  // Crossing covers quickly should not re-render the whole grid.
  const pending = useRef<Preview | undefined>(undefined);
  const settle = useDebouncedCallback((preview: Preview) => select(preview), 280);
  // Focus can be restored during mount, before React replays the timer's effects.
  useEffect(() => {
    if (pending.current?.scope !== scope) {
      pending.current = undefined;
      settle.cancel();
    } else if (!settle.isPending()) settle(pending.current);
  }, [
    scope,
    settle,
  ]);

  // Scrolling with the d-pad can move a new card under a stationary mouse.
  // The first real movement reaches this list before the window releases directional mode.
  function ignorePointer(event: FocusEvent | PointerEvent) {
    if (!('pointerType' in event)) return false;
    if (event.pointerType === 'touch') return true;
    if (event.type === 'pointermove' && (event.movementX || event.movementY)) return false;
    return !!document.documentElement.dataset.navigationInput;
  }
  function enter(event: FocusEvent | PointerEvent) {
    if (ignorePointer(event)) return;
    const id = titleId(event.target);
    if (!id || (pending.current?.id === id && pending.current.scope === scope)) return;
    pending.current = {
      id,
      scope,
    };
    settle(pending.current);
  }
  function leave(event: FocusEvent | PointerEvent) {
    if (ignorePointer(event)) return;
    const inside =
      event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);
    if (inside && titleId(event.target) === titleId(event.relatedTarget)) return;
    pending.current = undefined;
    settle.cancel();
    if (clearOnLeave && !inside) select(undefined);
  }
  return {
    previewId: selection?.scope === scope ? selection.id : undefined,
    events: {
      onFocus: enter,
      onBlur: leave,
      onPointerOver: enter,
      onPointerMove: enter,
      onPointerOut: leave,
    },
  };
}
