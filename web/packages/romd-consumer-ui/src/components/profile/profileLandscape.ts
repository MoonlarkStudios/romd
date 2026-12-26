import { mix } from './profileColors';

// Draw at the sprite's resolution. Keep the scene deterministic when the
// preview is resized, recolored or shown in the menu and admin catalog.
export const sceneWidth = 192;
export const sceneHeight = 144;

export function paintLandscape(
  ctx: CanvasRenderingContext2D,
  scene: 'grid' | 'afterglow' | 'stars',
  accent: string,
) {
  let seed = 555;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const ink = '#111322';
  const light = '#fff4d8';
  const dusk = mix(ink, accent, 0.49);
  const glow = mix(accent, light, 0.54);
  const sunset = scene === 'afterglow';
  const horizon = sunset ? '#ff9966' : mix(accent, '#fba5b5', 0.44);

  function rect(x: number, y: number, w: number, h: number, color: string | CanvasGradient) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }
  const sky = ctx.createLinearGradient(0, 0, 0, sceneHeight);
  sky.addColorStop(0, mix(ink, dusk, 0.23));
  sky.addColorStop(0.36, sunset ? mix(dusk, horizon, 0.36) : dusk);
  sky.addColorStop(0.59, mix(dusk, horizon, sunset ? 0.93 : 0.81));
  sky.addColorStop(0.69, glow);
  sky.addColorStop(1, ink);
  rect(0, 0, sceneWidth, sceneHeight, sky);
  for (let i = 0; i < 136; i++) {
    const x = random() * sceneWidth;
    const y = random() * 92;
    const color = mix(dusk, light, random() * 0.8);
    if ((!sunset || y < 28) && (x > 44 || y > 23)) rect(x, y, 1, 1, color);
  }
  if (sunset) {
    // Keep the sunset visible beside a full-size portrait.
    const radius = 30;
    for (let y = -radius; y <= radius; y++) {
      if (y > 5 && y % 6 < Math.ceil((y - 4) / 12)) continue;
      const half = Math.round(Math.sqrt(radius ** 2 - y * y));
      rect(
        151 - half,
        63 + y,
        half * 2 + 1,
        1,
        mix('#ffe698', '#f58168', (y + radius) / (2 * radius)),
      );
    }
    const cloud = mix(horizon, light, 0.32);
    rect(0, 48, 32, 2, cloud);
    rect(12, 46, 33, 2, cloud);
    rect(30, 44, 9, 2, cloud);
    rect(7, 61, 19, 2, cloud);
    rect(36, 61, 20, 2, cloud);
    rect(147, 55, 34, 2, cloud);
    rect(172, 53, 20, 2, cloud);
    rect(167, 70, 25, 2, cloud);
  } else {
    for (const [x, y, r] of [
      [
        14,
        39,
        1,
      ],
      [
        50,
        18,
        2,
      ],
      [
        62,
        34,
        1,
      ],
      [
        117,
        15,
        1,
      ],
      [
        149,
        51,
        2,
      ],
      [
        179,
        33,
        1,
      ],
      [
        45,
        59,
        1,
      ],
      [
        11,
        7,
        1,
      ],
      [
        166,
        67,
        1,
      ],
      [
        81,
        22,
        1,
      ],
      [
        48,
        32,
        1,
      ],
    ]) {
      rect(x - r, y, r * 2 + 1, 1, glow);
      rect(x, y - r, 1, r * 2 + 1, glow);
      rect(x, y, 1, 1, light);
    }
    for (const [x, y, length] of [
      [
        135,
        31,
        23,
      ],
      [
        23,
        58,
        12,
      ],
    ]) {
      for (let i = 0; i < length; i++)
        rect(x + i, y - Math.floor(i / 2), 1, 1, mix(glow, dusk, i / length));
    }
  }
  if (scene === 'grid') {
    for (let x = 0; x < sceneWidth; ) {
      const y = 56 + random() * 37;
      const width = Math.round(4 + random() * 12);
      rect(x, y, width, 99 - y, ink);
      if (random() < 0.3) rect(x + 3, y - 6, 1, 8, ink);
      for (let j = 2; j < width - 1; j += 3) {
        for (let i = y + 2; i < 94; i += 4) {
          if (random() < 0.5) rect(x + j, i, 1, 2, random() < 0.2 ? light : accent);
        }
      }
      x += width;
    }
    // Span each pair of scanlines to keep steep perspective lines connected.
    const near = mix(ink, accent, 0.37);
    const far = mix(ink, accent, 0.8);
    rect(0, 99, sceneWidth, 45, ink);
    rect(0, 99, sceneWidth, 4, near);
    rect(0, 99, sceneWidth, 1, accent);
    for (let y = 0; y < 41; y++) {
      const line = mix(far, near, y / 40);
      for (let i = -10; i <= 10; i++) {
        const here = 96 + Math.round(i * (15 + y * 0.86));
        const next = 96 + Math.round(i * (15 + (y + 1) * 0.86));
        rect(Math.min(here, next), 103 + y, Math.max(1, Math.abs(next - here)), 1, line);
      }
    }
    for (const y of [
      103,
      109,
      117,
      128,
      142,
    ])
      rect(0, y, sceneWidth, 1, mix(far, near, (y - 103) / 54));

    return;
  }

  function ridge(base: number, height: number, phase: number, color: string) {
    let drift = 0;
    for (let x = 0; x < sceneWidth; x++) {
      drift = drift * 0.86 + (random() - 0.5) * 2;
      const y =
        base +
        height *
          (0.36 * Math.sin(x * 0.155 + phase) +
            0.62 * Math.sin(x * 0.06 + phase) +
            0.19 * Math.cos(x * 0.31)) +
        drift;
      rect(x, y, 1, sceneHeight - y, color);
    }
  }
  ridge(86, 9, 1, mix(dusk, horizon, 0.42));
  ridge(91, 9, 3, dusk);
  ridge(97, 5, 5, mix(dusk, ink, 0.42));

  // Lake reflections narrow towards the foreground.
  for (let y = 0; y < 40; y++) {
    const color = mix(mix(dusk, horizon, 0.5), mix(dusk, ink, 0.62), y / 40);
    rect(0, 104 + y, sceneWidth, 1, color);
    for (let i = 0; i < 9; i++)
      rect(random() * sceneWidth, 104 + y, random() * 14, 1, mix(color, accent, random() * 0.5));
    rect(
      (sunset ? 120 : 96) - (random() - 0.1) * (46 - y),
      104 + y,
      3 + random() * (36 - y * 0.7),
      1,
      mix(color, glow, random() * 0.85),
    );
  }
  function pine(x: number, y: number, height: number, color: string) {
    rect(x, y - height, 1, height, color);
    for (let i = 2; i < height - 1; i++) {
      const radius = Math.round(i * 0.19 * (0.6 + (0.4 * (i % 5)) / 5) + random() * 0.85);
      rect(x - radius, y - height + i, 2 * radius + 1, 1, color);
    }
  }
  for (const side of [
    0,
    1,
  ]) {
    const column = (x: number) => (side ? sceneWidth - 1 - x : x);
    const distant = mix(ink, dusk, 0.38);
    for (let x = 0; x < 71; x++) {
      const y = 95 + x * 0.26 + Math.sin(x * 0.18 + side) + 2 * side;
      rect(column(x), y, 1, 6, distant);
      if (random() < 0.6) pine(column(x), y, Math.floor(random() * 13 * (1 - x / 71)) + 2, distant);
    }
    for (let x = 0; x < 80; x++) {
      const y = 110 + x * 0.34 + Math.sin(x * 0.13 + side) * 3 + 5 * side;
      rect(column(x), y, 1, 40, ink);
      if (random() < 0.32)
        pine(column(x), y + 1, Math.round(random() * 20 * (1 - x / 81)) + 5, ink);
    }
    for (const [x, y, height] of [
      [
        2,
        124,
        54,
      ],
      [
        11,
        127,
        46,
      ],
      [
        19,
        129,
        54,
      ],
      [
        30,
        134,
        31,
      ],
      [
        41,
        139,
        22,
      ],
      [
        49,
        140,
        30,
      ],
      [
        55,
        145,
        12,
      ],
    ]) {
      pine(column(x), y, height + Math.round(9 * random() - 4), ink);
    }
  }
}
