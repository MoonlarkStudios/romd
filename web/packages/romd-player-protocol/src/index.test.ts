import { describe, expect, it } from 'vitest';
import {
  DISC_LIMITS,
  isPlayerProtocolVersion,
  PLAYER_EVENT_NAMES,
  PLAYER_PROTOCOL_LIMITS,
  PLAYER_PROTOCOL_VERSION,
  parseParentToPlayerMessage,
  parsePlayerInitMessage,
  parsePlayerToParentMessage,
} from './index';

const validSha256 = 'a'.repeat(64);

function validLoadMessage() {
  return {
    type: 'load',
    core: 'snes9x',
    displayName: 'Super Metroid',
    contentSha256: validSha256,
    saveId: 'b'.repeat(64),
    relativePath: 'Super Metroid.sfc',
    rom: new Blob([
      'rom',
    ]),
  } as const;
}

function validHelloMessage() {
  return {
    type: 'hello',
    protocol: PLAYER_PROTOCOL_VERSION,
    emulatorJs: {
      version: '4.2.3',
      source: 'cdn',
    },
    cores: [
      'fceumm',
      'snes9x',
    ],
  } as const;
}

class SizedBlob extends Blob {
  readonly #size: number;

  constructor(size: number) {
    super();
    this.#size = size;
  }

  override get size(): number {
    return this.#size;
  }
}

describe('parsePlayerInitMessage', () => {
  it('parses a valid v2 init message', () => {
    expect(
      parsePlayerInitMessage({
        type: 'init',
        protocol: PLAYER_PROTOCOL_VERSION,
      }),
    ).toEqual({
      type: 'init',
      protocol: PLAYER_PROTOCOL_VERSION,
    });
  });

  it.each([
    null,
    [],
    {},
    {
      type: 'load',
      protocol: PLAYER_PROTOCOL_VERSION,
    },
    {
      type: 'init',
    },
    {
      type: 'init',
      protocol: 1,
    },
    {
      type: 'init',
      protocol: '1',
    },
  ])('rejects malformed or version-mismatched init input: %j', (value) => {
    expect(parsePlayerInitMessage(value)).toBeNull();
  });
});

describe('parseParentToPlayerMessage', () => {
  it.each([
    undefined,
    null,
    '',
    'A'.repeat(64),
    'b'.repeat(63),
    '../shared',
  ])('rejects a missing or invalid account save identity: %j', (saveId) => {
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        saveId,
      }),
    ).toBeNull();
  });

  it('requires an explicit opt-in to launch navigation events', () => {
    const load = validLoadMessage();
    expect(parseParentToPlayerMessage(load)).not.toHaveProperty('launchNavigation');
    const enabled = {
      ...load,
      launchNavigation: true,
    };
    expect(parseParentToPlayerMessage(enabled)).toEqual(enabled);
    expect(
      parseParentToPlayerMessage({
        ...load,
        launchNavigation: 'true',
      }),
    ).toBeNull();
  });

  it('accepts only a single 8 KiB BIOS blob for Gearcoleco', () => {
    const bios = new Blob([
      new Uint8Array(8192),
    ]);
    const load = {
      ...validLoadMessage(),
      core: 'gearcoleco',
      relativePath: 'Test.col',
      bios,
    };
    expect(parseParentToPlayerMessage(load)).toEqual(load);
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        bios,
      }),
    ).toBeNull();
    for (const invalid of [
      null,
      '/delivery/bios/token',
      {
        size: 8192,
      },
      new SizedBlob(8191),
      new SizedBlob(8193),
    ]) {
      expect(
        parseParentToPlayerMessage({
          ...load,
          bios: invalid,
        }),
      ).toBeNull();
    }
  });

  it('parses every valid parent-to-player union member', () => {
    const load = validLoadMessage();

    expect(parseParentToPlayerMessage(load)).toEqual(load);
    expect(
      parseParentToPlayerMessage({
        type: 'shutdown',
      }),
    ).toEqual({
      type: 'shutdown',
    });
  });

  it.each([
    [
      'core',
      '',
    ],
    [
      'core',
      'c'.repeat(PLAYER_PROTOCOL_LIMITS.coreLength + 1),
    ],
    [
      'core',
      123,
    ],
    [
      'displayName',
      '',
    ],
    [
      'displayName',
      'd'.repeat(PLAYER_PROTOCOL_LIMITS.displayNameLength + 1),
    ],
    [
      'displayName',
      null,
    ],
    [
      'relativePath',
      '',
    ],
    [
      'relativePath',
      'p'.repeat(PLAYER_PROTOCOL_LIMITS.relativePathLength + 1),
    ],
    [
      'relativePath',
      {},
    ],
  ])('rejects a malformed %s string', (field, value) => {
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        [field]: value,
      }),
    ).toBeNull();
  });

  it.each([
    '',
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    'g'.repeat(64),
    123,
    null,
  ])('rejects a malformed SHA-256 hash: %j', (contentSha256) => {
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        contentSha256,
      }),
    ).toBeNull();
  });

  it.each([
    null,
    {},
    new ArrayBuffer(1),
    new Uint8Array(1),
    'rom',
  ])('rejects a non-Blob ROM: %j', (rom) => {
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        rom,
      }),
    ).toBeNull();
  });

  it('accepts a ROM at the 64 MiB ceiling and rejects one byte over it', () => {
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        rom: new SizedBlob(PLAYER_PROTOCOL_LIMITS.romBytes),
      }),
    ).not.toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        rom: new SizedBlob(PLAYER_PROTOCOL_LIMITS.romBytes + 1),
      }),
    ).toBeNull();
  });

  it.each([
    null,
    [],
    {},
    {
      type: 123,
    },
    {
      type: 'unknown',
    },
    {
      ...validLoadMessage(),
      type: 'shutdown-now',
    },
  ])('rejects malformed or unknown messages: %j', (value) => {
    expect(parseParentToPlayerMessage(value)).toBeNull();
  });
});

describe('parsePlayerToParentMessage', () => {
  it('parses valid hello variants and copies the cores array', () => {
    const cdnHello = validHelloMessage();
    const parsedCdnHello = parsePlayerToParentMessage(cdnHello);

    expect(parsedCdnHello).toEqual(cdnHello);
    expect(parsedCdnHello).not.toBe(cdnHello);
    if (parsedCdnHello?.type === 'hello') {
      expect(parsedCdnHello.cores).not.toBe(cdnHello.cores);
    }

    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        emulatorJs: {
          version: '4.2.3',
          source: 'bundled',
        },
      }),
    ).toEqual({
      ...validHelloMessage(),
      emulatorJs: {
        version: '4.2.3',
        source: 'bundled',
      },
    });
  });

  it('rejects hello protocol-version mismatches', () => {
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        protocol: 1,
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        protocol: '1',
      }),
    ).toBeNull();
  });

  it.each([
    undefined,
    null,
    {},
    {
      version: '4.2.3',
    },
    {
      version: '',
      source: 'cdn',
    },
    {
      version: 'v'.repeat(PLAYER_PROTOCOL_LIMITS.versionLength + 1),
      source: 'cdn',
    },
    {
      version: 423,
      source: 'cdn',
    },
    {
      version: '4.2.3',
      source: 'latest',
    },
  ])('rejects malformed EmulatorJS metadata: %j', (emulatorJs) => {
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        emulatorJs,
      }),
    ).toBeNull();
  });

  it.each([
    [],
    [
      'snes9x',
      'snes9x',
    ],
    Array.from(
      {
        length: PLAYER_PROTOCOL_LIMITS.coreCount + 1,
      },
      (_, index) => `core-${index}`,
    ),
    [
      '',
    ],
    [
      'c'.repeat(PLAYER_PROTOCOL_LIMITS.coreLength + 1),
    ],
    [
      'snes9x',
      123,
    ],
    'snes9x',
  ])('rejects an invalid core list: %j', (cores) => {
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        cores,
      }),
    ).toBeNull();
  });

  it('accepts the maximum advertised core count', () => {
    const cores = Array.from(
      {
        length: PLAYER_PROTOCOL_LIMITS.coreCount,
      },
      (_, index) => `core-${index}`,
    );

    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        cores,
      }),
    ).toMatchObject({
      cores,
    });
  });

  it.each(
    PLAYER_EVENT_NAMES.filter((event) => event !== 'error'),
  )('parses the valid %s lifecycle event', (event) => {
    expect(
      parsePlayerToParentMessage({
        type: 'event',
        event,
      }),
    ).toEqual({
      type: 'event',
      event,
    });
  });

  it('parses the valid error event', () => {
    expect(
      parsePlayerToParentMessage({
        type: 'event',
        event: 'error',
        code: 'asset-load-failed',
        message: 'The EmulatorJS loader timed out.',
      }),
    ).toEqual({
      type: 'event',
      event: 'error',
      code: 'asset-load-failed',
      message: 'The EmulatorJS loader timed out.',
    });
  });

  it.each([
    'loaded',
    'start',
    'save',
    'game-ended',
    '',
    123,
    null,
  ])('rejects an unknown event name: %j', (event) => {
    expect(
      parsePlayerToParentMessage({
        type: 'event',
        event,
      }),
    ).toBeNull();
  });

  it.each([
    [
      'code',
      '',
    ],
    [
      'code',
      'c'.repeat(PLAYER_PROTOCOL_LIMITS.errorCodeLength + 1),
    ],
    [
      'code',
      123,
    ],
    [
      'message',
      '',
    ],
    [
      'message',
      'm'.repeat(PLAYER_PROTOCOL_LIMITS.errorMessageLength + 1),
    ],
    [
      'message',
      null,
    ],
  ])('rejects a malformed error %s string', (field, value) => {
    expect(
      parsePlayerToParentMessage({
        type: 'event',
        event: 'error',
        code: 'failed',
        message: 'Failed.',
        [field]: value,
      }),
    ).toBeNull();
  });

  it.each([
    null,
    [],
    {},
    {
      type: 123,
    },
    {
      type: 'unknown',
    },
  ])('rejects malformed or unknown messages: %j', (value) => {
    expect(parsePlayerToParentMessage(value)).toBeNull();
  });
});

describe('isPlayerProtocolVersion', () => {
  it('accepts only protocol version 2', () => {
    expect(isPlayerProtocolVersion(PLAYER_PROTOCOL_VERSION)).toBe(true);

    for (const value of [
      0,
      1,
      '1',
      null,
      undefined,
      {},
    ]) {
      expect(isPlayerProtocolVersion(value)).toBe(false);
    }
  });
});

describe('optional session controls', () => {
  it.each([
    'pause',
    'resume',
    'open-controls',
    'close-controls',
  ])('accepts %s', (action) => {
    expect(
      parseParentToPlayerMessage({
        type: 'control',
        action,
      }),
    ).toEqual({
      type: 'control',
      action,
    });
  });
  it('rejects unknown commands and malformed capabilities', () => {
    expect(
      parseParentToPlayerMessage({
        type: 'control',
        action: 'restart',
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        features: [
          123,
        ],
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...validHelloMessage(),
        features: [
          'session-controls',
        ],
      }),
    ).toMatchObject({
      features: [
        'session-controls',
      ],
    });
    expect(parsePlayerToParentMessage(validHelloMessage())).not.toHaveProperty('features');
  });
});

describe('optional session shell', () => {
  it('accepts the shell opt-in', () => {
    expect(
      parseParentToPlayerMessage({
        type: 'enable-shell',
      }),
    ).toEqual({
      type: 'enable-shell',
    });
  });

  it.each([
    'play',
    'menu',
    'panel',
  ] as const)('accepts the %s shell mode and drops unknown fields', (mode) => {
    expect(
      parseParentToPlayerMessage({
        type: 'shell',
        mode,
        cursorHidden: true,
        extra: 'ignored',
      }),
    ).toEqual({
      type: 'shell',
      mode,
      cursorHidden: true,
    });
  });

  it.each([
    {
      type: 'shell',
      mode: 'paused',
      cursorHidden: false,
    },
    {
      type: 'shell',
      mode: 'menu',
    },
    {
      type: 'shell',
      mode: 'menu',
      cursorHidden: 'true',
    },
    {
      type: 'shell',
      cursorHidden: false,
    },
  ])('rejects a malformed shell message: %j', (value) => {
    expect(parseParentToPlayerMessage(value)).toBeNull();
  });

  it.each([
    'shell-ready',
    'shell-unavailable',
    'menu-requested',
    'activity',
    'controls-closed',
  ] as const)('parses the payload-free %s event', (event) => {
    expect(PLAYER_EVENT_NAMES).toContain(event);
    expect(
      parsePlayerToParentMessage({
        type: 'event',
        event,
        source: 'ignored',
      }),
    ).toEqual({
      type: 'event',
      event,
    });
  });
});

describe('optional session sound', () => {
  it('accepts the sound opt-in', () => {
    expect(
      parseParentToPlayerMessage({
        type: 'enable-sound',
      }),
    ).toEqual({
      type: 'enable-sound',
    });
  });

  it('accepts a volume and mute state in both directions and drops unknown fields', () => {
    const sound = {
      type: 'sound',
      volume: 0.35,
      muted: true,
    };
    expect(
      parseParentToPlayerMessage({
        ...sound,
        extra: 'ignored',
      }),
    ).toEqual(sound);
    expect(
      parsePlayerToParentMessage({
        ...sound,
        extra: 'ignored',
      }),
    ).toEqual(sound);
  });

  it.each([
    {
      type: 'sound',
      volume: 1.5,
      muted: false,
    },
    {
      type: 'sound',
      volume: -0.1,
      muted: false,
    },
    {
      type: 'sound',
      volume: Number.NaN,
      muted: false,
    },
    {
      type: 'sound',
      volume: '0.5',
      muted: false,
    },
    {
      type: 'sound',
      volume: 0.5,
    },
  ])('rejects a malformed sound message %#', (message) => {
    expect(parseParentToPlayerMessage(message)).toBeNull();
    expect(parsePlayerToParentMessage(message)).toBeNull();
  });
});

describe('optional session saves', () => {
  const gameSave = {
    exists: false,
    backupSavedAt: null,
  };
  const file = new Blob([
    'state',
  ]);

  it('accepts the saves opt-in', () => {
    expect(
      parseParentToPlayerMessage({
        type: 'enable-saves',
      }),
    ).toEqual({
      type: 'enable-saves',
    });
  });

  it('accepts a request for a known action and slot and drops unknown fields', () => {
    const request = {
      type: 'saves-request',
      id: 7,
      action: 'save-state',
      slot: 'quick',
    };
    expect(
      parseParentToPlayerMessage({
        ...request,
        extra: 'ignored',
      }),
    ).toEqual(request);
  });

  it.each([
    {
      type: 'saves-request',
      id: 1,
      action: 'format-everything',
      slot: 'quick',
    },
    {
      type: 'saves-request',
      id: 1,
      action: 'load-state',
      slot: '9',
    },
    {
      type: 'saves-request',
      id: -1,
      action: 'load-state',
      slot: '1',
    },
    {
      type: 'saves-request',
      id: 1.5,
      action: 'load-state',
      slot: '1',
    },
  ])('rejects a malformed saves request %#', (message) => {
    expect(parseParentToPlayerMessage(message)).toBeNull();
  });

  it('accepts the saved states with and without a thumbnail', () => {
    const thumbnail = new Blob([
      'png',
    ]);
    const saves = {
      type: 'saves',
      states: [
        {
          slot: 'quick',
          savedAt: 1_800_000_000_000,
          thumbnail,
        },
        {
          slot: 'earlier',
          savedAt: null,
        },
      ],
      gameSave: {
        exists: true,
        backupSavedAt: null,
      },
    };
    expect(parsePlayerToParentMessage(saves)).toEqual(saves);
  });

  it.each([
    {
      type: 'saves',
      gameSave,
    },
    {
      type: 'saves',
      states: [],
    },
    {
      type: 'saves',
      states: [],
      gameSave: {
        exists: true,
        backupSavedAt: 'last week',
      },
    },
    {
      type: 'saves',
      states: [
        {
          slot: '1',
          savedAt: 1,
        },
        {
          slot: '1',
          savedAt: 2,
        },
      ],
      gameSave,
    },
    {
      type: 'saves',
      states: [
        {
          slot: 'elsewhere',
          savedAt: 1,
        },
      ],
      gameSave,
    },
    {
      type: 'saves',
      states: [
        {
          slot: '1',
          savedAt: 'yesterday',
        },
      ],
      gameSave,
    },
    {
      type: 'saves',
      states: [
        {
          slot: '1',
          savedAt: 1,
          thumbnail: 'data:image/png;base64,AAAA',
        },
      ],
      gameSave,
    },
    {
      type: 'saves',
      states: [
        {
          slot: '1',
          savedAt: 1,
          thumbnail: new Blob([
            new Uint8Array(PLAYER_PROTOCOL_LIMITS.thumbnailBytes + 1),
          ]),
        },
      ],
      gameSave,
    },
  ])('rejects malformed saved states %#', (message) => {
    expect(parsePlayerToParentMessage(message)).toBeNull();
  });

  it('accepts a file with the actions that carry one, and no slot with the game save', () => {
    const load = {
      type: 'saves-request',
      id: 2,
      action: 'import-state',
      file,
    };
    expect(parseParentToPlayerMessage(load)).toEqual(load);
    expect(
      parseParentToPlayerMessage({
        type: 'saves-request',
        id: 3,
        action: 'export-game-save',
        slot: 'quick',
      }),
    ).toEqual({
      type: 'saves-request',
      id: 3,
      action: 'export-game-save',
    });
  });

  it.each([
    {
      type: 'saves-request',
      id: 1,
      action: 'insert-game-save',
    },
    {
      type: 'saves-request',
      id: 1,
      action: 'import-state',
      file: new Blob([]),
    },
    {
      type: 'saves-request',
      id: 1,
      action: 'import-state',
      file: 'state bytes',
    },
    {
      type: 'saves-request',
      id: 1,
      action: 'export-state',
    },
  ])('rejects a request without what its action needs %#', (message) => {
    expect(parseParentToPlayerMessage(message)).toBeNull();
  });

  it('bounds imported and exported states at 64 MiB plus the RetroArch header', () => {
    const imported = {
      type: 'saves-request',
      id: 1,
      action: 'import-state',
    };
    const exported = {
      type: 'saves-result',
      id: 2,
      ok: true,
    };
    const state = new SizedBlob(64 * 1024 * 1024 + 24);
    const tooLarge = new SizedBlob(state.size + 1);
    expect(
      parseParentToPlayerMessage({
        ...imported,
        file: state,
      }),
    ).not.toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...exported,
        file: state,
      }),
    ).not.toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...imported,
        file: tooLarge,
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...exported,
        file: tooLarge,
      }),
    ).toBeNull();
  });

  it('accepts an exported file and its name, and rejects an unbounded name', () => {
    const exported = {
      type: 'saves-result',
      id: 4,
      ok: true,
      file,
      fileName: 'game.srm',
    };
    expect(parsePlayerToParentMessage(exported)).toEqual(exported);
    expect(
      parsePlayerToParentMessage({
        ...exported,
        fileName: 'a'.repeat(PLAYER_PROTOCOL_LIMITS.fileNameLength + 1),
      }),
    ).toBeNull();
  });

  it('accepts a result for a request and rejects one without an outcome', () => {
    const result = {
      type: 'saves-result',
      id: 7,
      ok: false,
    };
    expect(parsePlayerToParentMessage(result)).toEqual(result);
    expect(
      parsePlayerToParentMessage({
        type: 'saves-result',
        id: 7,
      }),
    ).toBeNull();
  });
});

describe('timeline messages', () => {
  const image = new Blob(
    [
      'png',
    ],
    {
      type: 'image/png',
    },
  );
  it('accepts only known rewind modes across the frame boundary', () => {
    for (const type of [
      'set-rewind',
      'enable-transport',
    ]) {
      for (const mode of [
        'auto',
        'off',
      ]) {
        expect(
          parseParentToPlayerMessage({
            type,
            mode,
          }),
        ).toEqual({
          type,
          mode,
        });
      }
      expect(
        parseParentToPlayerMessage({
          type,
          mode: 'always',
        }),
      ).toBeNull();
    }
    expect(
      parseParentToPlayerMessage({
        type: 'set-rewind',
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        type: 'transport',
        rewind: false,
        fastForward: true,
        speeding: false,
        rewindMode: 'sometimes',
      }),
    ).toBeNull();
  });

  const timeline = (ages: number[]) => ({
    type: 'timeline',
    moments: ages.map((agoMs) => ({
      agoMs,
      image,
    })),
  });
  it('accepts bounded decreasing ages and a distinct live endpoint', () => {
    expect(
      parsePlayerToParentMessage(
        timeline([
          30000,
          1200,
          1,
        ]),
      ),
    ).toEqual(
      timeline([
        30000,
        1200,
        1,
      ]),
    );
    for (const ages of [
      [],
      [
        0,
      ],
      [
        30001,
      ],
      [
        1,
        2,
      ],
      [
        5,
        5,
      ],
      [
        NaN,
      ],
    ])
      expect(parsePlayerToParentMessage(timeline(ages))).toBeNull();
    expect(
      parsePlayerToParentMessage({
        type: 'timeline',
        moments: [
          {
            agoMs: 10,
            image: new Blob(
              [
                'x',
              ],
              {
                type: 'text/html',
              },
            ),
          },
        ],
      }),
    ).toBeNull();
    for (const index of [
      null,
      0,
      59,
    ])
      expect(
        parseParentToPlayerMessage({
          type: 'finish-timeline',
          index,
        }),
      ).toEqual({
        type: 'finish-timeline',
        index,
      });
    for (const index of [
      -1,
      60,
      1.5,
      '0',
    ])
      expect(
        parseParentToPlayerMessage({
          type: 'finish-timeline',
          index,
        }),
      ).toBeNull();
  });
});

describe('negotiated controller bindings', () => {
  const axis = {
    kind: 'axis',
    index: 1,
    direction: -1,
  };
  const row = {
    id: 8,
    name: 'A',
    key: 'z',
    pad: axis,
  };
  const report = {
    type: 'bindings',
    touch: null,
    pads: [
      3,
    ],
    players: Array.from(
      {
        length: 4,
      },
      (_, index) => ({
        slot: index === 0 ? 3 : null,
        rows: [
          row,
        ],
      }),
    ),
  };
  it('round-trips sparse slots, button and axis changes while rejecting invalid input', () => {
    expect(parsePlayerToParentMessage(report)).toEqual(report);
    expect(
      parsePlayerToParentMessage({
        ...report,
        pads: [
          0,
        ],
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        ...report,
        players: report.players.slice(1),
      }),
    ).toBeNull();
    const map = {
      action: 'map',
      player: 0,
      id: 8,
      input: axis,
    };
    for (const change of [
      map,
      {
        ...map,
        input: {
          kind: 'button',
          index: 0,
        },
      },
      {
        ...map,
        input: null,
      },
      {
        action: 'assign',
        player: 1,
        slot: 3,
      },
      {
        action: 'touch',
      },
      {
        action: 'reset',
      },
      {
        action: 'clear',
      },
    ]) {
      const message = {
        type: 'binding',
        change,
      };
      expect(parseParentToPlayerMessage(message)).toEqual(message);
    }
    for (const change of [
      {
        ...map,
        id: 30,
      },
      {
        ...map,
        player: 4,
      },
      {
        ...map,
        input: {
          ...axis,
          direction: 0,
        },
      },
      {
        ...map,
        input: {
          kind: 'key',
          code: 27,
        },
      },
      {
        action: 'assign',
        player: 0,
        slot: -1,
      },
    ]) {
      expect(
        parseParentToPlayerMessage({
          type: 'binding',
          change,
        }),
      ).toBeNull();
    }
  });
  it('rejects repeated action IDs, oversized labels and malformed pad inputs', () => {
    for (const rows of [
      [
        row,
        row,
      ],
      [
        {
          ...row,
          name: 'x'.repeat(81),
        },
      ],
      [
        {
          ...row,
          pad: {
            kind: 'button',
            index: -1,
          },
        },
      ],
    ]) {
      expect(
        parsePlayerToParentMessage({
          ...report,
          players: report.players.map((player) => ({
            ...player,
            rows,
          })),
        }),
      ).toBeNull();
    }
  });
});

describe('controller layout messages', () => {
  const row = {
    id: 1,
    code: 80,
    pad: {
      kind: 'axis',
      index: 1,
      direction: -1,
    },
  };
  const layout = Array.from(
    {
      length: 4,
    },
    () => [
      row,
    ],
  );
  it('allows a bounded layout or the original controls, without extra emulator state', () => {
    const initial = {
      type: 'enable-layouts',
      layout,
      importLegacy: true,
    };
    expect(
      parseParentToPlayerMessage({
        ...initial,
        cheats: [
          'x',
        ],
      }),
    ).toEqual(initial);
    const reset = {
      type: 'set-layout',
      layout: null,
    };
    expect(parseParentToPlayerMessage(reset)).toEqual(reset);
    expect(
      parseParentToPlayerMessage({
        ...initial,
        importLegacy: undefined,
      }),
    ).toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...initial,
        layout: layout.slice(1),
      }),
    ).toBeNull();
    for (const rows of [
      [
        row,
        row,
      ],
      [
        {
          ...row,
          id: 99,
        },
      ],
      [
        {
          ...row,
          code: 27,
        },
      ],
      [
        {
          ...row,
          pad: {
            kind: 'button',
            index: -1,
          },
        },
      ],
    ]) {
      expect(
        parseParentToPlayerMessage({
          ...initial,
          layout: layout.map(() => rows),
        }),
      ).toBeNull();
    }
  });
});

describe('resume protocol', () => {
  const point = {
    slot: 'resume',
    savedAt: 1780000000000,
  };
  it('accepts a bounded preview and an explicitly negotiated launch', () => {
    const preview = {
      type: 'resume-preview',
      point: {
        ...point,
        thumbnail: new Blob(
          [
            'image',
          ],
          {
            type: 'image/png',
          },
        ),
      },
    };
    expect(parsePlayerToParentMessage(preview)).toEqual(preview);
    const launch = {
      ...validLoadMessage(),
      resumeEnabled: true,
      resume: point,
    };
    expect(parseParentToPlayerMessage(launch)).toEqual(launch);
    expect(
      parseParentToPlayerMessage({
        ...launch,
        resumeEnabled: undefined,
      }),
    ).toBeNull();
    expect(
      parseParentToPlayerMessage({
        type: 'resume-preview',
        core: 'snes9x',
        saveId: 'bad',
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        type: 'resume-preview',
        point: {
          ...point,
          thumbnail: new Blob(
            [
              'text',
            ],
            {
              type: 'text/html',
            },
          ),
        },
      }),
    ).toBeNull();
  });
  it.each([
    {
      slot: 'earlier',
    },
    {
      slot: '5',
    },
    {
      savedAt: 0,
    },
    {
      savedAt: null,
    },
    {
      savedAt: NaN,
    },
    {
      savedAt: Infinity,
    },
    {
      savedAt: 1.5,
    },
  ])('rejects invalid checkpoints %o', (invalid) => {
    const resume = {
      ...point,
      ...invalid,
    };
    expect(
      parseParentToPlayerMessage({
        ...validLoadMessage(),
        resumeEnabled: true,
        resume,
      }),
    ).toBeNull();
    expect(
      parsePlayerToParentMessage({
        type: 'resume-preview',
        point: resume,
      }),
    ).toBeNull();
  });
});

describe('disc load validation', () => {
  const disc = {
    system: 'psx',
    tracks: [],
  };
  const load = {
    ...validLoadMessage(),
    core: 'pcsx_rearmed',
    relativePath: 'sample.chd',
    disc,
  };
  it('allows a full-size GameCube image only on Dolphin, without tracks or firmware', () => {
    const game = {
      ...load,
      core: 'dolphin',
      relativePath: 'sample.GCM',
      rom: new SizedBlob(1_459_978_240),
      disc: {
        system: 'gc',
        tracks: [],
      },
    };
    for (const extension of [
      'GCM',
      'iso',
      'rvz',
    ]) {
      const image = {
        ...game,
        relativePath: `disc.${extension}`,
      };
      expect(parseParentToPlayerMessage(image)).toEqual(image);
    }
    for (const override of [
      {
        rom: new SizedBlob(1_459_978_241),
      },
      {
        rom: new SizedBlob(0),
      },
      {
        disc: undefined,
      },
      {
        disc,
      },
      {
        core: 'pcsx_rearmed',
      },
      {
        relativePath: 'disc.chd',
      },
      {
        disc: {
          ...game.disc,
          builtin: true,
        },
      },
      {
        disc: {
          ...game.disc,
          tracks: [
            new SizedBlob(1),
          ],
        },
      },
      {
        bios: new SizedBlob(524288),
      },
    ]) {
      expect(
        parseParentToPlayerMessage({
          ...game,
          ...override,
        }),
      ).toBeNull();
    }
    expect(
      parseParentToPlayerMessage({
        ...load,
        rom: game.rom,
      }),
    ).toBeNull();
  });

  it('requires a disc descriptor even for small files and preserves shared cartridge cores', () => {
    expect(
      parseParentToPlayerMessage({
        ...load,
        disc: undefined,
      }),
    ).toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...load,
        disc: undefined,
        relativePath: 'disc.m3u',
      }),
    ).toBeNull();
    const genesis = {
      ...load,
      disc: undefined,
      core: 'genesis_plus_gx',
    };
    expect(parseParentToPlayerMessage(genesis)).toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...genesis,
        relativePath: 'game.bin',
      }),
    ).not.toBeNull();
  });
  it('allows a full disc only with a matching system, core, format and BIOS', () => {
    const large = {
      ...load,
      rom: new SizedBlob(DISC_LIMITS.bytes),
      bios: new SizedBlob(524288),
    };
    expect(parseParentToPlayerMessage(large)).toEqual(large);
    for (const override of [
      {
        core: 'snes9x',
      },
      {
        disc: undefined,
      },
      {
        disc: {
          system: '__proto__',
          tracks: [],
        },
      },
      {
        relativePath: 'disc.m3u',
      },
      {
        relativePath: 'disc.cue',
      },
      {
        bios: new SizedBlob(8192),
      },
      {
        rom: new SizedBlob(DISC_LIMITS.bytes + 1),
      },
      {
        rom: new SizedBlob(0),
      },
      {
        disc: {
          ...disc,
          builtin: true,
        },
      },
      {
        disc: {
          ...disc,
          tracks: [
            new SizedBlob(1),
          ],
        },
      },
    ])
      expect(
        parseParentToPlayerMessage({
          ...large,
          ...override,
        }),
      ).toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...load,
        disc: {
          ...disc,
          builtin: true,
        },
      }),
    ).not.toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...load,
        core: 'opera',
        disc: {
          system: '3do',
          tracks: [],
          builtin: true,
        },
      }),
    ).toBeNull();
  });
  it('accepts a previous scoped identity only for CUE media', () => {
    const previousSaveId = 'a'.repeat(64);
    const cue = {
      ...load,
      relativePath: 'disc.cue',
      rom: new SizedBlob(1),
      disc: {
        ...disc,
        previousSaveId,
        tracks: [
          new SizedBlob(1),
        ],
      },
    };
    expect(parseParentToPlayerMessage(cue)).toEqual(cue);
    expect(
      parseParentToPlayerMessage({
        ...cue,
        disc: {
          ...cue.disc,
          previousSaveId: 'name',
        },
      }),
    ).toBeNull();
    expect(
      parseParentToPlayerMessage({
        ...load,
        disc: {
          ...disc,
          previousSaveId,
        },
      }),
    ).toBeNull();
  });
  it('bounds descriptor size, count, and the aggregate across every BIN', () => {
    const cue = {
      ...load,
      relativePath: 'disc.cue',
      rom: new SizedBlob(1),
    };
    const sheet = (tracks: unknown[]) => ({
      ...cue,
      disc: {
        ...disc,
        tracks,
      },
    });
    const accepted = sheet([
      new SizedBlob(DISC_LIMITS.bytes - 1),
    ]);
    expect(parseParentToPlayerMessage(accepted)).toEqual(accepted);
    expect(
      parseParentToPlayerMessage({
        ...sheet([
          new SizedBlob(10),
        ]),
        rom: new SizedBlob(DISC_LIMITS.cueBytes + 1),
      }),
    ).toBeNull();
    for (const tracks of [
      [],
      [
        new SizedBlob(0),
      ],
      [
        'leak.bin',
      ],
      [
        new SizedBlob(DISC_LIMITS.bytes - 1),
        new SizedBlob(1),
      ],
      Array(100).fill(new SizedBlob(1)),
    ]) {
      expect(parseParentToPlayerMessage(sheet(tracks))).toBeNull();
    }
  });
});
