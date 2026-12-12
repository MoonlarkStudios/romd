import type { PlayerBindingsMessage } from '@romd/player-protocol';
import { emulatorGroups, groupBindings } from './emulatorjs/actions';

/** Both screens render this view of the inputs. The numeric layout stays
 * with the caller so filtering or reordering rows never changes saved data. */
export function editorBindings(
  system: string,
  bindings: PlayerBindingsMessage,
  issue = bindings.issue,
) {
  const targets = new Map<number, string>();
  for (const { actions } of emulatorGroups(system)) {
    for (const { id, key } of actions) {
      if (key && key !== 'swapDisk' && key !== 'ejectDisk') targets.set(id, key);
    }
  }
  return {
    system: system.toLowerCase(),
    targets,
    issue,
    pads: bindings.pads,
    touch: bindings.touch,
    players: bindings.players.map(({ slot, rows }) => ({
      slot,
      groups: groupBindings(system, rows),
    })),
  };
}

export type EditorBindings = ReturnType<typeof editorBindings>;
