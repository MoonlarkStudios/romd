import type { BindingInput, BindingRow, PadBinding } from '@romd/player-protocol';
import { type KeyboardEvent, useEffect, useEffectEvent, useRef, useState } from 'react';
import { readGamepads } from '../../controls/gamepads';

export type BindingEdit =
  | {
      action: 'test';
    }
  | {
      action: 'scope';
    }
  | {
      action: 'reset' | 'clear';
    }
  | {
      action: 'assign';
    }
  | {
      action: 'unmap';
      row: BindingRow;
    }
  | {
      action: 'map';
      row: BindingRow;
      candidate?: {
        input: BindingInput;
        label?: string;
      };
    };

const HOLD_BACK_MS = 650;

// Listen only to fresh presses. A held button or tilted stick may have been
// used to enter the editor. Other controllers can still cancel with Back.
function usePadCapture(
  active: boolean,
  slot: number | null | 'any',
  onPress: (input: PadBinding | null) => void,
) {
  const press = useEffectEvent(onPress);
  useEffect(() => {
    if (!active || typeof navigator.getGamepads !== 'function') return;
    let frame = 0;
    let previous = new Set<string>();
    let backSince: number | undefined;
    let opening = true;
    const poll = (now: number) => {
      const held = new Set<string>();
      let backHeld = false;
      for (const pad of readGamepads() ?? []) {
        const assigned = slot === 'any' || pad.index === slot;
        for (const [index, button] of pad.buttons.entries()) {
          if (!button.pressed && !(button.value >= 0.5)) continue;
          const id = `${pad.index}:button:${index}`;
          held.add(id);
          if (pad.mapping === 'standard' && index === 1) {
            if (!opening && !previous.has(id)) {
              if (!assigned) return press(null);
              backSince = now;
            }
            backHeld ||= assigned;
            if (assigned && backSince !== undefined && now - backSince >= HOLD_BACK_MS)
              return press({
                kind: 'button',
                index,
              });
          } else if (assigned && !opening && !previous.has(id)) {
            if (pad.mapping === 'standard' && index === 16) return press(null);
            return press({
              kind: 'button',
              index,
            });
          }
        }
        if (!assigned) continue;
        for (const [index, value] of pad.axes.entries()) {
          if (Math.abs(value) < 0.65) continue;
          const direction = value > 0 ? 1 : -1;
          const id = `${pad.index}:axis:${index}:${direction}`;
          held.add(id);
          if (!opening && !previous.has(id))
            return press({
              kind: 'axis',
              index,
              direction,
            });
        }
      }
      if (backSince !== undefined && !backHeld) return press(null);
      previous = held;
      opening = false;
      frame = requestAnimationFrame(poll);
    };
    poll(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [
    active,
    slot,
  ]);
}

export function useBindingEditor(slot: number | null | 'any') {
  const [edit, setEdit] = useState<BindingEdit | null>(null);
  const source = useRef<HTMLButtonElement | null>(null);
  const listening = edit?.action === 'map' && !edit.candidate;
  const cancel = () => setEdit(null);
  usePadCapture(listening, slot, (input) => {
    if (edit?.action !== 'map') return;
    if (!input) cancel();
    else
      setEdit({
        ...edit,
        candidate: {
          input,
        },
      });
  });

  // The list stays mounted behind the editor, preserving its scroll position.
  useEffect(() => {
    if (!edit && source.current) {
      source.current.focus();
      source.current = null;
    }
  }, [
    edit,
  ]);

  const captureKey = (event: KeyboardEvent) => {
    if (!listening) return;
    event.preventDefault();
    if (event.repeat || event.nativeEvent.isComposing) return;
    // The pinned runtime indexes keys by the browser's legacy keyCode.
    const code = event.keyCode;
    if (event.key === 'Escape') cancel();
    else if (code > 0 && code < 256 && code !== 229)
      setEdit({
        ...edit,
        candidate: {
          input: {
            kind: 'key',
            code,
          },
          label: event.key === ' ' ? 'Space' : event.key,
        },
      });
  };
  return {
    edit,
    listening,
    testing: edit?.action === 'test',
    captureKey,
    cancel,
    begin(button: HTMLButtonElement, next: BindingEdit) {
      source.current = button;
      setEdit(next);
    },
  };
}
