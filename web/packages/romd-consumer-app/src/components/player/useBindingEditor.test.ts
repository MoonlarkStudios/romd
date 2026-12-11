import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBindingEditor } from './useBindingEditor';

describe('capturing one mapping', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads');
    vi.unstubAllGlobals();
  });

  function capture() {
    const pad = {
      index: 2,
      mapping: 'standard',
      axes: [
        0.85,
        0,
      ],
      buttons: [
        {
          pressed: true,
        },
        {
          pressed: false,
        },
      ],
    };
    const other = {
      ...pad,
      index: 0,
      buttons: [
        {
          pressed: false,
        },
      ],
    };
    Object.defineProperty(navigator, 'getGamepads', {
      value: () => [
        other,
        null,
        pad,
      ],
      configurable: true,
    });
    let next: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      next = frame;
      return 1;
    });
    const { result } = renderHook(() => useBindingEditor(2));
    act(() =>
      result.current.begin(document.createElement('button'), {
        action: 'map',
        row: {
          id: 1,
          name: 'B',
          pad: null,
          key: 'x',
        },
      }),
    );
    return {
      result,
      pad,
      other,
      frame: (time: number) => act(() => next(time)),
    };
  }
  it('ignores held inputs, stick noise and other players then captures a fresh stick direction', () => {
    const { result, pad, other, frame } = capture();
    other.buttons[0].pressed = true;
    pad.axes[1] = 0.1;
    frame(10);
    expect(result.current.listening).toBe(true);
    pad.axes[0] = 0;
    frame(20);
    pad.axes[0] = -0.9;
    frame(30);
    expect(result.current.edit).toMatchObject({
      candidate: {
        input: {
          kind: 'axis',
          index: 0,
          direction: -1,
        },
      },
    });
  });

  it('lets the player bind the physical Back button by holding it', () => {
    const { result, pad, frame } = capture();
    pad.buttons[1].pressed = true;
    frame(10);
    frame(610);
    expect(result.current.listening).toBe(true);
    frame(700);
    expect(result.current.edit).toMatchObject({
      candidate: {
        input: {
          kind: 'button',
          index: 1,
        },
      },
    });
  });
});
