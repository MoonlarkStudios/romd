import type { PlayerLoadMessage } from '@romd/player-protocol';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopeShipWebStorage, startShipWeb } from './shipWeb';

const load: PlayerLoadMessage = {
  type: 'load',
  core: 'shipweb',
  displayName: 'Game',
  contentSha256: 'a'.repeat(64),
  saveId: 'b'.repeat(64),
  recoverOlderSaves: false,
  relativePath: 'game.z64',
  rom: new Blob(),
};

const playerWindow = window as Window & {
  Module?: {
    onRuntimeInitialized(): void;
  };
  shipSaveData?: (complete: (error?: unknown) => void) => void;
};

describe('ShipWeb', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="game"></div><p id="status"></p>';
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(playerWindow, 'Module');
    Reflect.deleteProperty(playerWindow, 'shipSaveData');
    Reflect.deleteProperty(navigator, 'locks');
    Reflect.deleteProperty(document.body.dataset, 'playing');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps the save lock until disposal and acknowledges exit only after the flush', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    let locked = false;
    const request = vi.fn(
      async (_name: string, _options: LockOptions, run: (lock: object) => Promise<void>) => {
        locked = true;
        await run({});
        locked = false;
      },
    );
    // An acquired lock is truthy. The wrapper does not use its properties.
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request,
      },
    });
    const ready = vi.fn();
    const started = vi.fn();
    const exit = vi.fn();
    const fail = vi.fn();
    const flush = vi.fn<(done: (error?: unknown) => void) => void>();
    playerWindow.shipSaveData = flush;
    const session = startShipWeb(load, window, document, {
      ready,
      started,
      exit,
      fail,
    });
    try {
      expect(ready).toHaveBeenCalledOnce();
      document.querySelector<HTMLButtonElement>('button')?.click();
      expect(request).toHaveBeenCalledWith(
        `romd-shipweb-${load.saveId}`,
        {
          ifAvailable: true,
        },
        expect.any(Function),
      );
      expect(locked).toBe(true);
      playerWindow.Module?.onRuntimeInitialized();
      expect(started).toHaveBeenCalledOnce();
      session.shutdown();
      expect(flush).toHaveBeenCalledOnce();
      expect(exit).not.toHaveBeenCalled();
      flush.mock.calls[0][0]();
      expect(exit).toHaveBeenCalledOnce();
      expect(fail).not.toHaveBeenCalled();
      expect(locked).toBe(true);
    } finally {
      session.dispose();
    }
    await vi.waitFor(() => expect(locked).toBe(false));
  });

  it('scopes both IDBFS mounts to the save identity', async () => {
    const factory = new IDBFactory();
    scopeShipWebStorage(factory, load.saveId);
    await Promise.all(
      [
        '/data',
        '/assets',
        'unrelated',
      ].map(
        (name) =>
          new Promise<void>((resolve, reject) => {
            const request = factory.open(name, 1);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              request.result.close();
              resolve();
            };
          }),
      ),
    );
    expect((await factory.databases()).map((entry) => entry.name).sort()).toEqual([
      `romd-shipweb-assets-${load.saveId}`,
      `romd-shipweb-data-${load.saveId}`,
      'unrelated',
    ]);
  });
});
