import { describe, expect, it, vi } from 'vitest';
import { createSessionSaves, FRAME_CAPTURE_TIMEOUT_MS, rewindKeepingGameSave } from './saves';

function runtime(supportsStates = true) {
  const savePath = '/data/saves/Snes9x/game.srm';
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  let deliver: (png: Uint8Array) => void = () => undefined;
  const emulator = {
    paused: false,
    gameManager: {
      supportsStates: () => supportsStates,
      getState: vi.fn(
        () =>
          new Uint8Array([
            1,
            2,
            3,
          ]),
      ),
      loadState: vi.fn(),
      screenshot: vi.fn(
        () =>
          new Promise<Uint8Array>((resolve) => {
            deliver = resolve;
          }),
      ),
      getSaveFile: vi.fn((): Uint8Array | null => files.get(savePath) ?? null),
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
  };
  return {
    emulator,
    files,
    folders,
    savePath,
    deliverFrame: (png: Uint8Array) => deliver(png),
  };
}

const png = new Uint8Array([
  137,
  80,
  78,
  71,
]);

describe('createSessionSaves', () => {
  it('refuses other versions, other runtime shapes and cores without states', () => {
    expect(createSessionSaves(runtime().emulator, '4.3.0', window)).toBeNull();
    expect(createSessionSaves({}, '4.2.3', window)).toBeNull();
    expect(createSessionSaves(runtime(false).emulator, '4.2.3', window)).toBeNull();
  });

  it('captures and loads the state through the game manager', () => {
    const { emulator } = runtime();
    const saves = createSessionSaves(emulator, '4.2.3', window);
    expect(saves?.captureState()).toEqual(
      new Uint8Array([
        1,
        2,
        3,
      ]),
    );
    saves?.loadState(png);
    expect(emulator.gameManager.loadState).toHaveBeenCalledWith(png);
  });

  it('holds the frame on screen for the next save', async () => {
    const { emulator, deliverFrame } = runtime();
    const saves = createSessionSaves(emulator, '4.2.3', window);
    const captured = saves?.captureFrame();
    await Promise.resolve();
    deliverFrame(png);
    await captured;
    expect(saves?.frame()).toEqual(png);
  });

  it('gives up on a frame that does not arrive in time and drops it when it does', async () => {
    vi.useFakeTimers();
    try {
      const { emulator, deliverFrame } = runtime();
      const saves = createSessionSaves(emulator, '4.2.3', window);
      const captured = saves?.captureFrame();
      await vi.advanceTimersByTimeAsync(FRAME_CAPTURE_TIMEOUT_MS);
      await captured;
      expect(saves?.frame()).toBeNull();

      // The native wait is still running: do not start a second one.
      await saves?.captureFrame();
      expect(emulator.gameManager.screenshot).toHaveBeenCalledTimes(1);

      deliverFrame(png);
      await vi.advanceTimersByTimeAsync(0);
      expect(saves?.frame()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads what the game has saved, flushing only when asked', () => {
    const { emulator, files, savePath } = runtime();
    const saves = createSessionSaves(emulator, '4.2.3', window);
    expect(saves?.readGameSave(false)).toBeNull();
    files.set(savePath, png);
    expect(saves?.readGameSave(true)).toEqual(png);
    expect(emulator.gameManager.getSaveFile).toHaveBeenLastCalledWith(true);
    expect(saves?.gameSaveName()).toBe('game.srm');
  });

  it("puts a save in the game's place, has the core read it and restarts the game", () => {
    const { emulator, files, folders, savePath } = runtime();
    const saves = createSessionSaves(emulator, '4.2.3', window);
    files.set(
      savePath,
      new Uint8Array([
        9,
      ]),
    );
    saves?.insertGameSave(png);
    expect(files.get(savePath)).toEqual(png);
    expect([
      ...folders,
    ]).toEqual([
      '/data',
      '/data/saves',
      '/data/saves/Snes9x',
    ]);
    expect(emulator.gameManager.loadSaveFiles).toHaveBeenCalledTimes(1);
    expect(emulator.gameManager.restart).toHaveBeenCalledTimes(1);
  });

  it('asks for no frame while the game is paused', async () => {
    const { emulator } = runtime();
    emulator.paused = true;
    const saves = createSessionSaves(emulator, '4.2.3', window);
    await saves?.captureFrame();
    expect(emulator.gameManager.screenshot).not.toHaveBeenCalled();
  });
});

describe('rewinding to a checkpoint', () => {
  function session(savedByCheckpoint: number | null, savedNow: number | null = 2) {
    let save = savedNow;
    const saves = {
      readGameSave: () => (save === null ? null : Uint8Array.of(save)),
      captureState: () => Uint8Array.of(9),
      loadState: vi.fn((state: Uint8Array) => {
        if (state[0] === 7) save = savedByCheckpoint;
        if (state[0] === 9) save = savedNow;
      }),
    };
    return saves;
  }
  const checkpoint = Uint8Array.of(7);

  it('keeps the game save the load takes back', async () => {
    const saves = session(1);
    const keep = vi.fn(async () => {});
    await rewindKeepingGameSave(saves, checkpoint, keep);
    expect(saves.loadState).toHaveBeenCalledExactlyOnceWith(checkpoint);
    expect(keep).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(2));
  });

  it('leaves the earlier backup alone when the load does not change the game save', async () => {
    const saves = session(2);
    const keep = vi.fn(async () => {});
    await rewindKeepingGameSave(saves, checkpoint, keep);
    expect(saves.loadState).toHaveBeenCalledExactlyOnceWith(checkpoint);
    expect(keep).not.toHaveBeenCalled();
  });

  it('has nothing to keep before the game has saved', async () => {
    const saves = session(null, null);
    const keep = vi.fn(async () => {});
    await rewindKeepingGameSave(saves, checkpoint, keep);
    expect(keep).not.toHaveBeenCalled();
  });

  it('puts the game back where it was when the save cannot be kept', async () => {
    const saves = session(1);
    await expect(
      rewindKeepingGameSave(saves, checkpoint, async () => {
        throw new Error('storage full');
      }),
    ).rejects.toThrow('storage full');
    expect(saves.loadState).toHaveBeenLastCalledWith(Uint8Array.of(9));
    expect(saves.readGameSave()).toEqual(Uint8Array.of(2));
  });
});
