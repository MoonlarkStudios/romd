export function readGamepads() {
  if (typeof navigator.getGamepads !== 'function') return null;
  try {
    return Array.from(navigator.getGamepads()).filter(
      (pad): pad is Gamepad => !!pad && pad.connected !== false,
    );
  } catch {
    // A browser or an embedding policy can deny Gamepad API access.
    return null;
  }
}

export function activePad(pads: Gamepad[], slot: number | null | 'any', previous?: number) {
  if (slot !== 'any') return pads.find((pad) => pad.index === slot);
  const current = pads.find((pad) => pad.index === previous);
  // A button press should take priority over another pad's resting drift.
  // The threshold here chooses a device only. It never clips reported travel.
  const pressed = (pad: Gamepad) => pad.buttons.some((button) => button.pressed);
  const moving = (pad: Gamepad) => pad.axes.some((value) => Math.abs(value) >= 0.1);
  const preferred = (active: (pad: Gamepad) => boolean) =>
    current && active(current) ? current : pads.find(active);
  return preferred(pressed) ?? preferred(moving) ?? current ?? pads[0];
}
