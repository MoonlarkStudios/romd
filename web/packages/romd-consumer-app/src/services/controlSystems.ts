import { systemKeys } from '@romd/foundation/catalog';
import type { BindingLayout, PadBinding, PlayerBindingsMessage } from '@romd/player-protocol';
import { browserPlaybackPlatforms } from './browserPlayback';
import { type ControlSelection, controlKeyLabel } from './controlProfiles';

// The account editor can be opened before a first launch. Mirror the action IDs
// and initial inputs of the pinned 4.2.3 schemes used by the player bridge.
// In a game, the frame's actual list of actions always wins.
const actions = [
  'B',
  'Y',
  'Select',
  'Start',
  'Up',
  'Down',
  'Left',
  'Right',
  'A',
  'X',
  'L',
  'R',
  'L2',
  'R2',
  'L3',
  'R3',
  'L stick right',
  'L stick left',
  'L stick down',
  'L stick up',
  'R stick right',
  'R stick left',
  'R stick down',
  'R stick up',
  'Quick save state',
  'Quick load state',
  'Change state slot',
  'Fast forward',
  'Rewind',
  'Slow motion',
];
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

const dpad = [
  4,
  5,
  6,
  7,
];
const handheld = [
  8,
  0,
  2,
  3,
  ...dpad,
];
const shoulders = [
  10,
  11,
];
const schemes: Record<
  string,
  {
    ids: number[];
    labels?: Record<number, string>;
  }
> = {
  [systemKeys.Nes]: {
    ids: [
      ...handheld,
      ...shoulders,
    ],
    labels: {
      10: 'Swap disks',
      11: 'Eject/insert disk',
    },
  },
  [systemKeys.Snes]: {
    ids: [
      8,
      0,
      9,
      1,
      2,
      3,
      ...dpad,
      ...shoulders,
    ],
  },
  [systemKeys.GameBoy]: {
    ids: handheld,
  },
  [systemKeys.GameBoyColor]: {
    ids: handheld,
  },
  [systemKeys.GameBoyAdvance]: {
    ids: [
      8,
      0,
      ...shoulders,
      2,
      3,
      ...dpad,
    ],
  },
  [systemKeys.N64]: {
    ids: [
      0,
      1,
      3,
      ...dpad,
      ...shoulders,
      12,
      19,
      18,
      17,
      16,
      23,
      22,
      21,
      20,
    ],
    labels: {
      0: 'A',
      1: 'B',
      4: 'D-pad up',
      5: 'D-pad down',
      6: 'D-pad left',
      7: 'D-pad right',
      12: 'Z',
      16: 'Stick right',
      17: 'Stick left',
      18: 'Stick down',
      19: 'Stick up',
      20: 'C-pad right',
      21: 'C-pad left',
      22: 'C-pad down',
      23: 'C-pad up',
    },
  },
  [systemKeys.MasterSystem]: {
    ids: [
      0,
      8,
      ...dpad,
    ],
    labels: {
      0: 'Button 1 / Start',
      8: 'Button 2',
    },
  },
  [systemKeys.GameGear]: {
    ids: [
      0,
      8,
      3,
      ...dpad,
    ],
    labels: {
      0: 'Button 1',
      8: 'Button 2',
    },
  },
  // The segaMD scheme in 4.2.3 presents the generic RetroPad controls.
  [systemKeys.Genesis]: {
    ids: [
      0,
      1,
      2,
      3,
      ...dpad,
      8,
      9,
      ...shoulders,
      12,
      13,
      14,
      15,
      19,
      18,
      17,
      16,
      23,
      22,
      21,
      20,
    ],
  },
};

export const controlSystems = browserPlaybackPlatforms
  .flatMap((platform) =>
    platform.systemKeys.map((key) => ({
      key,
      name: key === systemKeys.GameBoyColor ? 'Game Boy Color' : platform.systemName,
    })),
  )
  .sort((a, b) => a.name.localeCompare(b.name));

export function accountBindings(
  key: string,
  selection: ControlSelection,
): PlayerBindingsMessage & {
  layout: BindingLayout;
} {
  const scheme = schemes[key];
  const ids = [
    ...scheme.ids,
    24,
    25,
    26,
    27,
    29,
    28,
  ];
  const layout = Array.from(
    {
      length: 4,
    },
    (_, player) =>
      ids.map(
        (id) =>
          selection.layout?.[player].find((row) => row.id === id) ?? {
            id,
            code: player === 0 ? (keys[id] ?? null) : null,
            pad: player === 0 ? padFor(id) : null,
          },
      ),
  );
  return {
    type: 'bindings',
    pads: [],
    touch: null,
    issue: selection.issue,
    layout,
    players: layout.map((rows) => ({
      slot: null,
      rows: rows.map(({ id, pad, code }) => ({
        id,
        pad,
        name: scheme.labels?.[id] ?? actions[id],
        key: controlKeyLabel(code),
      })),
    })),
  };
}
