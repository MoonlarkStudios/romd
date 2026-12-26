import * as protocol from '@romd/player-protocol';
import { IDBFactory, IDBObjectStore, IDBOpenDBRequest } from 'fake-indexeddb';
import { PlayerBridge } from './bridge';
import type { PlayerRuntimeConfig } from './config';
import * as dolphin from './dolphin';
import { browserSaveDatabase, scopeBrowserSaveDatabase } from './saveStorage';
import { FRAME_CAPTURE_TIMEOUT_MS } from './saves';
import { SAVE_FLUSH_GRACE_MS } from './shutdown';
import * as stateStorage from './stateStorage';
import { openStateStorage } from './stateStorage';

// jsdom's Blob cannot be read as bytes; browsers' can.
Blob.prototype.arrayBuffer ??= function arrayBuffer(this: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(this);
  });
};

class StubMessagePort {
  readonly messages: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly start = vi.fn();
  readonly close = vi.fn();

  postMessage(message: unknown): void {
    this.messages.push(message);
  }

  receive(message: unknown): void {
    this.onmessage?.({
      data: message,
    } as MessageEvent);
  }
}

class StubEmulator {
  paused = false;
  controlMenu = document.createElement('div');
  elements = {
    bottomBar: {
      gamepad: [
        document.createElement('button'),
      ],
    },
  };
  pause() {
    this.paused = true;
  }
  play() {
    this.paused = false;
  }
  readonly callbacks = new Map<string, Array<(data?: unknown) => void>>();
  readonly callEvent = vi.fn((event: 'exit') => {
    const callbacks = this.callbacks.get(event) ?? [];
    for (const callback of callbacks) {
      callback();
    }
    return callbacks.length + 1;
  });

  on(event: string, callback: (data?: unknown) => void): void {
    const callbacks = this.callbacks.get(event) ?? [];
    callbacks.push(callback);
    this.callbacks.set(event, callbacks);
  }

  emit(event: string, data?: unknown): void {
    for (const callback of this.callbacks.get(event) ?? []) {
      callback(data);
    }
  }
}

const config: PlayerRuntimeConfig = {
  schemaVersion: 1,
  protocol: 2,
  emulatorJs: {
    version: '4.2.3',
    source: 'cdn',
    dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
  },
  cores: [
    'fceumm',
    'genesis_plus_gx',
    'smsplus',
    'mupen64plus_next',
    'picodrive',
    'gearcoleco',
    'melonds',
    'pcsx_rearmed',
    'yabause',
    'mednafen_pce',
    'opera',
  ],
  allowedParents: [
    'https://romd.example',
  ],
};

const parentWindow = {} as WindowProxy;
const contentSha256 = 'a'.repeat(64);
const saveId = 'b'.repeat(64);
const saveName = `romd-v2-${saveId}`;

// jsdom has no canvas to draw, so every checkpoint gets a stand-in picture.
vi.mock('./timelinePreview', async (original) => ({
  ...(await original<typeof import('./timelinePreview')>()),
  createTimelinePreview: () => ({
    capture: async () =>
      new Blob([
        'png',
      ]),
    dispose: () => undefined,
  }),
}));

describe('PlayerBridge', () => {
  const createObjectURL = vi.fn(() => 'blob:https://play.romd.example/player-rom');
  const revokeObjectURL = vi.fn();
  const scopeSaveDatabase = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '<div id="game"></div><div id="status"></div>';
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    scopeSaveDatabase.mockReset();
    window.EJS_emulator = undefined;
    window.EJS_ready = undefined;
    window.EJS_onGameStart = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts exactly one init from window.parent at an allowed origin', () => {
    const bridge = createBridge();
    const rejectedSource = new StubMessagePort();
    dispatchInit(rejectedSource, 'https://romd.example', {} as WindowProxy);
    expect(rejectedSource.messages).toHaveLength(0);

    const rejectedOrigin = new StubMessagePort();
    dispatchInit(rejectedOrigin, 'https://evil.example', parentWindow);
    expect(rejectedOrigin.messages).toHaveLength(0);

    const accepted = new StubMessagePort();
    dispatchInit(accepted, 'https://romd.example', parentWindow);
    expect(accepted.messages).toEqual([
      {
        type: 'hello',
        features: [
          'launch-navigation',
          'session-controls',
          'coleco-bios',
          'disc-media',
          'session-shell',
          'session-bindings',
          'session-layouts',
          'session-sound',
          'session-saves',
          'session-resume',
          'session-transport',
        ],
        protocol: 2,
        emulatorJs: {
          version: '4.2.3',
          source: 'cdn',
        },
        cores: config.cores,
      },
    ]);
    expect(accepted.start).toHaveBeenCalledOnce();

    const duplicate = new StubMessagePort();
    dispatchInit(duplicate, 'https://romd.example', parentWindow);
    expect(duplicate.messages).toHaveLength(0);
    bridge.dispose();
  });

  it('rejects init messages without one transferred port', () => {
    const bridge = createBridge();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'init',
          protocol: 2,
        },
        origin: 'https://romd.example',
        source: parentWindow,
        ports: [],
      }),
    );

    const port = new StubMessagePort();
    dispatchInit(port, 'https://romd.example', parentWindow);
    expect(port.messages).toHaveLength(1);
    bridge.dispose();
  });

  it('rejects malformed load messages and unadvertised cores', () => {
    const { bridge, port } = initializedBridge();
    port.receive({
      type: 'load',
      core: 'fceumm',
      rom: 'not-a-blob',
    });
    expect(lastMessage(port)).toMatchObject({
      event: 'error',
      code: 'invalid-message',
    });

    port.receive(
      validLoad({
        core: 'snes9x',
      }),
    );
    expect(lastMessage(port)).toMatchObject({
      event: 'error',
      code: 'unsupported-core',
    });
    expect(createObjectURL).not.toHaveBeenCalled();
    bridge.dispose();
  });

  describe('GameCube', () => {
    const withDolphin = {
      ...config,
      discMedia: true,
      cores: [
        ...config.cores,
        'dolphin',
      ],
    };
    const loadDisc = () =>
      validLoad({
        core: 'dolphin',
        relativePath: 'Game.RVZ',
        disc: {
          system: 'gc',
          tracks: [],
        },
      });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    it('does not advertise Dolphin or accept its disc when isolation is unavailable', () => {
      vi.stubGlobal('crossOriginIsolated', false);
      const bridge = createBridge(withDolphin);
      const port = new StubMessagePort();
      dispatchInit(port, 'https://romd.example', parentWindow);
      expect(lastMessage(port).cores).toEqual(config.cores);
      port.receive(loadDisc());
      expect(lastMessage(port)).toMatchObject({
        event: 'error',
        code: 'unsupported-core',
        message: expect.stringContaining('WebGPU'),
      });
      expect(createObjectURL).not.toHaveBeenCalled();
      bridge.dispose();
    });

    function dolphinBridge(runtime: PlayerRuntimeConfig = withDolphin) {
      vi.spyOn(protocol, 'supportsDolphin').mockReturnValue(true);
      const prepare = vi.spyOn(dolphin, 'prepareDolphinPackage').mockResolvedValue({
        probeRelaxedMadd: () => 'fused',
        startDolphinGPU: vi.fn(),
        capturePNG: vi.fn(),
      });
      const bridge = createBridge(runtime);
      const port = new StubMessagePort();
      dispatchInit(port, 'https://romd.example', parentWindow);
      expect(lastMessage(port).cores).toContain('dolphin');
      return {
        bridge,
        port,
        prepare,
      };
    }

    it.each([
      true,
      false,
      undefined,
    ])('binds the player compiler setting %s to the same disc and save', async (dolphinRustEnabled) => {
      const policy = vi.spyOn(dolphin, 'configureDolphin');
      const { bridge, port } = dolphinBridge({
        ...withDolphin,
        dolphinRustEnabled,
      });
      port.receive(loadDisc());
      await vi.advanceTimersByTimeAsync(0);
      expect(policy).toHaveBeenCalledWith(
        window,
        expect.anything(),
        expect.any(Function),
        dolphinRustEnabled === true,
      );
      expect(window.EJS_gameName).toBe(`${saveName}.rvz`);
      bridge.dispose();
    });

    it('starts a verified disc with the profile identity, a local loader and no BIOS', async () => {
      const { bridge, port, prepare } = dolphinBridge();
      const load = loadDisc();
      port.receive(load);
      await vi.advanceTimersByTimeAsync(0);
      expect(prepare).toHaveBeenCalledWith(
        document,
        expect.objectContaining({
          name: `${saveName}.rvz`,
        }),
      );
      expect(createObjectURL).toHaveBeenCalledWith(load.rom);
      expect(window.EJS_gameName).toBe(`${saveName}.rvz`);
      expect(window.EJS_gameUrl).toBe('blob:https://play.romd.example/player-rom');
      expect(window.EJS_startOnLoaded).toBe(false);
      expect(window.EJS_externalFiles).toBeUndefined();
      expect(window.EJS_disableCue).toBe(true);
      expect(window.EJS_threads).toBe(true);
      expect(window.EJS_disableDatabases).toBe(true);
      expect(window.EJS_defaultOptions).toEqual({
        webgl2Enabled: 'enabled',
      });
      expect(document.head.querySelector('script')?.getAttribute('src')).toBe(
        new URL(`/dolphin/${dolphin.DOLPHIN_PACKAGE_VERSION}/data/loader.js`, window.location.href)
          .href,
      );
      window.EJS_emulator = new StubEmulator();
      window.EJS_ready?.();
      window.EJS_onGameStart?.();
      expect(lastMessage(port)).toMatchObject({
        event: 'game-started',
      });
      expect(revokeObjectURL).toHaveBeenCalledOnce();
      bridge.dispose();
    });

    it('previews compatible slots across package upgrades without launching the core', async () => {
      vi.useRealTimers();
      vi.stubGlobal('indexedDB', new IDBFactory());
      const storage = await openStateStorage(window.indexedDB, saveId);
      const details = {
        core: 'dolphin',
        emulatorJs: '4.2.3-1',
        savedAt: 123,
        thumbnail: null,
      };
      await storage.write('resume', new Uint8Array(1), details);
      await storage.write('quick', new Uint8Array(1), {
        ...details,
        emulatorJs: '4.2.3',
        savedAt: 456,
      });
      storage.close();
      const { bridge, port, prepare } = dolphinBridge();
      port.receive({
        type: 'resume-preview',
        core: 'dolphin',
        saveId,
      });
      await vi.waitFor(() =>
        expect(lastMessage(port)).toEqual({
          type: 'resume-preview',
          point: {
            slot: 'resume',
            savedAt: 123,
          },
        }),
      );
      expect(prepare).not.toHaveBeenCalled();
      bridge.dispose();
    });

    async function dolphinSaves(resume = false) {
      vi.stubGlobal('indexedDB', new IDBFactory());
      const storage = {
        list: vi.fn().mockResolvedValue([]),
        read: vi.fn(),
        write: vi.fn(),
        remove: vi.fn(),
        readBackup: vi.fn().mockResolvedValue({
          savedAt: 123,
          save: new Uint8Array([
            4,
          ]),
        }),
        writeBackup: vi.fn(),
        close: vi.fn(),
      };
      vi.spyOn(stateStorage, 'openStateStorage').mockResolvedValue(storage);
      const silenceUntilRestore = vi.fn();
      const beginShutdown = vi.fn();
      const restore = vi.fn(async (load: () => void) => load());
      const dispose = vi.fn();
      vi.spyOn(dolphin, 'configureDolphin').mockReturnValue({
        beginShutdown,
        silenceUntilRestore,
        restore,
        dispose,
      });
      const { bridge, port } = dolphinBridge();
      for (const type of [
        'enable-controls',
        'enable-shell',
        'enable-saves',
        'enable-transport',
      ])
        port.receive({
          type,
        });
      port.receive({
        ...loadDisc(),
        resumeEnabled: true,
        ...(resume && {
          resume: {
            slot: 'resume',
            savedAt: 123,
          },
        }),
      });
      await vi.advanceTimersByTimeAsync(0);
      const { emulator, files, savePath } = savesEmulator();
      // Even a pre-existing, unrelated save file must never become a memory card.
      files.set(
        savePath,
        new Uint8Array([
          5,
        ]),
      );
      emulator.paused = true;
      window.EJS_emulator = emulator;
      window.EJS_ready?.();
      window.EJS_onGameStart?.();
      expect(silenceUntilRestore).toHaveBeenCalledTimes(resume ? 1 : 0);
      expect(storage.read).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      return {
        bridge,
        port,
        emulator,
        storage,
        beginShutdown,
        restore,
        dispose,
      };
    }

    it.each([
      'shutdown',
      'exit',
    ])('cancels pending restores before the %s flush grace', async (path) => {
      const { bridge, port, emulator, storage, beginShutdown, restore, dispose } =
        await dolphinSaves();
      storage.read.mockResolvedValue(new Uint8Array(protocol.DOLPHIN_STATE_BYTES));
      const syncfs = vi.fn((_populate: boolean, done: () => void) => done());
      Object.assign(emulator.gameManager.FS, {
        syncfs,
        unmount: vi.fn(),
      });
      let rejectRestore!: (error: Error) => void;
      restore.mockReturnValueOnce(
        new Promise<void>((_, reject) => {
          rejectRestore = reject;
        }),
      );
      port.receive({
        type: 'saves-request',
        id: 42,
        action: 'load-state',
        slot: 'quick',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(restore).toHaveBeenCalledOnce();
      if (path === 'shutdown')
        port.receive({
          type: 'shutdown',
        });
      else emulator.emit('exit');
      expect(beginShutdown).toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
      rejectRestore(new Error('closed'));
      await vi.advanceTimersByTimeAsync(SAVE_FLUSH_GRACE_MS);
      expect(syncfs).toHaveBeenCalledOnce();
      expect(resultFor(port, 42)).toBeUndefined();
      expect(dispose).toHaveBeenCalledOnce();
      bridge.dispose();
    });

    it.each([
      'pause',
      'open-controls',
      'close-controls',
      'resume',
    ] as const)('keeps RetroArch running through quick load and applies the latest %s control', async (action) => {
      const { bridge, port, emulator, storage, restore } = await dolphinSaves();
      emulator.paused = false;
      storage.read.mockResolvedValue(new Uint8Array(protocol.DOLPHIN_STATE_BYTES));
      let finish!: () => void;
      restore.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      port.receive({
        type: 'saves-request',
        id: 7,
        action: 'load-state',
        slot: 'quick',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(restore).toHaveBeenCalledOnce();
      port.receive({
        type: 'control',
        action: 'pause',
      });
      const open = vi.spyOn(emulator.elements.bottomBar.gamepad[0], 'click');
      if (action === 'close-controls')
        port.receive({
          type: 'control',
          action: 'open-controls',
        });
      if (action !== 'pause')
        port.receive({
          type: 'control',
          action,
        });
      await vi.advanceTimersByTimeAsync(500);
      expect(emulator.paused).toBe(false);
      expect(emulator.gameManager.screenshot).not.toHaveBeenCalled();
      finish();
      await vi.advanceTimersByTimeAsync(500);
      expect(resultFor(port, 7)?.ok).toBe(true);
      expect(emulator.paused).toBe(action !== 'resume');
      expect(open).toHaveBeenCalledTimes(action === 'open-controls' ? 1 : 0);
      if (action === 'close-controls') expect(emulator.controlMenu.style.display).toBe('none');
      expect(emulator.gameManager.screenshot).toHaveBeenCalledTimes(action === 'pause' ? 1 : 0);
      bridge.dispose();
    });

    it('lets menu controls run during a pending GameCube storage read', async () => {
      const { bridge, port, emulator, storage } = await dolphinSaves();
      emulator.paused = false;
      let complete!: () => void;
      storage.read.mockReturnValueOnce(
        new Promise<null>((resolve) => {
          complete = () => resolve(null);
        }),
      );
      port.receive({
        type: 'saves-request',
        id: 8,
        action: 'load-state',
        slot: 'quick',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.read).toHaveBeenCalledOnce();
      port.receive({
        type: 'control',
        action: 'pause',
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(emulator.paused).toBe(true);
      port.receive({
        type: 'control',
        action: 'resume',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(emulator.paused).toBe(false);
      expect(resultFor(port, 8)).toBeUndefined();
      complete();
      await vi.advanceTimersByTimeAsync(0);
      expect(resultFor(port, 8)?.ok).toBe(false);
      bridge.dispose();
    });

    it('cancels the disc deadline before the exit grace period', async () => {
      const { bridge, port } = dolphinBridge();
      port.receive(loadDisc());
      await vi.advanceTimersByTimeAsync(0);
      const emulator = new StubEmulator();
      window.EJS_emulator = emulator;
      window.EJS_ready?.();
      emulator.emit('start-clicked');
      await vi.advanceTimersByTimeAsync(119_999);
      port.receive({
        type: 'shutdown',
      });
      emulator.emit('start-clicked');
      window.EJS_onGameStart?.();
      await vi.advanceTimersByTimeAsync(SAVE_FLUSH_GRACE_MS);
      expect(port.messages).not.toContainEqual(
        expect.objectContaining({
          event: 'error',
        }),
      );
      expect(port.messages).not.toContainEqual(
        expect.objectContaining({
          event: 'game-started',
        }),
      );
      expect(lastMessage(port)).toMatchObject({
        event: 'exit',
      });
      bridge.dispose();
    });

    it('silences a GameCube resume before reading storage and fails closed on a missing slot', async () => {
      const { bridge, port, emulator, storage } = await dolphinSaves(true);
      expect(storage.read).toHaveBeenCalledExactlyOnceWith('resume', {
        core: 'dolphin',
        emulatorJs: '4.2.3-1',
        savedAt: 123,
      });
      expect(emulator.gameManager.loadState).not.toHaveBeenCalled();
      expect(lastMessage(port)).toMatchObject({
        event: 'error',
        code: 'resume-unavailable',
      });
      bridge.dispose();
    });

    it('refuses game-save commands and never reads or advertises memory-card data', async () => {
      const { bridge, port, emulator, storage } = await dolphinSaves();
      const file = new Blob([
        'not a card',
      ]);
      const read = vi.spyOn(file, 'arrayBuffer');
      emulator.emit(
        'saveSaveFiles',
        new Uint8Array([
          6,
        ]),
      );
      port.receive({
        type: 'control',
        action: 'pause',
      });
      port.receive({
        type: 'saves-request',
        id: 1,
        action: 'insert-game-save',
        file,
      });
      port.receive({
        type: 'saves-request',
        id: 2,
        action: 'export-game-save',
      });
      port.receive({
        type: 'saves-request',
        id: 3,
        action: 'restore-game-save',
      });
      await vi.advanceTimersByTimeAsync(500);
      for (const id of [
        1,
        2,
        3,
      ])
        expect(resultFor(port, id)?.ok).toBe(false);
      const reports = savesReports(port);
      expect(reports.length).toBeGreaterThan(0);
      for (const report of reports)
        expect(report.gameSave).toEqual({
          exists: false,
          backupSavedAt: null,
        });
      expect(port.messages).not.toContainEqual({
        type: 'event',
        event: 'save-updated',
      });
      expect(port.messages).toContainEqual(
        expect.objectContaining({
          type: 'transport',
          rewind: false,
        }),
      );
      expect(read).not.toHaveBeenCalled();
      expect(emulator.gameManager.getSaveFile).not.toHaveBeenCalled();
      expect(emulator.gameManager.loadSaveFiles).not.toHaveBeenCalled();
      expect(emulator.gameManager.restart).not.toHaveBeenCalled();
      expect(storage.readBackup).not.toHaveBeenCalled();
      expect(storage.writeBackup).not.toHaveBeenCalled();
      bridge.dispose();
    });

    it('keeps quick and resume slots intact on a bad capture and accepts full Dolphin states', async () => {
      const { bridge, port, emulator, storage } = await dolphinSaves();
      port.receive({
        type: 'saves-request',
        id: 1,
        action: 'save-state',
        slot: 'quick',
      });
      port.receive({
        type: 'saves-request',
        id: 2,
        action: 'save-state',
        slot: 'resume',
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(resultFor(port, 1)?.ok).toBe(false);
      expect(resultFor(port, 2)?.ok).toBe(false);
      expect(storage.write).not.toHaveBeenCalled();
      const state = new Uint8Array(protocol.DOLPHIN_STATE_BYTES);
      emulator.gameManager.getState.mockReturnValueOnce(state);
      storage.read.mockResolvedValue(state);
      port.receive({
        type: 'saves-request',
        id: 3,
        action: 'save-state',
        slot: 'resume',
      });
      port.receive({
        type: 'saves-request',
        id: 4,
        action: 'load-state',
        slot: 'resume',
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(resultFor(port, 3)?.ok).toBe(true);
      expect(resultFor(port, 4)?.ok).toBe(true);
      expect(storage.write).toHaveBeenCalledOnce();
      expect(storage.write.mock.calls[0][0]).toBe('resume');
      expect(storage.write.mock.calls[0][1]).toBe(state);
      expect(storage.write.mock.calls[0][2]).toMatchObject({
        core: 'dolphin',
        emulatorJs: '4.2.3-1',
      });
      expect(emulator.gameManager.loadState.mock.calls[0][0]).toBe(state);
      expect(emulator.gameManager.getSaveFile).not.toHaveBeenCalled();
      expect(storage.readBackup).not.toHaveBeenCalled();
      expect(storage.writeBackup).not.toHaveBeenCalled();
      bridge.dispose();
    });
  });

  it('uses account-scoped storage identity and creates the ROM URL on the player origin', async () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    await Promise.resolve();

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(window.EJS_gameName).toBe(saveName);
    expect(window.EJS_gameUrl).toBe('blob:https://play.romd.example/player-rom');
    expect(window.EJS_core).toBe('fceumm');
    expect(window.EJS_startOnLoaded).toBe(false);
    expect(window.EJS_backgroundColor).toBe('transparent');
    expect(window.EJS_alignStartButton).toBe('center');
    expect(window.EJS_pathtodata).toBe('https://cdn.emulatorjs.org/4.2.3/data/');
    expect(document.title).toBe('Example Game — ROMD Player');
    expect(scopeSaveDatabase).toHaveBeenCalledExactlyOnceWith(window.indexedDB, saveId);
    expect(document.head.querySelector<HTMLScriptElement>('script')?.src).toBe(
      'https://cdn.emulatorjs.org/4.2.3/data/loader.js',
    );
    expect(window).not.toHaveProperty('EJS_onSaveState');
    expect(window).not.toHaveProperty('EJS_onLoadState');
    bridge.dispose();
  });

  it.each([
    'throw',
    'error',
  ])('stops before loading emulator assets when IndexedDB denies open (%s)', async (failure) => {
    const { bridge, port } = initializedBridge();
    const factory = new IDBFactory();
    const denied = new DOMException('Storage unavailable', 'SecurityError');
    const open = vi.spyOn(factory, 'open').mockImplementation(() => {
      if (failure === 'throw') throw denied;
      const request = new IDBOpenDBRequest();
      Object.defineProperty(request, 'error', {
        value: denied,
      });
      queueMicrotask(() => request.onerror?.(new Event('error')));
      return request;
    });
    scopeSaveDatabase.mockImplementationOnce(() => scopeBrowserSaveDatabase(factory, saveId));
    port.receive(validLoad());
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledExactlyOnceWith(browserSaveDatabase(saveId));
    expect(lastMessage(port)).toMatchObject({
      type: 'event',
      event: 'error',
      code: 'save-storage-failed',
      message: expect.stringContaining('Allow site storage'),
    });
    expect(document.head.querySelector('script')).toBeNull();
    bridge.dispose();
  });

  it('does not append a late loader after shutdown during the save check', async () => {
    const { bridge, port } = initializedBridge();
    scopeSaveDatabase.mockResolvedValueOnce(undefined);
    port.receive(validLoad());
    port.receive({
      type: 'shutdown',
    });
    await Promise.resolve();
    expect(document.head.querySelector('script')).toBeNull();
    bridge.dispose();
  });

  it('keeps the same ROM separate for two accounts and never selects the legacy shared identity', () => {
    const first = initializedBridge();
    first.port.receive(
      validLoad({
        saveId: 'b'.repeat(64),
      }),
    );
    const firstName = window.EJS_gameName;
    first.bridge.dispose();

    const second = initializedBridge();
    second.port.receive(
      validLoad({
        saveId: 'c'.repeat(64),
      }),
    );
    expect(window.EJS_gameName).not.toBe(firstName);
    expect(window.EJS_gameName).not.toBe(contentSha256);
    second.bridge.dispose();
  });

  it.each([
    [
      'mupen64plus_next',
      'Game.Z64',
      'z64',
      'n64',
    ],
    [
      'mupen64plus_next',
      'Game.N64',
      'n64',
      'n64',
    ],
    [
      'mupen64plus_next',
      'Game.V64',
      'v64',
      'n64',
    ],
    [
      'genesis_plus_gx',
      'Game.GG',
      'gg',
      'segaGG',
    ],
    ...[
      'md',
      'gen',
      'bin',
      'smd',
    ].map((extension) => [
      'genesis_plus_gx',
      `Game.${extension.toUpperCase()}`,
      extension,
      'segaMD',
    ]),
    [
      'smsplus',
      'Game.SMS',
      'sms',
      'segaMS',
    ],
    [
      'picodrive',
      'Game.32X',
      '32x',
      'sega32x',
    ],
  ])('launches %s %s directly without a generated CUE or title-based save name', (core, path, extension, controlScheme) => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core,
        relativePath: `Games/${path}`,
      }),
    );

    expect(window.EJS_gameName).toBe(saveName);
    expect(window.EJS_gameUrl).toBeInstanceOf(File);
    const rom = window.EJS_gameUrl as File;
    expect(rom.name).toBe(`${saveName}.${extension}`);
    expect(rom.size).toBe(3);
    expect(window.EJS_core).toBe(core);
    expect(window.EJS_controlScheme).toBe(controlScheme);
    expect(window.EJS_disableCue).toBe(true);
    bridge.dispose();
  });

  it('configures absolute DS touch input without locking the mouse', () => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core: 'melonds',
        relativePath: 'Nintendo DS/Example.NDS',
      }),
    );
    expect(window.EJS_gameUrl).toBeInstanceOf(File);
    expect((window.EJS_gameUrl as File).name).toBe(`${saveName}.nds`);
    expect(window.EJS_defaultOptions).toEqual({
      lockMouse: 'disabled',
      melonds_touch_mode: 'Touch',
    });
    expect(window.EJS_externalFiles).toBeUndefined();
    expect(createObjectURL).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it.each([
    [
      'psx',
      'pcsx_rearmed',
      'psx',
      '/scph5501.bin',
      524288,
    ],
    [
      'saturn',
      'yabause',
      'segaSaturn',
      '/saturn_bios.bin',
      524288,
    ],
    [
      'segacd',
      'genesis_plus_gx',
      'segaCD',
      '/bios_CD_J.bin',
      131072,
    ],
    [
      'tgcd',
      'mednafen_pce',
      'pce',
      '/syscard3.pce',
      262144,
    ],
    [
      '3do',
      'opera',
      '3do',
      '/panafz1.bin',
      1048576,
    ],
  ] as const)('mounts %s on %s without a cartridge control scheme', (system, core, controls, path, bytes) => {
    const { bridge, port } = initializedBridge();
    const bios = new Blob([
      new Uint8Array(bytes),
    ]);
    port.receive(
      validLoad({
        core,
        relativePath: 'Sample.CHD',
        disc: {
          system,
          tracks: [],
        },
        bios,
      }),
    );
    expect(window.EJS_externalFiles?.[path]).toBe(bios);
    expect(window.EJS_controlScheme).toBe(controls);
    expect(window.EJS_disableCue).toBe(true);
    expect((window.EJS_gameUrl as File).name).toBe(`${saveName}.chd`);
    bridge.dispose();
    expect(window.EJS_externalFiles).toEqual({});
  });
  it('prompts for a required disc BIOS and mounts a local file under fixed region names', () => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core: 'genesis_plus_gx',
        relativePath: 'sample.chd',
        disc: {
          system: 'segacd',
          tracks: [],
        },
      }),
    );
    const start = document.createElement('div');
    start.className = 'ejs_start_button';
    document.querySelector('#game')?.append(start);
    window.EJS_emulator = new StubEmulator();
    window.EJS_ready?.();
    expect(start.isConnected).toBe(false);
    const input = document.querySelector<HTMLInputElement>('input[type=file]');
    expect(input?.parentElement?.textContent).toContain('Sega CD BIOS (128 KiB');
    Object.defineProperty(input, 'files', {
      value: [
        new File(
          [
            new Uint8Array(131072),
          ],
          'local.bin',
        ),
      ],
    });
    input?.dispatchEvent(new Event('change'));
    expect(start.isConnected).toBe(true);
    const files = window.EJS_externalFiles;
    expect(files?.['/bios_CD_U.bin']?.size).toBe(131072);
    expect(files?.['/bios_CD_J.bin']).toBe(files?.['/bios_CD_U.bin']);
    expect(files?.['/bios_CD_E.bin']).toBe(files?.['/bios_CD_U.bin']);
    expect(files?.['/local.bin']).toBeUndefined();
    bridge.dispose();
    expect(files).toEqual({});
  });

  it('rebuilds a verified cue and mounts anonymous tracks before starting the loader', async () => {
    const { bridge, port } = initializedBridge();
    const rom = Object.assign(
      new Blob([
        'cue',
      ]),
      {
        text: async () => 'FILE "Original.bin" BINARY\nTRACK 01 MODE1/2352\nINDEX 01 00:00:00',
      },
    );
    const track = new Blob([
      'data',
    ]);
    port.receive(
      validLoad({
        core: 'pcsx_rearmed',
        relativePath: 'Disc.cue',
        rom,
        disc: {
          system: 'psx',
          tracks: [
            track,
          ],
          builtin: true,
        },
      }),
    );
    await Promise.resolve();
    expect(window.EJS_externalFiles).toEqual({
      '/romd-track-1.bin': track,
    });
    const file = window.EJS_gameUrl as File;
    expect(file.name).toBe(`${saveName}.cue`);
    const text = new TextDecoder().decode(new Uint8Array(await bytesOf(file)));
    expect(text).toContain('FILE "romd-track-1.bin" BINARY');
    expect(text).not.toContain('Original');
    window.EJS_emulator = new StubEmulator();
    window.EJS_ready?.();
    expect(lastMessage(port)).toMatchObject({
      event: 'ready',
    });
    bridge.dispose();
    expect(window.EJS_externalFiles).toEqual({});
  });
  it('keeps the previous scoped name for a CUE when browser states already exist', async () => {
    const previousSaveId = 'c'.repeat(64);
    const factory = new IDBFactory();
    const seeded = openStateStorage(factory, previousSaveId);
    await vi.runAllTimersAsync();
    (await seeded).close();
    vi.stubGlobal('indexedDB', factory);
    const { bridge, port } = initializedBridge();
    try {
      const rom = Object.assign(
        new Blob([
          'cue',
        ]),
        {
          text: async () => 'FILE "data.bin" BINARY\nTRACK 01 MODE1/2352\nINDEX 01 00:00:00',
        },
      );
      port.receive(
        validLoad({
          core: 'pcsx_rearmed',
          relativePath: 'Disc.cue',
          rom,
          disc: {
            system: 'psx',
            previousSaveId,
            tracks: [
              new Blob([
                'data',
              ]),
            ],
            builtin: true,
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(window.EJS_gameName).toBe(`romd-v2-${previousSaveId}`);
      expect((window.EJS_gameUrl as File).name).toBe(`romd-v2-${previousSaveId}.cue`);
    } finally {
      bridge.dispose();
      localStorage.removeItem(`romd.player.disc.${saveId}`);
      vi.unstubAllGlobals();
    }
  });
  it('refuses a CUE with missing tracks before the loader runs', async () => {
    const { bridge, port } = initializedBridge();
    const rom = Object.assign(
      new Blob([
        'cue',
      ]),
      {
        text: async () => 'FILE "a.bin" BINARY\nTRACK 01 MODE1/2352\nINDEX 01 00:00:00',
      },
    );
    const track = new Blob([
      'data',
    ]);
    port.receive(
      validLoad({
        core: 'pcsx_rearmed',
        relativePath: 'Disc.cue',
        rom,
        disc: {
          system: 'psx',
          tracks: [
            track,
            track,
          ],
          builtin: true,
        },
      }),
    );
    await Promise.resolve();
    expect(lastMessage(port)).toMatchObject({
      event: 'error',
      code: 'invalid-message',
    });
    expect(document.querySelector('script')).toBeNull();
    bridge.dispose();
  });

  it('mounts a ROMD BIOS at the core path and leaves Start available without a local prompt', () => {
    const { bridge, port } = initializedBridge();
    const bios = new Blob([
      new Uint8Array(8192),
    ]);
    port.receive(
      validLoad({
        core: 'gearcoleco',
        relativePath: 'Game.col',
        bios,
      }),
    );
    const start = document.createElement('div');
    start.className = 'ejs_start_button';
    document.querySelector('#game')?.append(start);
    window.EJS_emulator = new StubEmulator();
    window.EJS_ready?.();
    expect(start.isConnected).toBe(true);
    expect(document.querySelector('input[type=file]')).toBeNull();
    expect(window.EJS_externalFiles?.['/colecovision.rom']).toBe(bios);
    expect(createObjectURL).not.toHaveBeenCalled();
    bridge.dispose();
    expect(window.EJS_externalFiles).toEqual({});
  });

  it('waits for an 8 KiB local ColecoVision BIOS and drops it on disposal', () => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core: 'gearcoleco',
        relativePath: 'Game.COL',
      }),
    );
    const start = document.createElement('div');
    start.className = 'ejs_start_button';
    document.querySelector('#game')?.append(start);
    window.EJS_emulator = new StubEmulator();
    window.EJS_ready?.();

    const input = document.querySelector<HTMLInputElement>('input[type=file]');
    expect(input).not.toBeNull();
    expect(start.isConnected).toBe(false);
    const choose = (bytes: number) => {
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [
          new File(
            [
              new Uint8Array(bytes),
            ],
            'local-name.bin',
          ),
        ],
      });
      input?.dispatchEvent(new Event('change'));
    };
    choose(1024);
    expect(document.querySelector('[role=alert]')?.textContent).toContain('8,192');
    expect(window.EJS_externalFiles).toEqual({});
    expect(start.isConnected).toBe(false);
    choose(8192);
    expect(document.activeElement).toBe(start);
    expect(input?.isConnected).toBe(false);
    const bios = window.EJS_externalFiles?.['/colecovision.rom'];
    expect(bios?.size).toBe(8192);
    expect(bios).not.toBeInstanceOf(File);
    expect(window.EJS_defaultOptions).toBeUndefined();
    bridge.dispose();
    expect(window.EJS_externalFiles).toEqual({});
  });

  it('rejects a malformed cartridge filename without exposing its path to the runtime', () => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core: 'melonds',
        relativePath: 'Games.nds/unknown',
      }),
    );
    expect(lastMessage(port)).toMatchObject({
      event: 'error',
      code: 'invalid-message',
    });
    expect(createObjectURL).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it('reports a setup failure if the ColecoVision BIOS prompt cannot replace Start', () => {
    const { bridge, port } = initializedBridge();
    port.receive(
      validLoad({
        core: 'gearcoleco',
        relativePath: 'Game.col',
      }),
    );
    window.EJS_emulator = new StubEmulator();
    window.EJS_ready?.();
    expect(lastMessage(port)).toMatchObject({
      event: 'error',
      code: 'asset-loading-failed',
      message: expect.stringContaining('ColecoVision BIOS'),
    });
    bridge.dispose();
  });

  it('keeps launch keyboard-accessible and clears ready and playing overlays', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const button = document.createElement('div');
    button.className = 'ejs_start_button';
    document.querySelector('#game')?.appendChild(button);
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    window.EJS_emulator = new StubEmulator();

    window.EJS_ready?.();
    expect(button.getAttribute('role')).toBe('button');
    expect(button.tabIndex).toBe(0);
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
      }),
    );
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: ' ',
      }),
    );
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
      }),
    );
    expect(clicked).toHaveBeenCalledTimes(2);
    expect(document.querySelector<HTMLElement>('#status')?.hidden).toBe(true);
    window.EJS_onGameStart?.();
    expect(document.querySelector<HTMLElement>('#status')?.hidden).toBe(true);
    expect(document.body.dataset.playing).toBe('true');
    bridge.dispose();
  });

  it('focuses Start without a gamepad and forwards navigation only before launch', () => {
    const { bridge, port } = initializedBridge();
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      port.receive(
        validLoad({
          launchNavigation: true,
        }),
      );
      const button = document.createElement('div');
      button.className = 'ejs_start_button';
      document.querySelector('#game')?.appendChild(button);
      const emulator = new StubEmulator();
      window.EJS_emulator = emulator;
      window.EJS_ready?.();
      expect(document.activeElement).not.toBe(button);
      focused.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      expect(document.activeElement).toBe(button);
      function press(key: string, options?: KeyboardEventInit) {
        return button.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            ...options,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      expect(
        press('ArrowLeft', {
          altKey: true,
        }),
      ).toBe(true);
      expect(press('Tab')).toBe(true);
      expect(lastEvent(port)).toBe('ready');
      expect(press('ArrowUp')).toBe(false);
      expect(lastEvent(port)).toBe('launch-previous');
      expect(press('ArrowDown')).toBe(false);
      expect(lastEvent(port)).toBe('launch-next');
      expect(press('Escape')).toBe(false);
      expect(lastEvent(port)).toBe('launch-back');
      emulator.emit('start-clicked');
      expect(press('ArrowUp')).toBe(true);
      expect(lastEvent(port)).toBe('launch-back');
    } finally {
      focused.mockRestore();
      bridge.dispose();
    }
  });

  it.each([
    0,
    9,
  ])('starts once on a fresh, focused press of standard gamepad button %s', (index) => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const button = document.createElement('div');
    button.className = 'ejs_start_button';
    document.querySelector('#game')?.appendChild(button);
    const clicked = vi.fn();
    button.addEventListener('click', clicked);
    window.EJS_emulator = new StubEmulator();
    let pressed = true;
    let mapping = 'standard';
    const sample = vi.fn(() => [
      {
        index: 2,
        mapping,
        buttons: Array.from(
          {
            length: 17,
          },
          (_, i) => ({
            pressed: pressed && i === index,
          }),
        ),
      },
    ]);
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: sample,
    });
    try {
      window.EJS_ready?.();
      vi.advanceTimersByTime(32);
      expect(document.activeElement).toBe(button);
      expect(clicked).not.toHaveBeenCalled();
      pressed = false;
      vi.advanceTimersByTime(32);
      mapping = '';
      pressed = true;
      vi.advanceTimersByTime(32);
      mapping = 'standard';
      window.dispatchEvent(new Event('gamepadconnected'));
      vi.advanceTimersByTime(32);
      expect(clicked).not.toHaveBeenCalled();
      pressed = false;
      vi.advanceTimersByTime(32);
      focused.mockReturnValue(false);
      pressed = true;
      vi.advanceTimersByTime(32);
      focused.mockReturnValue(true);
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(32);
      expect(clicked).not.toHaveBeenCalled();
      pressed = false;
      vi.advanceTimersByTime(32);
      pressed = true;
      vi.advanceTimersByTime(32);
      expect(clicked).toHaveBeenCalledOnce();
      sample.mockClear();
      vi.advanceTimersByTime(100);
      expect(sample).not.toHaveBeenCalled();
    } finally {
      focused.mockRestore();
      Reflect.deleteProperty(navigator, 'getGamepads');
      bridge.dispose();
    }
  });

  it('stops listening for controller launch when the player shuts down before start', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const button = document.createElement('div');
    button.className = 'ejs_start_button';
    document.querySelector('#game')?.appendChild(button);
    window.EJS_emulator = new StubEmulator();
    const sample = vi.fn(() => []);
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: sample,
    });
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      window.EJS_ready?.();
      vi.advanceTimersByTime(32);
      expect(sample).toHaveBeenCalledOnce();
      port.receive({
        type: 'shutdown',
      });
      sample.mockClear();
      window.dispatchEvent(new Event('gamepadconnected'));
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(32);
      expect(sample).not.toHaveBeenCalled();
    } finally {
      focused.mockRestore();
      Reflect.deleteProperty(navigator, 'getGamepads');
      bridge.dispose();
    }
  });

  it('repairs gamepads at ready without controls opt-in and stops polling on shutdown', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const connected = vi.fn();
    const runtime = Object.assign(new StubEmulator(), {
      gamepadSelection: [
        '',
        '',
        '',
        '',
      ],
      gamepad: {
        gamepads: [
          {
            id: '8BitDo Pro',
            index: 3,
          },
        ],
        listeners: {
          connected,
          buttondown: vi.fn(),
          buttonup: vi.fn(),
          axischanged: vi.fn(),
        },
        terminate: vi.fn(),
        loop: vi.fn(),
      },
    });
    window.EJS_emulator = runtime;
    window.EJS_ready?.();
    window.EJS_ready?.();
    expect(connected).toHaveBeenCalledExactlyOnceWith({
      gamepadIndex: 0,
    });
    expect(runtime.gamepad.loop).toHaveBeenCalledOnce();
    port.receive({
      type: 'shutdown',
    });
    expect(runtime.gamepad.terminate).toHaveBeenCalledTimes(2);
    expect(runtime.gamepad.listeners.connected).toBe(connected);
    bridge.dispose();
    expect(runtime.gamepad.terminate).toHaveBeenCalledTimes(2);
  });

  it('enables controls only after opt-in and runtime start, and observes native pauses', () => {
    const { bridge, port } = initializedBridge();
    port.receive({
      type: 'enable-controls',
    });
    port.receive(validLoad());
    const runtime = new StubEmulator();
    window.EJS_emulator = runtime;
    window.EJS_ready?.();
    port.receive({
      type: 'control',
      action: 'pause',
    });
    expect(runtime.paused).toBe(false);
    window.EJS_onGameStart?.();
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'controls-ready',
    });
    runtime.pause();
    vi.advanceTimersByTime(200);
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'paused',
    });
    port.receive({
      type: 'control',
      action: 'resume',
    });
    expect(runtime.paused).toBe(false);
    expect(port.messages.at(-1)).toEqual({
      type: 'event',
      event: 'resumed',
    });
    bridge.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  function shellEmulator(): StubEmulator & {
    gamepad: {
      listeners: Record<string, () => void>;
    };
  } {
    return Object.assign(new StubEmulator(), {
      gamepad: {
        listeners: {
          buttondown: vi.fn(),
          buttonup: vi.fn(),
          axischanged: vi.fn(),
        },
      },
    });
  }

  it('installs the shell only after opt-in, drives it from the portal and removes it on shutdown', () => {
    const { bridge, port } = initializedBridge();
    port.receive({
      type: 'enable-controls',
    });
    port.receive({
      type: 'enable-shell',
    });
    port.receive(validLoad());
    window.EJS_emulator = shellEmulator();
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'shell-ready',
    });
    expect(document.body.dataset.shell).toBe('');

    port.receive({
      type: 'shell',
      mode: 'play',
      cursorHidden: true,
    });
    expect(document.documentElement.classList.contains('romd-cursor-hidden')).toBe(true);
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    );
    expect(port.messages.at(-1)).toEqual({
      type: 'event',
      event: 'menu-requested',
    });

    port.receive({
      type: 'shutdown',
    });
    expect(document.body.dataset.shell).toBeUndefined();
    expect(document.documentElement.classList.contains('romd-cursor-hidden')).toBe(false);
    bridge.dispose();
  });

  it('answers a timeline finish it cannot act on, so the portal is never left waiting', async () => {
    const { bridge, port } = initializedBridge();
    for (const type of [
      'enable-controls',
      'enable-shell',
      'enable-transport',
    ])
      port.receive({
        type,
      });
    port.receive(validLoad());
    window.EJS_emulator = shellEmulator();
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    port.receive({
      type: 'finish-timeline',
      index: null,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(port.messages.at(-1)).toEqual({
      type: 'event',
      event: 'timeline-closed',
    });
    port.receive({
      type: 'finish-timeline',
      index: 0,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(port.messages.at(-1)).toEqual({
      type: 'event',
      event: 'timeline-failed',
    });
    bridge.dispose();
  });

  it('reports the shell unavailable without session controls or a matching runtime', () => {
    const withoutControls = initializedBridge();
    withoutControls.port.receive({
      type: 'enable-shell',
    });
    withoutControls.port.receive(validLoad());
    window.EJS_emulator = shellEmulator();
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    expect(withoutControls.port.messages).toContainEqual({
      type: 'event',
      event: 'shell-unavailable',
    });
    expect(document.body.dataset.shell).toBeUndefined();
    withoutControls.bridge.dispose();
  });

  it('keeps the shell and its events off for a portal that never asks for it', () => {
    const { bridge, port } = initializedBridge();
    port.receive({
      type: 'enable-controls',
    });
    port.receive(validLoad());
    window.EJS_emulator = shellEmulator();
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    );
    for (const event of [
      'shell-ready',
      'shell-unavailable',
      'menu-requested',
    ]) {
      expect(port.messages).not.toContainEqual({
        type: 'event',
        event,
      });
    }
    expect(document.body.dataset.shell).toBeUndefined();
    bridge.dispose();
  });

  function soundEmulator(volume: number, muted: boolean) {
    const emulator = Object.assign(new StubEmulator(), {
      volume,
      muted,
      setVolume: vi.fn((next: number) => {
        emulator.muted = next === 0;
      }),
      saveSettings: vi.fn(),
    });
    return emulator;
  }

  it('reports the remembered sound after opt-in and applies changes from the portal', () => {
    const { bridge, port } = initializedBridge();
    port.receive({
      type: 'enable-sound',
    });
    port.receive(validLoad());
    const emulator = soundEmulator(0.3, false);
    window.EJS_emulator = emulator;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    expect(port.messages).toContainEqual({
      type: 'sound',
      volume: 0.3,
      muted: false,
    });

    port.receive({
      type: 'sound',
      volume: 0.7,
      muted: true,
    });
    expect(emulator.volume).toBe(0.7);
    expect(emulator.setVolume).toHaveBeenLastCalledWith(0);
    expect(emulator.saveSettings).toHaveBeenCalled();
    bridge.dispose();
  });

  it('stays silent about sound for a portal that never asks', () => {
    const unasked = initializedBridge();
    unasked.port.receive(validLoad());
    const emulator = soundEmulator(0.3, false);
    window.EJS_emulator = emulator;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    unasked.port.receive({
      type: 'sound',
      volume: 0.7,
      muted: false,
    });
    expect(emulator.setVolume).not.toHaveBeenCalled();
    expect(unasked.port.messages).not.toContainEqual(
      expect.objectContaining({
        type: 'sound',
      }),
    );
    unasked.bridge.dispose();
  });

  function savesEmulator() {
    const savePath = '/data/saves/Snes9x/game.srm';
    const files = new Map<string, Uint8Array>();
    const folders = new Set<string>();
    let deliver: (png: Uint8Array) => void = () => undefined;
    const emulator = Object.assign(shellEmulator(), {
      canvas: document.createElement('canvas'),
      Module: {} as {
        postMainLoop?: () => void;
      },
      gameManager: {
        supportsStates: () => true,
        getState: vi.fn(
          () =>
            new Uint8Array([
              4,
              8,
              15,
            ]),
        ),
        loadState: vi.fn(),
        screenshot: vi.fn(
          () =>
            new Promise<Uint8Array>((resolve) => {
              deliver = resolve;
            }),
        ),
        getSaveFile: vi.fn((_flush?: boolean): Uint8Array | null => files.get(savePath) ?? null),
        getSaveFilePath: () => savePath,
        loadSaveFiles: vi.fn(),
        restart: vi.fn(),
        FS: {
          analyzePath: (path: string) => ({
            exists: files.has(path) || folders.has(path),
          }),
          mkdir: (path: string) => {
            folders.add(path);
          },
          unlink: (path: string) => {
            files.delete(path);
          },
          writeFile: (path: string, data: Uint8Array) => {
            files.set(path, data);
          },
        },
      },
    });
    return {
      emulator,
      files,
      savePath,
      deliverFrame: () =>
        deliver(
          new Uint8Array([
            137,
            80,
          ]),
        ),
    };
  }

  it('reports unavailable storage separately from an empty resume preview', async () => {
    const { bridge, port } = initializedBridge();
    vi.stubGlobal('indexedDB', undefined);
    try {
      port.receive({
        type: 'resume-preview',
        saveId,
        core: 'fceumm',
      });
      await vi.waitFor(() =>
        expect(lastMessage(port)).toMatchObject({
          type: 'event',
          event: 'error',
          code: 'save-storage-failed',
        }),
      );
      expect(createObjectURL).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      bridge.dispose();
    }
  });

  it.each([
    true,
    false,
  ])('restores only the exact previewed slot before reporting gameplay (unchanged %s)', async (unchanged) => {
    // Let IndexedDB complete its own transactions during setup and overwrite.
    vi.useRealTimers();
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: new IDBFactory(),
    });
    const point = {
      slot: 'resume',
      savedAt: 12345,
    };
    const storage = await openStateStorage(window.indexedDB, saveId);
    const details = {
      core: 'fceumm',
      emulatorJs: '4.2.3',
      savedAt: point.savedAt,
      thumbnail: null,
    };
    const bytes = new Uint8Array([
      1,
      2,
      3,
    ]);
    await storage.write('resume', bytes, details);
    await storage.write('quick', bytes, {
      ...details,
      savedAt: 12346,
      core: 'snes9x',
    });
    await storage.write('1', bytes, {
      ...details,
      savedAt: 12347,
      emulatorJs: '4.1.0',
    });
    const preview = initializedBridge();
    preview.port.receive({
      type: 'resume-preview',
      saveId,
      core: 'fceumm',
    });
    await vi.waitFor(() =>
      expect(lastMessage(preview.port)).toEqual({
        type: 'resume-preview',
        point,
      }),
    );
    expect(createObjectURL).not.toHaveBeenCalled();
    preview.bridge.dispose();
    if (!unchanged)
      await storage.write('resume', bytes, {
        ...details,
        savedAt: 12348,
      });
    storage.close();
    vi.useFakeTimers();
    const { bridge, port } = initializedBridge();
    for (const type of [
      'enable-controls',
      'enable-shell',
      'enable-saves',
    ])
      port.receive({
        type,
      });
    port.receive(
      validLoad({
        resumeEnabled: true,
        resume: point,
      }),
    );
    const { emulator } = savesEmulator();
    window.EJS_emulator = emulator;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'game-started',
    });
    await vi.advanceTimersByTimeAsync(500);
    if (unchanged) {
      expect(emulator.gameManager.loadState).toHaveBeenCalledWith(bytes);
      expect(port.messages).toContainEqual({
        type: 'event',
        event: 'game-started',
      });
    } else {
      expect(emulator.gameManager.loadState).not.toHaveBeenCalled();
      expect(lastMessage(port)).toMatchObject({
        event: 'error',
        code: 'resume-unavailable',
      });
      expect(port.messages).not.toContainEqual({
        type: 'event',
        event: 'game-started',
      });
    }
    bridge.dispose();
  });

  function startWithSaves(port: StubMessagePort) {
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: new IDBFactory(),
    });
    for (const type of [
      'enable-controls',
      'enable-shell',
      'enable-saves',
    ])
      port.receive({
        type,
      });
    port.receive(validLoad());
    const runtime = savesEmulator();
    window.EJS_emulator = runtime.emulator;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    return runtime;
  }

  const savesReports = (port: StubMessagePort) =>
    port.messages.filter(
      (
        message,
      ): message is {
        type: 'saves';
        states: Array<{
          slot: string;
          savedAt: number | null;
          thumbnail?: Blob;
        }>;
        gameSave: {
          exists: boolean;
          backupSavedAt: number | null;
        };
      } =>
        (
          message as {
            type?: string;
          }
        ).type === 'saves',
    );

  it('reports no states at first, then saves, loads and deletes a slot on request', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, deliverFrame } = startWithSaves(port);
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port)).toEqual([
      {
        type: 'saves',
        states: [],
        gameSave: {
          exists: false,
          backupSavedAt: null,
        },
      },
    ]);

    port.receive({
      type: 'control',
      action: 'pause',
    });
    deliverFrame();
    await vi.advanceTimersByTimeAsync(500);
    expect(emulator.paused).toBe(true);

    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(port.messages).toContainEqual({
      type: 'saves-result',
      id: 1,
      ok: true,
    });
    const saved = savesReports(port).at(-1)?.states;
    expect(saved).toHaveLength(1);
    expect(saved?.[0]).toMatchObject({
      slot: 'quick',
      savedAt: expect.any(Number),
    });
    expect(saved?.[0].thumbnail?.size).toBe(2);

    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'load-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect([
      ...(emulator.gameManager.loadState.mock.calls[0][0] as Uint8Array),
    ]).toEqual([
      4,
      8,
      15,
    ]);

    port.receive({
      type: 'saves-request',
      id: 3,
      action: 'delete-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port).at(-1)?.states).toEqual([]);
    bridge.dispose();
  });

  const resultFor = (port: StubMessagePort, id: number) =>
    port.messages.find(
      (message) =>
        (
          message as {
            type?: string;
          }
        ).type === 'saves-result' &&
        (
          message as {
            id?: number;
          }
        ).id === id,
    ) as
      | {
          ok: boolean;
          file?: Blob;
          fileName?: string;
        }
      | undefined;
  // jsdom reads a Blob on a timer, which these tests fake.
  const bytesOf = async (blob: Blob | undefined) => {
    const read = blob?.arrayBuffer() ?? Promise.resolve(new ArrayBuffer(0));
    await vi.advanceTimersByTimeAsync(50);
    return [
      ...new Uint8Array(await read),
    ];
  };

  it('exports a slot, and loads a state file only when it is the size this game makes', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator } = startWithSaves(port);
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: '1',
    });
    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'export-state',
      slot: '1',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(await bytesOf(resultFor(port, 2)?.file)).toEqual([
      4,
      8,
      15,
    ]);

    port.receive({
      type: 'saves-request',
      id: 3,
      action: 'import-state',
      file: new Blob([
        new Uint8Array([
          1,
          2,
        ]),
      ]),
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 3)?.ok).toBe(false);
    expect(emulator.gameManager.loadState).not.toHaveBeenCalled();

    port.receive({
      type: 'saves-request',
      id: 4,
      action: 'import-state',
      file: new Blob([
        new Uint8Array([
          7,
          7,
          7,
        ]),
      ]),
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 4)?.ok).toBe(true);
    expect([
      ...(emulator.gameManager.loadState.mock.calls[0][0] as Uint8Array),
    ]).toEqual([
      7,
      7,
      7,
    ]);
    bridge.dispose();
  });

  it('reports the first game save without a request from the portal', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithSaves(port);
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port).at(-1)?.gameSave.exists).toBe(false);

    const save = new Uint8Array([
      1,
    ]);
    files.set(savePath, save);
    emulator.emit('saveSaveFiles', save);
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port).at(-1)?.gameSave.exists).toBe(true);
    bridge.dispose();
  });

  it('flushes the first in-game save when pausing before the periodic flush', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, deliverFrame } = startWithSaves(port);
    await vi.advanceTimersByTimeAsync(500);
    emulator.gameManager.getSaveFile.mockImplementation((flush) =>
      flush
        ? new Uint8Array([
            1,
          ])
        : null,
    );

    port.receive({
      type: 'control',
      action: 'pause',
    });
    deliverFrame();
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port).at(-1)?.gameSave.exists).toBe(true);
    bridge.dispose();
  });

  it('exports a slot belonging to another runtime but does not load it', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithSaves(port);
    const seeded = openStateStorage(window.indexedDB, saveId).then(async (storage) => {
      await storage.write(
        'quick',
        new Uint8Array([
          4,
          8,
          15,
        ]),
        {
          savedAt: 5,
          thumbnail: null,
          core: 'fceumm',
          emulatorJs: '4.2.2',
        },
      );
      storage.close();
    });
    await vi.advanceTimersByTimeAsync(500);
    await seeded;
    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'load-state',
      slot: 'quick',
    });
    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'export-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);

    expect(resultFor(port, 1)?.ok).toBe(false);
    expect(emulator.gameManager.loadState).not.toHaveBeenCalled();
    expect(savesReports(port).at(-1)?.gameSave.backupSavedAt).toBeNull();
    expect(await bytesOf(resultFor(port, 2)?.file)).toEqual([
      4,
      8,
      15,
    ]);
    bridge.dispose();
  });

  it('exports the game save, replaces it from a file and can put the earlier one back', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithSaves(port);
    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'export-game-save',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 1)?.fileName).toBe('game.srm');
    expect(await bytesOf(resultFor(port, 1)?.file)).toEqual([
      1,
    ]);
    expect(savesReports(port).at(-1)?.gameSave).toEqual({
      exists: true,
      backupSavedAt: null,
    });

    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'insert-game-save',
      file: new Blob([
        new Uint8Array([
          2,
        ]),
      ]),
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 2)?.ok).toBe(true);
    expect([
      ...(files.get(savePath) ?? []),
    ]).toEqual([
      2,
    ]);
    expect(emulator.gameManager.restart).toHaveBeenCalledTimes(1);
    expect(savesReports(port).at(-1)?.gameSave.backupSavedAt).toEqual(expect.any(Number));

    port.receive({
      type: 'saves-request',
      id: 3,
      action: 'restore-game-save',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 3)?.ok).toBe(true);
    expect([
      ...(files.get(savePath) ?? []),
    ]).toEqual([
      1,
    ]);
    expect(emulator.gameManager.restart).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it('keeps the game save before a state load rewinds it, and has nothing to restore before that', async () => {
    const { bridge, port } = initializedBridge();
    const { files, savePath } = startWithSaves(port);
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'restore-game-save',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 1)?.ok).toBe(false);

    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'save-state',
      slot: 'quick',
    });
    port.receive({
      type: 'saves-request',
      id: 3,
      action: 'load-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(savesReports(port).at(-1)?.gameSave.backupSavedAt).toEqual(expect.any(Number));
    bridge.dispose();
  });

  it('refuses to load an empty slot or to overwrite the earlier state', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator } = startWithSaves(port);
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'load-state',
      slot: '3',
    });
    port.receive({
      type: 'saves-request',
      id: 2,
      action: 'save-state',
      slot: 'earlier',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(port.messages).toContainEqual({
      type: 'saves-result',
      id: 1,
      ok: false,
    });
    expect(port.messages).toContainEqual({
      type: 'saves-result',
      id: 2,
      ok: false,
    });
    expect(emulator.gameManager.loadState).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it('pauses without a thumbnail when the frame is late, and not at all once resumed', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator } = startWithSaves(port);
    port.receive({
      type: 'control',
      action: 'pause',
    });
    expect(emulator.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(FRAME_CAPTURE_TIMEOUT_MS);
    expect(emulator.paused).toBe(true);

    emulator.play();
    emulator.gameManager.screenshot.mockResolvedValueOnce(new Uint8Array());
    port.receive({
      type: 'control',
      action: 'pause',
    });
    port.receive({
      type: 'control',
      action: 'resume',
    });
    await vi.advanceTimersByTimeAsync(FRAME_CAPTURE_TIMEOUT_MS);
    expect(emulator.paused).toBe(false);
    bridge.dispose();
  });

  it('captures a running game at the moment of the save, before its thumbnail', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator } = startWithSaves(port);
    await vi.advanceTimersByTimeAsync(500);

    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(emulator.gameManager.getState).toHaveBeenCalledTimes(1);
    expect(port.messages).not.toContainEqual(
      expect.objectContaining({
        type: 'saves-result',
      }),
    );

    await vi.advanceTimersByTimeAsync(FRAME_CAPTURE_TIMEOUT_MS + 500);
    expect(port.messages).toContainEqual({
      type: 'saves-result',
      id: 1,
      ok: true,
    });
    bridge.dispose();
  });

  it('turns the quick save shortcuts on only once the portal has the saves', async () => {
    const buttons = Array.from(
      {
        length: 17,
      },
      () => ({
        pressed: false,
      }),
    );
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [
        {
          mapping: 'standard',
          buttons,
        },
      ],
    });
    try {
      const { bridge, port } = initializedBridge();
      const { emulator } = startWithSaves(port);
      const press = (type: 'buttondown' | 'buttonup', index: number) => {
        buttons[index].pressed = type === 'buttondown';
        (emulator.gamepad.listeners[type] as (event: object) => void)({
          gamepadIndex: 0,
          index,
          type,
        });
      };
      const quickSave = {
        type: 'event',
        event: 'quick-save-requested',
      };
      press('buttondown', 8);
      press('buttondown', 5);
      press('buttonup', 5);
      expect(port.messages).not.toContainEqual(quickSave);

      await vi.advanceTimersByTimeAsync(500);
      press('buttondown', 5);
      const sent = port.messages.map((message) => JSON.stringify(message));
      expect(sent.indexOf(JSON.stringify(quickSave))).toBeGreaterThan(
        sent.findIndex((message) => message.includes('"type":"saves"')),
      );
      bridge.dispose();
    } finally {
      Reflect.deleteProperty(navigator, 'getGamepads');
    }
  });

  it('keeps save states from a portal that never asks', async () => {
    const { bridge, port } = initializedBridge();
    for (const type of [
      'enable-controls',
      'enable-shell',
    ])
      port.receive({
        type,
      });
    port.receive(validLoad());
    const { emulator } = savesEmulator();
    window.EJS_emulator = emulator;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    port.receive({
      type: 'control',
      action: 'pause',
    });
    expect(emulator.paused).toBe(true);
    port.receive({
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: 'quick',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(emulator.gameManager.getState).not.toHaveBeenCalled();
    expect(savesReports(port)).toEqual([]);
    expect(port.messages).toContainEqual({
      type: 'saves-result',
      id: 1,
      ok: false,
    });
    bridge.dispose();
  });

  it('resolves a local dataPath against the player origin', async () => {
    const localBridge = createBridge({
      ...config,
      emulatorJs: {
        ...config.emulatorJs,
        dataPath: '/mirror/ejs/4.2.3/data/',
      },
    });
    const port = new StubMessagePort();
    dispatchInit(port, 'https://romd.example', parentWindow);
    port.receive(validLoad());

    await Promise.resolve();
    expect(document.head.querySelector<HTMLScriptElement>('script')?.src).toBe(
      new URL('/mirror/ejs/4.2.3/data/loader.js', window.location.href).href,
    );
    localBridge.dispose();
  });

  it('emits lifecycle events and performs idempotent pinned shutdown', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const emulator = new StubEmulator();
    window.EJS_emulator = emulator;

    window.EJS_ready?.();
    emulator.emit('saveSaveFiles');
    window.EJS_onGameStart?.();
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'ready',
    });
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'save-updated',
    });
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'game-started',
    });
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'controls-ready',
    });

    port.receive({
      type: 'shutdown',
    });
    port.receive({
      type: 'shutdown',
    });
    expect(emulator.callEvent).toHaveBeenCalledOnce();
    expect(emulator.callEvent).toHaveBeenCalledWith('exit');
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'exit',
    });

    vi.advanceTimersByTime(SAVE_FLUSH_GRACE_MS);
    expect(port.messages).toContainEqual({
      type: 'event',
      event: 'exit',
    });
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    bridge.dispose();
  });

  it('treats a malformed emulator API as terminal and cleans up the ROM Blob', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    window.EJS_emulator = {
      on: vi.fn(),
    };

    window.EJS_ready?.();

    expect(lastMessage(port)).toMatchObject({
      type: 'event',
      event: 'error',
      code: 'asset-loading-failed',
    });
    expect(document.head.querySelector('script')).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledOnce();

    const messageCount = port.messages.length;
    window.EJS_ready?.();
    window.EJS_onGameStart?.();
    expect(port.messages).toHaveLength(messageCount);
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'ready',
    });
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'game-started',
    });
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    bridge.dispose();
  });

  it('makes ready registration terminal when an event registration throws', () => {
    const { bridge, port } = initializedBridge();
    port.receive(validLoad());
    const callbacks: Array<() => void> = [];
    let registrationCount = 0;
    window.EJS_emulator = {
      callEvent: vi.fn(() => 1),
      on: vi.fn((_event: string, callback: () => void) => {
        registrationCount += 1;
        callbacks.push(callback);
        if (registrationCount === 2) {
          throw new Error('registration failed');
        }
      }),
    };

    window.EJS_ready?.();
    callbacks[0]?.();

    expect(lastMessage(port)).toMatchObject({
      type: 'event',
      event: 'error',
      code: 'asset-loading-failed',
      message: 'registration failed',
    });
    expect(port.messages).not.toContainEqual({
      type: 'event',
      event: 'ready',
    });
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    bridge.dispose();
  });

  function startWithTimeline(port: StubMessagePort) {
    port.receive({
      type: 'enable-transport',
    });
    return startWithSaves(port);
  }

  /** Runs the game for `ms`, a frame at a time, as the pinned runtime does. */
  async function play(emulator: ReturnType<typeof savesEmulator>['emulator'], ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 16) {
      await vi.advanceTimersByTimeAsync(16);
      emulator.Module.postMainLoop?.();
    }
  }

  async function send(port: StubMessagePort, message: Record<string, unknown>) {
    port.receive(message);
    await vi.advanceTimersByTimeAsync(500);
  }

  const timelines = (port: StubMessagePort) =>
    port.messages.filter(
      (
        message,
      ): message is {
        type: 'timeline';
        moments: Array<{
          agoMs: number;
          image: Blob;
        }>;
      } =>
        (
          message as {
            type?: string;
          }
        ).type === 'timeline',
    );

  const lastEvent = (port: StubMessagePort) =>
    port.messages
      .filter(
        (
          message,
        ): message is {
          type: 'event';
          event: string;
        } =>
          (
            message as {
              type?: string;
            }
          ).type === 'event',
      )
      .at(-1)?.event;

  it('pauses on recent gameplay and holds controls and saves until the timeline is finished', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator } = startWithTimeline(port);
    await play(emulator, 2500);
    await send(port, {
      type: 'open-timeline',
    });
    expect(emulator.paused).toBe(true);
    expect(timelines(port)).toHaveLength(1);
    const { moments } = timelines(port)[0];
    expect(moments.length).toBeGreaterThanOrEqual(2);
    expect(moments.every((moment) => moment.agoMs > 0 && moment.image.size > 0)).toBe(true);

    await send(port, {
      type: 'control',
      action: 'resume',
    });
    expect(emulator.paused).toBe(true);
    await send(port, {
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: 'quick',
    });
    expect(resultFor(port, 1)?.ok).toBe(false);
    await send(port, {
      type: 'open-timeline',
    });
    expect(timelines(port)).toHaveLength(1);

    await send(port, {
      type: 'finish-timeline',
      index: null,
    });
    expect(lastEvent(port)).toBe('timeline-closed');
    expect(emulator.gameManager.loadState).not.toHaveBeenCalled();
    await send(port, {
      type: 'saves-request',
      id: 2,
      action: 'save-state',
      slot: 'quick',
    });
    expect(resultFor(port, 2)?.ok).toBe(true);
    bridge.dispose();
  });

  it('rewinds to the chosen moment and keeps the game save that the rewind replaced', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithTimeline(port);
    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    emulator.gameManager.loadState.mockImplementation(() => {
      files.set(
        savePath,
        new Uint8Array([
          2,
        ]),
      );
    });
    await play(emulator, 2500);
    await send(port, {
      type: 'open-timeline',
    });
    await send(port, {
      type: 'finish-timeline',
      index: 0,
    });
    expect(lastEvent(port)).toBe('timeline-closed');
    expect([
      ...(emulator.gameManager.loadState.mock.calls[0][0] as Uint8Array),
    ]).toEqual([
      4,
      8,
      15,
    ]);
    expect(savesReports(port).at(-1)?.gameSave.backupSavedAt).toEqual(expect.any(Number));
    await send(port, {
      type: 'open-timeline',
    });
    expect(lastEvent(port)).toBe('timeline-failed');
    bridge.dispose();
  });

  it('undoes a rewind whose game save cannot be kept, and leaves the timeline open', async () => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithTimeline(port);
    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    emulator.gameManager.loadState.mockImplementationOnce(() => {
      files.set(
        savePath,
        new Uint8Array([
          2,
        ]),
      );
    });
    await play(emulator, 2500);
    await send(port, {
      type: 'open-timeline',
    });
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new Error('Storage is full');
    });
    await send(port, {
      type: 'finish-timeline',
      index: 0,
    });
    put.mockRestore();
    expect(lastEvent(port)).toBe('timeline-failed');
    expect(emulator.gameManager.loadState).toHaveBeenCalledTimes(2);
    expect(savesReports(port).at(-1)?.gameSave.backupSavedAt).toBeNull();

    await send(port, {
      type: 'finish-timeline',
      index: null,
    });
    expect(lastEvent(port)).toBe('timeline-closed');
    bridge.dispose();
  });

  it.each([
    {
      action: 'load-state',
      request: {
        slot: 'quick',
      },
    },
    {
      action: 'import-state',
      request: {
        file: new Blob([
          new Uint8Array([
            7,
            7,
            7,
          ]),
        ]),
      },
    },
    {
      action: 'insert-game-save',
      request: {
        file: new Blob([
          new Uint8Array([
            2,
          ]),
        ]),
      },
    },
    {
      action: 'restore-game-save',
      request: {},
    },
  ])('forgets recent gameplay once $action replaces the game it recorded', async ({
    action,
    request,
  }) => {
    const { bridge, port } = initializedBridge();
    const { emulator, files, savePath } = startWithTimeline(port);
    files.set(
      savePath,
      new Uint8Array([
        1,
      ]),
    );
    await send(port, {
      type: 'saves-request',
      id: 1,
      action: 'save-state',
      slot: 'quick',
    });
    await send(port, {
      type: 'saves-request',
      id: 2,
      action: 'insert-game-save',
      file: new Blob([
        new Uint8Array([
          3,
        ]),
      ]),
    });
    await play(emulator, 2500);
    port.receive({
      type: 'saves-request',
      id: 3,
      action,
      ...request,
    });
    port.receive({
      type: 'open-timeline',
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(resultFor(port, 3)?.ok).toBe(true);
    expect(lastEvent(port)).toBe('timeline-failed');
    expect(timelines(port)).toEqual([]);
    bridge.dispose();
  });

  function createBridge(runtimeConfig: PlayerRuntimeConfig = config): PlayerBridge {
    const bridge = new PlayerBridge(runtimeConfig, {
      window,
      document,
      parentWindow,
      createObjectURL,
      revokeObjectURL,
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      scopeSaveDatabase,
    });
    bridge.start();
    return bridge;
  }

  function initializedBridge(): {
    bridge: PlayerBridge;
    port: StubMessagePort;
  } {
    const bridge = createBridge();
    const port = new StubMessagePort();
    dispatchInit(port, 'https://romd.example', parentWindow);
    return {
      bridge,
      port,
    };
  }
});

function dispatchInit(port: StubMessagePort, origin: string, source: WindowProxy): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        type: 'init',
        protocol: 2,
      },
      origin,
      source,
      ports: [
        port as unknown as MessagePort,
      ],
    }),
  );
}

function validLoad(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'load',
    core: 'fceumm',
    displayName: 'Example Game',
    contentSha256,
    saveId,
    relativePath: 'example.nes',
    rom: new Blob([
      new Uint8Array([
        1,
        2,
        3,
      ]),
    ]),
    ...overrides,
  };
}

function lastMessage(port: StubMessagePort): Record<string, unknown> {
  return port.messages.at(-1) as Record<string, unknown>;
}
