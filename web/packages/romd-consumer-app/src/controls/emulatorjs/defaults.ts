import type { PadBinding } from '@romd/player-protocol';

// EmulatorJS 4.2.3 supplies these keyboard and standard controller defaults
// for player one. An in-game report always carries the runtime's actual inputs.
const keys = [
  88,
  83,
  86,
  13,
  38,
  40,
  37,
  39,
  90,
  65,
  81,
  69,
  9,
  82,
  null,
  null,
  72,
  70,
  71,
  84,
  76,
  74,
  75,
  73,
  49,
  50,
  51,
];
const buttons = [
  1,
  3,
  8,
  9,
  12,
  13,
  14,
  15,
  0,
  2,
  4,
  5,
  6,
  7,
  10,
  11,
];
const padFor = (id: number): PadBinding | null => {
  if (id < 16)
    return {
      kind: 'button',
      index: buttons[id],
    };
  if (id < 24)
    return {
      kind: 'axis',
      index: Math.floor((id - 16) / 2),
      direction: id % 2 ? -1 : 1,
    };
  return null;
};

export function defaultInput(id: number, player: number) {
  return {
    id,
    code: player === 0 ? (keys[id] ?? null) : null,
    pad: player === 0 ? padFor(id) : null,
  };
}

// Browser key codes recognized by the pinned keyboard handler. The account
// editor can render a saved layout even when no emulator has been launched.
const keyNames: Record<number, string> = {
  8: 'Backspace',
  9: 'Tab',
  13: 'Enter',
  16: 'Shift',
  17: 'Ctrl',
  18: 'Alt',
  19: 'Pause',
  20: 'Caps Lock',
  32: 'Space',
  33: 'Page Up',
  34: 'Page Down',
  35: 'End',
  36: 'Home',
  37: 'Left',
  38: 'Up',
  39: 'Right',
  40: 'Down',
  45: 'Insert',
  46: 'Delete',
  91: 'Meta',
  92: 'Meta',
  93: 'Menu',
  106: 'Numpad *',
  107: 'Numpad +',
  109: 'Numpad -',
  110: 'Numpad .',
  111: 'Numpad /',
  144: 'Num Lock',
  145: 'Scroll Lock',
  186: ';',
  187: '=',
  188: ',',
  189: '-',
  190: '.',
  191: '/',
  192: 'Backtick',
  219: '[',
  220: '\\',
  221: ']',
  222: "'",
};

export function controlKeyLabel(code: number | null) {
  if (!code) return '';
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code);
  if (code >= 96 && code <= 105) return `Numpad ${code - 96}`;
  if (code >= 112 && code <= 123) return `F${code - 111}`;
  return keyNames[code] ?? '';
}
