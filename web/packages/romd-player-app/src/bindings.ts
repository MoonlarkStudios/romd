import {
  axisStrength,
  type BindingChange,
  type BindingLayout,
  type InitialLayout,
  type PadBinding,
  type PlayerBindingsMessage,
  parsePlayerToParentMessage,
} from '@romd/player-protocol';
import { PINNED_SHUTDOWN_EMULATORJS_VERSION } from './shutdown';

type Controls = Record<
  number,
  Record<
    number,
    {
      value?: number | string;
      value2?: number | string;
    }
  >
>;

interface BindingRuntime {
  controlMenu: HTMLElement;
  gameManager?: {
    simulateInput(player: number, id: number, value: number): void;
  };
  controls: Controls;
  defaultControllers: Controls;
  keyMap: Record<number, string>;
  gamepad: {
    gamepads: {
      index: number;
      id: string;
    }[];
    buttonLabels: Record<number, string>;
    getButtonLabel(index: number): string;
    getAxisLabel(axis: string, direction: number): string;
  };
  setupKeys(): void;
  checkGamepadInputs(): void;
  saveSettings(): void;
}

function supportsBindings(value: unknown): value is BindingRuntime {
  if (!value || typeof value !== 'object') return false;
  const runtime = value as Partial<BindingRuntime>;
  return (
    runtime.controlMenu instanceof HTMLElement &&
    !!runtime.defaultControllers &&
    !!runtime.keyMap &&
    [
      0,
      1,
      2,
      3,
    ].every((player) => !!runtime.controls?.[player]) &&
    Array.isArray(runtime.gamepad?.gamepads) &&
    !!runtime.gamepad?.buttonLabels &&
    typeof runtime.gamepad?.getButtonLabel === 'function' &&
    typeof runtime.gamepad?.getAxisLabel === 'function' &&
    typeof runtime.setupKeys === 'function' &&
    typeof runtime.checkGamepadInputs === 'function' &&
    typeof runtime.saveSettings === 'function'
  );
}

const axes = [
  'LEFT_STICK_X',
  'LEFT_STICK_Y',
  'RIGHT_STICK_X',
  'RIGHT_STICK_Y',
];

function readPad(
  labels: Record<number, string>,
  value: string | number | undefined,
): PadBinding | null {
  if (typeof value === 'number')
    return {
      kind: 'button',
      index: value,
    };
  if (typeof value !== 'string' || !value) return null;
  const button = Object.keys(labels).find((index) => labels[Number(index)] === value);
  if (button)
    return {
      kind: 'button',
      index: Number(button),
    };
  if (/^GAMEPAD_\d+$/.test(value))
    return {
      kind: 'button',
      index: Number(value.slice(8)),
    };
  const [axis, sign] = value.split(':');
  const index = /^EXTRA_STICK_\d+$/.test(axis) ? Number(axis.slice(12)) : axes.indexOf(axis);
  if (index < 0 || (sign !== '+1' && sign !== '-1')) return null;
  return {
    kind: 'axis',
    index,
    direction: sign === '+1' ? 1 : -1,
  };
}

/** 4.2.3 builds its list of actions for each core before the game starts.
 * Use those rows and its assignment handlers without ever opening its popup.
 * Negotiated layouts are owned by the consumer. Older peers still use native storage. */
export function createSessionBindings(
  runtime: unknown,
  version: string,
  post: (message: PlayerBindingsMessage) => void,
  initial?: InitialLayout,
) {
  if (version !== PINNED_SHUTDOWN_EMULATORJS_VERSION || !supportsBindings(runtime)) return null;
  const { controlMenu, gamepad } = runtime;
  const selects = Array.from(
    controlMenu.querySelectorAll<HTMLSelectElement>('.ejs_gamepad_dropdown'),
  );
  if (selects.length !== 4) return null;
  const actions = selects.map((_, player) =>
    Array.from(
      controlMenu.querySelectorAll<HTMLElement>(`.ejs_control_bar[data-index="${player}"]`),
      (row) => ({
        id: Number(row.dataset.id),
        name: row.dataset.label ?? '',
      }),
    ),
  );
  if (
    actions.some(
      (rows) => !rows.length || rows.some((row) => !row.name || !Number.isInteger(row.id)),
    )
  )
    return null;

  const touch = controlMenu.querySelector<HTMLInputElement>('#ejs_vp');
  const device = (slot: number | null) => {
    const pad = gamepad.gamepads.find((pad) => pad.index === slot);
    return pad ? `${pad.id}_${pad.index}` : 'notconnected';
  };
  const padLabel = (input: PadBinding) =>
    input.kind === 'button'
      ? gamepad.getButtonLabel(input.index)
      : gamepad.getAxisLabel(axes[input.index] ?? `EXTRA_STICK_${input.index}`, input.direction);

  // Normalize only the actions exposed by this core. Never transfer emulator
  // settings, cheats, physical device assignments or game state with a layout.
  const snapshot = (): BindingLayout =>
    actions.map((rows, player) =>
      rows.map(({ id }) => {
        const binding = runtime.controls[player][id];
        const code = Number(binding?.value);
        return {
          id,
          code: code !== 27 && runtime.keyMap[code] ? code : null,
          pad: readPad(gamepad.buttonLabels, binding?.value2),
        };
      }),
    );
  const applyLayout = (layout: BindingLayout | null) => {
    runtime.controls = structuredClone(runtime.defaultControllers);
    runtime.setupKeys();
    layout?.forEach((rows, player) => {
      for (const { id, code, pad } of rows) {
        if (!actions[player].some((action) => action.id === id)) continue;
        runtime.controls[player][id] = {
          ...(code && runtime.keyMap[code]
            ? {
                value: code,
              }
            : {}),
          ...(pad && {
            value2: padLabel(pad),
          }),
        };
      }
    });
    runtime.checkGamepadInputs();
  };

  let imported = false;
  const original = runtime.controls;
  if (initial) {
    // Older versions wrote every game's controls, even untouched defaults.
    // Keep genuine customizations as one-game exceptions on first launch.
    if (initial.importLegacy) {
      const previous = snapshot();
      applyLayout(null);
      imported = JSON.stringify(previous) !== JSON.stringify(snapshot());
      if (imported) {
        runtime.controls = original;
        runtime.checkGamepadInputs();
      }
    }
    if (!imported && (!initial.importLegacy || initial.layout)) applyLayout(initial.layout);
  }
  // The native axis handler sends both halves of a stick for either
  // binding, ignoring its saved sign. Resolve the same half-axes as the
  // tester, after the shell has handled pause and controller shortcuts.
  const held = actions.map(() => new Map<number, number>());
  const axisInput = (slot: number, axis: string, value: number) => {
    const manager = runtime.gameManager;
    if (!initial || typeof manager?.simulateInput !== 'function') return false;
    const deviceId = device(slot);
    if (deviceId === 'notconnected') return false;
    const player = selects.findIndex((select) => select.value === deviceId);
    if (player < 0) return false;
    const positive = gamepad.getAxisLabel(axis, 1);
    const negative = gamepad.getAxisLabel(axis, -1);
    const previous = held[player];
    for (const { id } of actions[player]) {
      const binding = runtime.controls[player][id]?.value2;
      if (binding !== positive && binding !== negative) continue;
      const strength = axisStrength(id, binding === positive ? 1 : -1, value);
      const output = Math.round(strength * (id >= 16 && id < 24 ? 32767 : 1));
      if ((previous.get(id) ?? 0) === output) continue;
      previous.set(id, output);
      manager.simulateInput(player, id, output);
    }
    return true;
  };
  let issue: PlayerBindingsMessage['issue'];
  const report = () => {
    const pads = gamepad.gamepads.map((pad) => pad.index);
    // Don't let an incompatible core's controls break an otherwise playable session.
    const message = parsePlayerToParentMessage({
      type: 'bindings',
      ...(initial && {
        layout: snapshot(),
      }),
      ...(imported && {
        imported: true,
      }),
      issue,
      pads,
      touch: touch?.checked ?? null,
      players: actions.map((rows, player) => ({
        slot: pads.find((slot) => device(slot) === selects[player].value) ?? null,
        rows: rows.map(({ id, name }) => {
          const binding = runtime.controls[player][id];
          return {
            id,
            name,
            key: runtime.keyMap[Number(binding?.value)] ?? '',
            pad: readPad(gamepad.buttonLabels, binding?.value2),
          };
        }),
      })),
    });
    if (message?.type !== 'bindings') return false;
    post(message);
    return true;
  };
  if (!report()) {
    runtime.controls = original;
    runtime.checkGamepadInputs();
    return null;
  }
  imported = false;
  // 4.2.3 rebuilds the options after it assigns or disconnects a device.
  const observer = new MutationObserver(report);
  observer.observe(selects[0], {
    childList: true,
  });
  return {
    dispose: () => observer.disconnect(),
    axisInput,
    setLayout(layout: BindingLayout | null) {
      if (!initial) return;
      applyLayout(layout);
      report();
    },
    change(change: BindingChange) {
      if (change.action === 'assign') {
        const select = selects[change.player];
        const value = device(change.slot);
        if (change.slot !== null && value === 'notconnected') return;
        select.value = value;
        select.dispatchEvent(new Event('change'));
        observer.takeRecords();
      } else if (change.action === 'touch') {
        touch?.nextElementSibling?.dispatchEvent(new MouseEvent('click'));
      } else {
        issue = undefined;
        if (change.action === 'map') {
          const { player, id, input } = change;
          if (!actions[player].some((action) => action.id === id)) return;
          const row = runtime.controls[player][id] ?? {};
          if (!input) runtime.controls[player][id] = {};
          else if (input.kind === 'key') {
            if (!runtime.keyMap[input.code]) {
              issue = 'key';
              report();
              return;
            }
            runtime.controls[player][id] = {
              ...row,
              value: input.code,
            };
          } else {
            runtime.controls[player][id] = {
              ...row,
              value2: padLabel(input),
            };
          }
        } else {
          runtime.controls =
            change.action === 'reset'
              ? structuredClone(runtime.defaultControllers)
              : {
                  0: {},
                  1: {},
                  2: {},
                  3: {},
                };
          runtime.setupKeys();
        }
        runtime.checkGamepadInputs();
        try {
          runtime.saveSettings();
        } catch {
          // Storage may be blocked or full. The mapping still works until exit.
          issue = 'storage';
        }
      }
      report();
    },
  };
}
