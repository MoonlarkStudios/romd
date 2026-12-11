import type { PlayerBindingsMessage } from '@romd/player-protocol';
import { describe, expect, it, vi } from 'vitest';
import { createSessionBindings } from './bindings';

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
      getAxisLabel: (axis: string, direction: number) => `${axis}:${direction}`,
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
