import { axisStrength, type BindingLayout } from '@romd/player-protocol';

const axes = [
  'LEFT_STICK_X',
  'LEFT_STICK_Y',
  'RIGHT_STICK_X',
  'RIGHT_STICK_Y',
];

export function axisIndex(name: string) {
  return /^EXTRA_STICK_\d+$/.test(name) ? Number(name.slice(12)) : axes.indexOf(name);
}

export function axisName(index: number) {
  return axes[index] ?? `EXTRA_STICK_${index}`;
}

/** A 4.2.3 binding has one key and one pad input. Native dispatch releases
 * the action when either one lets go and ignores the sign on analog bindings.
 * Combine both sources before handing the action to the core. */
export function createMappedInputs(
  layout: BindingLayout,
  assignedPlayer: (slot: number) => number,
  send: (player: number, id: number, value: number) => void,
) {
  const players = layout.map((rows, player) =>
    rows.map(({ id, code, pad }) => {
      let keyHeld = false;
      let travel = 0;
      let previous = 0;
      const full = id >= 16 && id < 24 ? 32767 : 1;
      function publish() {
        const value = keyHeld ? full : Math.round(travel * full);
        if (previous === value) return;
        previous = value;
        send(player, id, value);
      }
      return {
        code,
        pad,
        key(held: boolean) {
          keyHeld = held;
          publish();
        },
        move(value: number) {
          travel = pad?.kind === 'axis' ? axisStrength(id, pad.direction, value) : value;
          publish();
        },
        release() {
          keyHeld = false;
          travel = 0;
          publish();
        },
      };
    }),
  );
  return {
    key(code: number, held: boolean) {
      let mapped = false;
      for (const rows of players) {
        for (const row of rows) {
          if (row.code !== code) continue;
          row.key(held);
          mapped = true;
        }
      }
      return mapped;
    },
    pad(slot: number, kind: 'axis' | 'button', index: number, value: number) {
      const rows = players[assignedPlayer(slot)];
      if (!rows) return false;
      for (const row of rows) {
        if (row.pad?.kind === kind && row.pad.index === index) row.move(value);
      }
      return true;
    },
    releaseKeys() {
      for (const rows of players) for (const row of rows) row.key(false);
    },
    releaseAll() {
      for (const rows of players) for (const row of rows) row.release();
    },
  };
}

export type MappedInputs = ReturnType<typeof createMappedInputs>;
