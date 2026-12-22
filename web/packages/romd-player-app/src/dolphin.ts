import emulatorJsPin from '../../../tools/emulatorjs/pin.json';
import { type DolphinDiagnosticsSource, installGameCubeDiagnostics } from './dolphinDiagnostics';
import { dolphinRuntime } from './dolphinRuntime';

export const DOLPHIN_PACKAGE_VERSION = emulatorJsPin.dolphin.version;
// Existing IndexedDB slots record the first package with this Libretro
// state layout. Only a serialization change requires a new compatibility ID.
export const DOLPHIN_STATE_VERSION = '4.2.3-1';
const packagePath = dolphinRuntime.path;
const dataPath = `${packagePath}data/`;
const gpuPath = `${dataPath}cores/dolphin-webgpu/`;

// The staged frontend exposes a generic RetroPad. These are the inputs
// consumed by Dolphin's Libretro update_pads, including its full-press triggers.
export const dolphinControlLabels = {
  2: null,
  3: 'Start',
  4: 'D-pad up',
  5: 'D-pad down',
  6: 'D-pad left',
  7: 'D-pad right',
  10: null,
  11: 'Z',
  12: 'L',
  13: 'R',
  14: null,
  15: null,
  16: 'Control stick right',
  17: 'Control stick left',
  18: 'Control stick down',
  19: 'Control stick up',
  20: 'C-stick right',
  21: 'C-stick left',
  22: 'C-stick down',
  23: 'C-stick up',
} as const;

interface DolphinRuntime extends DolphinDiagnosticsSource {
  canvas: HTMLCanvasElement;
  _DolphinWeb_SetFusedMadd(enabled: number): void;
  presentation?: {
    resetEvents?: EventTarget;
    stats: {
      active: boolean;
      epoch: number;
      appliedEpoch?: number;
    };
  };
  AL?: {
    currentCtx?: {
      gain: {
        gain: Pick<AudioParam, 'value'>;
      };
    };
  };
  retireDolphin(): void;
  onDolphinStop?: () => void;
}

interface DolphinEmulator {
  canvas: HTMLCanvasElement;
  paused: boolean;
  started: boolean;
  Module: DolphinRuntime;
  gameManager: {
    screenshot(): Promise<Uint8Array<ArrayBuffer>>;
    toggleMainLoop(playing: number): void;
  };
}

interface DolphinPackage {
  probeRelaxedMadd(): string;
  capturePNG(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>>;
  startDolphinGPU(
    runtime: DolphinRuntime,
    failure: () => void,
    options: {
      display: HTMLCanvasElement;
    },
  ): Promise<unknown>;
}

declare global {
  interface Window {
    EJS_threads?: boolean;
    EJS_DEBUG_XX?: boolean;
    EJS_disableDatabases?: boolean;
    EJS_disableLocalStorage?: boolean;
    EJS_onGameError?: () => void;
    EJS_dolphinWebGPU?: {
      direct: true;
      worker: true;
      start(emulator: DolphinEmulator): Promise<void>;
    };
  }
}

export async function prepareDolphinPackage(
  document: Document,
  file: File,
): Promise<DolphinPackage> {
  const canvas = document.createElement('canvas');
  if (!canvas.transferControlToOffscreen || !canvas.getContext('webgl2')) {
    throw new Error('GameCube requires WebGL 2 and OffscreenCanvas.');
  }
  // Only the pinned same-origin package can supply these modules. The disc
  // arrives as a verified Blob from the portal, never as a network URL.
  const [disc, gpu, probe] = await Promise.all([
    import(/* @vite-ignore */ `${packagePath}disc.js`),
    import(/* @vite-ignore */ `${gpuPath}host.js`),
    import(/* @vite-ignore */ `${gpuPath}relaxed-madd-probe.js`),
  ]).catch(() => {
    throw new Error('The GameCube player package could not be loaded.');
  });
  await disc.readDiscHeader(file);
  return {
    probeRelaxedMadd: probe.probeRelaxedMadd,
    capturePNG: gpu.capturePNG,
    startDolphinGPU: gpu.startDolphinGPU,
  };
}

// Resume outside the native reset callback. Older packages expose only
// stats, so they still need a short poll until the same absolute deadline.
function waitForResetChange(
  view: Window,
  events: EventTarget | undefined,
  closing: AbortSignal,
  remaining: number,
): Promise<void> {
  return new Promise((resolve) => {
    function wake() {
      view.clearTimeout(timer);
      events?.removeEventListener('change', wake);
      closing.removeEventListener('abort', wake);
      resolve();
    }
    const timer = view.setTimeout(wake, events ? remaining : Math.min(16, remaining));
    events?.addEventListener('change', wake);
    closing.addEventListener('abort', wake);
  });
}

export interface DolphinSession {
  beginShutdown(): void;
  silenceUntilRestore(): void;
  dispose(): void;
  restore(load: () => void): Promise<void>;
}

export function configureDolphin(
  view: Window,
  assets: DolphinPackage,
  fail: (message: string) => void,
  rustEnabled: boolean,
): DolphinSession {
  let current: DolphinEmulator | undefined;
  const closing = new AbortController();
  let disposed = false;
  view.EJS_pathtodata = dataPath;
  view.EJS_threads = true;
  // The 4.2.3 loader selects the patched src/emulator.js only in this mode.
  view.EJS_DEBUG_XX = true;
  view.EJS_disableDatabases = true;
  view.EJS_disableLocalStorage = true;
  view.EJS_defaultOptions = {
    webgl2Enabled: 'enabled',
  };
  view.EJS_onGameError = () => {
    if (!closing.signal.aborted) fail('Dolphin could not start this GameCube disc.');
  };
  view.EJS_dolphinWebGPU = {
    direct: true,
    worker: true,
    async start(emulator) {
      const { Module: runtime, canvas, gameManager } = emulator;
      if (closing.signal.aborted) {
        runtime.retireDolphin();
        throw new Error('The GameCube session has closed.');
      }
      current = emulator;
      // The lab installs its own selected compiler. Bind the ordinary policy
      // before the presenter starts preparing regions for this document.
      runtime.dolphinRustEnabled = !dolphinRuntime.lab && rustEnabled;
      runtime.onDolphinStop = () => {
        if (!closing.signal.aborted) fail('Dolphin stopped. Close the player and try again.');
      };
      runtime._DolphinWeb_SetFusedMadd(Number(assets.probeRelaxedMadd() === 'fused'));
      // RetroArch observes a small, attached WebGL surface. Only the GPU
      // worker draws to the visible EmulatorJS canvas and supplies thumbnails.
      runtime.canvas.style.cssText = 'position:absolute;visibility:hidden;width:4px;height:3px';
      canvas.after(runtime.canvas);
      canvas.width = 640;
      canvas.height = 480;
      canvas.style.objectFit = 'contain';
      gameManager.screenshot = () => assets.capturePNG(canvas);
      const gpuFailed = () => {
        if (!closing.signal.aborted)
          fail('GameCube requires a working WebGPU adapter. Close the player and retry.');
      };
      // Measure just the presenter startup. Loading media and waiting for
      // the user to start or resume happen outside this interval.
      const gpuStart = view.performance.now();
      try {
        await assets.startDolphinGPU(runtime, gpuFailed, {
          display: canvas,
          ...dolphinRuntime.presentation,
        });
      } catch (error) {
        gpuFailed();
        throw error;
      }
      if (!dolphinRuntime.lab) {
        const gpuStartupMs = Math.round(view.performance.now() - gpuStart);
        installGameCubeDiagnostics(view, runtime, closing.signal, gpuStartupMs);
      }
    },
  };
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted) dispose();
  };
  view.addEventListener('pagehide', onPageHide);
  function dispose() {
    if (disposed) return;
    disposed = true;
    closing.abort();
    held = undefined;
    view.removeEventListener('pagehide', onPageHide);
    if (current) {
      // EmulatorJS's beforeunload handler otherwise tries to restart the
      // retired core and save from a filesystem that is already closed.
      current.started = false;
      current.Module.retireDolphin();
      current = undefined;
    }
  }
  // The pinned OpenAL backend routes each source through a common listener.
  // EmulatorJS owns source volumes and can change them while a save is loading.
  // Keep the context clock running and leave those preferences alone.
  let held:
    | {
        listener: Pick<AudioParam, 'value'>;
        level: number;
      }
    | undefined;
  function silenceUntilRestore() {
    if (closing.signal.aborted || held) return;
    const listener = current?.Module.AL?.currentCtx?.gain.gain;
    if (listener) {
      held = {
        listener,
        level: listener.value,
      };
      listener.value = 0;
    }
  }
  return {
    // Cancel the waiter now, leave native shutdown to EmulatorJS until
    // filesystem work has drained and the bridge calls dispose.
    beginShutdown: () => closing.abort(),
    dispose,
    silenceUntilRestore,
    async restore(load) {
      // GameManager queues a RetroArch task. The core's acceptance and
      // the display worker's queue reset are separate asynchronous events.
      const emulator = current;
      const presentation = emulator?.Module.presentation;
      if (closing.signal.aborted || !emulator || !presentation?.stats.active)
        throw new Error('Dolphin is unavailable.');
      const { stats, resetEvents } = presentation;
      const target = stats.epoch + 1;
      // Earlier local packages expose only the core's acceptance epoch.
      const hasReplayAck = 'appliedEpoch' in stats;
      const paused = emulator.paused;
      try {
        silenceUntilRestore();
        load();
        if (paused && !closing.signal.aborted) emulator.gameManager.toggleMainLoop(1);
        const deadline = view.performance.now() + 5000;
        let accepted = false;
        for (;;) {
          if (
            closing.signal.aborted ||
            !stats.active ||
            stats.epoch > target ||
            view.performance.now() >= deadline
          ) {
            throw new Error('Dolphin did not restore the save state.');
          }
          if (stats.epoch === target) {
            // Stop temporary guest execution immediately. The display worker
            // can discard old pictures even if the menu never requests a frame.
            if (!accepted && paused && emulator.paused) emulator.gameManager.toggleMainLoop(0);
            accepted = true;
            if (!hasReplayAck || stats.appliedEpoch === target) break;
          }
          await waitForResetChange(
            view,
            resetEvents,
            closing.signal,
            deadline - view.performance.now(),
          );
        }
        if (held) {
          held.listener.value = held.level;
          held = undefined;
        }
      } catch (error) {
        // RetroArch cannot cancel a queued restore. Retire this session so
        // a late completion cannot replace gameplay after a reported failure.
        if (!closing.signal.aborted) {
          dispose();
          fail('Dolphin could not confirm the save state. Close the player and reopen the game.');
        }
        throw error;
      }
    },
  };
}
