import { axisStrength, type BindingInput, type BindingRow } from '@romd/player-protocol';
import type { EditorBindings } from './editor';
import { controlKeyLabel } from './emulatorjs/defaults';

interface Signal {
  input: BindingInput;
  actions: string[];
}

/** Project both devices through one player's mappings. Each physical input
 * gets a readout, but each virtual button lights only once. */
export function testMappings(
  bindings: EditorBindings,
  player: number,
  pad: Gamepad | undefined,
  pressed: ReadonlySet<number>,
) {
  const { groups, keyCodes, shortcutRows } = bindings.players[player];
  const rows = [
    ...groups.flatMap((group) => group.rows),
    ...shortcutRows,
  ];
  const signals: Signal[] = [];
  const active = new Map<
    string,
    {
      name: string;
      strength: number;
    }
  >();
  const sample = (
    input: BindingInput,
    strengthFor: (row: BindingRow) => number,
    showUnmapped = true,
  ) => {
    const actions: string[] = [];
    for (const row of rows) {
      const strength = strengthFor(row);
      if (!strength) continue;
      actions.push(row.name);
      const key = bindings.targets.get(row.id);
      if (key && strength > (active.get(key)?.strength ?? 0))
        active.set(key, {
          name: row.name,
          strength,
        });
    }
    if (actions.length || showUnmapped)
      signals.push({
        input,
        actions,
      });
  };

  for (const code of pressed) {
    const label = controlKeyLabel(code).toLowerCase();
    sample(
      {
        kind: 'key',
        code,
      },
      (row) => {
        if (keyCodes) return Number(keyCodes.get(row.id) === code);
        // Older player frames reported display names only.
        return Number(!!label && row.key.toLowerCase().replace(' arrow', '') === label);
      },
    );
  }
  pad?.buttons.forEach((button, index) => {
    if (button.pressed)
      sample(
        {
          kind: 'button',
          index,
        },
        ({ pad }) => Number(pad?.kind === 'button' && pad.index === index),
      );
  });
  pad?.axes.forEach((value, index) => {
    if (Number.isFinite(value) && Math.abs(value) >= 0.01)
      sample(
        {
          kind: 'axis',
          index,
          direction: value > 0 ? 1 : -1,
        },
        ({ id, pad }) =>
          pad?.kind === 'axis' && pad.index === index ? axisStrength(id, pad.direction, value) : 0,
        Math.abs(value) > 0.5,
      );
  });

  const strength = (key: string) => active.get(key)?.strength ?? 0;
  return {
    slot: pad?.index,
    standard: pad?.mapping === 'standard',
    signals,
    keys: Array.from(active.keys()),
    names: Array.from(active.values(), ({ name }) => name),
    stick: rows.some((row) => bindings.targets.get(row.id) === 'stickUp')
      ? {
          x: strength('stickRight') - strength('stickLeft'),
          y: strength('stickDown') - strength('stickUp'),
        }
      : undefined,
  };
}
