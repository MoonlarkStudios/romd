import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerTopBar } from './PlayerTopBar';

describe('PlayerTopBar fast-forward', () => {
  let now = 0;
  beforeEach(() => {
    now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    HTMLElement.prototype.setPointerCapture = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  });

  function bar(speeding: boolean) {
    const onSpeed = vi.fn();
    render(
      <PlayerTopBar
        title="Game"
        detail=""
        hidden={false}
        inert={false}
        fullscreen={{
          supported: false,
          active: false,
          toggle: () => Promise.resolve(false),
        }}
        expanded={false}
        onResize={vi.fn()}
        sound={null}
        onSoundChange={vi.fn()}
        speeding={speeding}
        onSpeed={onSpeed}
        onMenu={() => undefined}
        onHeldChange={() => undefined}
      />,
    );
    const button = screen.getByRole('button', {
      name: 'Fast-forward at 2×',
    });
    const press = (heldMs: number) => {
      fireEvent.pointerDown(button, {
        button: 0,
      });
      now += heldMs;
      fireEvent.pointerUp(button);
    };
    return {
      onSpeed,
      button,
      press,
    };
  }

  it('latches on with a quick press and says so', () => {
    const { onSpeed, button, press } = bar(false);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    press(120);
    expect(onSpeed.mock.calls).toEqual([
      [
        true,
      ],
    ]);
  });

  it('lasts only as long as a press that is held', () => {
    const { onSpeed, press } = bar(false);
    press(900);
    expect(onSpeed.mock.calls).toEqual([
      [
        true,
      ],
      [
        false,
      ],
    ]);
  });

  it('turns off with a press while the game is running fast', () => {
    const { onSpeed, button, press } = bar(true);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    press(120);
    expect(onSpeed.mock.calls).toEqual([
      [
        false,
      ],
    ]);
  });

  it('switches with Enter or Space, once for a held key', () => {
    const { onSpeed, button } = bar(false);
    fireEvent.keyDown(button, {
      key: 'Enter',
    });
    fireEvent.keyDown(button, {
      key: 'Enter',
      repeat: true,
    });
    expect(onSpeed.mock.calls).toEqual([
      [
        true,
      ],
    ]);
  });
});
