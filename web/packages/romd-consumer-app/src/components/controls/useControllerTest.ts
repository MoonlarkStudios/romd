import { useEffect, useEffectEvent, useState } from 'react';
import type { EditorBindings } from '../../controls/editor';
import { activePad, readGamepads } from '../../controls/gamepads';
import { testMappings } from '../../controls/tester';

export function useControllerTest(
  bindings: EditorBindings,
  player: number,
  standalone: boolean,
  onDone: () => void,
) {
  const selectPad = useEffectEvent((pads: Gamepad[], previous?: number) =>
    activePad(pads, standalone ? 'any' : bindings.players[player].slot, previous),
  );
  const [live, setLive] = useState(() => ({
    ...testMappings(bindings, player, undefined, new Set()),
    unavailable: false,
  }));
  const measure = useEffectEvent((pad: Gamepad | undefined, pressed: ReadonlySet<number>) =>
    testMappings(bindings, player, pad, pressed),
  );
  const exit = useEffectEvent(onDone);
  useEffect(() => {
    let frame = 0;
    let previous = '';
    let source: number | undefined;
    let held:
      | {
          slot: number;
          since: number;
        }
      | undefined;
    const pressed = new Set<number>();

    function update(pads: Gamepad[] | null) {
      const pad = selectPad(pads ?? [], source);
      source = pad?.index;
      const next = {
        ...measure(pad, pressed),
        unavailable: !pads,
      };
      const state = JSON.stringify(next);
      if (state !== previous) {
        previous = state;
        setLive(next);
      }
    }

    function poll(now: number) {
      const pads = readGamepads();
      // Keep single presses, including Back and Start, available to test.
      const chord = pads?.find(
        (p) => p.mapping === 'standard' && p.buttons[8]?.pressed && p.buttons[9]?.pressed,
      );
      if (chord) {
        if (held?.slot !== chord.index)
          held = {
            slot: chord.index,
            since: now,
          };
        if (now - held.since >= 1000) return exit();
      } else held = undefined;
      update(pads);
      if (pads) frame = requestAnimationFrame(poll);
    }

    // Tab, Enter, Space and the arrows are game inputs while testing.
    // Capture them before they move focus, click Done or operate the menu.
    function keydown(event: KeyboardEvent) {
      if (
        event.isComposing ||
        (event.target instanceof Element &&
          event.target.closest('input, textarea, select, [contenteditable]'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') return exit();
      if (event.keyCode > 0 && event.keyCode < 256 && event.keyCode !== 229) {
        pressed.add(event.keyCode);
        update(readGamepads());
      }
    }
    function keyup(event: KeyboardEvent) {
      if (!pressed.delete(event.keyCode)) return;
      event.preventDefault();
      event.stopPropagation();
      update(readGamepads());
    }
    function release() {
      held = undefined;
      pressed.clear();
      update(readGamepads());
    }
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('keyup', keyup, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    frame = requestAnimationFrame(poll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('keyup', keyup, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
    };
  }, []);
  return live;
}
