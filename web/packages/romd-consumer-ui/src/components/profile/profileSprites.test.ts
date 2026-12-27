import { expect, it } from 'vitest';
import { spritePalette, spriteSize, sprites } from './profileSprites';

const builtIns = [
  'otter',
  'pilot',
  'pocket',
  'ghost',
  'cabinet',
  'joystick',
  'token',
  'cartridge',
  'mini',
  'moon',
  'ufo',
  'robot',
];

it.each(builtIns)('draws %s on the full pixel grid using the player palette', (name) => {
  const palette = spritePalette('#53b2c1');
  const rows = sprites[name];

  expect(rows).toHaveLength(spriteSize);
  for (const row of rows) expect(row).toHaveLength(spriteSize);

  const pixels = new Set(rows.join(''));
  expect(pixels).toContain('a');
  pixels.delete('.');
  for (const pixel of pixels) expect(palette[pixel]).toMatch(/^#[0-9a-f]{6}$/i);
});

it('keeps highlights and shadows in step with a custom accent', () => {
  const sky = spritePalette('#86B6C5');
  const custom = spritePalette('#b04167');
  expect(custom.a).toBe('#b04167');
  expect(custom.h).not.toBe(sky.h);
  expect(custom.s).not.toBe(sky.s);
  expect(custom.b).not.toBe(sky.b);
  expect(custom.k).toBe(sky.k);
});
