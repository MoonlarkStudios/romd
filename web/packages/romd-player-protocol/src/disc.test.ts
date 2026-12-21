import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDiscCue, supportsDolphin } from './disc';

describe('disc cue sheets', () => {
  it('rebuilds a multi-file layout with anonymous paths and drops metadata', () => {
    const cue = parseDiscCue(
      [
        'REM FILE "ignore.bin" BINARY',
        'FILE "Original (Track 1).bin" BINARY',
        ' TRACK 01 MODE2/2352',
        '   INDEX 01 00:00:00',
        'file audio.BIN binary',
        ' TRACK 02 AUDIO',
        '   INDEX 00 00:00:00',
        '   INDEX 01 00:02:00',
        ' TRACK 03 AUDIO',
        '   INDEX 01 02:03:04',
      ].join('\r\n'),
    );
    expect(cue.files).toEqual([
      'Original (Track 1).bin',
      'audio.BIN',
    ]);
    expect(cue.sheet).toBe(
      'FILE "romd-track-1.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:00:00\nFILE "romd-track-2.bin" BINARY\nTRACK 02 AUDIO\nINDEX 00 00:00:00\nINDEX 01 00:02:00\nTRACK 03 AUDIO\nINDEX 01 02:03:04\n',
    );
  });

  it.each([
    '../escape.bin',
    'folder/track.bin',
    '..\\other.bin',
    '/bios.bin',
    'C:drive.bin',
    'https://example.org/t.bin',
    'track.wav',
    'bad"name.bin',
  ])('refuses non-sibling or unsupported track %s', (name) => {
    expect(() =>
      parseDiscCue(`FILE "${name}" BINARY\nTRACK 01 MODE1/2352\nINDEX 01 00:00:00`),
    ).toThrow();
  });

  const file = 'FILE "disc.bin" BINARY\n';
  const track = 'TRACK 01 MODE1/2352\n';
  const index = 'INDEX 01 00:00:00\n';
  it.each([
    file + track,
    file + index,
    `${file}TRACK 01 AUDIO\n${index}`,
    `${file + track + index + file}TRACK 02 AUDIO\n${index}`,
    `${file + track + index}CDTEXTFILE "other.bin"`,
    `${file + track + index}FILE "extra.bin" BINARY`,
  ])('rejects incomplete or ambiguous sheet %s', (sheet) => {
    expect(() => parseDiscCue(sheet)).toThrow();
  });
});

describe('CUE index ordering', () => {
  const start = 'FILE "data.bin" BINARY\nTRACK 01 MODE2/2352\nINDEX 01 00:02:00\n';
  it.each([
    'INDEX 02 00:01:74',
    'INDEX 00 00:03:00',
    'INDEX 03 00:04:00',
    'INDEX 02 00:03:00\nINDEX 02 00:04:00',
    'TRACK 02 AUDIO\nINDEX 01 00:02:00',
    'TRACK 02 AUDIO\nINDEX 00 00:01:00\nINDEX 01 00:03:00',
    'TRACK 02 AUDIO\nINDEX 00 00:03:00\nINDEX 01 00:03:00',
    'PREGAP 00:01:00',
    'POSTGAP 00:01:00\nINDEX 02 00:04:00',
  ])('rejects invalid timing %s', (tail) => {
    expect(() => parseDiscCue(start + tail)).toThrow();
  });
  it('keeps sector offsets increasing within a file and restarts them for another file', () => {
    const text = `${start}INDEX 02 00:02:74\nTRACK 02 AUDIO\nINDEX 01 00:03:00\nFILE "music.bin" BINARY\nTRACK 03 AUDIO\nPREGAP 00:02:00\nINDEX 01 00:00:00\nPOSTGAP 00:02:00`;
    expect(parseDiscCue(text).files).toEqual([
      'data.bin',
      'music.bin',
    ]);
  });
});

describe('Dolphin runtime support', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'crossOriginIsolated',
      false,
    ],
    [
      'HTMLCanvasElement',
      undefined,
    ],
    [
      'WebGL2RenderingContext',
      undefined,
    ],
    [
      'SharedArrayBuffer',
      undefined,
    ],
    [
      'DecompressionStream',
      undefined,
    ],
    [
      'WebAssembly',
      {},
    ],
    [
      'navigator',
      {},
    ],
  ] as const)('requires %s in the current browsing context', (api, unavailable) => {
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('SharedArrayBuffer', vi.fn());
    vi.stubGlobal('DecompressionStream', vi.fn());
    vi.stubGlobal('WebGL2RenderingContext', vi.fn());
    vi.stubGlobal(
      'HTMLCanvasElement',
      class {
        transferControlToOffscreen() {}
      },
    );
    vi.stubGlobal('WebAssembly', {
      Suspending: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      gpu: {},
    });
    expect(supportsDolphin()).toBe(true);
    vi.stubGlobal(api, unavailable);
    expect(supportsDolphin()).toBe(false);
  });
});
