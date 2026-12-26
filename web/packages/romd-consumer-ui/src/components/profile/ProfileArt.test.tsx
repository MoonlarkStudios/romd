import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfilePortrait } from './ProfileArt';
import { sceneHeight, sceneWidth } from './profileLandscape';

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  'marquee',
  'stars',
  'cartridge',
  'dot-matrix',
  'grid',
  'afterglow',
])('keeps the published %s backdrop on the landscape grid', (builtInKey) => {
  const { container } = render(
    <ProfilePortrait
      color="#88C9B9"
      backdrop={{
        builtInKey,
        assetHash: null,
      }}
    />,
  );
  const canvas = container.querySelector('canvas');
  expect(canvas?.width).toBe(sceneWidth);
  expect(canvas?.height).toBe(sceneHeight);
});

it('gives uploads and local previews precedence over built-in artwork', () => {
  const backdrop = {
    builtInKey: 'marquee',
    assetHash: 'saved',
  };
  const { container, rerender } = render(
    <ProfilePortrait
      color="#88C9B9"
      backdrop={backdrop}
    />,
  );
  expect(container.querySelector('canvas')).toBeNull();
  expect(container.querySelector('img')).toHaveAttribute('src', '/api/assets/saved');

  rerender(
    <ProfilePortrait
      color="#88C9B9"
      backdrop={backdrop}
      backdropPreviewUrl="blob:preview"
    />,
  );
  expect(container.querySelector('canvas')).toBeNull();
  expect(container.querySelector('img')).toHaveAttribute('src', 'blob:preview');
});

it('leaves the default portrait background in place for unknown catalog keys', () => {
  const { container } = render(
    <ProfilePortrait
      color="#88C9B9"
      backdrop={{
        builtInKey: 'constructor',
        assetHash: null,
      }}
    />,
  );
  expect(container.querySelector('canvas, img')).toBeNull();
});
