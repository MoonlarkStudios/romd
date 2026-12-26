import { PLAYER_PROTOCOL_VERSION } from '@romd/player-protocol';
import { createPlayerBridge, fetchPlayerCapability, playerDocumentUrl } from './playerBridge';

describe('fetchPlayerCapability', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    'portal',
    'player',
  ])('distinguishes temporary %s failures from a configured refusal', async (stage) => {
    for (const status of [
      403,
      408,
      429,
      503,
    ]) {
      if (stage === 'player') {
        vi.mocked(fetch).mockResolvedValueOnce(
          jsonResponse({
            playerOrigin: 'http://player.localhost:5175',
          }),
        );
      }
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response('private response body', {
          status,
        }),
      );
      const result = await fetchPlayerCapability();
      if (result.status !== 'unavailable') throw new Error('Unexpected player capability');
      expect(result.retryable).toBe(status === 403 ? undefined : true);
      expect(result.reason).not.toContain('private response body');
    }
  });

  it('keeps a disabled deployment authoritative', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        playerOrigin: null,
      }),
    );
    await expect(fetchPlayerCapability()).resolves.toEqual({
      status: 'unavailable',
      reason: 'Browser playback is not configured for this portal origin.',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    null,
    1,
    '',
    'a'.repeat(63),
    'A'.repeat(64),
    `${'a'.repeat(64)}&path=elsewhere`,
  ])('rejects an invalid player entry digest %j', async (entrySha256) => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          entrySha256,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: '/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      );
    await expect(fetchPlayerCapability()).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'The dedicated browser player returned an invalid capability document.',
    });
  });

  it('loads and validates the anonymous origin and cross-origin capability documents', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          entrySha256: 'a'.repeat(64),
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            'http://localhost:3000',
          ],
        }),
      );

    const result = await fetchPlayerCapability();

    expect(result).toEqual({
      status: 'available',
      capability: {
        playerOrigin: 'http://player.localhost:5175',
        entrySha256: 'a'.repeat(64),
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
        },
        cores: [
          'snes9x',
        ],
      },
    });
    if (result.status !== 'available') throw new Error('Missing capability');
    const origin = result.capability.playerOrigin;
    expect(playerDocumentUrl(result.capability)).toBe(`${origin}/?v=${'a'.repeat(64)}`);
    expect(playerDocumentUrl(result.capability, true)).toBe(
      `${origin}/shipweb/play?v=${'a'.repeat(64)}`,
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      new URL('http://player.localhost:5175/player-config.json'),
      expect.objectContaining({
        credentials: 'omit',
        mode: 'cors',
        referrerPolicy: 'no-referrer',
      }),
    );
  });

  it.each([
    [
      true,
      true,
      true,
      true,
    ],
    [
      false,
      true,
      true,
      false,
    ],
    [
      true,
      false,
      true,
      false,
    ],
    [
      true,
      true,
      false,
      false,
    ],
  ] as const)('exposes Dolphin only with the advertised core, isolation and disc support (%s, %s, %s)', async (dolphin, isolated, discMedia, available) => {
    vi.stubGlobal('crossOriginIsolated', isolated);
    vi.stubGlobal('navigator', {
      gpu: {},
    });
    vi.stubGlobal('WebGL2RenderingContext', vi.fn());
    vi.stubGlobal('DecompressionStream', vi.fn());
    vi.stubGlobal(
      'HTMLCanvasElement',
      class {
        transferControlToOffscreen() {}
      },
    );
    vi.stubGlobal('WebAssembly', {
      Suspending: vi.fn(),
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: PLAYER_PROTOCOL_VERSION,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://example.test/data/',
          },
          allowedParents: [
            window.location.origin,
          ],
          cores: dolphin
            ? [
                'snes9x',
                'dolphin',
              ]
            : [
                'snes9x',
              ],
          discMedia,
        }),
      );
    const result = await fetchPlayerCapability();
    expect(result.status).toBe('available');
    if (result.status === 'available') {
      expect(result.capability.cores).toEqual(
        available
          ? [
              'snes9x',
              'dolphin',
            ]
          : [
              'snes9x',
            ],
      );
    }
  });

  it('returns a user-visible save warning for a player on a different site', async () => {
    vi.stubGlobal('window', {
      location: new URL('https://portal.example.com'),
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'https://player.other.net',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            'https://portal.example.com',
          ],
        }),
      );

    const result = await fetchPlayerCapability();

    expect(result.status).toBe('available');
    if (result.status === 'available') {
      expect(result.capability.saveStorageWarning).toMatch(/saves separate for each portal/);
    }
  });

  it('refuses a same-origin player before fetching its capability document', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        playerOrigin: window.location.origin,
      }),
    );

    const result = await fetchPlayerCapability();

    expect(result).toEqual({
      status: 'unavailable',
      reason: expect.stringMatching(/same-origin/i),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects capability documents with the wrong schema or protocol version', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 2,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://example.test/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [],
        }),
      );

    const result = await fetchPlayerCapability();

    expect(result).toEqual({
      status: 'unavailable',
      reason: expect.stringMatching(/invalid capability/i),
    });
  });

  it('rejects a player that does not allow this portal origin', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            'https://another-portal.example',
          ],
        }),
      );

    await expect(fetchPlayerCapability()).resolves.toEqual({
      status: 'unavailable',
      reason: expect.stringMatching(/does not allow/i),
    });
  });

  it('rejects the Phase 2 bundled source', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        jsonResponse({
          playerOrigin: 'http://player.localhost:5175',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'bundled',
            dataPath: '/vendor/emulatorjs/4.2.3/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      );

    await expect(fetchPlayerCapability()).resolves.toEqual({
      status: 'unavailable',
      reason: expect.stringMatching(/invalid capability/i),
    });
  });
});

describe('createPlayerBridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('refuses a direct same-origin bridge before creating a channel', () => {
    const frame = document.createElement('iframe');
    expect(() =>
      createPlayerBridge(
        frame,
        {
          playerOrigin: window.location.origin,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://example.test/data/',
          },
          cores: [
            'snes9x',
          ],
        },
        {
          core: 'snes9x',
          displayName: 'Super Metroid',
          saveId: 'b'.repeat(64),
          verifiedFile: {
            relativePath: 'game.sfc',
            sha256: 'a'.repeat(64),
            blob: new Blob([
              'x',
            ]),
          },
        },
        vi.fn(),
      ),
    ).toThrow(/same-origin/i);
  });

  it.each([
    true,
    false,
  ])('sends firmware bytes only to a player that supports them (advertised: %s)', async (supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const emulatorJs = {
      version: '4.2.3',
      source: 'cdn' as const,
      dataPath: 'https://example.test/data/',
    };
    const cores = [
      'gearcoleco',
    ];
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs,
        cores,
      },
      {
        core: 'gearcoleco',
        displayName: 'Test',
        saveId: 'a'.repeat(64),
        verifiedFile: {
          relativePath: 'Test.col',
          sha256: 'b'.repeat(64),
          blob: new Blob([
            'test',
          ]),
        },
        verifiedBios: new File(
          [
            new Uint8Array(8192),
          ],
          'private.bin',
        ),
      },
      vi.fn(),
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs,
      cores,
      features: supported
        ? [
            'coleco-bios',
          ]
        : [],
    });
    if (supported) {
      const load = channel.port1.postMessage.mock.calls[0]?.[0];
      expect(load).toMatchObject({
        type: 'load',
        bios: expect.any(Blob),
      });
      expect(load.bios).not.toBeInstanceOf(File);
      expect(load.bios.size).toBe(8192);
      channel.port1.receive({
        type: 'event',
        event: 'ready',
      });
      await bridge.ready;
    } else {
      await expect(bridge.ready).rejects.toMatchObject({
        code: 'unsupported-bios',
      });
      expect(channel.port1.postMessage).not.toHaveBeenCalled();
    }
    bridge.dispose();
    frame.remove();
  });

  it.each([
    true,
    false,
  ])('requires disc negotiation before handing a CD to a shared core (%s)', async (supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const emulatorJs = {
      version: '4.2.3',
      source: 'cdn' as const,
      dataPath: 'https://example.test/data/',
    };
    const cores = [
      'genesis_plus_gx',
    ];
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs,
        cores,
      },
      {
        core: 'genesis_plus_gx',
        displayName: 'Game',
        saveId: 'a'.repeat(64),
        disc: {
          system: 'segacd',
          tracks: [
            new Blob([
              'data',
            ]),
          ],
        },
        verifiedFile: {
          relativePath: 'Sample.cue',
          sha256: 'b'.repeat(64),
          contentSha256: 'c'.repeat(64),
          blob: new Blob([
            'sheet',
          ]),
        },
        verifiedBios: new Blob([
          new Uint8Array(131072),
        ]),
      },
      vi.fn(),
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs,
      cores,
      features: supported
        ? [
            'disc-media',
          ]
        : [
            'coleco-bios',
          ],
    });
    if (supported) {
      expect(channel.port1.postMessage.mock.calls[0]?.[0]).toMatchObject({
        type: 'load',
        disc: {
          system: 'segacd',
          tracks: [
            expect.any(Blob),
          ],
        },
        bios: expect.any(Blob),
        contentSha256: 'c'.repeat(64),
      });
      channel.port1.receive({
        type: 'event',
        event: 'ready',
      });
      await bridge.ready;
    } else {
      await expect(bridge.ready).rejects.toMatchObject({
        code: 'unsupported-disc',
      });
      expect(channel.port1.postMessage).not.toHaveBeenCalled();
    }
    bridge.dispose();
    frame.remove();
  });

  it('transfers a port, validates hello, and sends only verified ROM data in load', async () => {
    vi.useFakeTimers();
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const postMessage = vi.spyOn(frame.contentWindow as Window, 'postMessage');
    const onEvent = vi.fn();
    const verifiedFile = {
      relativePath: 'SNES/Super Metroid.sfc',
      sizeBytes: 5,
      sha256: 'a'.repeat(64),
      blob: new Blob([
        'hello',
      ]),
      objectUrl: 'blob:http://localhost/secret-object-url',
      contentType: 'application/octet-stream',
    };
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Super Metroid',
        saveId: 'b'.repeat(64),
        verifiedFile,
      },
      onEvent,
    );

    frame.dispatchEvent(new Event('load'));
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'init',
        protocol: PLAYER_PROTOCOL_VERSION,
      },
      'http://player.localhost:5175',
      [
        channel.port2,
      ],
    );

    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
    });
    const loadMessage = channel.port1.postMessage.mock.calls[0]?.[0];
    expect(loadMessage).toEqual({
      type: 'load',
      core: 'snes9x',
      displayName: 'Super Metroid',
      contentSha256: 'a'.repeat(64),
      saveId: 'b'.repeat(64),
      relativePath: 'SNES/Super Metroid.sfc',
      rom: verifiedFile.blob,
    });
    expect(JSON.stringify(loadMessage)).not.toContain('secret-object-url');
    expect(JSON.stringify(loadMessage)).not.toContain('downloadUrl');

    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await expect(bridge.ready).resolves.toMatchObject({
      type: 'hello',
    });
    expect(onEvent).toHaveBeenCalledWith({
      type: 'event',
      event: 'ready',
    });
    bridge.dispose();
    vi.useRealTimers();
  });

  it.each([
    true,
    false,
  ])('negotiates launch navigation and controls when advertised (%s)', async (supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Game',
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'a'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      vi.fn(),
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
      ...(supported
        ? {
            features: [
              'launch-navigation',
              'session-controls',
            ],
          }
        : {}),
    });
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;
    const load = channel.port1.postMessage.mock.calls.at(-1)?.[0];
    expect(load).toHaveProperty('type', 'load');
    if (supported) expect(load).toHaveProperty('launchNavigation', true);
    else expect(load).not.toHaveProperty('launchNavigation');
    expect(
      channel.port1.postMessage.mock.calls.some(
        ([message]) =>
          (
            message as {
              type: string;
            }
          ).type === 'enable-controls',
      ),
    ).toBe(supported);
    channel.port1.postMessage.mockClear();
    bridge.control('pause');
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    channel.port1.receive({
      type: 'event',
      event: 'controls-ready',
    });
    bridge.control('pause');
    expect(channel.port1.postMessage).toHaveBeenCalledTimes(supported ? 1 : 0);
    channel.port1.postMessage.mockClear();
    bridge.dispose();
    bridge.control('resume');
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the shell with shared layouts',
      [
        'session-controls',
        'session-shell',
        'session-bindings',
        'session-layouts',
      ],
      true,
    ],
    [
      'the shell and bindings',
      [
        'session-controls',
        'session-shell',
        'session-bindings',
      ],
      true,
    ],
    [
      'the shell without bindings',
      [
        'session-controls',
        'session-shell',
      ],
      true,
    ],
    [
      'the shell without controls',
      [
        'session-layouts',
        'session-bindings',
        'session-shell',
      ],
      false,
    ],
    [
      'controls only',
      [
        'session-controls',
      ],
      false,
    ],
  ])('negotiates the shell only alongside controls (%s)', async (_name, features, supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const onEvent = vi.fn();
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Game',
        controls: {
          layout: null,
          importLegacy: true,
        },
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'a'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      onEvent,
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
      features,
    });
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;
    const sent = () => channel.port1.postMessage.mock.calls.map(([message]) => message);
    expect(
      sent().some(
        (message) =>
          (
            message as {
              type: string;
            }
          ).type === 'enable-shell',
      ),
    ).toBe(supported);
    expect(
      sent().some(
        (message) =>
          (
            message as {
              type: string;
            }
          ).type === 'enable-bindings',
      ),
    ).toBe(supported && features.includes('session-bindings'));
    const negotiated = supported && features.includes('session-bindings');
    const layouts = negotiated && features.includes('session-layouts');
    const initial = {
      type: 'enable-layouts',
      layout: null,
      importLegacy: true,
    };
    if (layouts) {
      expect(sent()).toContainEqual(initial);
      const types = sent().map(
        (item) =>
          (
            item as {
              type: string;
            }
          ).type,
      );
      expect(types.indexOf('enable-layouts')).toBeLessThan(types.indexOf('load'));
    } else expect(sent()).not.toContainEqual(initial);
    channel.port1.postMessage.mockClear();
    const bindings = {
      type: 'bindings',
      pads: [],
      touch: null,
      players: Array.from(
        {
          length: 4,
        },
        () => ({
          slot: null,
          rows: [
            {
              id: 0,
              name: 'B',
              pad: null,
              key: 'x',
            },
          ],
        }),
      ),
    };
    channel.port1.receive(bindings);
    expect(onEvent).not.toHaveBeenCalledWith(bindings);
    bridge.setShell('menu', false);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    channel.port1.receive({
      type: 'event',
      event: 'shell-ready',
    });
    bridge.setShell('menu', true);
    expect(sent()).toEqual(
      supported
        ? [
            {
              type: 'shell',
              mode: 'menu',
              cursorHidden: true,
            },
          ]
        : [],
    );
    channel.port1.postMessage.mockClear();
    const change = {
      action: 'reset',
    } as const;
    bridge.changeBinding(change);
    bridge.setLayout(null);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    channel.port1.receive(bindings);
    bridge.changeBinding(change);
    if (negotiated) {
      expect(onEvent).toHaveBeenCalledWith(bindings);
      expect(channel.port1.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: 'binding',
        change,
      });
    } else {
      expect(onEvent).not.toHaveBeenCalledWith(bindings);
      expect(channel.port1.postMessage).not.toHaveBeenCalled();
    }
    channel.port1.postMessage.mockClear();
    bridge.setLayout(null);
    if (layouts)
      expect(channel.port1.postMessage).toHaveBeenCalledExactlyOnceWith({
        type: 'set-layout',
        layout: null,
      });
    else expect(channel.port1.postMessage).not.toHaveBeenCalled();
    channel.port1.postMessage.mockClear();
    channel.port1.receive({
      type: 'event',
      event: 'shell-unavailable',
    });
    bridge.setShell('play', false);
    bridge.setLayout(null);
    bridge.changeBinding(change);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it.each([
    [
      'the shell and sound',
      [
        'session-controls',
        'session-shell',
        'session-sound',
      ],
      true,
    ],
    [
      'sound without the shell',
      [
        'session-controls',
        'session-sound',
      ],
      false,
    ],
  ])('negotiates sound only alongside the shell (%s)', async (_name, features, supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const onEvent = vi.fn();
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Game',
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'a'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      onEvent,
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
      features,
    });
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;
    const sent = () => channel.port1.postMessage.mock.calls.map(([message]) => message);
    const enableSound = {
      type: 'enable-sound',
    };
    if (supported) expect(sent()).toContainEqual(enableSound);
    else expect(sent()).not.toContainEqual(enableSound);
    channel.port1.postMessage.mockClear();

    bridge.setSound(0.4, false);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    const remembered = {
      type: 'sound',
      volume: 0.3,
      muted: true,
    };
    channel.port1.receive(remembered);
    if (supported) expect(onEvent).toHaveBeenLastCalledWith(remembered);
    else expect(onEvent).not.toHaveBeenCalledWith(remembered);

    bridge.setSound(0.4, false);
    expect(sent()).toEqual(
      supported
        ? [
            {
              type: 'sound',
              volume: 0.4,
              muted: false,
            },
          ]
        : [],
    );
    bridge.dispose();
  });

  it.each([
    [
      'saves with the shell',
      [
        'session-controls',
        'session-shell',
        'session-saves',
      ],
      true,
    ],
    [
      'saves without the shell',
      [
        'session-controls',
        'session-saves',
      ],
      false,
    ],
  ])('negotiates save states only alongside the shell (%s)', async (_name, features, supported) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const onEvent = vi.fn();
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Game',
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'a'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      onEvent,
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
      features,
    });
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;
    const sent = () => channel.port1.postMessage.mock.calls.map(([message]) => message);
    const enableSaves = {
      type: 'enable-saves',
    };
    if (supported) expect(sent()).toContainEqual(enableSaves);
    else expect(sent()).not.toContainEqual(enableSaves);
    channel.port1.postMessage.mockClear();

    // Nothing is asked of a player that has not reported its save states.
    const quickSave = {
      action: 'save-state',
      slot: 'quick',
    } as const;
    const failed = {
      ok: false,
    };
    await expect(bridge.requestSaves(quickSave)).resolves.toEqual(failed);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();
    const empty = {
      type: 'saves',
      states: [],
      gameSave: {
        exists: false,
        backupSavedAt: null,
      },
    };
    channel.port1.receive(empty);
    if (supported) expect(onEvent).toHaveBeenLastCalledWith(empty);
    else expect(onEvent).not.toHaveBeenCalledWith(empty);

    const saved = bridge.requestSaves(quickSave);
    if (!supported) {
      await expect(saved).resolves.toEqual(failed);
      expect(channel.port1.postMessage).not.toHaveBeenCalled();
      bridge.dispose();
      return;
    }
    expect(sent()).toEqual([
      {
        type: 'saves-request',
        id: 0,
        action: 'save-state',
        slot: 'quick',
      },
    ]);
    channel.port1.receive({
      type: 'saves-result',
      id: 0,
      ok: true,
    });
    await expect(saved).resolves.toEqual({
      ok: true,
    });

    // An export settles with the file; a file the player would refuse is
    // never sent.
    const exported = bridge.requestSaves({
      action: 'export-game-save',
    });
    const file = new Blob([
      'save',
    ]);
    channel.port1.receive({
      type: 'saves-result',
      id: 1,
      ok: true,
      file,
      fileName: 'game.srm',
    });
    await expect(exported).resolves.toEqual({
      ok: true,
      file,
      fileName: 'game.srm',
    });
    channel.port1.postMessage.mockClear();
    await expect(
      bridge.requestSaves({
        action: 'import-state',
        file: new Blob([]),
      }),
    ).resolves.toEqual(failed);
    expect(channel.port1.postMessage).not.toHaveBeenCalled();

    // A request the player never answers fails when the session ends.
    const unanswered = bridge.requestSaves({
      action: 'load-state',
      slot: 'quick',
    });
    bridge.dispose();
    await expect(unanswered).resolves.toEqual(failed);
  });

  it.each([
    'exit',
    'error',
    'timeout',
  ] as const)('requires a successful save acknowledgement on shutdown (%s)', async (outcome) => {
    vi.useFakeTimers();
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Super Metroid',
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'b'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      vi.fn(),
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
    });
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;

    const shutdown = bridge.shutdown();
    expect(channel.port1.postMessage).toHaveBeenLastCalledWith({
      type: 'shutdown',
    });
    if (outcome === 'exit') {
      channel.port1.receive({
        type: 'event',
        event: 'exit',
      });
      await shutdown;
    } else {
      const rejected = expect(shutdown).rejects.toThrow(
        outcome === 'error' ? 'Save transaction failed' : 'save persistence could not be confirmed',
      );
      if (outcome === 'error')
        channel.port1.receive({
          type: 'event',
          event: 'error',
          code: 'shutdown-failed',
          message: 'Save transaction failed',
        });
      else await vi.advanceTimersByTimeAsync(5_000);
      await rejected;
    }
    expect(channel.port1.close).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it.each([
    'before',
    'after',
  ])('reports incompatible messages %s readiness', async (stage) => {
    const channel = installMessageChannel();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const onEvent = vi.fn();
    const bridge = createPlayerBridge(
      frame,
      {
        playerOrigin: 'http://player.localhost:5175',
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
          dataPath: 'https://example.test/data/',
        },
        cores: [
          'snes9x',
        ],
      },
      {
        core: 'snes9x',
        displayName: 'Super Metroid',
        saveId: 'b'.repeat(64),
        verifiedFile: {
          relativePath: 'game.sfc',
          sha256: 'c'.repeat(64),
          blob: new Blob([
            'x',
          ]),
        },
      },
      onEvent,
    );
    frame.dispatchEvent(new Event('load'));
    channel.port1.receive({
      type: 'hello',
      protocol: 2,
      emulatorJs: {
        version: '4.2.3',
        source: 'cdn',
      },
      cores: [
        'snes9x',
      ],
    });
    if (stage === 'before') {
      channel.port1.receive({
        type: 'event',
        event: 'error',
        code: 'invalid-message',
        message: 'The player rejected an invalid parent message.',
      });
      await expect(bridge.ready).rejects.toThrow('after the player updates');
      expect(channel.port1.close).toHaveBeenCalled();
      frame.remove();
      return;
    }
    channel.port1.receive({
      type: 'event',
      event: 'ready',
    });
    await bridge.ready;

    channel.port1.receive({
      type: 'not-allowed',
    });

    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'event',
        event: 'error',
        code: 'invalid-message',
      }),
    );
    expect(channel.port1.close).toHaveBeenCalled();
  });
});

class FakeMessagePort {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  postMessage = vi.fn<(message: unknown) => void>();
  close = vi.fn();
  start = vi.fn();

  receive(data: unknown) {
    this.onmessage?.(
      new MessageEvent('message', {
        data,
      }),
    );
  }
}

function installMessageChannel(): {
  port1: FakeMessagePort;
  port2: FakeMessagePort;
} {
  const channel = {
    port1: new FakeMessagePort(),
    port2: new FakeMessagePort(),
  };
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = channel.port1;
      port2 = channel.port2;
    },
  );
  return channel;
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
    },
  });
}
