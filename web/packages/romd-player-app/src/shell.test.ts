import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMappedInputs } from './mappedInputs';
import {
  ACTIVITY_INTERVAL_MS,
  installSessionShell,
  type SessionShell,
  SHORTCUT_HOLD_MS,
  TAP_RELEASE_MS,
} from './shell';

const SELECT = 8;
const START = 9;
const HOME = 16;
const TOP = 3;
const LEFT_SHOULDER = 4;
const RIGHT_SHOULDER = 5;

function fixture(
  version = '4.2.3',
  quickSaves = true,
  transport?: Parameters<typeof installSessionShell>[6],
  getInputs?: Parameters<typeof installSessionShell>[7],
) {
  const game = vi.fn();
  const forward = (type: string) => (event: Record<string, unknown>) =>
    game(type, event.index ?? event.axis, event.value, event.type);
  const originals = {
    buttondown: forward('down'),
    buttonup: forward('up'),
    axischanged: forward('axis'),
  };
  const disconnected = vi.fn();
  const runtime = {
    disconnected,
    gamepad: {
      listeners: {
        ...originals,
        disconnected: disconnected as (event: { gamepadIndex: number }) => void,
      },
    },
  };
  const post = vi.fn();
  const shell = installSessionShell(
    runtime,
    version,
    document,
    window,
    post,
    () => quickSaves,
    transport,
    getInputs,
  );
  const press = (index: number, pad = 0) => {
    sampled[pad] ??= [];
    if (!sampled[pad].includes(index)) sampled[pad].push(index);
    runtime.gamepad.listeners.buttondown({
      gamepadIndex: pad,
      index,
      type: 'buttondown',
    });
  };
  const release = (index: number, pad = 0) => {
    sampled[pad] = sampled[pad]?.filter((button) => button !== index) ?? [];
    runtime.gamepad.listeners.buttonup({
      gamepadIndex: pad,
      index,
      type: 'buttonup',
    });
  };
  const tilt = (value: number) =>
    runtime.gamepad.listeners.axischanged({
      gamepadIndex: 0,
      axis: 'LEFT_STICK_X',
      value,
      type: 'axischanged',
    });
  return {
    game,
    originals,
    post,
    press,
    release,
    runtime,
    shell,
    tilt,
  };
}

function installed(quickSaves = true): ReturnType<typeof fixture> & {
  shell: SessionShell;
} {
  const result = fixture('4.2.3', quickSaves);
  if (!result.shell) throw new Error('The shell did not install.');
  active = result.shell;
  return {
    ...result,
    shell: result.shell,
  };
}

function key(type: 'keydown' | 'keyup', init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.body.dispatchEvent(event);
  return event;
}

let active: SessionShell | null = null;
let padMapping = 'standard';
// Buttons the browser's own controller sample reports down, by pad.
let sampled: Record<number, number[]> = {};

describe('installSessionShell', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    padMapping = 'standard';
    sampled = {};
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () =>
        [
          0,
          1,
        ].map((pad) => ({
          mapping: padMapping,
          buttons: Array.from(
            {
              length: 17,
            },
            (_, button) => ({
              pressed: sampled[pad]?.includes(button) ?? false,
            }),
          ),
        })),
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads');
    active?.dispose();
    active = null;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it('takes trigger chords in either order and releases speed on either release, disconnect or menu', () => {
    const setSpeed = vi.fn();
    const { press, release, shell, runtime, game, post } = fixture('4.2.3', false, {
      rewind: () => true,
      fastForward: () => true,
      setSpeed,
    });
    active = shell;
    press(6);
    press(SELECT);
    expect(post).toHaveBeenCalledWith('timeline-requested');
    expect(game).toHaveBeenCalledWith('up', 6, undefined, 'buttonup');
    release(6);
    release(SELECT);
    game.mockClear();
    for (const firstUp of [
      SELECT,
      7,
    ]) {
      press(SELECT);
      press(7);
      expect(setSpeed).toHaveBeenLastCalledWith(true);
      release(firstUp);
      expect(setSpeed).toHaveBeenLastCalledWith(false);
      release(firstUp === 7 ? SELECT : 7);
    }
    expect(game).not.toHaveBeenCalled();
    press(7);
    press(SELECT);
    runtime.gamepad.listeners.disconnected({
      gamepadIndex: 0,
    });
    expect(setSpeed).toHaveBeenLastCalledWith(false);
    release(7);
    release(SELECT);
    press(SELECT);
    press(7);
    shell?.setMode('menu', false);
    expect(setSpeed).toHaveBeenLastCalledWith(false);
  });

  it('releases mapped axes on pause and disconnect and keeps test inputs out of play', () => {
    const mapped = vi.fn(() => true);
    const { shell, tilt, runtime, game } = fixture('4.2.3', true, undefined, () => ({
      pad: mapped,
      key: vi.fn(),
      releaseKeys: vi.fn(),
      releaseAll: vi.fn(),
    }));
    active = shell;
    tilt(0.32);
    expect(mapped).toHaveBeenCalledExactlyOnceWith(0, 'axis', 0, 0.32);
    shell?.setMode('menu', false);
    expect(mapped).toHaveBeenLastCalledWith(0, 'axis', 0, 0);
    mapped.mockClear();
    tilt(-0.8);
    tilt(0);
    expect(mapped).not.toHaveBeenCalled();
    shell?.setMode('play', false);
    tilt(-0.15);
    expect(mapped).toHaveBeenCalledExactlyOnceWith(0, 'axis', 0, -0.15);
    runtime.gamepad.listeners.disconnected({
      gamepadIndex: 0,
    });
    expect(mapped).toHaveBeenLastCalledWith(0, 'axis', 0, 0);
    expect(game).not.toHaveBeenCalled();
    shell?.setMode('panel', false);
    tilt(0.9);
    expect(game).toHaveBeenCalledExactlyOnceWith('axis', 'LEFT_STICK_X', 0.9, 'axischanged');
  });

  it('merges keyboard, button and stick strength, releasing held keys on blur and pause', () => {
    const send = vi.fn();
    const inputs = createMappedInputs(
      [
        [
          {
            id: 8,
            code: 90,
            pad: {
              kind: 'button',
              index: 0,
            },
          },
          {
            id: 16,
            code: 72,
            pad: {
              kind: 'axis',
              index: 0,
              direction: 1,
            },
          },
        ],
      ],
      () => 0,
      send,
    );
    const { shell, press, release, tilt, game } = fixture('4.2.3', true, undefined, () => inputs);
    active = shell;
    const z = {
      key: 'z',
      keyCode: 90,
    };
    const h = {
      key: 'h',
      keyCode: 72,
    };
    expect(key('keydown', z).defaultPrevented).toBe(true);
    press(0);
    key('keyup', z);
    expect(send).toHaveBeenCalledExactlyOnceWith(0, 8, 1);
    release(0);
    expect(send).toHaveBeenLastCalledWith(0, 8, 0);
    press(0);
    key('keydown', z);
    release(0);
    expect(send).toHaveBeenLastCalledWith(0, 8, 1);
    window.dispatchEvent(new Event('blur'));
    expect(send).toHaveBeenLastCalledWith(0, 8, 0);
    tilt(0.25);
    key('keydown', h);
    expect(send).toHaveBeenLastCalledWith(0, 16, 32767);
    tilt(0.4);
    key('keyup', h);
    expect(send).toHaveBeenLastCalledWith(0, 16, 13107);
    key('keydown', h);
    shell?.setMode('menu', false);
    expect(send).toHaveBeenLastCalledWith(0, 16, 0);
    send.mockClear();
    key('keydown', z);
    key('keyup', h);
    shell?.setMode('play', false);
    key('keyup', z);
    expect(send).not.toHaveBeenCalled();
    expect(game).not.toHaveBeenCalled();
  });

  it('leaves unsupported versions and runtime shapes untouched', () => {
    const { runtime, originals, shell } = fixture('4.3.0');
    expect(shell).toBeNull();
    expect(runtime.gamepad.listeners.buttondown).toBe(originals.buttondown);
    expect(installSessionShell({}, '4.2.3', document, window, vi.fn())).toBeNull();
    expect(document.body.dataset.shell).toBeUndefined();
  });

  it('marks the document so the toolbar hides, and restores everything on disposal', () => {
    const { runtime, originals, shell, post } = installed();
    expect(document.body.dataset.shell).toBe('');
    shell.setMode('play', true);
    expect(document.documentElement.classList.contains('romd-cursor-hidden')).toBe(true);

    shell.dispose();
    expect(document.body.dataset.shell).toBeUndefined();
    expect(document.documentElement.classList.contains('romd-cursor-hidden')).toBe(false);
    expect(runtime.gamepad.listeners).toMatchObject(originals);
    expect(runtime.gamepad.listeners.disconnected).toBe(runtime.disconnected);
    key('keydown');
    expect(post).not.toHaveBeenCalled();
  });

  it('turns Esc into one menu request and keeps it from the page', () => {
    const { post } = installed();
    const seen = vi.fn();
    document.body.addEventListener('keydown', seen);

    const down = key('keydown');
    key('keydown', {
      repeat: true,
    });
    key('keyup');

    expect(down.defaultPrevented).toBe(true);
    expect(seen).not.toHaveBeenCalled();
    expect(post.mock.calls).toEqual([
      [
        'menu-requested',
      ],
    ]);
    document.body.removeEventListener('keydown', seen);
  });

  it('leaves other keys alone', () => {
    const { post } = installed();
    const event = key('keydown', {
      key: 'Enter',
    });
    expect(event.defaultPrevented).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('gives Esc to an open key capture only while a panel is showing', () => {
    const { post, shell } = installed();
    const panel = document.createElement('div');
    panel.className = 'ejs_popup_container romd-controls';
    const capture = document.createElement('div');
    capture.className = 'ejs_popup_container';
    panel.append(capture);
    const inactiveDialog = document.createElement('div');
    inactiveDialog.className = 'ejs_popup_container';
    inactiveDialog.style.display = 'none';
    document.body.append(panel, inactiveDialog);

    shell.setMode('panel', false);
    expect(key('keydown').defaultPrevented).toBe(false);
    expect(post).not.toHaveBeenCalled();

    capture.setAttribute('hidden', '');
    expect(key('keydown').defaultPrevented).toBe(true);
    expect(post).toHaveBeenCalledWith('menu-requested');
    shell.setMode('play', false);
    capture.removeAttribute('hidden');
    key('keydown');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('cancels the right-click menu before EmulatorJS sees it', () => {
    installed();
    const seen = vi.fn();
    document.body.addEventListener('contextmenu', seen);
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(seen).not.toHaveBeenCalled();
    document.body.removeEventListener('contextmenu', seen);
  });

  it('reports pointer activity at most once per interval', () => {
    const { post } = installed();
    const move = () =>
      document.body.dispatchEvent(
        new Event('pointermove', {
          bubbles: true,
        }),
      );
    move();
    move();
    expect(post).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(ACTIVITY_INTERVAL_MS);
    document.body.dispatchEvent(
      new Event('pointerdown', {
        bubbles: true,
      }),
    );
    expect(post.mock.calls).toEqual([
      [
        'activity',
      ],
      [
        'activity',
      ],
    ]);
  });

  const sent = (game: ReturnType<typeof fixture>['game']) =>
    game.mock.calls.map(([type, index]) => [
      type,
      index,
    ]);

  it('opens the shortcut layer once Select has been held, and closes it on release', () => {
    const { game, post, press, release } = installed();
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS - 1);
    expect(post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
    ]);

    release(SELECT);
    vi.advanceTimersByTime(TAP_RELEASE_MS);
    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
      [
        'shortcuts-hidden',
      ],
    ]);
    expect(game).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the top face button',
      TOP,
      'menu-requested',
    ],
    [
      'the right shoulder',
      RIGHT_SHOULDER,
      'quick-save-requested',
    ],
    [
      'the left shoulder',
      LEFT_SHOULDER,
      'quick-load-requested',
    ],
  ])('asks for a shortcut on %s in the open layer, and sends the game nothing', (_name, button, event) => {
    const { game, post, press, release } = installed();
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    press(button);
    release(button);
    release(SELECT);
    vi.advanceTimersByTime(TAP_RELEASE_MS);

    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
      [
        event,
      ],
      [
        'shortcuts-hidden',
      ],
    ]);
    expect(game).not.toHaveBeenCalled();
  });

  it('dispatches a quick chord immediately and never shows a hint for that hold', () => {
    const { game, post, press, release } = installed();
    press(SELECT);
    press(RIGHT_SHOULDER);
    expect(post.mock.calls).toEqual([
      [
        'quick-save-requested',
      ],
    ]);

    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    release(RIGHT_SHOULDER);
    release(SELECT);
    vi.advanceTimersByTime(TAP_RELEASE_MS);
    expect(post.mock.calls).toEqual([
      [
        'quick-save-requested',
      ],
    ]);
    expect(game).not.toHaveBeenCalled();
  });

  it('keeps unrelated gameplay inputs responsive across a direct quick save', () => {
    const { game, post, press, release, tilt } = installed();
    press(0);
    tilt(0.8);
    game.mockClear();
    press(SELECT);
    press(RIGHT_SHOULDER);
    press(START);
    release(START);
    vi.advanceTimersByTime(3000);
    tilt(0);
    release(RIGHT_SHOULDER);
    release(SELECT);
    release(0);
    expect(post.mock.calls.flat()).toEqual([
      'quick-save-requested',
    ]);
    expect(sent(game)).toEqual([
      [
        'down',
        START,
      ],
      [
        'up',
        START,
      ],
      [
        'axis',
        'LEFT_STICK_X',
      ],
      [
        'up',
        0,
      ],
    ]);
  });

  // 4.2.3 reports the buttons that changed in one poll in numerical order, so
  // a shortcut button pressed together with Select arrives before it.
  it.each([
    [
      'the top face button',
      TOP,
      'menu-requested',
    ],
    [
      'the right shoulder',
      RIGHT_SHOULDER,
      'quick-save-requested',
    ],
    [
      'the left shoulder',
      LEFT_SHOULDER,
      'quick-load-requested',
    ],
  ])('counts %s landing in the same poll as Select, ahead of it', (_name, button, event) => {
    const { game, post, press, release } = installed();
    sampled[0] = [
      button,
      SELECT,
    ];
    press(button);
    press(SELECT);
    expect(post.mock.calls).toEqual([
      [
        event,
      ],
    ]);

    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    sampled[0] = [];
    release(button);
    release(SELECT);
    vi.advanceTimersByTime(TAP_RELEASE_MS);
    expect(post.mock.calls).toEqual([
      [
        event,
      ],
    ]);
    expect(game).not.toHaveBeenCalled();
  });

  it.each([
    [
      TOP,
      'menu-requested',
    ],
    [
      RIGHT_SHOULDER,
      'quick-save-requested',
    ],
    [
      LEFT_SHOULDER,
      'quick-load-requested',
    ],
  ] as const)('recognizes held button %i as soon as Select arrives in a later poll', (button, action) => {
    const { game, post, press, release } = installed();
    press(button);
    vi.advanceTimersByTime(323);
    expect(sent(game)).toEqual([
      [
        'down',
        button,
      ],
    ]);
    expect(post).not.toHaveBeenCalled();

    press(SELECT);
    expect(post.mock.calls.flat()).toEqual([
      action,
    ]);
    expect(sent(game)).toEqual([
      [
        'down',
        button,
      ],
      [
        'up',
        button,
      ],
    ]);
    vi.advanceTimersByTime(1912);
    release(button);
    vi.advanceTimersByTime(527);
    release(SELECT);
    expect(post.mock.calls.flat()).toEqual([
      action,
    ]);
    expect(game).toHaveBeenCalledTimes(2);
  });

  it('keeps a completed top-button tap separate from Select arriving 54 ms later', () => {
    const { post, press, release } = installed();
    press(TOP);
    release(TOP);
    vi.advanceTimersByTime(54);
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
    ]);
  });

  it('uses the current Select state when its release and a shoulder press share a poll', () => {
    const { game, post, press, release } = installed();
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    sampled[0] = [
      RIGHT_SHOULDER,
    ];
    press(RIGHT_SHOULDER);
    release(SELECT);
    release(RIGHT_SHOULDER);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
      'shortcuts-hidden',
    ]);
    expect(sent(game)).toEqual([
      [
        'down',
        RIGHT_SHOULDER,
      ],
      [
        'up',
        RIGHT_SHOULDER,
      ],
    ]);
  });

  it('waits for a choice when both save shoulders are already down at Select press', () => {
    const { press, post, release } = installed();
    press(LEFT_SHOULDER);
    press(RIGHT_SHOULDER);
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
    ]);
    release(LEFT_SHOULDER);
    release(RIGHT_SHOULDER);
    press(RIGHT_SHOULDER);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
      'quick-save-requested',
    ]);
  });

  it('counts a shortcut when Select was already down before the shell was installed', () => {
    const { game, post, press, release } = installed();
    sampled[0] = [
      SELECT,
      RIGHT_SHOULDER,
    ];
    press(RIGHT_SHOULDER);
    release(RIGHT_SHOULDER);
    release(SELECT);
    expect(post.mock.calls).toEqual([
      [
        'quick-save-requested',
      ],
    ]);
    expect(game).not.toHaveBeenCalled();
  });

  it('leaves a second controller playing while the first holds the layer open', () => {
    const { game, post, press, release } = installed();
    press(0, 1);
    press(SELECT, 0);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    press(RIGHT_SHOULDER, 0);
    press(1, 1);
    release(SELECT, 0);
    release(0, 1);
    expect(post.mock.calls.map(([event]) => event)).toEqual([
      'shortcuts-shown',
      'quick-save-requested',
      'shortcuts-hidden',
    ]);
    expect(sent(game)).toEqual([
      [
        'down',
        0,
      ],
      [
        'down',
        1,
      ],
      [
        'up',
        0,
      ],
    ]);
  });

  it('closes the layer and lets go of the buttons of a controller that disconnects', () => {
    const { game, post, press, runtime } = installed();
    press(0);
    press(0, 1);
    game.mockClear();
    runtime.gamepad.listeners.disconnected({
      gamepadIndex: 0,
    });
    expect(sent(game)).toEqual([
      [
        'up',
        0,
      ],
    ]);

    press(SELECT, 1);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    runtime.gamepad.listeners.disconnected({
      gamepadIndex: 1,
    });
    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
      [
        'shortcuts-hidden',
      ],
    ]);
    expect(runtime.disconnected).toHaveBeenCalledTimes(2);
  });

  it('keeps the shared hint visible until the last controller releases Select', () => {
    const { post, press, release } = installed();
    press(SELECT, 0);
    press(SELECT, 1);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    release(SELECT, 0);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
    ]);
    press(RIGHT_SHOULDER, 1);
    release(SELECT, 1);
    expect(post.mock.calls.flat()).toEqual([
      'shortcuts-shown',
      'quick-save-requested',
      'shortcuts-hidden',
    ]);
  });

  it('asks again each time the button is pressed while Select stays down', () => {
    const { post, press, release } = installed();
    press(SELECT);
    press(RIGHT_SHOULDER);
    release(RIGHT_SHOULDER);
    press(RIGHT_SHOULDER);
    expect(post.mock.calls.filter(([event]) => event === 'quick-save-requested')).toHaveLength(2);
    expect(post.mock.calls.filter(([event]) => event === 'shortcuts-shown')).toHaveLength(0);
  });

  it('releases what the game holds when the layer opens, and sends it nothing while open', () => {
    const { game, press, release, tilt } = installed();
    press(0);
    tilt(0.8);
    press(SELECT);
    game.mockClear();
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    expect(game.mock.calls).toEqual([
      [
        'up',
        0,
        undefined,
        'buttonup',
      ],
      [
        'axis',
        'LEFT_STICK_X',
        0,
        'axischanged',
      ],
    ]);

    game.mockClear();
    press(START);
    release(START);
    press(1);
    tilt(1);
    release(0);
    expect(game).not.toHaveBeenCalled();

    // A button swallowed by the layer stays the layer's after it closes.
    release(SELECT);
    release(1);
    expect(game).not.toHaveBeenCalled();
    press(1);
    expect(sent(game)).toEqual([
      [
        'down',
        1,
      ],
    ]);
  });

  it('leaves the shoulder buttons out of the layer when quick saves are off', () => {
    const { game, post, press } = installed(false);
    press(SELECT);
    press(RIGHT_SHOULDER);
    expect(post).not.toHaveBeenCalled();
    expect(sent(game)).toEqual([
      [
        'down',
        RIGHT_SHOULDER,
      ],
    ]);
    press(TOP);
    expect(post.mock.calls).toEqual([
      [
        'menu-requested',
      ],
    ]);
  });

  it('sends Start to the game at once, even just after Select goes down', () => {
    const { game, post, press } = installed();
    press(START);
    press(SELECT);
    press(START);
    expect(post).not.toHaveBeenCalled();
    expect(sent(game)).toEqual([
      [
        'down',
        START,
      ],
      [
        'down',
        START,
      ],
    ]);
  });

  it('closes the layer without a word when the menu takes over', () => {
    const { game, post, press, release, shell } = installed();
    press(SELECT);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    press(TOP);
    shell.setMode('menu', false);
    release(TOP);
    release(SELECT);
    shell.setMode('play', false);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS + TAP_RELEASE_MS);
    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
      [
        'menu-requested',
      ],
    ]);

    press(0);
    expect(sent(game)).toEqual([
      [
        'down',
        0,
      ],
    ]);
  });

  it('keeps the layer separate for each controller', () => {
    const { game, post, press } = installed();
    press(SELECT, 0);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    press(TOP, 1);
    expect(post.mock.calls).toEqual([
      [
        'shortcuts-shown',
      ],
    ]);
    expect(sent(game)).toEqual([
      [
        'down',
        TOP,
      ],
    ]);
  });

  it('opens the menu on Home without passing it to the game', () => {
    const { game, post, press, release } = installed();
    press(HOME);
    release(HOME);
    expect(post).toHaveBeenCalledWith('menu-requested');
    expect(game).not.toHaveBeenCalled();
  });

  it('passes a pad without the standard layout straight through, with no chord or Start delay', () => {
    padMapping = '';
    const { game, post, press, release, shell } = installed();
    press(START);
    press(SELECT);
    press(HOME);
    expect(post).not.toHaveBeenCalled();
    expect(
      game.mock.calls.map(([type, index]) => [
        type,
        index,
      ]),
    ).toEqual([
      [
        'down',
        START,
      ],
      [
        'down',
        SELECT,
      ],
      [
        'down',
        HOME,
      ],
    ]);

    game.mockClear();
    shell.setMode('menu', false);
    expect(
      game.mock.calls.map(([type, index]) => [
        type,
        index,
      ]),
    ).toEqual([
      [
        'up',
        START,
      ],
      [
        'up',
        SELECT,
      ],
      [
        'up',
        HOME,
      ],
    ]);
    release(START);
    press(START);
    expect(game).toHaveBeenCalledTimes(3);
  });

  it('forwards the release of button 8 on a nonstandard controller', () => {
    padMapping = '';
    const { game, press, release, post } = installed();
    press(SELECT);
    release(SELECT);
    expect(sent(game)).toEqual([
      [
        'down',
        SELECT,
      ],
      [
        'up',
        SELECT,
      ],
    ]);
    expect(post).not.toHaveBeenCalled();
  });

  it('still delivers a Select tap when it is released, let go a few frames later', () => {
    const { game, post, press, release } = installed();
    press(SELECT);
    vi.advanceTimersByTime(40);
    expect(game).not.toHaveBeenCalled();
    release(SELECT);
    expect(game.mock.calls.map(([type]) => type)).toEqual([
      'down',
    ]);
    vi.advanceTimersByTime(TAP_RELEASE_MS);
    expect(
      game.mock.calls.map(([type, , , eventType]) => [
        type,
        eventType,
      ]),
    ).toEqual([
      [
        'down',
        'buttondown',
      ],
      [
        'up',
        'buttonup',
      ],
    ]);
    expect(post).not.toHaveBeenCalled();
  });

  it('releases what the game was holding when the menu opens', () => {
    const { game, press, shell, tilt } = installed();
    press(0);
    tilt(0.8);
    game.mockClear();

    shell.setMode('menu', false);

    expect(game.mock.calls).toEqual([
      [
        'up',
        0,
        undefined,
        'buttonup',
      ],
      [
        'axis',
        'LEFT_STICK_X',
        0,
        'axischanged',
      ],
    ]);
  });

  it('sends the game nothing while the menu is open', () => {
    const { game, post, press, release, shell, tilt } = installed();
    shell.setMode('menu', false);
    press(0);
    press(SELECT);
    press(TOP);
    press(HOME);
    tilt(1);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    release(SELECT);
    expect(game).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps a button held across the menu away from the game until it is pressed again', () => {
    const { game, press, release, shell } = installed();
    shell.setMode('menu', false);
    press(0);
    shell.setMode('play', false);
    release(0);
    expect(game).not.toHaveBeenCalled();
    press(0);
    expect(game).toHaveBeenCalledTimes(1);
  });

  it('drops a buffered Select when the menu opens', () => {
    const { game, press, shell } = installed();
    press(SELECT);
    shell.setMode('menu', false);
    vi.advanceTimersByTime(SHORTCUT_HOLD_MS);
    expect(game).not.toHaveBeenCalled();
  });

  it('passes every input through unchanged while a panel is remapping', () => {
    const { game, post, press, release, shell, tilt } = installed();
    shell.setMode('panel', false);
    press(SELECT);
    press(START);
    press(HOME);
    tilt(1);
    release(START);
    expect(
      game.mock.calls.map(([type, input]) => [
        type,
        input,
      ]),
    ).toEqual([
      [
        'down',
        SELECT,
      ],
      [
        'down',
        START,
      ],
      [
        'down',
        HOME,
      ],
      [
        'axis',
        'LEFT_STICK_X',
      ],
      [
        'up',
        START,
      ],
    ]);
    expect(post).not.toHaveBeenCalled();
  });
});
