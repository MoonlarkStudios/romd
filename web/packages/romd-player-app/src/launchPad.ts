type LaunchAction = 'up' | 'down' | 'select' | 'start';

// Observe only fresh, unambiguous presses before the runtime takes over.
export function watchLaunchPad(
  target: HTMLElement,
  view: Window,
  onPress: (action: LaunchAction) => void,
) {
  if (typeof view.navigator.getGamepads !== 'function') return;
  let frame: number | undefined;
  let released = new Set<number>();
  const wake = () => {
    released.clear();
    if (frame === undefined) frame = view.requestAnimationFrame(poll);
  };
  const stop = () => {
    view.removeEventListener('focus', wake);
    view.removeEventListener('gamepadconnected', wake);
    view.document.removeEventListener('visibilitychange', wake);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
  };
  const poll = () => {
    frame = undefined;
    if (!target.isConnected) return stop();
    if (view.document.hidden || !view.document.hasFocus()) return;
    let pads: ReturnType<Navigator['getGamepads']>;
    try {
      pads = view.navigator.getGamepads();
    } catch {
      // Some embedding policies disable the Gamepad API.
      return stop();
    }
    const next = new Set<number>();
    let connected = false;
    let action: LaunchAction | undefined;
    for (const pad of pads) {
      if (pad?.mapping !== 'standard' || pad.connected === false) continue;
      connected = true;
      // A press can expose a new controller to the browser. Require a
      // neutral sample in this frame, including on reconnect and refocus.
      const held = (index: number) =>
        pad.buttons[index]?.pressed || pad.buttons[index]?.value >= 0.5;
      // The portal owns Back and the shortcut to Recover older saves.
      if (held(1) || held(4)) continue;
      const axis = pad.axes?.[1] ?? 0;
      const up = held(12) || axis < -0.65;
      const down = held(13) || axis > 0.65;
      if (!up && !down && !held(0) && !held(9)) next.add(pad.index);
      else if (released.has(pad.index) && !action) {
        if (up || down) {
          if (up !== down && !held(0) && !held(9)) action = up ? 'up' : 'down';
        } else if (held(0) !== held(9)) action = held(0) ? 'select' : 'start';
      }
    }
    released = next;
    if (connected) frame = view.requestAnimationFrame(poll);
    if (action) onPress(action);
  };
  view.addEventListener('focus', wake);
  view.addEventListener('gamepadconnected', wake);
  view.document.addEventListener('visibilitychange', wake);
  wake();
  return stop;
}

// Keep launch inside the player origin. A pad can request a click, but only
// a real pointer or keyboard gesture can grant browser user activation.
export function watchControllerStart(button: HTMLElement, view: Window) {
  const stop = watchLaunchPad(button, view, (action) => {
    if (action !== 'select' && action !== 'start') return;
    stop?.();
    button.click();
  });
  return stop;
}
