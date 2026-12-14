import type { BindingLayout, PlayerBindingsMessage } from '@romd/player-protocol';
import { browserPlaybackPlatforms } from '../services/browserPlayback';
import { emulatorGroups, shortcutKey, shortcuts } from './emulatorjs/actions';
import { controlKeyLabel, defaultInput } from './emulatorjs/defaults';
import type { ControlSelection } from './profiles';

export const controlSystems = browserPlaybackPlatforms
  // Account settings have no running core to report actions. Systems without
  // a static layout still expose their live controls in the player.
  .filter(({ systemKey }) => emulatorGroups(systemKey).length > 0)
  .map(({ systemKey, systemName }) => ({
    key: systemKey,
    name: systemName,
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const shortcutTarget = {
  key: shortcutKey,
  name: shortcuts.label,
} as const;

export function accountBindings(
  key: string,
  selection: ControlSelection,
): PlayerBindingsMessage & {
  layout: BindingLayout;
} {
  const actions = emulatorGroups(key).flatMap((group) => group.actions);
  const layout = Array.from(
    {
      length: 4,
    },
    (_, player) =>
      actions.map(
        ({ id }) =>
          selection.layout?.[player].find((row) => row.id === id) ?? defaultInput(id, player),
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
      // Native rewind requires a running core with rewind enabled.
      rows: rows
        .map(({ id, pad, code }, index) => ({
          id,
          pad,
          name: actions[index].name,
          key: controlKeyLabel(code),
        }))
        .filter(({ id }) => id !== 28),
    })),
  };
}
