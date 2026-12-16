import type { BindingLayout, PlayerBindingsMessage } from '@romd/player-protocol';
import { describe, expect, it, vi } from 'vitest';
import { createSessionBindings } from './bindings';
import { dolphinControlLabels } from './dolphin';

function fixture() {
  const controlMenu = document.createElement('div');
  for (let i = 0; i < 4; i++) {
    controlMenu.insertAdjacentHTML(
      'beforeend',
      `
      <select class="ejs_gamepad_dropdown">
        <option value="notconnected"></option>
        <option value="Private device_2"></option>
      </select>
      <div class="ejs_control_bar" data-index="${i}" data-id="8" data-label="A"></div>
    `,
    );
  }
  const controls = {
    0: {
      8: {
        value: 90,
        value2: 'BUTTON_1',
      },
    },
    1: {},
    2: {},
    3: {},
  };
  return {
    controlMenu,
    controls,
    defaultControllers: structuredClone(controls),
    keyMap: {
      90: 'z',
      75: 'k',
    },
    gamepad: {
      gamepads: [
        {
          id: 'Private device',
          index: 2,
        },
      ],
      buttonLabels: {
        0: 'BUTTON_1',
        1: 'BUTTON_2',
      },
      getButtonLabel: (index: number) => `BUTTON_${index + 1}`,
      getAxisLabel: (axis: string, direction: number) => `${axis}:${direction > 0 ? '+1' : '-1'}`,
    },
    checkGamepadInputs: vi.fn(),
    setupKeys: vi.fn(),
    saveSettings: vi.fn(),
  };
}

describe('pinned session bindings', () => {
  it('reports core actions and sparse device assignments without exposing device IDs or opening the panel', async () => {
    const runtime = fixture();
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const adapter = createSessionBindings(runtime, '4.2.3', post);
    const select = runtime.controlMenu.querySelector('select') as HTMLSelectElement;
    const changed = vi.fn();
    select.addEventListener('change', changed);
    adapter?.change({
      action: 'assign',
      player: 0,
      slot: 2,
    });
    expect(changed).toHaveBeenCalledOnce();
    const message = post.mock.lastCall?.[0];
    expect(message?.pads).toEqual([
      2,
    ]);
    expect(JSON.stringify(message)).not.toContain('Private device');
    expect(message?.players[0]).toEqual({
      slot: 2,
      rows: [
        {
          id: 8,
          name: 'A',
          key: 'z',
          pad: {
            kind: 'button',
            index: 0,
          },
        },
      ],
    });
    runtime.gamepad.gamepads.length = 0;
    select.replaceChildren();
    await Promise.resolve();
    expect(post.mock.lastCall?.[0].players[0].slot).toBeNull();
    adapter?.dispose();
    post.mockClear();
    select.append(document.createElement('option'));
    await Promise.resolve();
    expect(post).not.toHaveBeenCalled();
  });
  it('preserves the other input, refreshes native settings and resets from an independent copy', () => {
    const runtime = fixture();
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const adapter = createSessionBindings(runtime, '4.2.3', post);
    const map = {
      action: 'map',
      player: 0,
      id: 8,
    } as const;
    adapter?.change({
      ...map,
      input: {
        kind: 'key',
        code: 75,
      },
    });
    expect(runtime.controls[0][8]).toEqual({
      value: 75,
      value2: 'BUTTON_1',
    });
    adapter?.change({
      ...map,
      input: {
        kind: 'axis',
        index: 1,
        direction: -1,
      },
    });
    expect(runtime.controls[0][8]).toEqual({
      value: 75,
      value2: 'LEFT_STICK_Y:-1',
    });
    expect(post.mock.lastCall?.[0].players[0].rows[0].pad).toEqual({
      kind: 'axis',
      index: 1,
      direction: -1,
    });
    adapter?.change({
      ...map,
      id: 9,
      input: {
        kind: 'button',
        index: 1,
      },
    });
    expect(runtime.saveSettings).toHaveBeenCalledTimes(2);
    adapter?.change({
      ...map,
      input: null,
    });
    expect(runtime.controls[0][8]).toEqual({});
    adapter?.change({
      action: 'clear',
    });
    expect(runtime.controls[0]).toEqual({});
    adapter?.change({
      action: 'reset',
    });
    expect(runtime.controls).toEqual(runtime.defaultControllers);
    expect(runtime.controls[0]).not.toBe(runtime.defaultControllers[0]);
    expect(runtime.checkGamepadInputs).toHaveBeenCalledTimes(5);
    expect(runtime.saveSettings).toHaveBeenCalledTimes(5);
    runtime.saveSettings.mockImplementation(() => {
      throw new Error('storage full');
    });
    adapter?.change({
      ...map,
      input: {
        kind: 'button',
        index: 1,
      },
    });
    expect(post.mock.lastCall?.[0].issue).toBe('storage');
    expect(runtime.controls[0][8]).toEqual({
      value: 90,
      value2: 'BUTTON_2',
    });
    adapter?.dispose();
  });
  it.each([
    true,
    false,
  ])('reports native rewind only when enabled (%s) and retains its binding', (rewindEnabled) => {
    const runtime = {
      ...fixture(),
      rewindEnabled,
    };
    runtime.controlMenu.insertAdjacentHTML(
      'beforeend',
      '<div class="ejs_control_bar" data-index="0" data-id="28" data-label="Rewind"></div>',
    );
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const adapter = createSessionBindings(runtime, '4.2.3', post, {
      layout: null,
      importLegacy: false,
    });
    const report = post.mock.lastCall?.[0];
    expect(report?.players[0].rows.some(({ id }) => id === 28)).toBe(rewindEnabled);
    expect(report?.layout?.[0].some(({ id }) => id === 28)).toBe(true);
    adapter?.dispose();
  });

  it('reports GameCube shoulders and sticks while preserving layout IDs and player shortcuts', () => {
    const runtime = fixture();
    const ids = [
      2,
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      23,
      24,
    ];
    for (const id of ids)
      runtime.controlMenu.insertAdjacentHTML(
        'beforeend',
        `<div class="ejs_control_bar" data-index="0" data-id="${id}" data-label="Action ${id}"></div>`,
      );
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const adapter = createSessionBindings(
      runtime,
      '4.2.3',
      post,
      {
        layout: null,
        importLegacy: false,
      },
      dolphinControlLabels,
    );
    const report = post.mock.lastCall?.[0];
    expect(report?.players[0].rows.map(({ id, name }) => `${id} ${name}`)).toEqual([
      '8 A',
      '11 Z',
      '12 L',
      '13 R',
      '16 Control stick right',
      '23 C-stick up',
      '24 Action 24',
    ]);
    expect(report?.layout?.[0].map(({ id }) => id)).toEqual([
      8,
      ...ids,
    ]);
    adapter?.dispose();
  });

  it('leaves the native panel in charge for incompatible versions and incomplete core rows', () => {
    const runtime = fixture();
    const post = vi.fn();
    expect(createSessionBindings(runtime, 'other', post)).toBeNull();
    runtime.controlMenu.querySelector('.ejs_control_bar')?.remove();
    expect(createSessionBindings(runtime, '4.2.3', post)).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('portable control layouts', () => {
  const layout = Array.from(
    {
      length: 4,
    },
    () => [
      {
        id: 8,
        code: 75,
        pad: {
          kind: 'button' as const,
          index: 1,
        },
      },
    ],
  );
  it('delivers proportional signed half-axes and emits a single digital press until release', () => {
    const runtime = {
      ...fixture(),
      gameManager: {
        simulateInput: vi.fn(),
      },
    };
    const slot = runtime.controlMenu.querySelector('select');
    if (!slot) throw new Error('Missing controller');
    slot.value = 'Private device_2';
    for (const id of [
      18,
      19,
      23,
      24,
    ])
      runtime.controlMenu.insertAdjacentHTML(
        'beforeend',
        `<div class="ejs_control_bar" data-index="0" data-id="${id}" data-label="Input"></div>`,
      );
    const actions: BindingLayout = structuredClone(layout);
    for (const id of [
      18,
      19,
      23,
      24,
    ])
      actions[0].push({
        id,
        code: null,
        pad: {
          kind: 'axis',
          index: 1,
          direction: id === 18 ? -1 : 1,
        },
      });
    const adapter = createSessionBindings(runtime, '4.2.3', vi.fn(), {
      layout: actions,
      importLegacy: false,
    });
    const input = (value: number) => adapter?.inputs('pad')?.pad(2, 'axis', 1, value);
    const send = runtime.gameManager.simulateInput;
    expect(adapter?.inputs('pad')?.pad(1, 'axis', 1, 1)).toBe(false);
    input(0.005);
    expect(send).not.toHaveBeenCalled();
    input(0.25);
    expect(send).toHaveBeenCalledExactlyOnceWith(0, 19, 8192);
    input(0.5);
    input(0.6);
    input(0.8);
    input(-0.4);
    input(0);
    expect(send.mock.calls.filter((call) => call[1] === 24)).toEqual([
      [
        0,
        24,
        1,
      ],
      [
        0,
        24,
        0,
      ],
    ]);
    expect(send.mock.calls.filter((call) => call[1] === 23)).toEqual([
      [
        0,
        23,
        32767,
      ],
      [
        0,
        23,
        0,
      ],
    ]);
    expect(send.mock.calls.filter((call) => call[1] === 18)).toEqual([
      [
        0,
        18,
        13107,
      ],
      [
        0,
        18,
        0,
      ],
    ]);
    expect(send).toHaveBeenCalledWith(0, 19, 0);
    adapter?.dispose();
  });
  it('installs inherited mappings before reporting and replaces only control inputs', () => {
    const runtime = fixture();
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const adapter = createSessionBindings(runtime, '4.2.3', post, {
      layout,
      importLegacy: true,
    });
    expect(runtime.controls[0][8]).toEqual({
      value: 75,
      value2: 'BUTTON_2',
    });
    expect(post.mock.lastCall?.[0].layout).toEqual(layout);
    expect(post.mock.lastCall?.[0].imported).toBeUndefined();
    adapter?.setLayout(null);
    expect(runtime.controls).toEqual(runtime.defaultControllers);
    expect(runtime.saveSettings).not.toHaveBeenCalled();
    adapter?.dispose();
  });

  it('keeps custom inputs from an old session only when migration was requested', () => {
    const runtime = fixture();
    runtime.controls[0][8].value = 75;
    const post = vi.fn<(message: PlayerBindingsMessage) => void>();
    const imported = createSessionBindings(runtime, '4.2.3', post, {
      layout: null,
      importLegacy: true,
    });
    expect(post.mock.lastCall?.[0].imported).toBe(true);
    expect(post.mock.lastCall?.[0].layout?.[0][0].code).toBe(75);
    imported?.dispose();
    const next = createSessionBindings(runtime, '4.2.3', post, {
      layout: null,
      importLegacy: false,
    });
    expect(post.mock.lastCall?.[0].imported).toBeUndefined();
    expect(runtime.controls[0][8].value).toBe(90);
    next?.dispose();
  });
});
