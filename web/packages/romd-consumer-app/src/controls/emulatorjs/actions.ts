import { systemKeys } from '@romd/foundation/catalog';
import type { BindingRow } from '@romd/player-protocol';
import catalog from '../../../../../../reference-data/controls/layouts.json';

// IDs are the ones 4.2.3 uses for runtime.controls[player][id]. Neither the
// localized menu text nor an action's position in the list determines its ID.
const dpad = {
  dpadUp: 4,
  dpadDown: 5,
  dpadLeft: 6,
  dpadRight: 7,
};
const twoButton = {
  a: 8,
  b: 0,
  select: 2,
  start: 3,
  ...dpad,
};
const shoulders = {
  l: 10,
  r: 11,
};
type ActionIds = Partial<Record<keyof typeof catalog.actions, number>>;
const ids = {
  [systemKeys.Nes]: {
    ...twoButton,
    swapDisk: 10,
    ejectDisk: 11,
  },
  [systemKeys.GameBoy]: twoButton,
  [systemKeys.GameBoyColor]: twoButton,
  [systemKeys.GameBoyAdvance]: {
    ...twoButton,
    ...shoulders,
  },
  [systemKeys.Snes]: {
    ...twoButton,
    x: 9,
    y: 1,
    ...shoulders,
  },
  [systemKeys.MasterSystem]: {
    oneStart: 0,
    two: 8,
    ...dpad,
  },
  [systemKeys.GameGear]: {
    one: 0,
    two: 8,
    start: 3,
    ...dpad,
  },
  // Genesis Plus GX consumes RetroPad Y/B/A, L/X/R and Select as
  // A/B/C, X/Y/Z and Mode. segaMD reports generic RetroPad names.
  [systemKeys.Genesis]: {
    a: 1,
    b: 0,
    c: 8,
    x: 10,
    y: 9,
    z: 11,
    start: 3,
    mode: 2,
    ...dpad,
  },
  [systemKeys.N64]: {
    a: 0,
    b: 1,
    start: 3,
    z: 12,
    ...shoulders,
    ...dpad,
    stickUp: 19,
    stickDown: 18,
    stickLeft: 17,
    stickRight: 16,
    cUp: 23,
    cDown: 22,
    cLeft: 21,
    cRight: 20,
  },
} satisfies Partial<Record<keyof typeof catalog.systems, ActionIds>>;

interface ActionGroup {
  label: string;
  actions: {
    key?: keyof typeof catalog.actions;
    id: number;
    name: string;
  }[];
}

// Shortcuts belong to this runtime, independent of the emulated hardware.
export const shortcutKey = '$shortcuts';
export const shortcuts: ActionGroup = {
  label: 'Player shortcuts',
  actions: [
    {
      id: 24,
      name: 'Quick save state',
    },
    {
      id: 25,
      name: 'Quick load state',
    },
    {
      id: 26,
      name: 'Change state slot',
    },
    {
      id: 27,
      name: 'Fast forward',
    },
    {
      id: 29,
      name: 'Slow motion',
    },
    {
      id: 28,
      name: 'Rewind',
    },
  ],
};

function buildGroups(system: keyof typeof ids): ActionGroup[] {
  const actionIds: ActionIds = ids[system];
  const groups = catalog.systems[system].map((key) => {
    const group = catalog.groups[key as keyof typeof catalog.groups];
    return {
      label: group.label,
      actions: group.actions.map((action) => {
        const key = action as keyof typeof catalog.actions;
        const id = actionIds[key];
        if (id === undefined) throw new Error(`Missing EmulatorJS action for ${system}.${key}`);
        return {
          id,
          key,
          name: catalog.actions[key],
        };
      }),
    };
  });
  return groups;
}

// The main stick uses adjacent positive/negative pairs for X and Y.
export function oppositeStickId(id: number) {
  if (id === 16 || id === 18) return id + 1;
  if (id === 17 || id === 19) return id - 1;
}

export function isShortcut(id: number) {
  return shortcuts.actions.some((action) => action.id === id);
}

const schemes = new Map<string, ActionGroup[]>();
schemes.set(shortcutKey, [
  shortcuts,
]);
for (const key of Object.keys(ids) as (keyof typeof ids)[]) schemes.set(key, buildGroups(key));

export function emulatorGroups(system: string) {
  return schemes.get(system.toLowerCase()) ?? [];
}

/** The presentation can reorder and rename rows, but it must never reassign
 * their inputs or offer a button that the running core didn't report. */
export function groupBindings(system: string, rows: BindingRow[]) {
  const available = new Map(
    rows
      .filter((row) => isShortcut(row.id) === (system === shortcutKey))
      .map((row) => [
        row.id,
        row,
      ]),
  );
  const groups: {
    label: string;
    rows: BindingRow[];
  }[] = [];
  for (const { label, actions } of emulatorGroups(system)) {
    const matches: BindingRow[] = [];
    for (const { id, name } of actions) {
      const row = available.get(id);
      if (!row) continue;
      matches.push({
        ...row,
        name,
      });
      available.delete(id);
    }
    if (matches.length)
      groups.push({
        label,
        rows: matches,
      });
  }

  // The stock Genesis pad has no extra triggers, stick clicks or axes.
  // Keep those inert rows in the underlying layout for round trips.
  if (system.toLowerCase() === systemKeys.Genesis) {
    for (let id = 12; id < 24; id++) available.delete(id);
  }
  if (available.size)
    groups.push({
      label: 'Other controls',
      rows: Array.from(available.values()),
    });
  return groups;
}
