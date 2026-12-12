import type { BindingChange, PadBinding, PlayerBindingsMessage } from '@romd/player-protocol';
import { emulatorGroups, groupBindings, shortcutKey } from './emulatorjs/actions';

/** Both screens render this view of the inputs. The numeric layout stays
 * with the caller so filtering or reordering rows never changes saved data. */
export function editorBindings(
  system: string,
  bindings: PlayerBindingsMessage,
  issue = bindings.issue,
  testShortcuts?: PlayerBindingsMessage,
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
    players: bindings.players.map(({ slot, rows }, player) => ({
      slot,
      // The tester uses the same numeric key codes as the emulator, even
      // when the runtime displays a localized name for the key.
      keyCodes:
        bindings.layout &&
        new Map(
          [
            ...bindings.layout[player],
            ...(testShortcuts?.layout?.[player] ?? []),
          ].map(({ id, code }) => [
            id,
            code,
          ]),
        ),
      groups: groupBindings(system, rows),
      // A shortcut can share an input with a game button. Show both in
      // the tester while keeping shortcut editing out of system controls.
      shortcutRows: groupBindings(shortcutKey, testShortcuts?.players[player].rows ?? rows).flatMap(
        (group) => group.rows,
      ),
    })),
  };
}

export type ControlChange =
  | BindingChange
  | {
      action: 'axis';
      player: number;
      id: number;
      input: Extract<
        PadBinding,
        {
          kind: 'axis';
        }
      >;
    };

export type EditorBindings = ReturnType<typeof editorBindings>;
