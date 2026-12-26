import { useEffect, useEffectEvent } from 'react';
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

export type PortalPadInput = MenuPadInput | 'search' | 'alternate' | 'filters';

type Repeat = 'horizontal' | 'vertical' | 'portal';
const STICK_THRESHOLD = 0.5;
// Standard gamepad layout: the bottom face button selects and the right one
// goes back, whatever letters the controller prints on them. Pads the browser
// reports with any other layout are ignored, since their numbers mean nothing.
const BUTTON_INPUTS: ReadonlyArray<
  readonly [
    number,
    PortalPadInput,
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
    2,
    'alternate',
  ],
  [
    3,
    'search',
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
    6,
    'filters',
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

function readPad(pad: Gamepad, portal: boolean, previous?: ReadonlySet<PortalPadInput>) {
  const buttons = new Set<PortalPadInput>();
  for (const [index, input] of BUTTON_INPUTS) {
    const button = pad.buttons[index];
    if (button?.pressed || button?.value >= 0.5) buttons.add(input);
  }
  const [x = 0, y = 0] = pad.axes;
  const stick = new Set<PortalPadInput>();
  if (y < -STICK_THRESHOLD) stick.add('up');
  if (y > STICK_THRESHOLD) stick.add('down');
  if (x < -STICK_THRESHOLD) stick.add('left');
  if (x > STICK_THRESHOLD) stick.add('right');
  // Navigate by one axis at a time. A slight bias towards the previous
  // direction keeps a diagonal stick from oscillating across adjacent shelves.
  if (portal && stick.size > 1) {
    const horizontal = x > 0 ? 'right' : 'left';
    const vertical = y > 0 ? 'down' : 'up';
    const bias = previous?.has(horizontal) ? 0.12 : previous?.has(vertical) ? -0.12 : 0;
    stick.delete(Math.abs(x) + bias > Math.abs(y) ? vertical : horizontal);
  }
  return {
    buttons,
    stick,
  };
}

/** The player keeps independent axes and its original menu commands. */
export function useMenuGamepad(
  active: boolean,
  onInput: (input: MenuPadInput) => void,
  repeat?: 'horizontal' | 'vertical',
  scope: 'player' | 'foreground' = 'player',
): void {
  usePadNavigation(
    active,
    (input) => {
      if (input !== 'search' && input !== 'alternate' && input !== 'filters') onInput(input);
    },
    repeat,
    scope,
  );
}

/** Menu controls outside of active gameplay require a focused browser window. */
export function useForegroundGamepad(
  active: boolean,
  onInput: (input: MenuPadInput) => void,
  repeat?: 'vertical',
) {
  useMenuGamepad(active, onInput, repeat, 'foreground');
}

/** Browse with either axis. Stop polling while the portal is in the
 * background or there are no standard controllers exposed by the browser. */
export function usePortalGamepad(
  active: boolean,
  onInput: (input: PortalPadInput) => void,
  onDisconnect: () => void,
): void {
  usePadNavigation(active, onInput, 'portal', 'foreground', onDisconnect);
}

function usePadNavigation(
  active: boolean,
  onInput: (input: PortalPadInput) => void,
  repeat: Repeat | undefined,
  scope: 'player' | 'foreground',
  onDisconnect?: () => void,
) {
  const press = useEffectEvent(onInput);
  const disconnect = useEffectEvent(() => onDisconnect?.());
  useEffect(() => {
    if (!active || typeof navigator.getGamepads !== 'function') return;
    const portal = repeat === 'portal';
    const previous = new Map<number, ReturnType<typeof readPad>>();
    const repeats = new Map<
      number,
      Map<
        PortalPadInput,
        {
          since: number;
          next: number;
        }
      >
    >();
    let frame: number | undefined;
    let opening = true;
    const foreground = scope === 'foreground';
    let focused = document.hasFocus();
    const poll = (now: number) => {
      // A command can synchronously unmount this view. Schedule first so its
      // cleanup can cancel the pending frame even during that command.
      frame = window.requestAnimationFrame(poll);
      // Focus can move into the isolated launch frame. The parent document
      // still owns Back while its child is active, even after a window blur.
      if (foreground && (document.hidden || !document.hasFocus())) {
        opening = true;
        return;
      }
      const hadPads = previous.size > 0;
      const connected = new Set<number>();
      let sent = false;
      for (const pad of readGamepads() ?? []) {
        if (pad.mapping !== 'standard') continue;
        connected.add(pad.index);
        const before = opening ? undefined : previous.get(pad.index);
        const held = readPad(pad, portal, before?.stick);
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
          const vertical = input === 'up' || input === 'down';
          // Browsers can expose a pad on its first press. A direction can
          // move focus, but a held action must not activate the new screen.
          if (!before && !horizontal && !vertical) continue;
          const button = held.buttons.has(input);
          const dpad = portal
            ? horizontalPad || verticalPad
            : horizontal
              ? horizontalPad
              : verticalPad;
          const stick = held.stick.has(input) && !dpad;
          // Track physical sources separately: a held stick must never mask
          // a fresh D-pad press. Releasing the D-pad must not re-arm that stick.
          if ((button && !before?.buttons.has(input)) || (stick && !before?.stick.has(input))) {
            if (portal && sent) continue;
            press(input);
            sent = true;
            if (
              (horizontal && (portal || repeat === 'horizontal')) ||
              (vertical && (portal || repeat === 'vertical'))
            )
              due?.set(input, {
                since: now,
                next: now + 350,
              });
          } else if (!button && (!stick || before?.buttons.has(input))) {
            due?.delete(input);
          } else {
            const timer = due?.get(input);
            if (timer && now >= timer.next && (!portal || !sent)) {
              press(input);
              sent = true;
              // Accelerate only when scrubbing the player's timeline.
              timer.next =
                now + (repeat !== 'horizontal' ? 135 : now - timer.since > 1200 ? 45 : 90);
            }
          }
        }
      }
      opening = false;
      for (const index of previous.keys()) {
        if (!connected.has(index)) {
          previous.delete(index);
          repeats.delete(index);
        }
      }
      if (foreground && !connected.size) {
        window.cancelAnimationFrame(frame);
        frame = undefined;
        if (hadPads) disconnect();
      }
    };
    const pause = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      opening = true;
    };
    const resume = () => {
      if (frame === undefined && focused && !document.hidden) poll(performance.now());
    };
    const visibility = () => {
      focused = document.hasFocus();
      if (document.hidden || !focused) pause();
      else resume();
    };
    let disposed = false;
    const blur = () => {
      focused = false;
      pause();
      // The parent can blur before the browser sets activeElement to the
      // player frame. Recheck once focus has settled, without reviving old views.
      queueMicrotask(() => {
        if (!disposed && document.activeElement instanceof HTMLIFrameElement) visibility();
      });
    };
    const focus = () => {
      focused = true;
      resume();
    };
    if (!foreground) {
      poll(performance.now());
      return pause;
    }
    window.addEventListener('gamepadconnected', resume);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    resume();
    return () => {
      disposed = true;
      pause();
      window.removeEventListener('gamepadconnected', resume);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [
    active,
    repeat,
    scope,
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
