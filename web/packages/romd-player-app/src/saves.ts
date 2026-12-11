import { PINNED_SHUTDOWN_EMULATORJS_VERSION } from './shutdown';

export const FRAME_CAPTURE_TIMEOUT_MS = 250;

interface SavesRuntime {
  paused: boolean;
  gameManager: {
    supportsStates(): boolean;
    getState(): Uint8Array<ArrayBuffer>;
    loadState(state: Uint8Array): void;
    screenshot(): Promise<Uint8Array<ArrayBuffer>>;
    getSaveFile(flush?: boolean): Uint8Array<ArrayBuffer> | null;
    getSaveFilePath(): string;
    loadSaveFiles(): void;
    restart(): void;
    FS: {
      analyzePath(path: string): {
        exists: boolean;
      };
      mkdir(path: string): void;
      unlink(path: string): void;
      writeFile(path: string, data: Uint8Array): void;
    };
  };
}

interface SavesTimers {
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
}

export interface SessionSaves {
  /** Remembers the frame on screen as a PNG, for the next save's thumbnail.
   * Settles once the frame is held or cannot be had in time. */
  captureFrame(): Promise<void>;
  frame(): Uint8Array<ArrayBuffer> | null;
  captureState(): Uint8Array<ArrayBuffer>;
  loadState(state: Uint8Array): void;
  /** What the game itself has saved, or null when it has not. `flush` has the
   * core write its save memory out first. */
  readGameSave(flush: boolean): Uint8Array<ArrayBuffer> | null;
  /** The file name the core gives its save, whose extension other emulators
   * expect. */
  gameSaveName(): string;
  /** Puts a save in the game's place and restarts the game to read it, as a
   * console reads a memory card at power-on. */
  insertGameSave(save: Uint8Array): void;
}

/** Loads a checkpoint, which takes the game's own save back with it. The
 * save is only kept when the load changes it, so a rewind across no in-game
 * save leaves the earlier backup alone. A save that cannot be kept undoes the
 * load. */
export async function rewindKeepingGameSave(
  saves: Pick<SessionSaves, 'readGameSave' | 'captureState' | 'loadState'>,
  checkpoint: Uint8Array<ArrayBuffer>,
  keep: (save: Uint8Array<ArrayBuffer>) => Promise<void>,
): Promise<void> {
  const before = saves.readGameSave(true);
  const current = saves.captureState();
  saves.loadState(checkpoint);
  const after = saves.readGameSave(true);
  if (
    !before ||
    (after?.length === before.length && before.every((byte, index) => byte === after[index]))
  )
    return;
  try {
    await keep(before);
  } catch (error) {
    saves.loadState(current);
    throw error;
  }
}

/** Adapter for the pinned 4.2.3 runtime. Its screenshot is written by the
 * running game loop and waited for without a limit, so one is only asked for
 * while the game runs, never while another is outstanding, and a late one is
 * dropped. */
export function createSessionSaves(
  runtime: unknown,
  version: string,
  timers: SavesTimers,
): SessionSaves | null {
  if (version !== PINNED_SHUTDOWN_EMULATORJS_VERSION || !isSavesRuntime(runtime)) return null;
  try {
    if (!runtime.gameManager.supportsStates()) return null;
  } catch {
    return null;
  }
  const { gameManager } = runtime;
  let frame: Uint8Array<ArrayBuffer> | null = null;
  let outstanding = false;
  let pending: Promise<Uint8Array<ArrayBuffer> | null> | undefined;
  const takeFrame = (): Promise<Uint8Array<ArrayBuffer> | null> => {
    if (pending) return pending;
    if (runtime.paused || outstanding) return Promise.resolve(null);
    outstanding = true;
    pending = new Promise<Uint8Array<ArrayBuffer> | null>((resolve) => {
      const timer = timers.setTimeout(() => resolve(null), FRAME_CAPTURE_TIMEOUT_MS);
      new Promise<Uint8Array<ArrayBuffer>>((taken) => taken(gameManager.screenshot()))
        .then(
          (png) => resolve(png.byteLength ? png : null),
          () => resolve(null),
        )
        .finally(() => {
          timers.clearTimeout(timer);
          outstanding = false;
        });
    }).finally(() => {
      pending = undefined;
    });
    return pending;
  };
  return {
    async captureFrame() {
      if (!runtime.paused) frame = await takeFrame();
    },
    frame: () => frame,
    // 4.2.3 getState copies the WASM heap view into an owned Uint8Array.
    captureState: () => gameManager.getState(),
    loadState: (state) => gameManager.loadState(state),
    // Both file reads in the pinned runtime return owned FS.readFile bytes.
    readGameSave: (flush) => gameManager.getSaveFile(flush),
    gameSaveName: () => gameManager.getSaveFilePath().split('/').pop() ?? '',
    insertGameSave(save) {
      // The same steps as the native "import save file" button.
      const path = gameManager.getSaveFilePath();
      const folders = path.split('/').slice(0, -1);
      let folder = '';
      for (const name of folders) {
        if (name === '') continue;
        folder += `/${name}`;
        if (!gameManager.FS.analyzePath(folder).exists) gameManager.FS.mkdir(folder);
      }
      if (gameManager.FS.analyzePath(path).exists) gameManager.FS.unlink(path);
      gameManager.FS.writeFile(path, save);
      gameManager.loadSaveFiles();
      gameManager.restart();
    },
  };
}

function isSavesRuntime(value: unknown): value is SavesRuntime {
  if (!value || typeof value !== 'object') return false;
  const runtime = value as Partial<SavesRuntime>;
  const manager = runtime.gameManager as Partial<SavesRuntime['gameManager']> | undefined;
  return (
    typeof runtime.paused === 'boolean' &&
    typeof manager?.supportsStates === 'function' &&
    typeof manager.getState === 'function' &&
    typeof manager.loadState === 'function' &&
    typeof manager.screenshot === 'function' &&
    typeof manager.getSaveFile === 'function' &&
    typeof manager.getSaveFilePath === 'function' &&
    typeof manager.loadSaveFiles === 'function' &&
    typeof manager.restart === 'function' &&
    typeof manager.FS?.analyzePath === 'function' &&
    typeof manager.FS.mkdir === 'function' &&
    typeof manager.FS.unlink === 'function' &&
    typeof manager.FS.writeFile === 'function'
  );
}
