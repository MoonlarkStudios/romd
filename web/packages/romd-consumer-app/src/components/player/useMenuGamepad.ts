import { useEffect, useRef } from 'react';

export type MenuPadInput = 'up' | 'down' | 'left' | 'right' | 'select' | 'back' | 'start';

const STICK_THRESHOLD = 0.5;
// Standard gamepad layout: the bottom face button selects and the right one
// goes back, whatever letters the controller prints on them. Pads the browser
// reports with any other layout are ignored, since their numbers mean nothing.
const BUTTON_INPUTS: ReadonlyArray<
  readonly [
    number,
    MenuPadInput,
  ]
> = [
  [
    0,
    'select',
  ],
  [
    1,
    'back',
  ],
  [
    9,
    'start',
  ],
  [
    12,
    'up',
  ],
  [
    13,
    'down',
  ],
  [
    14,
    'left',
  ],
  [
    15,
    'right',
  ],
];

function heldInputs(pad: Gamepad): Set<MenuPadInput> {
  const held = new Set<MenuPadInput>();
  for (const [index, input] of BUTTON_INPUTS) if (pad.buttons[index]?.pressed) held.add(input);
  const [x = 0, y = 0] = pad.axes;
  if (y < -STICK_THRESHOLD) held.add('up');
  if (y > STICK_THRESHOLD) held.add('down');
  if (x < -STICK_THRESHOLD) held.add('left');
  if (x > STICK_THRESHOLD) held.add('right');
  return held;
}

/** Reports controller presses while one of ROMD's menus is open: once per
 * press, from the D-pad, the left stick, the two face buttons and Start.
 * Whatever is held when the menu opens, such as the shortcut that opened it, is
 * ignored until it is let go. Only pads with the standard layout count. */
export function useMenuGamepad(active: boolean, onInput: (input: MenuPadInput) => void): void {
  const onInputRef = useRef(onInput);
  useEffect(() => {
    onInputRef.current = onInput;
  });

  useEffect(() => {
    if (!active || typeof navigator.getGamepads !== 'function') return;
    const previous = new Map<number, Set<MenuPadInput>>();
    let frame = 0;
    const poll = () => {
      for (const pad of navigator.getGamepads()) {
        if (pad?.mapping !== 'standard') continue;
        const held = heldInputs(pad);
        const before = previous.get(pad.index);
        previous.set(pad.index, held);
        if (!before) continue;
        for (const input of held) if (!before.has(input)) onInputRef.current(input);
      }
      frame = window.requestAnimationFrame(poll);
    };
    poll();
    return () => window.cancelAnimationFrame(frame);
  }, [
    active,
  ]);
}

/** Moves keyboard focus to the next or previous control inside a menu,
 * wrapping at the ends. */
export function stepMenuFocus(menu: HTMLElement | null, step: 1 | -1): void {
  const controls = Array.from(menu?.querySelectorAll<HTMLElement>('button, input') ?? []);
  const focused = document.activeElement;
  const current = focused instanceof HTMLElement ? controls.indexOf(focused) : -1;
  controls[(current + step + controls.length) % controls.length]?.focus();
}

/** Presses whichever of the menu's buttons has focus. */
export function selectMenuFocus(menu: HTMLElement | null): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLButtonElement && menu?.contains(focused)) focused.click();
}
