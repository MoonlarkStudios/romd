import {
  isPadShortcutEnabled,
  PLAYER_PAD_SHORTCUT_MODIFIER,
  PLAYER_PAD_SHORTCUTS,
  type PlayerShellMode,
} from '@romd/player-protocol';
import { PINNED_SHUTDOWN_EMULATORJS_VERSION } from './shutdown';

/** Hold time for the shortcut hint. Button chords dispatch on press. */
export const SHORTCUT_HOLD_MS = 300;
export const TAP_RELEASE_MS = 50;
export const ACTIVITY_INTERVAL_MS = 200;

const SELECT_BUTTON = PLAYER_PAD_SHORTCUT_MODIFIER;
const HOME_BUTTON = 16;
// In 4.2.3 the panel itself and unrelated, display:none dialogs also use
// ejs_popup_container. Only the nested capture consumes the next key.
const KEY_CAPTURE_SELECTOR = '.romd-controls .ejs_popup_container:not([hidden])';
const CURSOR_HIDDEN_CLASS = 'romd-cursor-hidden';

interface PadEvent {
  gamepadIndex: number;
  index?: number;
  axis?: string;
  value?: number;
  label?: string | null;
  type?: string;
}
type AxisInput = (slot: number, axis: string, value: number) => boolean;
type PadListener = (event: PadEvent) => void;
interface ShellRuntime {
  gamepad: {
    listeners: Record<'buttondown' | 'buttonup' | 'axischanged', PadListener> & {
      disconnected?: PadListener;
    };
  };
}

interface ShellTimers {
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
}

export type ShellEvent =
  | (typeof PLAYER_PAD_SHORTCUTS)[number]['event']
  | 'shortcuts-shown'
  | 'shortcuts-hidden'
  | 'activity';

interface TransportShortcuts {
  rewind(): boolean;
  fastForward(): boolean;
  setSpeed(held: boolean): void;
}

type PadShortcut = (typeof PLAYER_PAD_SHORTCUTS)[number];

export interface SessionShell {
  setMode(mode: PlayerShellMode, cursorHidden: boolean): void;
  dispose(): void;
}

/** Adapter for the pinned 4.2.3 runtime. Hands the pause menu, the toolbar's
 * place and the cursor to the portal: Esc and the controller shortcuts ask the
 * portal for its menu instead of reaching the game. `quickSaves` says whether
 * the quick save and load shortcuts are on; off, those buttons stay the
 * game's. Install after `repairGamepads`, and dispose before it, so the
 * wrapped listeners nest. */
export function installSessionShell(
  runtime: unknown,
  version: string,
  document: Document,
  timers: ShellTimers,
  post: (event: ShellEvent) => void,
  quickSaves: () => boolean = () => false,
  transport?: TransportShortcuts,
  axisInput?: AxisInput,
): SessionShell | null {
  const view = document.defaultView;
  if (version !== PINNED_SHUTDOWN_EMULATORJS_VERSION || !isShellRuntime(runtime) || !view) {
    return null;
  }

  let mode: PlayerShellMode = 'play';
  let activityTimer: number | undefined;
  // The browser's own sample of a pad: the whole of it, where the runtime
  // reports one changed button at a time.
  const sample = (pad: number) =>
    typeof view.navigator.getGamepads === 'function' ? view.navigator.getGamepads()[pad] : null;
  const pads = wrapGamepad(
    runtime.gamepad.listeners,
    timers,
    () => mode,
    sample,
    quickSaves,
    post,
    transport,
    axisInput,
  );

  const handleEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // Once native key capture is open, keys belong to the mapping engine.
    if (mode === 'panel' && document.querySelector(KEY_CAPTURE_SELECTOR)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'keydown' && !event.repeat) post('menu-requested');
  };
  // 4.2.3 rejects `buttonOpts.rightClick: false`, so cancel before its listener.
  const cancelContextMenu = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const reportActivity = () => {
    if (activityTimer !== undefined) return;
    post('activity');
    activityTimer = timers.setTimeout(() => {
      activityTimer = undefined;
    }, ACTIVITY_INTERVAL_MS);
  };

  const disconnected = (event: GamepadEvent) => pads.releaseSpeed(event.gamepad.index);
  view.addEventListener('gamepaddisconnected', disconnected);
  view.addEventListener('keydown', handleEscape, true);
  view.addEventListener('keyup', handleEscape, true);
  view.addEventListener('contextmenu', cancelContextMenu, true);
  view.addEventListener('pointermove', reportActivity, true);
  view.addEventListener('pointerdown', reportActivity, true);
  document.body.dataset.shell = '';

  return {
    setMode(next, cursorHidden) {
      mode = next;
      if (next !== 'play') pads.releaseAll();
      document.documentElement.classList.toggle(CURSOR_HIDDEN_CLASS, cursorHidden);
    },
    dispose() {
      view.removeEventListener('gamepaddisconnected', disconnected);
      view.removeEventListener('keydown', handleEscape, true);
      view.removeEventListener('keyup', handleEscape, true);
      view.removeEventListener('contextmenu', cancelContextMenu, true);
      view.removeEventListener('pointermove', reportActivity, true);
      view.removeEventListener('pointerdown', reportActivity, true);
      if (activityTimer !== undefined) timers.clearTimeout(activityTimer);
      pads.dispose();
      delete document.body.dataset.shell;
      document.documentElement.classList.remove(CURSOR_HIDDEN_CLASS);
    },
  };
}

/** Dispatch standard-pad shortcuts on overlapping presses in either order.
 * Holding an unused Select shows the reference strip and takes over that pad
 * until release. An unused short tap of Select goes to the game on release. */
function wrapGamepad(
  listeners: ShellRuntime['gamepad']['listeners'],
  timers: ShellTimers,
  currentMode: () => PlayerShellMode,
  sample: (pad: number) => Gamepad | null | undefined,
  quickSaves: () => boolean,
  post: (event: ShellEvent) => void,
  transport?: TransportShortcuts,
  axisInput?: AxisInput,
): {
  releaseSpeed(pad: number): void;
  releaseAll(): void;
  dispose(): void;
} {
  const { buttondown: down, buttonup: up, axischanged: nativeAxis, disconnected } = listeners;
  const axis = (event: PadEvent) => {
    if (event.axis && axisInput?.(event.gamepadIndex, event.axis, event.value ?? 0)) return;
    nativeAxis(event);
  };
  const usedShortcut = new Set<number>();
  const showingHint = new Set<number>();
  const delivered = new Map<string, PadEvent>();
  const tilted = new Map<string, PadEvent>();
  const pendingSelect = new Map<
    number,
    {
      timer: number;
      event: PadEvent;
    }
  >();
  const tapReleases = new Set<number>();
  const key = (pad: number, input: number | string) => `${pad}:${input}`;
  const speedPads = new Set<number>();
  const releaseSpeed = (pad: number) => {
    if (speedPads.delete(pad) && !speedPads.size) transport?.setSpeed(false);
  };
  const releaseAllSpeed = () => {
    if (speedPads.size) transport?.setSpeed(false);
    speedPads.clear();
  };
  const enabled = (shortcut: PadShortcut) =>
    isPadShortcutEnabled(
      shortcut.event,
      quickSaves(),
      transport?.rewind() === true,
      transport?.fastForward() === true,
    );

  const deliverDown = (event: PadEvent) => {
    delivered.set(key(event.gamepadIndex, event.index ?? ''), event);
    down(event);
  };
  const deliverUp = (pad: number, index: number) => {
    const id = key(pad, index);
    const pressed = delivered.get(id);
    if (!pressed) return;
    delivered.delete(id);
    // 4.2.3 reads `type` from the event, so a release built from a press must say so.
    up({
      ...pressed,
      type: 'buttonup',
    });
  };
  const cancelPendingSelect = (pad: number) => {
    const pending = pendingSelect.get(pad);
    if (pending) timers.clearTimeout(pending.timer);
    pendingSelect.delete(pad);
  };
  /** Lets go of what the game holds from one pad, or from every pad. */
  const releaseHeld = (only?: number) => {
    const mine = (pad: number) => only === undefined || pad === only;
    for (const pad of [
      ...pendingSelect.keys(),
    ].filter(mine))
      cancelPendingSelect(pad);
    for (const pressed of [
      ...delivered.values(),
    ].filter((event) => mine(event.gamepadIndex)))
      deliverUp(pressed.gamepadIndex, pressed.index ?? -1);
    for (const [id, moved] of [
      ...tilted,
    ].filter(([, event]) => mine(event.gamepadIndex))) {
      tilted.delete(id);
      axis({
        ...moved,
        value: 0,
        label: null,
      });
    }
  };
  const showHint = (pad: number) => {
    releaseHeld(pad);
    showingHint.add(pad);
    if (showingHint.size === 1) post('shortcuts-shown');
  };
  const endSelect = (pad: number) => {
    cancelPendingSelect(pad);
    usedShortcut.delete(pad);
    if (showingHint.delete(pad) && showingHint.size === 0) post('shortcuts-hidden');
  };
  const activate = (pad: number, shortcut: PadShortcut) => {
    usedShortcut.add(pad);
    cancelPendingSelect(pad);
    // The action button may have reached the game in an earlier poll.
    deliverUp(pad, shortcut.button);
    if (shortcut.event === 'fast-forward-requested') {
      if (showingHint.delete(pad) && !showingHint.size) post('shortcuts-hidden');
      speedPads.add(pad);
      transport?.setSpeed(true);
    } else post(shortcut.event);
  };

  listeners.buttondown = (event) => {
    const { gamepadIndex: pad, index } = event;
    if (index === undefined) return down(event);
    const mode = currentMode();
    if (mode === 'panel') return down(event);
    if (mode === 'menu') return;
    const controller = sample(pad);
    if (controller?.mapping !== 'standard') return deliverDown(event);
    if (index === HOME_BUTTON) return post('menu-requested');
    if (index === SELECT_BUTTON) {
      // A lower-numbered button may have already handled this same poll.
      if (usedShortcut.has(pad)) return;
      // Only take over a press the game still owns. A button held across a
      // menu transition or a previous shortcut must be pressed again.
      const candidates = PLAYER_PAD_SHORTCUTS.filter(
        (shortcut) =>
          controller.buttons[shortcut.button]?.pressed &&
          delivered.has(key(pad, shortcut.button)) &&
          enabled(shortcut),
      );
      if (candidates.length === 1) return activate(pad, candidates[0]);
      const timer = timers.setTimeout(() => showHint(pad), SHORTCUT_HOLD_MS);
      pendingSelect.set(pad, {
        timer,
        event,
      });
      return;
    }
    if (controller.buttons[SELECT_BUTTON]?.pressed) {
      const shortcut = PLAYER_PAD_SHORTCUTS.find((entry) => entry.button === index);
      if (shortcut && enabled(shortcut)) return activate(pad, shortcut);
      if (showingHint.has(pad)) return;
    }
    deliverDown(event);
  };

  listeners.buttonup = (event) => {
    const { gamepadIndex: pad, index } = event;
    if (index === undefined) return up(event);
    if (index === SELECT_BUTTON || index === 7) releaseSpeed(pad);
    if (currentMode() === 'panel') return up(event);
    if (index === SELECT_BUTTON) {
      const pending = pendingSelect.get(pad);
      endSelect(pad);
      if (!pending) return deliverUp(pad, index);
      deliverDown(pending.event);
      const timer = timers.setTimeout(() => {
        tapReleases.delete(timer);
        deliverUp(pad, index);
      }, TAP_RELEASE_MS);
      tapReleases.add(timer);
      return;
    }
    deliverUp(pad, index);
  };

  listeners.axischanged = (event) => {
    const mode = currentMode();
    if (mode === 'menu') return;
    if (mode === 'play' && showingHint.has(event.gamepadIndex)) return;
    if (mode === 'panel') return nativeAxis(event);
    if (event.axis !== undefined) {
      const id = key(event.gamepadIndex, event.axis);
      if (event.value) tilted.set(id, event);
      else tilted.delete(id);
    }
    axis(event);
  };

  if (disconnected)
    listeners.disconnected = (event) => {
      const pad = event.gamepadIndex;
      releaseSpeed(pad);
      releaseHeld(pad);
      endSelect(pad);
      disconnected(event);
    };

  return {
    // The portal's menu takes over: its own state says the layer is gone.
    releaseSpeed,
    releaseAll() {
      releaseAllSpeed();
      usedShortcut.clear();
      showingHint.clear();
      releaseHeld();
    },
    dispose() {
      releaseAllSpeed();
      for (const pad of [
        ...pendingSelect.keys(),
      ])
        cancelPendingSelect(pad);
      for (const timer of tapReleases) timers.clearTimeout(timer);
      listeners.buttondown = down;
      listeners.buttonup = up;
      listeners.axischanged = nativeAxis;
      if (disconnected) listeners.disconnected = disconnected;
    },
  };
}

function isShellRuntime(value: unknown): value is ShellRuntime {
  if (!value || typeof value !== 'object') return false;
  const listeners = (value as Partial<ShellRuntime>).gamepad?.listeners;
  return (
    [
      'buttondown',
      'buttonup',
      'axischanged',
    ] as const
  ).every((name) => typeof listeners?.[name] === 'function');
}
