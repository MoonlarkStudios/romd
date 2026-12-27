import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfileAvatarArt, ProfilePortrait } from './ProfileArt';
import { sceneHeight, sceneWidth } from './profileLandscape';
import { spritePalette, spriteSize, sprites } from './profileSprites';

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

function recordSpritePixels() {
  const pixels: string[] = [];
  const context = {
    fillStyle: '',
    clearRect: vi.fn(),
    fillRect: (x: number, y: number) => pixels.push(`${x},${y},${context.fillStyle}`),
  };
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  return pixels;
}

function expectedPixels(name: string, color: string) {
  const palette = spritePalette(color);
  return sprites[name].flatMap((row, y) =>
    [
      ...row,
    ].flatMap((pixel, x) =>
      pixel === '.'
        ? []
        : [
            `${x},${y},${palette[pixel]}`,
          ],
    ),
  );
}

it.each([
  [
    'ghost',
    'ghost',
  ],
  [
    'constructor',
    'otter',
  ],
  [
    null,
    'otter',
  ],
])('draws the %s avatar with the %s sprite', (builtInKey, sprite) => {
  const pixels = recordSpritePixels();
  const { container } = render(
    <ProfileAvatarArt
      color="#88C9B9"
      art={{
        builtInKey,
        assetHash: null,
      }}
    />,
  );
  expect(container.querySelector('canvas')?.width).toBe(spriteSize);
  expect(pixels).toEqual(expectedPixels(sprite, '#88C9B9'));
});

it('replaces an uploaded avatar that fails to load and tries the next upload', () => {
  const pixels = recordSpritePixels();
  const avatar = (assetHash: string) => (
    <ProfileAvatarArt
      color="#88C9B9"
      art={{
        builtInKey: null,
        assetHash,
      }}
    />
  );
  const { container, rerender } = render(avatar('missing'));
  const image = container.querySelector('img');
  expect(image).toHaveAttribute('src', '/api/assets/missing');
  expect(container.querySelector('canvas')).toBeNull();

  if (image) fireEvent.error(image);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('canvas')).toBeInTheDocument();
  expect(pixels).toEqual(expectedPixels('otter', '#88C9B9'));

  rerender(avatar('replacement'));
  expect(container.querySelector('img')).toHaveAttribute('src', '/api/assets/replacement');
  expect(container.querySelector('canvas')).toBeNull();
});
