import { useDebouncedCallback } from '@mantine/hooks';
import { romdMotion } from '@romd/foundation';
import { type FocusEvent, type PointerEvent, useEffect, useRef, useState } from 'react';

function previewLink(node: EventTarget | null) {
  if (!(node instanceof Element)) return;
  return (
    node.closest<HTMLElement>('[data-title-card-link], [data-console-card]') ??
    node.closest('li')?.querySelector<HTMLElement>('[data-title-card-link], [data-console-card]')
  );
}

function cardId(link?: HTMLElement | null) {
  return link?.dataset.titleCardLink ?? link?.dataset.consoleCard;
}

type Preview = {
  scope: string;
  id: string;
};

// Delegate on the list so the preview doesn't make every cover a separate listener.
export function useCoverPreview(
  scope: string,
  { clearOnLeave = false, immediateFocus = false } = {},
) {
  const [selection, select] = useState<Preview>();
  // Crossing covers quickly should not re-render the whole grid.
  const pending = useRef<Preview | undefined>(undefined);
  const settle = useDebouncedCallback((preview: Preview, card?: HTMLElement | null) => {
    // Switching to the pointer should never leave Enter on a different game.
    // Only follow an existing card focus, never interrupt search or a dialog.
    const focused = document.activeElement;
    if (
      immediateFocus &&
      card &&
      !document.documentElement.dataset.navigationInput &&
      focused instanceof HTMLElement &&
      focused.matches('[data-controller-default]') &&
      card.closest('ul')?.contains(focused) &&
      cardId(focused) !== preview.id
    ) {
      card.closest('li')?.querySelector<HTMLElement>('[data-controller-default]')?.focus({
        preventScroll: true,
      });
    }
    select(preview);
  }, romdMotion.durationMs.screen);
  // Focus can be restored during mount, before React replays the timer's effects.
  useEffect(() => {
    if (pending.current?.scope !== scope) {
      pending.current = undefined;
      settle.cancel();
    } else if (!immediateFocus && !settle.isPending()) settle(pending.current);
  }, [
    scope,
    immediateFocus,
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
    const link = previewLink(event.target);
    const id = cardId(link);
    const immediate = immediateFocus && event.type === 'focus';
    if (!id || (!immediate && pending.current?.id === id && pending.current.scope === scope))
      return;
    pending.current = {
      id,
      scope,
    };
    // Don't switch the bottom actions while the mouse crosses other covers to reach them.
    if (immediate) {
      settle.cancel();
      select(pending.current);
    } else settle(pending.current, link);
  }
  function leave(event: FocusEvent | PointerEvent) {
    if (ignorePointer(event)) return;
    const inside =
      event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);
    if (inside && previewLink(event.target) === previewLink(event.relatedTarget)) return;
    pending.current = undefined;
    settle.cancel();
    if (clearOnLeave && !inside) select(undefined);
  }
  return {
    previewId: selection?.scope === scope ? selection.id : undefined,
    events: {
      onFocus: enter,
      onBlur: leave,
      // Dismissing an overlay also fires pointerover on the uncovered game.
      // In Browse wait for movement before handing keyboard focus to the mouse.
      onPointerOver: immediateFocus ? undefined : enter,
      onPointerMove: enter,
      onPointerOut: leave,
    },
  };
}
