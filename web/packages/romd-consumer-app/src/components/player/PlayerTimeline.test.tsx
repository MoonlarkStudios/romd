import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { PlayerTimeline } from './PlayerTimeline';

describe('PlayerTimeline', () => {
  const image = new Blob(
    [
      'png',
    ],
    {
      type: 'image/png',
    },
  );
  // Three moments, with recording easing off between the first two.
  const moments = [
    10000,
    4000,
    2000,
  ].map((agoMs) => ({
    agoMs,
    image,
  }));

  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
    Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture');
  });

  function open() {
    const onFinish = vi.fn();
    const { container } = render(
      <PlayerTimeline
        moments={moments}
        busy={false}
        active
        onFinish={onFinish}
      />,
    );
    const rail = screen.getByRole('slider', {
      name: 'Recent gameplay',
    });
    const recorded = container.querySelector('[data-recorded]');
    if (!(recorded instanceof HTMLElement)) throw new Error('No filmstrip');
    // Ten seconds of recording across 1000 px, starting 100 px in.
    recorded.getBoundingClientRect = () => new DOMRect(100, 0, 1000, 60);
    return {
      onFinish,
      rail,
      cells: Array.from(recorded.children),
    };
  }

  it('lays each moment out for as long as it lasted and starts at now', () => {
    const { rail, cells } = open();
    expect(rail).toHaveAttribute('aria-valuetext', 'Now');
    expect(cells.map((cell) => (cell as HTMLElement).style.flexGrow)).toEqual([
      '6000',
      '2000',
      '2000',
    ]);
    expect(cells.some((cell) => cell.hasAttribute('data-discarded'))).toBe(false);
  });

  it('selects the moment whose frame is under the pointer and marks what a rewind would discard', () => {
    const { rail, cells, onFinish } = open();
    fireEvent.pointerDown(rail, {
      button: 0,
      clientX: 400,
    });
    expect(rail).toHaveAttribute('aria-valuetext', '10 seconds ago, moment 1 of 3');
    expect(cells[0]).toHaveAttribute('data-selected');
    expect(cells[1]).toHaveAttribute('data-discarded');
    expect(cells[2]).toHaveAttribute('data-discarded');
    fireEvent.pointerMove(rail, {
      clientX: 750,
    });
    expect(rail).toHaveAttribute('aria-valuetext', '4 seconds ago, moment 2 of 3');
    // Past the recording is the live frame.
    fireEvent.pointerMove(rail, {
      clientX: 1150,
    });
    expect(rail).toHaveAttribute('aria-valuetext', 'Now');
    fireEvent.keyDown(rail, {
      key: 'Home',
    });
    fireEvent.keyDown(rail, {
      key: 'Enter',
    });
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(0);
  });
});
