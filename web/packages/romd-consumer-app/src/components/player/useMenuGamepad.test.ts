import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { selectMenuFocus, stepMenuFocus, useMenuGamepad } from './useMenuGamepad';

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
