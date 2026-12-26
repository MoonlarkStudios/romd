import { mix } from './profileColors';
import { paintLandscape } from './profileLandscape';

export type BackdropPainter = (ctx: CanvasRenderingContext2D, accent: string) => void;

// Keep the published keys and the same 192 × 144 artwork in every preview.
const painters: Record<string, BackdropPainter> = {
  marquee: paintMarquee,
  cartridge: paintCartridge,
  'dot-matrix': paintDotMatrix,
  stars: (ctx, accent) => paintLandscape(ctx, 'stars', accent),
  grid: (ctx, accent) => paintLandscape(ctx, 'grid', accent),
  afterglow: (ctx, accent) => paintLandscape(ctx, 'afterglow', accent),
};

export function backdropPainter(key: string | null | undefined) {
  return key && Object.hasOwn(painters, key) ? painters[key] : undefined;
}

function brush(ctx: CanvasRenderingContext2D) {
  return (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
}

const ink = '#15132d';
function palette(accent: string) {
  return {
    dark: mix(ink, accent, 0.2),
    mid: mix(ink, accent, 0.52),
    glow: mix(accent, '#fff4cb', 0.56),
  };
}

function paintMarquee(ctx: CanvasRenderingContext2D, accent: string) {
  const box = brush(ctx);
  const { dark, mid, glow } = palette(accent);
  function pair(x: number, y: number, w: number, h: number, color: string) {
    box(x, y, w, h, color);
    box(192 - x - w, y, w, h, color);
  }
  function sparkle(x: number, y: number, color: string, size = 2) {
    box(x - size, y, 2 * size + 1, 1, color);
    box(x, y - size, 1, 2 * size + 1, color);
    box(x, y, 1, 1, '#fff4cf');
  }

  const gold = '#ffb352';
  const bulb = '#fff1a4';
  const brass = '#b85a45';
  box(0, 0, 192, 144, ink);
  const spotlight = mix(ink, accent, 0.28);
  for (let y = 0; y < 115; y++) {
    const beam = 20 + Math.floor(y / 2);
    box(96 - beam, y, beam * 2, 1, dark);
    if (y > 22) {
      const width = Math.floor((y - 22) / 3);
      box(96 - width, y, width * 2, 1, spotlight);
    }
  }
  // Theatre floor.
  box(0, 115, 192, 29, ink);
  box(0, 116, 192, 3, mid);
  box(0, 119, 192, 2, dark);
  const widths = [
    46,
    56,
    62,
    54,
    36,
  ];
  for (const [i, w] of widths.entries()) {
    box(96 - w, 115 + i * 2, w * 2, 2, mid);
  }
  box(46, 117, 100, 2, accent);
  box(0, 129, 192, 2, brass);
  box(0, 131, 192, 1, gold);
  // Pulled-back velvet drapes.
  for (let y = 0; y < 125; y++) {
    const hem = y <= 79 ? 26 + Math.floor((79 - y) ** 2 / 170) : 26 + Math.floor((y - 79) / 4);
    pair(0, y, hem, 1, ink);
    pair(0, y, hem - 2, 1, mid);
    pair(0, y, hem - 5, 1, accent);
    pair(0, y, Math.floor(hem * 0.71), 1, mid);
    pair(0, y, Math.floor(hem * 0.57), 1, dark);
    pair(0, y, Math.floor(hem * 0.47), 1, mid);
    pair(0, y, Math.floor(hem * 0.36), 1, dark);
  }
  pair(8, 78, 20, 6, brass);
  pair(8, 78, 20, 3, gold);
  pair(24, 82, 2, 10, gold);
  pair(23, 90, 4, 6, gold);
  // Top valance and rows of bulbs.
  for (let x = 0; x < 192; x++) {
    const a = (x % 32) - 16;
    const bottom = 22 - Math.floor((a * a) / 30);
    box(x, 0, 1, bottom, brass);
    box(x, 0, 1, bottom - 2, gold);
    box(x, 0, 1, bottom - 3, mid);
    box(x, 0, 1, bottom - 6, dark);
  }
  box(0, 0, 192, 10, ink);
  box(0, 10, 192, 1, brass);
  pair(0, 0, 10, 144, ink);
  pair(10, 0, 1, 144, brass);
  function lamp(x: number, y: number) {
    box(x - 2, y - 1, 5, 3, brass);
    box(x - 1, y - 2, 3, 5, brass);
    box(x - 1, y - 1, 3, 3, bulb);
    box(x - 1, y - 1, 2, 1, '#fffbdc');
  }
  for (let y = 7; y < 144; y += 10) {
    lamp(5, y);
    lamp(186, y);
  }
  for (let x = 15; x < 186; x += 10) {
    lamp(x, 5);
    lamp(x, 137);
  }
  sparkle(48, 54, glow, 3);
  sparkle(39, 69, accent);
  sparkle(151, 61, glow, 3);
  sparkle(141, 42, accent);
}

function paintCartridge(ctx: CanvasRenderingContext2D, accent: string) {
  const box = brush(ctx);
  const { dark, mid, glow } = palette(accent);
  const plum = '#312142',
    red = '#f26258',
    coral = '#ff9663',
    yellow = '#ffda7e';
  box(0, 0, 192, 144, ink);
  // Stepped print stripes from a racing cartridge label.
  for (let x = 0; x < 192; x += 2) {
    const top = 100 - x / 2;
    box(x, top - 26, 2, 4, mid);
    box(x, top - 18, 2, 8, accent);
    box(x, top - 10, 2, 5, glow);
    box(x, top - 5, 2, 5, yellow);
    box(x, top, 2, 8, coral);
    box(x, top + 8, 2, 12, red);
    box(x, top + 20, 2, 16, plum);
    if (x > 96) {
      box(x, top + 36, 2, 5, red);
      box(x, top + 46, 2, 3, coral);
      box(x, top + 54, 2, 2, yellow);
    }
  }
  // Wide central ink shape keeps the label legible behind the player.
  for (let y = 0; y < 144; y++) {
    const dx = Math.floor((y - 72) / 2);
    box(51 - dx, y, 90, 1, ink);
    box(56 - dx, y, 80, 1, dark);
  }
  // Racing chevrons.
  for (const [x, y] of [
    [
      11,
      33,
    ],
    [
      147,
      96,
    ],
  ]) {
    for (let i = 0; i < 16; i += 2) {
      const dx = i <= 6 ? i : 14 - i;
      box(x + dx, y + i, 7, 2, mid);
      box(x + dx + 11, y + i, 7, 2, accent);
      box(x + dx + 22, y + i, 7, 2, glow);
    }
  }
  box(0, 0, 192, 14, ink);
  box(0, 130, 192, 14, ink);
  for (let x = 0; x < 192; x += 12) {
    box(x, 0, 6, 6, mid);
    box(x + 6, 6, 6, 6, mid);
    box(x, 132, 6, 6, mid);
    box(x + 6, 138, 6, 6, mid);
  }
}

function paintDotMatrix(ctx: CanvasRenderingContext2D, accent: string) {
  const box = brush(ctx);
  const paper = mix('#eff6b9', accent, 0.26);
  const moss = mix('#8baa67', accent, 0.43);
  const forest = mix('#335e4c', accent, 0.19);
  const deep = mix('#102d32', accent, 0.09);
  box(0, 0, 192, 144, paper);
  function cloud(x: number, y: number) {
    box(x, y, 28, 2, moss);
    box(x + 4, y - 3, 20, 3, moss);
    box(x + 8, y - 6, 8, 3, moss);
    box(x + 10, y - 8, 4, 2, moss);
    box(x + 32, y, 5, 2, moss);
  }
  cloud(10, 47);
  cloud(133, 35);
  cloud(166, 61);
  function hill(x: number, y: number, w: number, h: number, color: string) {
    for (let i = -w; i <= w; i++) {
      const top = y - h + Math.floor(h * (i / w) ** 2);
      box(x + i, top, 1, y - top, color);
    }
  }
  hill(7, 110, 52, 41, moss);
  hill(55, 110, 38, 22, moss);
  hill(90, 110, 31, 16, moss);
  hill(131, 110, 53, 32, moss);
  hill(177, 110, 35, 39, moss);
  hill(22, 114, 42, 27, forest);
  hill(147, 114, 62, 16, forest);
  hill(183, 114, 38, 31, forest);
  box(0, 108, 192, 36, deep);
  function tree(x: number, y: number, size: number) {
    box(x - size, y - 13 * size, 2 * size, 14 * size, deep);
    for (let i = 0; i < 3; i++) {
      const top = y - 16 * size + i * 4 * size;
      for (let j = 0; j < 5; j++) {
        const width = 2 * (i + j) + 1;
        box(x - (i + j) * size, top + j * size, width * size, size, deep);
      }
    }
  }
  tree(11, 109, 3);
  tree(33, 110, 2);
  tree(51, 110, 1);
  tree(152, 109, 2);
  tree(176, 108, 3);
  tree(191, 110, 2);
  box(0, 114, 192, 4, moss);
  box(0, 118, 192, 2, forest);
  for (let x = 0; x < 192; x += 12) {
    box(x, 120, 6, 2, forest);
    box(x + 4, 126, 3, 2, forest);
  }
  for (const [x, y] of [
    [
      34,
      68,
    ],
    [
      43,
      63,
    ],
    [
      152,
      54,
    ],
  ]) {
    box(x, y, 3, 1, forest);
    box(x + 3, y + 1, 2, 1, forest);
    box(x + 5, y, 3, 1, forest);
  }
}
