import { describe, expect, it } from 'vitest';
import { previewSize } from './timelinePreview';

describe('timeline preview size', () => {
  it('keeps the canvas shape and stops at the rows the core can fill', () => {
    expect(previewSize(1920, 1080, 448)).toEqual({
      width: 796,
      height: 448,
    });
  });

  it('never scales a small canvas up', () => {
    expect(previewSize(320, 240, 480)).toEqual({
      width: 320,
      height: 240,
    });
  });

  it('bounds a large canvas when the core reports no size', () => {
    expect(previewSize(3840, 2160)).toEqual({
      width: 960,
      height: 540,
    });
    expect(previewSize(3840, 2160, 0)).toEqual({
      width: 960,
      height: 540,
    });
  });
});
