import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  selectMenuFocus,
  stepMenuFocus,
  useForegroundGamepad,
  useMenuGamepad,
  usePortalGamepad,
} from './useMenuGamepad';

interface FakePad {
  index: number;
  mapping: string;
  pressed: number[];
  axes: number[];
}

let pads: FakePad[] = [];
let frames: FrameRequestCallback[] = [];
const nextFrame = (now = 0) => {
  const due = frames;
  frames = [];
  for (const frame of due) frame(now);
};

describe('useMenuGamepad', () => {
  beforeEach(() => {
    pads = [
      {
        index: 0,
        mapping: 'standard',
        pressed: [],
        axes: [
          0,
          0,
        ],
      },
    ];
    frames = [];
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () =>
        pads.map((pad) => ({
          index: pad.index,
          mapping: pad.mapping,
          axes: pad.axes,
          buttons: Array.from(
            {
              length: 17,
            },
            (_, index) => ({
              pressed: pad.pressed.includes(index),
            }),
          ),
        })),
    });
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames = [];
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads');
    vi.unstubAllGlobals();
  });

  it('reports each press once, from the D-pad, the stick, the face buttons and Start', () => {
    const onInput = vi.fn();
    renderHook(() => useMenuGamepad(true, onInput));

    for (const [index, input] of [
      [
        12,
        'up',
      ],
      [
        13,
        'down',
      ],
      [
        14,
        'left',
      ],
      [
        15,
        'right',
      ],
      [
        0,
        'select',
      ],
      [
        1,
        'back',
      ],
      [
        9,
        'start',
      ],
    ] as const) {
      pads[0].pressed = [
        index,
      ];
      nextFrame();
      nextFrame();
      expect(onInput).toHaveBeenLastCalledWith(input);
      pads[0].pressed = [];
      nextFrame();
    }
    expect(onInput).toHaveBeenCalledTimes(7);

    pads[0].axes = [
      0,
      0.9,
    ];
    nextFrame();
    nextFrame();
    expect(onInput).toHaveBeenLastCalledWith('down');
    expect(onInput).toHaveBeenCalledTimes(8);
  });

  it('reads D-pad edges independently from a held stick and stops repeating on release', () => {
    pads[0].axes = [
      -0.8,
      -0.8,
    ];
    const onInput = vi.fn();
    renderHook(() => useMenuGamepad(true, onInput, 'horizontal'));
    pads[0].pressed = [
      12,
    ];
    nextFrame(10);
    pads[0].pressed = [];
    nextFrame(20);
    pads[0].pressed = [
      14,
    ];
    nextFrame(30);
    nextFrame(370);
    nextFrame(390);
    pads[0].pressed = [];
    nextFrame(500);
    nextFrame(1000);
    expect(onInput.mock.calls.flat()).toEqual([
      'up',
      'left',
      'left',
    ]);
  });

  it('repeats a held direction faster once it has been held for a while', () => {
    const onInput = vi.fn();
    renderHook(() => useMenuGamepad(true, onInput, 'horizontal'));
    pads[0].pressed = [
      14,
    ];
    for (const at of [
      10,
      360,
      450,
      540,
      630,
      720,
      810,
      900,
      990,
      1080,
      1170,
      1260,
      1305,
      1350,
    ])
      nextFrame(at);
    expect(onInput).toHaveBeenCalledTimes(14);
  });

  it('ignores what was already held when the menu opened until it is pressed again', () => {
    pads[0].pressed = [
      8,
      9,
    ];
    const onInput = vi.fn();
    renderHook(() => useMenuGamepad(true, onInput));
    nextFrame();
    expect(onInput).not.toHaveBeenCalled();

    pads[0].pressed = [];
    nextFrame();
    pads[0].pressed = [
      9,
    ];
    nextFrame();
    expect(onInput).toHaveBeenCalledExactlyOnceWith('start');
  });

  it('ignores pads without the standard layout', () => {
    pads[0].mapping = '';
    const onInput = vi.fn();
    renderHook(() => useMenuGamepad(true, onInput));
    pads[0].pressed = [
      0,
      1,
      12,
    ];
    nextFrame();
    expect(onInput).not.toHaveBeenCalled();
  });

  it('stops listening once the menu closes', () => {
    const onInput = vi.fn();
    const { rerender } = renderHook(({ active }) => useMenuGamepad(active, onInput), {
      initialProps: {
        active: true,
      },
    });
    rerender({
      active: false,
    });
    pads[0].pressed = [
      0,
    ];
    nextFrame();
    expect(onInput).not.toHaveBeenCalled();
  });

  it('keeps portal shortcuts out of playback menus', () => {
    const input = vi.fn();
    renderHook(() => useMenuGamepad(true, input));
    pads[0].pressed = [
      2,
      3,
    ];
    nextFrame();
    expect(input).not.toHaveBeenCalled();
  });

  it('requires a fresh foreground press after blur or a hidden tab, independently of repeat mode', () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const onInput = vi.fn();
    try {
      renderHook(() => useForegroundGamepad(true, onInput, 'vertical'));
      focused.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      pads[0].pressed = [
        1,
        13,
      ];
      nextFrame(20);
      focused.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      nextFrame(500);
      expect(onInput).not.toHaveBeenCalled();
      pads[0].pressed = [];
      nextFrame(510);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      pads[0].pressed = [
        0,
      ];
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      nextFrame(600);
      expect(onInput).not.toHaveBeenCalled();
      pads[0].pressed = [];
      nextFrame(610);
      pads[0].pressed = [
        0,
      ];
      nextFrame(620);
      expect(onInput).toHaveBeenCalledExactlyOnceWith('select');
    } finally {
      focused.mockRestore();
      hidden.mockRestore();
    }
  });

  it('keeps foreground controls available when a blur precedes player frame focus', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const input = vi.fn();
    try {
      renderHook(() => useForegroundGamepad(true, input));
      focus.mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      frame.focus();
      focus.mockReturnValue(true);
      await Promise.resolve();
      nextFrame(100);
      pads[0].pressed = [
        1,
      ];
      nextFrame(120);
      expect(input).toHaveBeenCalledExactlyOnceWith('back');
    } finally {
      focus.mockRestore();
      frame.remove();
    }
  });

  describe('usePortalGamepad', () => {
    beforeEach(() => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    });

    afterEach(() => vi.restoreAllMocks());

    it('repeats both directions but only acts once per face or shoulder press', () => {
      const input = vi.fn();
      renderHook(() => usePortalGamepad(true, input, vi.fn()));
      for (const index of [
        0,
        1,
        2,
        3,
        4,
        5,
        6,
        9,
        15,
        13,
      ]) {
        pads[0].pressed = [
          index,
        ];
        nextFrame(0);
        nextFrame(349);
        nextFrame(350);
        nextFrame(480);
        nextFrame(485);
        pads[0].pressed = [];
        nextFrame(500);
      }
      expect(input.mock.calls.flat()).toEqual([
        'select',
        'back',
        'alternate',
        'search',
        'earlier',
        'later',
        'filters',
        'start',
        'right',
        'right',
        'right',
        'down',
        'down',
        'down',
      ]);
    });

    it('chooses one dominant axis with a stable diagonal and gives the D-pad priority', () => {
      const input = vi.fn();
      renderHook(() => usePortalGamepad(true, input, vi.fn()));
      pads[0].axes = [
        0.48,
        -0.32,
      ];
      nextFrame();
      pads[0].axes = [
        0.83,
        -0.65,
      ];
      nextFrame(10);
      pads[0].axes = [
        0.69,
        -0.71,
      ];
      nextFrame(20);
      pads[0].axes = [
        0.58,
        -0.85,
      ];
      nextFrame(30);
      pads[0].pressed = [
        14,
      ];
      nextFrame(40);
      nextFrame(390);
      pads[0].pressed = [];
      nextFrame(500);
      nextFrame(975);
      expect(input.mock.calls.flat()).toEqual([
        'right',
        'up',
        'left',
        'left',
      ]);
    });

    it('sleeps with no standard pads and resumes on a first direction, never a held action', () => {
      const input = vi.fn();
      const disconnected = vi.fn();
      const [first] = pads;
      pads = [
        {
          ...first,
          index: 1,
          mapping: '',
        },
      ];
      const { unmount } = renderHook(() => usePortalGamepad(true, input, disconnected));
      expect(frames).toHaveLength(0);
      expect(disconnected).not.toHaveBeenCalled();
      first.pressed = [
        0,
        12,
      ];
      pads.push(first);
      window.dispatchEvent(new Event('gamepadconnected'));
      nextFrame();
      expect(input).toHaveBeenCalledExactlyOnceWith('up');
      pads.push({
        ...first,
        index: 2,
        pressed: [],
      });
      nextFrame();
      pads.splice(1, 1);
      nextFrame();
      expect(disconnected).not.toHaveBeenCalled();
      pads = [];
      nextFrame();
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(frames).toHaveLength(0);

      first.pressed = [
        1,
      ];
      pads.push(first);
      window.dispatchEvent(new Event('gamepadconnected'));
      nextFrame();
      expect(input).toHaveBeenCalledTimes(1);
      first.pressed = [];
      nextFrame();
      first.pressed = [
        1,
      ];
      nextFrame();
      expect(input).toHaveBeenLastCalledWith('back');
      unmount();
      window.dispatchEvent(new Event('gamepadconnected'));
      expect(frames).toHaveLength(0);
    });

    it('cancels the next frame when a command synchronously unmounts the view', () => {
      const input = vi.fn();
      const { unmount } = renderHook(() => usePortalGamepad(true, input, vi.fn()));
      input.mockImplementationOnce(unmount);
      pads[0].pressed = [
        0,
      ];
      nextFrame();
      expect(input).toHaveBeenCalledExactlyOnceWith('select');
      expect(frames).toHaveLength(0);
    });

    it('releases repeats on blur and treats held controls as resting on return', () => {
      const input = vi.fn();
      const disconnected = vi.fn();
      pads[0].pressed = [
        0,
      ];
      renderHook(() => usePortalGamepad(true, input, disconnected));
      nextFrame();
      pads[0].pressed = [
        15,
      ];
      nextFrame(10);
      window.dispatchEvent(new Event('blur'));
      pads[0].pressed = [
        1,
        15,
      ];
      window.dispatchEvent(new Event('gamepadconnected'));
      expect(frames).toHaveLength(0);
      window.dispatchEvent(new Event('focus'));
      nextFrame(500);
      expect(input).toHaveBeenCalledExactlyOnceWith('right');
      pads[0].pressed = [];
      nextFrame(510);
      pads[0].pressed = [
        1,
      ];
      nextFrame(520);
      expect(input).toHaveBeenLastCalledWith('back');
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(frames).toHaveLength(0);
      pads = [];
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(disconnected).toHaveBeenCalledTimes(1);
    });
  });
});

describe('menu focus helpers', () => {
  it('steps focus through the buttons, wrapping, and presses the focused one', () => {
    const menu = document.createElement('div');
    const clicked = vi.fn();
    const buttons = [
      'one',
      'two',
    ].map((name) => {
      const button = document.createElement('button');
      button.addEventListener('click', () => clicked(name));
      menu.append(button);
      return button;
    });
    document.body.append(menu);

    buttons[0].focus();
    stepMenuFocus(menu, -1);
    expect(buttons[1]).toHaveFocus();
    stepMenuFocus(menu, 1);
    expect(buttons[0]).toHaveFocus();
    selectMenuFocus(menu);
    expect(clicked).toHaveBeenCalledExactlyOnceWith('one');
    menu.remove();
  });
});
