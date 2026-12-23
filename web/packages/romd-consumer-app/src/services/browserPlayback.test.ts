import type { ConsumerRelease, ConsumerReleaseManifest } from '@romd/consumer-api-client';
import { DISC_LIMITS } from '@romd/player-protocol';
import emulatorJsPin from '../../../../tools/emulatorjs/pin.json';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import {
  browserPlaybackMaxBytes,
  browserPlaybackPlatforms,
  getBrowserPlaybackPreflight,
  getBrowserPlaybackSupport,
  getPlaybackGraphicsError,
  hasBrowserPlaybackPlatform,
} from './browserPlayback';

describe('GameCube graphics readiness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('skips unrelated cores and canceled launches and handles adapter errors', async () => {
    const requestAdapter = vi.fn().mockRejectedValue(new Error('unavailable'));
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter,
      },
    });
    const controller = new AbortController();
    expect(await getPlaybackGraphicsError('snes', controller.signal)).toBeUndefined();
    expect(await getPlaybackGraphicsError('gc', AbortSignal.abort())).toBeUndefined();
    expect(requestAdapter).not.toHaveBeenCalled();
    expect(await getPlaybackGraphicsError('gc', controller.signal)).toMatch(/WebGPU adapter/);
    expect(requestAdapter).toHaveBeenCalledOnce();
  });

  it('rejects lost and blocked contexts even with a working WebGPU adapter', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({}),
      },
    });
    const { signal } = new AbortController();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValueOnce({
        isContextLost: () => true,
      } as WebGL2RenderingContext)
      .mockImplementationOnce(() => {
        throw new DOMException('Blocked');
      });
    expect(await getPlaybackGraphicsError('gc', signal)).toMatch(/WebGL 2 context/);
    expect(await getPlaybackGraphicsError('gc', signal)).toMatch(/WebGL 2 context/);
  });

  it('bounds a stalled request and releases the deadline on cancellation', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: () => new Promise(() => {}),
      },
    });
    const controller = new AbortController();
    const canceled = getPlaybackGraphicsError('gc', controller.signal);
    controller.abort();
    expect(await canceled).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    const stalled = getPlaybackGraphicsError('gc', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await stalled).toMatch(/WebGPU adapter/);
    expect(vi.getTimerCount()).toBe(0);
  });
});

const title = {
  id: 'title-1',
  system: {
    key: 'snes',
    name: 'Super Nintendo Entertainment System',
    compactLabel: 'SNES',
  },
  name: 'Super Metroid',
  description: null,
  publisher: null,
  developer: null,
  genre: null,
  releaseDate: null,
  players: null,
  rating: null,
  media: [],
  releases: [],
  defaultReleaseId: null,
} satisfies ConsumerTitleDetail;

const release = {
  id: 'release-1',
  name: 'Super Metroid',
  revision: 'Rev 1',
  regions: [
    'US',
  ],
  languages: [
    'en',
  ],
  sizeBytes: '3145728',
  isComplete: true,
} satisfies ConsumerRelease;

describe('getBrowserPlaybackPreflight', () => {
  it('uses stable keys rather than editable labels for runtime selection', () => {
    expect(
      getBrowserPlaybackPreflight(
        {
          system: {
            key: 'snes',
            name: 'My console',
            compactLabel: 'CUSTOM',
          },
        },
        release,
      ).status,
    ).toBe('playable');
    expect(
      getBrowserPlaybackPreflight(
        {
          system: {
            key: 'unknown',
            name: 'Super Nintendo Entertainment System',
            compactLabel: 'SNES',
          },
        },
        release,
      ).status,
    ).toBe('download-only');
  });

  it('allows complete small Releases on mapped cartridge platforms', () => {
    const preflight = getBrowserPlaybackPreflight(title, release);

    expect(preflight.status).toBe('playable');
    if (preflight.status === 'playable') {
      expect(preflight.systemName).toBe('SNES');
      expect(preflight.maxBytes).toBe(browserPlaybackMaxBytes);
    }
  });

  it('keeps large Releases Download-only before requesting a manifest', () => {
    const preflight = getBrowserPlaybackPreflight(title, {
      ...release,
      sizeBytes: String(browserPlaybackMaxBytes + 1),
    });

    expect(preflight.status).toBe('download-only');
    if (preflight.status === 'download-only') {
      expect(preflight.reason).toMatch(/large releases/i);
    }
  });

  it('keeps valid Int64 sizes above JavaScript precision Download-only without throwing', () => {
    const preflight = getBrowserPlaybackPreflight(title, {
      ...release,
      sizeBytes: '9007199254740992',
    });

    expect(preflight.status).toBe('download-only');
  });
});

function playerWithCores(...cores: string[]) {
  return {
    cores,
    discMedia: true,
  };
}

function formats(key: string, core: string, ...extensions: string[]) {
  return extensions.map(
    (extension) =>
      [
        key,
        extension,
        core,
      ] as const,
  );
}

function unsupportedFormats(key: string, ...extensions: string[]) {
  return extensions.map(
    (extension) =>
      [
        key,
        extension,
      ] as const,
  );
}

describe('getBrowserPlaybackSupport', () => {
  it('maps every core advertised by the player pin', () => {
    expect(
      [
        ...new Set(browserPlaybackPlatforms.map((platform) => platform.core)),
      ].sort(),
    ).toEqual(
      [
        ...emulatorJsPin.cores,
      ].sort(),
    );
  });

  it.each([
    ...formats('n64', 'mupen64plus_next', 'z64', 'n64', 'v64'),
    ...formats('genesis', 'genesis_plus_gx', 'md', 'gen', 'bin', 'smd'),
    ...formats('sms', 'smsplus', 'sms'),
    ...formats('gg', 'genesis_plus_gx', 'gg'),
    ...formats('2600', 'stella2014', 'a26', 'bin'),
    ...formats('5200', 'a5200', 'a52', 'bin'),
    ...formats('7800', 'prosystem', 'a78', 'bin'),
    ...formats('jaguar', 'virtualjaguar', 'j64', 'jag', 'rom', 'bin'),
    ...formats('lynx', 'handy', 'lnx', 'lyx'),
    ...formats('coleco', 'gearcoleco', 'col', 'cv', 'rom', 'bin'),
    ...formats('c64', 'vice_x64sc', 'crt'),
    ...formats('32x', 'picodrive', '32x'),
    ...formats('tg16', 'mednafen_pce', 'pce'),
    ...formats('sgx', 'mednafen_pce', 'sgx', 'pce'),
    ...formats('vb', 'beetle_vb', 'vb', 'vboy', 'bin'),
    ...formats('ngp', 'mednafen_ngp', 'ngp'),
    ...formats('ngpc', 'mednafen_ngp', 'ngc', 'ngpc', 'npc'),
    ...formats('ws', 'mednafen_wswan', 'ws'),
    ...formats('wsc', 'mednafen_wswan', 'wsc'),
    ...formats('nds', 'melonds', 'nds'),
  ])('launches %s .%s only when %s is advertised', (key, extension, core) => {
    const platformTitle = {
      ...title,
      system: {
        key,
        name: 'Custom label',
        compactLabel: 'Custom',
      },
    };
    const manifest = {
      ...createManifest(`Games/Game.${extension.toUpperCase()}`, '1024'),
      systemKey: key,
    };
    expect(hasBrowserPlaybackPlatform(key, playerWithCores(core))).toBe(true);
    expect(hasBrowserPlaybackPlatform(key, playerWithCores())).toBe(false);
    expect(getBrowserPlaybackPreflight(platformTitle, release, playerWithCores(core)).status).toBe(
      'playable',
    );
    expect(
      getBrowserPlaybackSupport(platformTitle, release, manifest, playerWithCores(core)),
    ).toMatchObject({
      status: 'supported',
      candidate: {
        core,
        sizeBytes: 1024,
      },
    });
    expect(getBrowserPlaybackPreflight(platformTitle, release, playerWithCores()).status).toBe(
      'download-only',
    );
    expect(
      getBrowserPlaybackSupport(platformTitle, release, manifest, playerWithCores()).status,
    ).toBe('unsupported');
  });

  it.each([
    ...unsupportedFormats('n64', 'zip', 'ndd', 'bin'),
    ...unsupportedFormats('nes', 'z64'),
    ...unsupportedFormats('genesis', 'gg', 'cue', 'chd', 'zip'),
    ...unsupportedFormats('gg', 'md', '7z'),
    ...unsupportedFormats('sms', 'gg'),
    ...unsupportedFormats('segacd', 'bin'),
    ...unsupportedFormats('32x', 'bin', 'cue', 'md'),
    ...unsupportedFormats('psx', 'bin'),
    ...unsupportedFormats('nds', 'zip', '3ds', 'dsi'),
    ...unsupportedFormats('3ds', 'nds'),
    ...unsupportedFormats('tg16', 'cue', 'chd'),
    ...unsupportedFormats('tgcd', 'pce'),
    ...unsupportedFormats('sgx', 'iso'),
    ...unsupportedFormats('ngp', 'ngc'),
    ...unsupportedFormats('ngpc', 'ngp'),
    ...unsupportedFormats('ws', 'wsc'),
    ...unsupportedFormats('wsc', 'ws'),
    ...unsupportedFormats('c64', 'd64'),
    ...unsupportedFormats('2600', 'a78'),
    ...unsupportedFormats('coleco', 'zip'),
    ...unsupportedFormats('jaguar', 'cdi'),
    ...unsupportedFormats('neogeo', 'zip'),
  ])('does not infer support for %s from a .%s file', (key, extension) => {
    const platformTitle = {
      ...title,
      system: {
        key,
        name: 'Genesis',
        compactLabel: 'Genesis',
      },
    };
    const manifest = {
      ...createManifest(`game.${extension}`, '1024'),
      systemKey: key,
    };
    expect(
      getBrowserPlaybackSupport(
        platformTitle,
        release,
        manifest,
        playerWithCores(...emulatorJsPin.cores),
      ).status,
    ).toBe('unsupported');
  });

  it.each([
    [
      browserPlaybackMaxBytes,
      'playable',
      'supported',
    ],
    [
      browserPlaybackMaxBytes + 1,
      'download-only',
      'unsupported',
    ],
  ])('enforces the N64 full-object limit at %s bytes', (size, preflightStatus, supportStatus) => {
    const n64Title = {
      ...title,
      system: {
        key: 'n64',
        name: 'Nintendo 64',
        compactLabel: 'N64',
      },
    };
    const n64Release = {
      ...release,
      sizeBytes: String(size),
    };
    const manifest = {
      ...createManifest('Game.z64', String(size)),
      systemKey: 'n64',
    };
    expect(
      getBrowserPlaybackPreflight(n64Title, n64Release, playerWithCores(...emulatorJsPin.cores))
        .status,
    ).toBe(preflightStatus);
    expect(
      getBrowserPlaybackSupport(
        n64Title,
        n64Release,
        manifest,
        playerWithCores(...emulatorJsPin.cores),
      ).status,
    ).toBe(supportStatus);
  });

  it('checks DS metadata before fetching and checks the delivered file independently', () => {
    const ds = {
      system: {
        ...title.system,
        key: 'nds',
      },
    };
    const dsRelease = {
      ...release,
      sizeBytes: String(browserPlaybackMaxBytes),
      originalRom: {
        fileExtension: '.NDS',
        sizeBytes: String(browserPlaybackMaxBytes),
        sha1: 'a'.repeat(40),
      },
    };
    const manifest = {
      ...createManifest('Game.nds', dsRelease.sizeBytes),
      systemKey: 'nds',
    };
    const cores = [
      'melonds',
    ];
    expect(getBrowserPlaybackPreflight(ds, dsRelease, playerWithCores(...cores))).toMatchObject({
      status: 'playable',
      systemName: 'Nintendo DS',
      maxBytes: browserPlaybackMaxBytes,
    });
    expect(
      getBrowserPlaybackPreflight(
        ds,
        {
          ...dsRelease,
          originalRom: {
            ...dsRelease.originalRom,
            fileExtension: '.zip',
          },
        },
        playerWithCores(...cores),
      ).status,
    ).toBe('download-only');
    expect(
      getBrowserPlaybackSupport(ds, dsRelease, manifest, playerWithCores(...cores)).status,
    ).toBe('supported');
    manifest.items[0].relativePath = 'Game.zip';
    expect(
      getBrowserPlaybackSupport(ds, dsRelease, manifest, playerWithCores(...cores)).status,
    ).toBe('unsupported');
    manifest.items[0].relativePath = 'Game.nds';
    const oversized = String(browserPlaybackMaxBytes + 1);
    expect(
      getBrowserPlaybackPreflight(
        ds,
        {
          ...dsRelease,
          sizeBytes: oversized,
        },
        playerWithCores(...cores),
      ).status,
    ).toBe('download-only');
    manifest.items[0].sizeBytes = oversized;
    expect(
      getBrowserPlaybackSupport(ds, dsRelease, manifest, playerWithCores(...cores)).status,
    ).toBe('unsupported');
  });

  it('requires an available original item with a grant and complete delivery', () => {
    const manifest = createManifest('Game.sfc', release.sizeBytes);
    const [item] = manifest.items;
    for (const candidate of [
      {
        ...manifest,
        isDeliveryComplete: false,
      },
      {
        ...manifest,
        items: [
          {
            ...item,
            provenance: 'Derived' as const,
          },
        ],
      },
      {
        ...manifest,
        items: [
          {
            ...item,
            contentGrant: null,
          },
        ],
      },
      {
        ...manifest,
        items: [
          {
            ...item,
            isAvailable: false,
          },
        ],
      },
      {
        ...manifest,
        items: [
          {
            ...item,
            sha256: null,
          },
        ],
      },
    ]) {
      expect(getBrowserPlaybackSupport(title, release, candidate).status).toBe('unsupported');
    }
  });

  it('accepts a .bin cartridge but rejects the same file with a disk or unknown role', () => {
    const coleco = {
      system: {
        ...title.system,
        key: 'coleco',
      },
    };
    const manifest = {
      ...createManifest('Game.bin', '8192'),
      systemKey: 'coleco',
    };
    expect(getBrowserPlaybackSupport(coleco, release, manifest).status).toBe('supported');
    for (const role of [
      'disk',
      'unknown',
    ]) {
      manifest.items[0].role = role;
      expect(getBrowserPlaybackSupport(coleco, release, manifest).status).toBe('unsupported');
    }
  });

  it('rejects a shared .bin extension from another system or release', () => {
    const atari = {
      system: {
        ...title.system,
        key: '2600',
      },
    };
    const manifest = {
      ...createManifest('Game.bin', '4096'),
      systemKey: '5200',
    };
    expect(getBrowserPlaybackSupport(atari, release, manifest).status).toBe('unsupported');
    manifest.systemKey = '2600';
    manifest.releaseId = 'another-release';
    expect(getBrowserPlaybackSupport(atari, release, manifest).status).toBe('unsupported');
  });

  it('maps a small SNES manifest item to the EmulatorJS SNES core', () => {
    const support = getBrowserPlaybackSupport(
      title,
      release,
      createManifest('SNES/Super Metroid.sfc', '3145728'),
    );

    expect(support.status).toBe('supported');
    if (support.status === 'supported') {
      expect(support.candidate.core).toBe('snes9x');
      expect(support.candidate.systemName).toBe('SNES');
      expect(support.candidate.sizeBytes).toBe(3145728);
    }
  });

  it('maps NES and Game Boy manifest items to concrete EmulatorJS cores', () => {
    const nesSupport = getBrowserPlaybackSupport(
      {
        ...title,
        system: {
          key: 'nes',
          name: 'Nintendo Entertainment System',
          compactLabel: 'Nintendo Entertainment System',
        },
      },
      release,
      {
        ...createManifest('NES/Metroid.nes', '262144'),
        systemKey: 'nes',
      },
    );
    const gameBoySupport = getBrowserPlaybackSupport(
      {
        ...title,
        system: {
          key: 'gbc',
          name: 'Game Boy Color',
          compactLabel: 'Game Boy Color',
        },
      },
      release,
      {
        ...createManifest('GBC/Link.gb', '1048576'),
        systemKey: 'gbc',
      },
    );

    expect(nesSupport.status).toBe('supported');
    if (nesSupport.status === 'supported') {
      expect(nesSupport.candidate.core).toBe('fceumm');
    }

    expect(gameBoySupport.status).toBe('supported');
    if (gameBoySupport.status === 'supported') {
      expect(gameBoySupport.candidate.core).toBe('gambatte');
    }
  });

  it('rejects full-object candidates above the spike size ceiling', () => {
    const support = getBrowserPlaybackSupport(
      title,
      release,
      createManifest('SNES/Large.sfc', String(browserPlaybackMaxBytes + 1)),
    );

    expect(support.status).toBe('unsupported');
    if (support.status === 'unsupported') {
      expect(support.reason).toMatch(/too large/i);
    }
  });

  it('rejects valid Int64 manifest sizes above JavaScript precision without throwing', () => {
    const support = getBrowserPlaybackSupport(
      title,
      release,
      createManifest('SNES/Very Large.sfc', '9007199254740992'),
    );

    expect(support.status).toBe('unsupported');
  });

  it('rejects manifests with more than one item as multi-file', () => {
    const manifest = createManifest('SNES/Super Metroid.sfc', '3145728');
    manifest.runtime.contentType = 'unknown';
    manifest.items = [
      ...manifest.items,
      {
        ...manifest.items[0],
        relativePath: 'SNES/Super Metroid (Disc 2).sfc',
      },
    ];

    const support = getBrowserPlaybackSupport(title, release, manifest);

    expect(support.status).toBe('unsupported');
    if (support.status === 'unsupported') {
      expect(support.reason).toMatch(/multi-file/i);
    }
  });

  it('keeps a small PS2 CHD with PCSX2 runtime metadata unsupported in the browser', () => {
    const ps2Title = {
      ...title,
      system: {
        key: 'ps2',
        name: 'PlayStation 2',
        compactLabel: 'PS2',
      },
    };
    const ps2Release = {
      ...release,
      sizeBytes: '8192',
    };
    const manifest = {
      ...createManifest('PS2/Game.iso', '8192'),
      systemKey: 'ps2',
    };
    manifest.items[0].sha256 = 'a'.repeat(64);
    manifest.items[0].formats = [
      {
        format: 'chd',
        label: 'CHD',
        fileExtension: '.chd',
        state: 'available',
        relativePath: 'PS2/Game.chd',
        filename: 'Game.chd',
        sizeBytes: '4096',
        sha256: 'b'.repeat(64),
        profileVersion: 'chd-observed/v1',
        runtimeApplicability: [
          'pcsx2',
        ],
        runtime: {
          contentType: 'single_rom',
          launch: {
            type: 'file',
            relativePath: 'PS2/Game.chd',
          },
          packaging: 'direct_files',
          minimumInstallBytes: '4096',
        },
        contentGrant: {
          downloadUrl: '/delivery/content/chd',
          expiresAt: '2026-10-01T12:00:00Z',
        },
      },
    ];
    const availableCores = [
      ...emulatorJsPin.cores,
      'pcsx2',
    ];
    const preflight = getBrowserPlaybackPreflight(
      ps2Title,
      ps2Release,
      playerWithCores(...availableCores),
    );
    expect(preflight.status).toBe('download-only');
    if (preflight.status === 'download-only') expect(preflight.reason).toMatch(/not mapped/i);
    const support = getBrowserPlaybackSupport(
      ps2Title,
      ps2Release,
      manifest,
      playerWithCores(...availableCores),
    );
    expect(support.status).toBe('unsupported');
    if (support.status === 'unsupported')
      expect(support.reason).toMatch(/cartridge emulator core/i);
  });

  it('rejects unsupported cartridge mappings', () => {
    const support = getBrowserPlaybackSupport(
      {
        ...title,
        system: {
          key: 'psx',
          name: 'PlayStation',
          compactLabel: 'PlayStation',
        },
      },
      release,
      createManifest('PSX/Game.bin', '3145728'),
    );

    expect(support.status).toBe('unsupported');
    if (support.status === 'unsupported') {
      expect(support.reason).toMatch(/cartridge emulator core/i);
    }
  });

  it('gates mapped platforms against cores advertised by the player origin', () => {
    const preflight = getBrowserPlaybackPreflight(title, release, playerWithCores('mgba'));
    expect(preflight.status).toBe('download-only');
    if (preflight.status === 'download-only') {
      expect(preflight.reason).toMatch(/not mapped/i);
    }

    const support = getBrowserPlaybackSupport(
      title,
      release,
      createManifest('SNES/Super Metroid.sfc', '3145728'),
      playerWithCores('mgba'),
    );
    expect(support.status).toBe('unsupported');
  });

  it('keeps advertised cores playable under a narrowed selection', () => {
    const preflight = getBrowserPlaybackPreflight(
      {
        ...title,
        system: {
          key: 'gba',
          name: 'Game Boy Advance',
          compactLabel: 'Game Boy Advance',
        },
      },
      release,
      playerWithCores('mgba'),
    );
    expect(preflight.status).toBe('playable');
  });
});

function createManifest(relativePath: string, sizeBytes: string): ConsumerReleaseManifest {
  return {
    isDeliveryComplete: true,
    serverInstanceId: '11111111-1111-4111-8111-111111111111',

    releaseId: 'release-1',
    titleId: 'title-1',

    systemKey: 'snes',
    name: 'Super Metroid',
    revision: 'Rev 1',
    isComplete: true,
    // Runtime values mirror the real backend contract (ConsumerReleaseManifestRepository):
    // contentType is the runtime kind ("single_rom" | "unknown"), packaging is always
    // "direct_files". Single-file-ness is defined by the item count, not a vocabulary.
    runtime: {
      contentType: 'single_rom',
      launch: {
        type: 'file',
        relativePath,
      },
      packaging: 'direct_files',
      minimumInstallBytes: sizeBytes,
    },
    items: [
      {
        relativePath,
        role: 'rom',
        provenance: 'Original',
        formats: [],
        sizeBytes,
        sha256: 'abc123',
        isAvailable: true,
        contentGrant: {
          downloadUrl: '/delivery/content/signed-token',
          expiresAt: '2026-06-05T12:00:00Z',
        },
      },
    ],
  };
}

describe('single-disc launch plans', () => {
  const discTitle = (key: string) => ({
    ...title,
    system: {
      ...title.system,
      key,
    },
  });
  const discManifest = (systemKey: string, path: string, size = '750000000') => ({
    ...createManifest(path, size),
    systemKey,
  });
  const discRelease = {
    ...release,
    sizeBytes: '750000000',
  };
  it.each([
    ...formats('psx', 'pcsx_rearmed', 'iso', 'chd'),
    ...formats('saturn', 'yabause', 'chd', 'iso'),
    ...formats('segacd', 'genesis_plus_gx', 'chd', 'iso'),
    ...formats('tgcd', 'mednafen_pce', 'chd'),
    ...formats('3do', 'opera', 'iso', 'chd'),
  ])('accepts a full-size %s .%s with %s only', (key, extension, core) => {
    const game = discTitle(key);
    const manifest = discManifest(key, `Disc.${extension.toUpperCase()}`);
    manifest.items[0].role = 'disk';
    expect(getBrowserPlaybackPreflight(game, discRelease, playerWithCores(core))).toMatchObject({
      status: 'playable',
      maxBytes: DISC_LIMITS.bytes,
    });
    expect(
      getBrowserPlaybackSupport(game, discRelease, manifest, playerWithCores(core)),
    ).toMatchObject({
      status: 'supported',
      candidate: {
        core,
        sizeBytes: 750000000,
        disc: {
          system: key,
          tracks: [],
        },
      },
    });
    expect(getBrowserPlaybackSupport(game, discRelease, manifest, playerWithCores()).status).toBe(
      'unsupported',
    );
    expect(
      getBrowserPlaybackPreflight(
        game,
        {
          ...discRelease,
          sizeBytes: String(DISC_LIMITS.bytes + 1),
        },
        playerWithCores(core),
      ).status,
    ).toBe('download-only');
  });
  const dolphin = playerWithCores('dolphin');
  const gameCube = discTitle('gc');
  const gameCubeRelease = {
    ...release,
    sizeBytes: String(DISC_LIMITS.gameCubeBytes),
  };
  function storedDisc() {
    const manifest = discManifest('gc', 'Title/Disc.iso', gameCubeRelease.sizeBytes);
    const item = manifest.items[0];
    item.sha256 = 'a'.repeat(64);
    const stored = discManifest('gc', 'Title/Disc.rvz', '640000000');
    item.formats.push({
      format: 'rvz',
      state: 'available',
      runtimeApplicability: [
        'dolphin',
      ],
      label: 'RVZ',
      profileVersion: 'rvz-import/v1',
      relativePath: stored.items[0].relativePath,
      runtime: stored.runtime,
      sizeBytes: stored.items[0].sizeBytes,
      sha256: 'b'.repeat(64),
      contentGrant: {
        downloadUrl: '/delivery/content/stored',
        expiresAt: '2099-02-01',
      },
    });
    return manifest;
  }

  it('prefers a smaller, explicitly compatible stored disc and retains the original item', () => {
    const manifest = storedDisc();
    const original = structuredClone(manifest);
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toMatchObject({
      status: 'supported',
      candidate: {
        sizeBytes: 640000000,
        item: original.items[0],
        disc: {
          storedImage: {
            relativePath: 'Title/Disc.rvz',
            sha256: 'b'.repeat(64),
            contentGrant: {
              downloadUrl: '/delivery/content/stored',
            },
          },
        },
      },
    });
    expect(manifest).toEqual(original);
  });

  it.each([
    {
      state: 'preparing' as const,
    },
    {
      runtimeApplicability: [],
    },
    {
      runtimeApplicability: [
        'other',
      ],
    },
    {
      sha256: null,
    },
    {
      sha256: 'bad',
    },
    {
      contentGrant: null,
    },
    {
      runtime: null,
    },
    {
      sizeBytes: '0',
    },
    {
      runtime: discManifest('gc', 'Other.rvz', '640000000').runtime,
    },
    {
      sizeBytes: gameCubeRelease.sizeBytes,
      runtime: discManifest('gc', 'Title/Disc.rvz', gameCubeRelease.sizeBytes).runtime,
    },
    {
      relativePath: '../Disc.rvz',
      runtime: discManifest('gc', '../Disc.rvz', '640000000').runtime,
    },
    {
      relativePath: 'Title/Disc.gcm',
      runtime: discManifest('gc', 'Title/Disc.gcm', '640000000').runtime,
    },
  ])('uses the validated original when a stored disc is unsuitable (%#)', (changes) => {
    const manifest = storedDisc();
    Object.assign(manifest.items[0].formats[0], changes);
    const support = getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin);
    if (support.status !== 'supported') throw new Error('Expected the original disc');
    expect(support.candidate.disc?.storedImage).toBeUndefined();
    expect(support.candidate.sizeBytes).toBe(Number(gameCubeRelease.sizeBytes));
  });

  it('falls back for malformed or missing format metadata', () => {
    const manifest = storedDisc();
    const item = manifest.items[0];
    for (const change of [
      () =>
        Object.assign(item.formats[0], {
          runtimeApplicability: 'not-dolphin',
        }),
      () =>
        Object.assign(item.formats[0], {
          runtimeApplicability: null,
        }),
      () => Reflect.deleteProperty(item, 'formats'),
    ]) {
      change();
      const support = getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin);
      if (support.status !== 'supported') throw new Error('Expected the original disc');
      expect(support.candidate.disc?.storedImage).toBeUndefined();
    }
  });

  it('requires one unambiguous stored format and a complete original release', () => {
    const manifest = storedDisc();
    const item = manifest.items[0];
    item.formats.push({
      ...item.formats[0],
    });
    const support = getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin);
    if (support.status !== 'supported') throw new Error('Expected the original disc');
    expect(support.candidate.disc?.storedImage).toBeUndefined();
    item.formats.pop();
    item.contentGrant = null;
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin).status).toBe(
      'unsupported',
    );
  });

  it.each([
    'rvz',
    'GCM',
    'iso',
  ])('launches one verified GameCube .%s up to a full disc', (ext) => {
    const manifest = discManifest('gc', `Title/Disc.${ext}`, gameCubeRelease.sizeBytes);
    expect(getBrowserPlaybackPreflight(gameCube, gameCubeRelease, dolphin)).toMatchObject({
      status: 'playable',
      maxBytes: 1_459_978_240,
    });
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toMatchObject({
      status: 'supported',
      candidate: {
        core: 'dolphin',
        sizeBytes: 1_459_978_240,
        disc: {
          system: 'gc',
          tracks: [],
        },
      },
    });
  });
  it('requires the negotiated Dolphin core and disc support before offering GameCube', () => {
    const image = discManifest('gc', 'Disc.rvz');
    expect(getBrowserPlaybackPreflight(gameCube, discRelease).status).toBe('needs-player');
    for (const capability of [
      {
        ...dolphin,
        cores: [
          'pcsx_rearmed',
        ],
      },
      {
        ...dolphin,
        discMedia: false,
      },
    ]) {
      expect(hasBrowserPlaybackPlatform('gc', capability)).toBe(false);
      expect(getBrowserPlaybackPreflight(gameCube, discRelease, capability).status).toBe(
        'download-only',
      );
      expect(getBrowserPlaybackSupport(gameCube, discRelease, image, capability).status).toBe(
        'unsupported',
      );
    }
    expect(getBrowserPlaybackSupport(gameCube, discRelease, image).status).toBe('unsupported');
  });

  it('keeps the layout warning for missing or incomplete GameCube discs', () => {
    const manifest = discManifest('gc', 'Disc.iso');
    manifest.isDeliveryComplete = false;
    manifest.items[0].isAvailable = false;
    manifest.items[0].contentGrant = null;
    const warning = {
      status: 'unsupported',
      reason: 'This release needs a complete, supported single-disc launch target.',
    };
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toEqual(
      warning,
    );
    manifest.items[0].formats.push({
      format: 'rvz',
      state: 'unsupported',
      label: 'RVZ',
      relativePath: 'Disc.rvz',
      runtimeApplicability: [],
      profileVersion: 'unknown',
    });
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toEqual(
      warning,
    );
    manifest.items[0].formats.push({
      ...manifest.items[0].formats[0],
      format: 'original',
      relativePath: 'Disc.iso',
    });
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toMatchObject({
      status: 'unsupported',
      reason: expect.stringContaining('check media verification'),
    });
    manifest.isComplete = false;
    expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin)).toEqual(
      warning,
    );
  });

  it('rejects incomplete, over-limit, unsupported and multi-file GameCube releases', () => {
    const tooLarge = String(DISC_LIMITS.gameCubeBytes + 1);
    for (const testRelease of [
      {
        ...gameCubeRelease,
        sizeBytes: tooLarge,
      },
      {
        ...gameCubeRelease,
        isComplete: false,
      },
    ])
      expect(getBrowserPlaybackPreflight(gameCube, testRelease, dolphin).status).toBe(
        'download-only',
      );
    const multi = discManifest('gc', 'Disc1.rvz');
    multi.items.push(...discManifest('gc', 'Disc2.rvz', '100').items);
    for (const manifest of [
      discManifest('gc', 'Disc.chd'),
      discManifest('gc', 'Disc.iso', tooLarge),
      multi,
    ]) {
      expect(getBrowserPlaybackSupport(gameCube, gameCubeRelease, manifest, dolphin).status).toBe(
        'unsupported',
      );
    }
  });

  it('requires disc support independently of a shared cartridge core', () => {
    const older = {
      cores: [
        'genesis_plus_gx',
      ],
    };
    const disc = discTitle('segacd');
    expect(hasBrowserPlaybackPlatform('genesis', older)).toBe(true);
    expect(hasBrowserPlaybackPlatform('segacd', older)).toBe(false);
    expect(getBrowserPlaybackPreflight(disc, discRelease, older).status).toBe('download-only');
    expect(
      getBrowserPlaybackSupport(disc, discRelease, discManifest('segacd', 'Game.chd'), older)
        .status,
    ).toBe('unsupported');
  });
  function cueManifest() {
    const manifest = discManifest('psx', 'Game/Game.cue', '200');
    manifest.items.unshift(createManifest('Game/Track.bin', '740000000').items[0]);
    return manifest;
  }
  const game = discTitle('psx');
  it('follows the manifest launch target even when the CUE comes last or is derived', () => {
    const manifest = cueManifest();
    const support = {
      status: 'supported',
      candidate: {
        item: manifest.items[1],
        sizeBytes: 740000200,
        disc: {
          system: 'psx',
          tracks: [
            manifest.items[0],
          ],
        },
      },
    };
    expect(getBrowserPlaybackSupport(game, discRelease, manifest)).toMatchObject(support);
    manifest.isComplete = false;
    const incomplete = {
      ...discRelease,
      isComplete: false,
    };
    expect(getBrowserPlaybackSupport(game, incomplete, manifest).status).toBe('unsupported');
    manifest.items[1].provenance = 'Derived';
    expect(getBrowserPlaybackPreflight(game, incomplete).status).toBe('needs-manifest');
    expect(getBrowserPlaybackSupport(game, incomplete, manifest)).toMatchObject(support);
    manifest.isDeliveryComplete = false;
    expect(getBrowserPlaybackSupport(game, incomplete, manifest).status).toBe('unsupported');
  });
  it('rejects incomplete, ambiguous, over-limit or cross-directory disc layouts', () => {
    const changes: ((manifest: ConsumerReleaseManifest) => void)[] = [
      (m) => {
        m.runtime.launch = null;
      },
      (m) => {
        m.runtime.packaging = 'archive';
      },
      (m) => {
        m.releaseId = 'unrelated';
      },
      (m) => {
        m.items[0].isAvailable = false;
      },
      (m) => {
        m.items[0].contentGrant = null;
      },
      (m) => {
        m.items[0].provenance = 'Derived';
      },
      (m) => {
        m.items[0].relativePath = 'Other/a.bin';
      },
      (m) => {
        m.items[0].relativePath = 'Game/../a.bin';
      },
      (m) => {
        m.items[0].relativePath = 'Game/two.cue';
      },
      (m) => {
        m.items[0].role = 'patch';
      },
      (m) => {
        m.items.shift();
      },
      (m) => {
        m.items[0].sizeBytes = String(DISC_LIMITS.bytes);
      },
      (m) => {
        m.items[1].sizeBytes = String(DISC_LIMITS.cueBytes + 1);
      },
      (m) => {
        m.items.push({
          ...m.items[0],
          relativePath: 'Game/TRACK.BIN',
          sizeBytes: '1',
        });
      },
    ];
    for (const change of changes) {
      const manifest = cueManifest();
      change(manifest);
      expect(getBrowserPlaybackSupport(game, discRelease, manifest).status).toBe('unsupported');
    }
    expect(
      getBrowserPlaybackSupport(discTitle('tgcd'), discRelease, discManifest('tgcd', 'Game.iso'))
        .status,
    ).toBe('unsupported');
  });
});
