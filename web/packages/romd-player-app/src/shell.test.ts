import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVITY_INTERVAL_MS,
  installSessionShell,
  type SessionShell,
  START_HOLD_MS,
  TAP_RELEASE_MS,
} from './shell';

const SELECT = 8;
const START = 9;
const HOME = 16;

function fixture(version = '4.2.3') {
  const game = vi.fn();
  const forward = (type: string) => (event: Record<string, unknown>) =>
    game(type, event.index ?? event.axis, event.value, event.type);
  const originals = {
    buttondown: forward('down'),
    buttonup: forward('up'),
    axischanged: forward('axis'),
  };
  const runtime = {
    gamepad: {
      listeners: {
        ...originals,
      },
    },
  };
  const post = vi.fn();
  const shell = installSessionShell(runtime, version, document, window, post);
  const press = (index: number, pad = 0) =>
    runtime.gamepad.listeners.buttondown({
      gamepadIndex: pad,
      index,
      type: 'buttondown',
    });
  const release = (index: number, pad = 0) =>
    runtime.gamepad.listeners.buttonup({
      gamepadIndex: pad,
      index,
      type: 'buttonup',
    });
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

function installed(): ReturnType<typeof fixture> & {
  shell: SessionShell;
} {
  const result = fixture();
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

describe('installSessionShell', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    padMapping = 'standard';
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () =>
        [
          0,
          1,
        ].map(() => ({
          mapping: padMapping,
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
    expect(runtime.gamepad.listeners).toEqual(originals);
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
    const capture = document.createElement('div');
    capture.className = 'ejs_popup_container';
    document.body.append(capture);

    shell.setMode('panel', false);
    expect(key('keydown').defaultPrevented).toBe(false);
    expect(post).not.toHaveBeenCalled();

    capture.setAttribute('hidden', '');
    key('keydown');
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

  it.each([
    [
      'Select then Start',
      SELECT,
      START,
    ],
    [
      'Start then Select',
      START,
      SELECT,
    ],
  ])('opens the menu on %s without sending Start to the game', (_name, first, second) => {
    const { game, post, press, release } = installed();
    press(first);
    press(second);
    vi.advanceTimersByTime(START_HOLD_MS + TAP_RELEASE_MS);
    release(first);
    release(second);

    expect(post.mock.calls).toEqual([
      [
        'menu-requested',
      ],
    ]);
    const starts = game.mock.calls.filter(([, index]) => index === START);
    expect(starts).toEqual([]);
    const selects = game.mock.calls.filter(([, index]) => index === SELECT);
    expect(selects.map(([type]) => type)).toEqual(
      first === SELECT
        ? [
            'down',
            'up',
          ]
        : [],
    );
  });

  it('asks only once while the chord stays held', () => {
    const { post, press, release } = installed();
    press(SELECT);
    press(START);
    release(START);
    press(START);
    expect(post).toHaveBeenCalledTimes(1);
    release(START);
    release(SELECT);
    press(SELECT);
    press(START);
    expect(post).toHaveBeenCalledTimes(2);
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

  it('still delivers a Start tap, released a few frames later', () => {
    const { game, post, press, release } = installed();
    press(START);
    vi.advanceTimersByTime(40);
    release(START);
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

  it('still delivers a held Start after the buffer', () => {
    const { game, press, release } = installed();
    press(START);
    expect(game).not.toHaveBeenCalled();
    vi.advanceTimersByTime(START_HOLD_MS);
    expect(game).toHaveBeenCalledTimes(1);
    release(START);
    expect(game.mock.calls.map(([type]) => type)).toEqual([
      'down',
      'up',
    ]);
  });

  it('keeps chords separate for each controller', () => {
    const { post, press } = installed();
    press(SELECT, 0);
    press(START, 1);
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
    press(START);
    press(HOME);
    tilt(1);
    vi.advanceTimersByTime(START_HOLD_MS);
    release(START);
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

  it('drops a buffered Start when the menu opens', () => {
    const { game, press, shell } = installed();
    press(START);
    shell.setMode('menu', false);
    vi.advanceTimersByTime(START_HOLD_MS);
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
