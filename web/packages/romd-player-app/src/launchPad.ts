import { type LaunchNavigation, launchNavigationKey } from '@romd/player-protocol';

// Enter and Space must activate the real control inside the player origin.
// Arrow keys and Escape cannot bubble across the frame boundary.
export function watchLaunchInput(
  button: HTMLElement,
  view: Window,
  navigate?: (event: LaunchNavigation) => void,
) {
  let frame: number | undefined;
  let released = new Set<number>();
  const keydown = (event: KeyboardEvent) => {
    const action = launchNavigationKey(event);
    if (!action || !navigate) return;
    event.preventDefault();
    navigate(action);
  };
  const wake = () => {
    released.clear();
    const doc = view.document;
    if (doc.hidden || !doc.hasFocus()) return;
    if (doc.activeElement === doc.body) button.focus();
    if (button instanceof HTMLInputElement || typeof view.navigator.getGamepads !== 'function')
      return;
    if (frame === undefined) frame = view.requestAnimationFrame(poll);
  };
  const stop = () => {
    view.removeEventListener('keydown', keydown);
    view.removeEventListener('focus', wake);
    view.removeEventListener('gamepadconnected', wake);
    view.document.removeEventListener('visibilitychange', wake);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
  };
  const poll = () => {
    frame = undefined;
    if (!button.isConnected) return stop();
    if (view.document.hidden || !view.document.hasFocus()) return;
    let pads: ReturnType<Navigator['getGamepads']>;
    try {
      pads = view.navigator.getGamepads();
    } catch {
      // Keyboard navigation remains available when the Gamepad API is blocked.
      return;
    }
    const next = new Set<number>();
    let connected = false;
    let start = false;
    for (const pad of pads) {
      if (pad?.mapping !== 'standard' || pad.connected === false) continue;
      connected = true;
      // A press can expose a new controller to the browser. Require a
      // neutral sample in this frame, including on reconnect and refocus.
      const held = (index: number) =>
        pad.buttons[index]?.pressed || pad.buttons[index]?.value >= 0.5;
      if (
        held(1) ||
        held(12) ||
        held(13) ||
        held(14) ||
        held(15) ||
        Math.abs(pad.axes?.[0] ?? 0) > 0.5 ||
        Math.abs(pad.axes?.[1] ?? 0) > 0.5
      )
        continue;
      if (!held(0) && !held(9)) next.add(pad.index);
      else if (released.has(pad.index) && held(0) !== held(9)) start = true;
    }
    released = next;
    if (!connected) return;
    frame = view.requestAnimationFrame(poll);
    if (start && view.document.activeElement === button) {
      stop();
      button.click();
      return;
    }
    if (start) button.focus();
  };
  view.addEventListener('keydown', keydown);
  view.addEventListener('focus', wake);
  view.addEventListener('gamepadconnected', wake);
  view.document.addEventListener('visibilitychange', wake);
  wake();
  return stop;
}
