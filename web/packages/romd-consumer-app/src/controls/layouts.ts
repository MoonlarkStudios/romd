import type { BindingLayout } from '@romd/player-protocol';
import { isShortcut, shortcuts } from './emulatorjs/actions';
import { defaultInput } from './emulatorjs/defaults';

// A core can omit a shortcut from its report. Fill those rows so every
// player has a complete, independent set, even after clearing game controls.
export function shortcutLayout(layout?: BindingLayout | null): BindingLayout {
  return Array.from(
    {
      length: 4,
    },
    (_, player) =>
      shortcuts.actions.map(
        ({ id }) => layout?.[player].find((row) => row.id === id) ?? defaultInput(id, player),
      ),
  );
}

/** Older browser profiles embedded hotkeys in each layout. Keep a customized
 * set local to its original scope until the user saves shared shortcuts. */
export function splitLayout(layout: BindingLayout | null) {
  if (!layout)
    return {
      controls: null,
      shortcuts: null,
    };
  const controls = layout.map((rows) => rows.filter((row) => !isShortcut(row.id)));
  const hotkeys = shortcutLayout(layout);
  const customized = hotkeys.some((rows, player) =>
    rows.some(({ id, code, pad }) => pad || code !== defaultInput(id, player).code),
  );
  return {
    controls: controls.some((rows) => rows.length) ? controls : null,
    shortcuts: customized ? hotkeys : null,
  };
}

/** Only the playback boundary needs both sets of bindings at once. */
export function mergeLayouts(
  controls: BindingLayout | null,
  shortcuts?: BindingLayout | null,
): BindingLayout | null {
  if (!controls) return shortcuts ?? null;
  if (!shortcuts) return controls;
  return controls.map((rows, player) => [
    ...rows,
    ...shortcuts[player],
  ]);
}
