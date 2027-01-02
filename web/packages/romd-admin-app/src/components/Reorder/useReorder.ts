import { type ComponentProps, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { dragTarget, positionAtLine, scrollContainer } from './geometry';
import classes from './Reorder.module.css';

type Options = {
  ids: readonly string[];
  disabled: boolean;
  scope: string;
  onMove: (from: number, to: number) => void;
};
type Drag = {
  snapshot: string;
  from: number;
  pointer: number;
  button: HTMLButtonElement;
  x: number;
  y: number;
  startY: number;
  startX: number;
  scrolling: HTMLElement;
  overlays: NodeListOf<HTMLElement>;
  frame?: number;
  cleanup: () => void;
};
type Marker = {
  from: number;
  line?: number;
};

export type ReorderList = ReturnType<typeof useReorder>;

// Rows must be direct children of the ordered list. The owner supplies stable keys
// and decides whether a committed move edits a draft or makes a server request.
export function useReorder({ ids, disabled, scope, onMove }: Options) {
  const listRef = useRef<HTMLOListElement>(null);
  const session = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [marker, setMarker] = useState<Marker>();
  const focus = useRef<{
    id: string;
    to: number;
    scope: string;
  } | null>(null);
  const snapshot = JSON.stringify([
    scope,
    ids,
  ]);
  const locked = disabled || ids.length < 2;

  const finish = useCallback(() => {
    const drag = session.current;
    if (!drag) return;
    session.current = null;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    drag.cleanup();
    if (drag.button.hasPointerCapture?.(drag.pointer))
      drag.button.releasePointerCapture(drag.pointer);
    setMarker(undefined);
  }, []);

  const cancel = useCallback(() => {
    if (session.current) suppressClick.current = true;
    finish();
  }, [
    finish,
  ]);

  useLayoutEffect(() => {
    // A different workspace, sort, filter, membership or permission cancels a pending drag.
    if (session.current && (locked || session.current.snapshot !== snapshot)) cancel();
  }, [
    snapshot,
    locked,
    cancel,
  ]);

  useLayoutEffect(
    () => cancel,
    [
      cancel,
    ],
  );

  useLayoutEffect(() => {
    const pending = focus.current;
    if (!pending || locked) return;
    focus.current = null;
    if (pending.scope !== scope || pending.id !== ids[pending.to]) return;
    const grip =
      listRef.current?.children[pending.to]?.querySelector<HTMLElement>('[data-order-handle]');
    if (grip && (document.activeElement === document.body || document.activeElement === grip)) {
      grip.focus({
        preventScroll: true,
      });
      grip.scrollIntoView?.({
        block: 'nearest',
      });
    }
  }, [
    ids,
    scope,
    locked,
  ]);

  function move(from: number, to: number) {
    if (locked || from === to || from < 0 || from >= ids.length || to < 0 || to >= ids.length)
      return;
    focus.current = {
      id: ids[from],
      to,
      scope,
    };
    onMove(from, to);
  }

  function preview(drag: Drag) {
    const list = listRef.current;
    if (drag !== session.current || !list) return;
    if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
    const { line, step } = dragTarget(list, drag.scrolling, drag.overlays, drag.x, drag.y);
    setMarker((current) =>
      current?.from === drag.from && current.line === line
        ? current
        : {
            from: drag.from,
            line,
          },
    );
    // Continue at the edge even while a finger is stationary.
    if (step)
      drag.frame = requestAnimationFrame(() => {
        const before = drag.scrolling.scrollTop;
        drag.scrolling.scrollTop += step;
        if (drag.scrolling.scrollTop !== before) preview(drag);
      });
  }

  function handle(index: number, open: () => void): ComponentProps<'button'> {
    return {
      onClick: (event) => {
        if (session.current) return;
        if (event.detail === 0 || !suppressClick.current) open();
        suppressClick.current = false;
      },
      onKeyDown: (event) => {
        if (event.key === 'Escape') {
          cancel();
          return;
        }
        if (
          locked ||
          session.current ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        const next: Record<string, number> = {
          ArrowUp: index - 1,
          ArrowDown: index + 1,
          Home: 0,
          End: ids.length - 1,
        };
        if (!Object.hasOwn(next, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(index, next[event.key]);
      },
      onPointerDown: (event) => {
        const list = listRef.current;
        if (event.button !== 0 || session.current) return;
        suppressClick.current = false;
        if (!list || locked) return;
        const button = event.currentTarget;
        button.setPointerCapture?.(event.pointerId);
        function cancelOnEscape(e: KeyboardEvent) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
        }
        window.addEventListener('keydown', cancelOnEscape, true);
        window.addEventListener('blur', cancel);
        session.current = {
          snapshot,
          from: index,
          pointer: event.pointerId,
          button,
          x: event.clientX,
          y: event.clientY,
          startY: event.clientY,
          startX: event.clientX,
          scrolling: scrollContainer(list),
          overlays: list.ownerDocument.querySelectorAll<HTMLElement>(
            '[data-order-toolbar], [data-order-footer]',
          ),
          cleanup: () => {
            window.removeEventListener('keydown', cancelOnEscape, true);
            window.removeEventListener('blur', cancel);
          },
        };
      },
      onPointerMove: (event) => {
        const drag = session.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        if (
          !suppressClick.current &&
          Math.hypot(event.clientY - drag.startY, event.clientX - drag.startX) < 5
        )
          return;
        suppressClick.current = true;
        drag.x = event.clientX;
        drag.y = event.clientY;
        preview(drag);
      },
      onPointerUp: (event) => {
        const drag = session.current;
        const list = listRef.current;
        if (!drag || drag.pointer !== event.pointerId) return;
        finish();
        if (!list || !suppressClick.current) return;
        const { line } = dragTarget(
          list,
          drag.scrolling,
          drag.overlays,
          event.clientX,
          event.clientY,
        );
        if (line !== undefined) move(drag.from, positionAtLine(drag.from, line));
      },
      onPointerCancel: (event) => {
        if (session.current?.pointer === event.pointerId) cancel();
      },
      onLostPointerCapture: (event) => {
        if (session.current?.pointer === event.pointerId) cancel();
      },
    };
  }

  // An optional external insertion line shares the marker with native source drops.
  function row(index: number, externalLine?: number) {
    const line = externalLine ?? marker?.line;
    return {
      className: classes.row,
      'data-order-row': index,
      'data-dragging': marker?.from === index || undefined,
      'data-drop':
        line === index
          ? 'before'
          : line === ids.length && index === ids.length - 1
            ? 'after'
            : undefined,
    };
  }
  return {
    listRef,
    handle,
    row,
    move,
    disabled: locked,
    size: ids.length,
    active: marker?.from,
  };
}
