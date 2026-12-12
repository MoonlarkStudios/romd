import { useEffect, useRef } from 'react';
import { readGamepads } from '../../controls/gamepads';

export type MenuPadInput =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'select'
  | 'back'
  | 'start'
  | 'earlier'
  | 'later';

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
    4,
    'earlier',
  ],
  [
    5,
    'later',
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

function readPad(pad: Gamepad) {
  const buttons = new Set<MenuPadInput>();
  for (const [index, input] of BUTTON_INPUTS) {
    const button = pad.buttons[index];
    if (button?.pressed || button?.value >= 0.5) buttons.add(input);
  }
  const [x = 0, y = 0] = pad.axes;
  const stick = new Set<MenuPadInput>();
  if (y < -STICK_THRESHOLD) stick.add('up');
  if (y > STICK_THRESHOLD) stick.add('down');
  if (x < -STICK_THRESHOLD) stick.add('left');
  if (x > STICK_THRESHOLD) stick.add('right');
  return {
    buttons,
    stick,
  };
}

/** Reports controller presses while one of ROMD's menus is open: once per
 * press unless an axis repeats for scrolling or scrubbing.
 * Whatever is held when the menu opens, such as the shortcut that opened it, is
 * ignored until it is let go. Only pads with the standard layout count. */
export function useMenuGamepad(
  active: boolean,
  onInput: (input: MenuPadInput) => void,
  repeat?: 'horizontal' | 'vertical',
): void {
  const onInputRef = useRef(onInput);
  useEffect(() => {
    onInputRef.current = onInput;
  });

  useEffect(() => {
    if (!active || typeof navigator.getGamepads !== 'function') return;
    const previous = new Map<number, ReturnType<typeof readPad>>();
    const repeats = new Map<
      number,
      Map<
        MenuPadInput,
        {
          since: number;
          next: number;
        }
      >
    >();
    let frame = 0;
    let opening = true;
    const poll = (now = 0) => {
      const connected = new Set<number>();
      for (const pad of readGamepads() ?? []) {
        if (pad.mapping !== 'standard') continue;
        connected.add(pad.index);
        const held = readPad(pad);
        const before = previous.get(pad.index);
        previous.set(pad.index, held);
        if (!before) {
          repeats.set(pad.index, new Map());
          if (opening) continue;
        }
        const due = repeats.get(pad.index);
        const horizontalPad = held.buttons.has('left') || held.buttons.has('right');
        const verticalPad = held.buttons.has('up') || held.buttons.has('down');
        for (const [, input] of BUTTON_INPUTS) {
          const horizontal = input === 'left' || input === 'right';
          // Chrome can expose a pad to the portal on its first press. That
          // direction is new input; a held action must not activate the menu.
          if (!before && !horizontal && input !== 'up' && input !== 'down') continue;
          const button = held.buttons.has(input);
          const stick = held.stick.has(input) && !(horizontal ? horizontalPad : verticalPad);
          // Track physical sources separately: a held stick must never mask
          // a fresh D-pad press. Releasing the D-pad must not re-arm that stick.
          if ((button && !before?.buttons.has(input)) || (stick && !before?.stick.has(input))) {
            onInputRef.current(input);
            if (
              (repeat === 'horizontal' && horizontal) ||
              (repeat === 'vertical' && (input === 'up' || input === 'down'))
            )
              due?.set(input, {
                since: now,
                next: now + 350,
              });
          } else if (!button && (!stick || before?.buttons.has(input))) {
            due?.delete(input);
          } else {
            const timer = due?.get(input);
            if (timer && now >= timer.next) {
              onInputRef.current(input);
              // Accelerate across the timeline, keep text rows readable.
              timer.next = now + (repeat === 'vertical' ? 135 : now - timer.since > 1200 ? 45 : 90);
            }
          }
        }
      }
      for (const index of previous.keys()) {
        if (!connected.has(index)) {
          previous.delete(index);
          repeats.delete(index);
        }
      }
      frame = window.requestAnimationFrame(poll);
    };
    poll();
    opening = false;
    return () => window.cancelAnimationFrame(frame);
  }, [
    active,
    repeat,
  ]);
}

export function menuControls(menu: HTMLElement | null) {
  return Array.from(menu?.querySelectorAll<HTMLElement>('button, input') ?? []).filter(
    (element) => !element.closest('[hidden]'),
  );
}

/** Moves keyboard focus to the next or previous control inside a menu,
 * wrapping at the ends. */
export function stepMenuFocus(menu: HTMLElement | null, step: 1 | -1): void {
  const controls = menuControls(menu);
  const focused = document.activeElement;
  const current = focused instanceof HTMLElement ? controls.indexOf(focused) : -1;
  controls[(current + step + controls.length) % controls.length]?.focus();
}

/** Presses whichever of the menu's buttons has focus. */
export function selectMenuFocus(menu: HTMLElement | null): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLButtonElement && menu?.contains(focused)) focused.click();
}

export function stepControlRow(group: HTMLElement, step: 1 | -1) {
  const actions = document.activeElement?.closest('[data-actions]');
  // Both directions land on the action name, never its Clear button.
  const stops = menuControls(group).filter((control) => {
    const row = control.closest('[data-actions]');
    if (!row) return true;
    return control === (row.querySelector('[aria-pressed="true"]') ?? row.querySelector('button'));
  });
  const current = actions
    ? stops.findIndex((control) => actions.contains(control))
    : stops.indexOf(document.activeElement as HTMLElement);
  stops[(current + step + stops.length) % stops.length]?.focus();
}
