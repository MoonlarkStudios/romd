import type { PlayerBindingsMessage } from '@romd/player-protocol';
import { groupBindings } from './emulatorjs/actions';

/** Both screens render this view of the inputs. The numeric layout stays
 * with the caller so filtering or reordering rows never changes saved data. */
export function editorBindings(
  system: string,
  bindings: PlayerBindingsMessage,
  issue = bindings.issue,
) {
  return {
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
