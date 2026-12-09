import type { PlayerShellMode } from '@romd/player-protocol';
import { PINNED_SHUTDOWN_EMULATORJS_VERSION } from './shutdown';

export const START_HOLD_MS = 120;
export const TAP_RELEASE_MS = 50;
export const ACTIVITY_INTERVAL_MS = 200;

const SELECT_BUTTON = 8;
const START_BUTTON = 9;
const HOME_BUTTON = 16;
const KEY_CAPTURE_SELECTOR = '.ejs_popup_container:not([hidden])';
const CURSOR_HIDDEN_CLASS = 'romd-cursor-hidden';

interface PadEvent {
  gamepadIndex: number;
  index?: number;
  axis?: string;
  value?: number;
  label?: string | null;
  type?: string;
}
type PadListener = (event: PadEvent) => void;
interface ShellRuntime {
  gamepad: {
    listeners: Record<'buttondown' | 'buttonup' | 'axischanged', PadListener>;
  };
}

interface ShellTimers {
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
}

export type ShellEvent = 'menu-requested' | 'activity';

export interface SessionShell {
  setMode(mode: PlayerShellMode, cursorHidden: boolean): void;
  dispose(): void;
}

/** Adapter for the pinned 4.2.3 runtime. Hands the pause menu, the toolbar's
 * place and the cursor to the portal: Esc and the controller chords ask the
 * portal for its menu instead of reaching the game. Install after
 * `repairGamepads`, and dispose before it, so the wrapped listeners nest. */
export function installSessionShell(
  runtime: unknown,
  version: string,
  document: Document,
  timers: ShellTimers,
  post: (event: ShellEvent) => void,
): SessionShell | null {
  const view = document.defaultView;
  if (version !== PINNED_SHUTDOWN_EMULATORJS_VERSION || !isShellRuntime(runtime) || !view) {
    return null;
  }

  let mode: PlayerShellMode = 'play';
  let activityTimer: number | undefined;
  // Button numbers only mean Select, Start and Home on a pad the browser
  // reports with the standard layout.
  const isStandard = (pad: number) =>
    typeof view.navigator.getGamepads === 'function' &&
    view.navigator.getGamepads()[pad]?.mapping === 'standard';
  const pads = wrapGamepad(runtime.gamepad.listeners, timers, () => mode, isStandard, post);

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

/** Select+Start (either order) and Home ask for the menu. Start is held back
 * briefly so Start-then-Select never reaches the game; a lone tap or hold is
 * still delivered. A pad without the standard layout gets none of that: its
 * buttons pass straight through. Outside `play` the game receives nothing,
 * and whatever it was holding is released. */
function wrapGamepad(
  listeners: ShellRuntime['gamepad']['listeners'],
  timers: ShellTimers,
  currentMode: () => PlayerShellMode,
  isStandard: (pad: number) => boolean,
  post: (event: ShellEvent) => void,
): {
  releaseAll(): void;
  dispose(): void;
} {
  const { buttondown: down, buttonup: up, axischanged: axis } = listeners;
  const held = new Set<string>();
  const chorded = new Set<number>();
  const delivered = new Map<string, PadEvent>();
  const tilted = new Map<string, PadEvent>();
  const pendingStart = new Map<
    number,
    {
      timer: number;
      event: PadEvent;
    }
  >();
  const tapReleases = new Set<number>();
  const key = (pad: number, input: number | string) => `${pad}:${input}`;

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
  const cancelPendingStart = (pad: number) => {
    const pending = pendingStart.get(pad);
    if (pending) timers.clearTimeout(pending.timer);
    pendingStart.delete(pad);
  };
  const releaseAll = () => {
    for (const pad of [
      ...pendingStart.keys(),
    ])
      cancelPendingStart(pad);
    for (const pressed of [
      ...delivered.values(),
    ])
      deliverUp(pressed.gamepadIndex, pressed.index ?? -1);
    for (const moved of tilted.values())
      axis({
        ...moved,
        value: 0,
        label: null,
      });
    tilted.clear();
  };

  listeners.buttondown = (event) => {
    const { gamepadIndex: pad, index } = event;
    if (index === undefined) return down(event);
    held.add(key(pad, index));
    const mode = currentMode();
    if (mode === 'panel') return down(event);
    if (mode === 'menu') return;
    if (!isStandard(pad)) return deliverDown(event);
    if (index === HOME_BUTTON) return post('menu-requested');
    if (index === SELECT_BUTTON || index === START_BUTTON) {
      if (chorded.has(pad)) return;
      const partner = index === SELECT_BUTTON ? START_BUTTON : SELECT_BUTTON;
      if (held.has(key(pad, partner))) {
        chorded.add(pad);
        cancelPendingStart(pad);
        deliverUp(pad, partner);
        return post('menu-requested');
      }
      if (index === START_BUTTON) {
        const timer = timers.setTimeout(() => {
          pendingStart.delete(pad);
          deliverDown(event);
        }, START_HOLD_MS);
        pendingStart.set(pad, {
          timer,
          event,
        });
        return;
      }
    }
    deliverDown(event);
  };

  listeners.buttonup = (event) => {
    const { gamepadIndex: pad, index } = event;
    if (index === undefined) return up(event);
    held.delete(key(pad, index));
    if (!held.has(key(pad, SELECT_BUTTON)) && !held.has(key(pad, START_BUTTON))) {
      chorded.delete(pad);
    }
    if (currentMode() === 'panel') return up(event);
    const pending = pendingStart.get(pad);
    if (index === START_BUTTON && pending) {
      cancelPendingStart(pad);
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
    if (mode === 'play' && event.axis !== undefined) {
      const id = key(event.gamepadIndex, event.axis);
      if (event.value) tilted.set(id, event);
      else tilted.delete(id);
    }
    axis(event);
  };

  return {
    releaseAll,
    dispose() {
      for (const pad of [
        ...pendingStart.keys(),
      ])
        cancelPendingStart(pad);
      for (const timer of tapReleases) timers.clearTimeout(timer);
      listeners.buttondown = down;
      listeners.buttonup = up;
      listeners.axischanged = axis;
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
