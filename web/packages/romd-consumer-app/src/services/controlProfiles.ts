import {
  type BindingChange,
  type BindingLayout,
  type InitialLayout,
  parseBindingLayout,
} from '@romd/player-protocol';

export interface ControlProfile {
  system: string;
  game?: {
    id: string;
    name: string;
  };
}

export interface ControlSelection extends InitialLayout {
  override: boolean;
  issue?: 'storage' | 'key';
  saved?: boolean;
}

export interface ControlOverride {
  id: string;
  name: string;
  layout: BindingLayout | null;
}

/** Matches the save isolation boundary but deliberately omits the content hash. */
export async function controlAccount(server: string, user: string) {
  if (!server.trim() || !user.trim()) throw new Error('Missing controls account');
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      'romd.controls.v1',
      server,
      user,
    ]),
  );
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function controlsPrefix(account: string) {
  return `romd.controls.v1.${account}.`;
}

export function controlProfile(
  account: string,
  systemKey: string,
  game?: ControlProfile['game'],
): ControlProfile {
  return {
    system: `${controlsPrefix(account)}${systemKey.toLowerCase()}`,
    game,
  };
}

function readOverride(id: string, raw: string): ControlOverride {
  const record = JSON.parse(raw);
  const layout = parseBindingLayout(record?.layout);
  if (typeof record?.name !== 'string' || (record.layout !== null && !layout))
    throw new Error('Unrecognized game controls');
  return {
    id,
    name: record.name,
    layout,
  };
}

export function gameOverrides(profile: ControlProfile): ControlOverride[] {
  const prefix = `${profile.system}.`;
  const games: ControlOverride[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const raw = localStorage.getItem(key);
    if (raw && raw !== 'system') games.push(readOverride(key.slice(prefix.length), raw));
  }
  return games.sort((a, b) => a.name.localeCompare(b.name));
}

export function readControls({ system, game }: ControlProfile): ControlSelection {
  try {
    const record = game && localStorage.getItem(`${system}.${game.id}`);
    if (game && record && record !== 'system') {
      return {
        override: true,
        layout: readOverride(game.id, record).layout,
        importLegacy: false,
      };
    }
    const raw = localStorage.getItem(system);
    const layout = raw && parseBindingLayout(JSON.parse(raw));
    if (raw !== null && !layout) throw new Error('Unrecognized system controls');
    return {
      override: false,
      layout: layout || null,
      importLegacy: record === null,
    };
  } catch {
    return {
      layout: null,
      override: false,
      importLegacy: false,
      issue: 'storage',
    };
  }
}

// An explicit inheritance marker prevents EmulatorJS's last per-game snapshot
// from becoming a new override after the user has reverted to system controls.
function writeGame(
  { system, game }: ControlProfile,
  layout: BindingLayout | null,
  override: boolean,
) {
  if (!game) throw new Error('Missing game');
  localStorage.setItem(
    `${system}.${game.id}`,
    override
      ? JSON.stringify({
          name: game.name,
          layout,
        })
      : 'system',
  );
}

export function acceptLegacy(
  profile: ControlProfile,
  selection: ControlSelection,
  legacy?: BindingLayout,
): ControlSelection {
  if (!selection.importLegacy) return selection;
  const next = {
    ...selection,
    importLegacy: false,
    ...(legacy && {
      override: true,
      layout: legacy,
    }),
  };
  try {
    writeGame(profile, next.layout, next.override);
    return next;
  } catch {
    return {
      ...next,
      issue: 'storage',
    };
  }
}

export function saveControls(
  profile: ControlProfile,
  layout: BindingLayout | null,
  override: boolean,
): ControlSelection {
  const next = {
    layout,
    override,
    importLegacy: false,
  };
  try {
    if (override) writeGame(profile, layout, true);
    else if (layout) localStorage.setItem(profile.system, JSON.stringify(layout));
    else localStorage.removeItem(profile.system);
    return {
      ...next,
      saved: true,
    };
  } catch {
    return {
      ...next,
      issue: 'storage',
    };
  }
}

export function inheritControls(profile: ControlProfile): ControlSelection {
  const selection = readControls({
    system: profile.system,
  });
  if (selection.issue) return selection;
  try {
    writeGame(profile, null, false);
    return {
      ...selection,
      saved: true,
    };
  } catch {
    return {
      ...selection,
      issue: 'storage',
    };
  }
}

export function editControls(
  profile: ControlProfile,
  selection: ControlSelection,
  layout: BindingLayout,
  change: BindingChange,
): ControlSelection {
  if (change.action === 'reset') return saveControls(profile, null, selection.override);
  if (
    change.action === 'map' &&
    change.input?.kind === 'key' &&
    !controlKeyLabel(change.input.code)
  )
    return {
      ...selection,
      issue: 'key',
      saved: false,
    };
  const next = layout.map((rows, player) =>
    rows.map((row) => {
      if (change.action === 'clear')
        return {
          id: row.id,
          code: null,
          pad: null,
        };
      if (change.action !== 'map' || player !== change.player || row.id !== change.id) return row;
      if (!change.input)
        return {
          id: row.id,
          code: null,
          pad: null,
        };
      if (change.input.kind === 'key')
        return {
          ...row,
          code: change.input.code,
        };
      return {
        ...row,
        pad: change.input,
      };
    }),
  );
  return saveControls(profile, next, selection.override);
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
