import pin from '../../../tools/emulatorjs/pin.json';

declare const __ROMD_PLAYER_REVISION__: string | null;

// Treat all values from the loaded runtime as untrusted. Never serialize
// a runtime object, a message or a caught exception.
export interface DolphinDiagnosticsSource {
  HEAPU8?: Uint8Array;
  _DolphinWeb_AudioStats?(): number;
  UTF8ToString?(address: number, maximumBytes: number): string;
  _DolphinWeb_JitEngineRejectCount?(): number;
  _DolphinWeb_JitTransientRejectCount?(): number;
  _DolphinWeb_JitTableFull?(): number;
  _DolphinWeb_StaleXfbHeld?(): number;
  _DolphinWeb_StaleXfbHeldPreload?(): number;
  dolphinRustEnabled?: boolean;
  dolphinCompiler?(): unknown;
  dolphinRegions?(): unknown;
  presentation?: {
    stats: unknown;
  };
  AL?: {
    currentCtx?: unknown;
  };
}

function read<T>(get: () => T): T | null {
  try {
    return get();
  } catch {
    return null;
  }
}

function record(value: unknown) {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function flag(value: unknown) {
  return typeof value === 'boolean' ? value : null;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Wasm exposes even unsigned 32-bit counters as signed i32 values.
function unsigned(value: number | undefined) {
  return value !== undefined && Number.isInteger(value) && value === (value | 0)
    ? value >>> 0
    : null;
}

function state(value: unknown, allowed: string[]) {
  return typeof value === 'string' && allowed.includes(value) ? value : null;
}

// The regular OpenAL driver owns a fixed 256-byte status record on
// this browser thread. No guest fence or per-buffer observer is needed.
function audioDriver(core: DolphinDiagnosticsSource) {
  if (!core.UTF8ToString || !core._DolphinWeb_AudioStats) return null;
  const address = core._DolphinWeb_AudioStats();
  if (!Number.isSafeInteger(address) || address <= 0) return null;
  const stats = record(JSON.parse(core.UTF8ToString(address, 256)));
  if (!stats) return null;
  return {
    rateHz: count(stats.rate),
    submittedFrames: count(stats.submitted),
    rejectedFrames: count(stats.rejected),
    suspendedFrames: count(stats.suspended),
    restarts: count(stats.restarts),
    resets: count(stats.resets),
  };
}

// On demand only. The ordinary presenter does not send per-frame events.
// A single snapshot cannot measure rendering speed or audible continuity.
export function gameCubeDiagnostics(core: DolphinDiagnosticsSource, gpuStartupMs?: number) {
  const wasm = globalThis.WebAssembly;
  return {
    schemaVersion: 3,
    romdPlayerRevision: __ROMD_PLAYER_REVISION__,
    emulatorJsVersion: pin.version,
    packageVersion: pin.dolphin.version,
    packageManifestSha256: pin.dolphin.manifestSha256,
    gpuStartupMs: count(gpuStartupMs),
    wasmMemoryBytes: read(() => count(core.HEAPU8?.byteLength)),
    capabilities: {
      isolated: globalThis.crossOriginIsolated === true,
      sharedMemory: typeof SharedArrayBuffer === 'function',
      webGpu: read(() => 'gpu' in navigator && Boolean(navigator.gpu)),
      jspi:
        typeof wasm !== 'undefined' &&
        'Suspending' in wasm &&
        typeof wasm.Suspending === 'function',
    },
    rustEnabled: read(() => flag(core.dolphinRustEnabled)),
    // Independent atomic snapshots. The block JIT can encounter pressure
    // with either region compiler and these counts can change between reads.
    blockJit: read(() => {
      const full = core._DolphinWeb_JitTableFull?.();
      return {
        tableFull: full === 0 || full === 1 ? full === 1 : null,
        engineRejections: unsigned(core._DolphinWeb_JitEngineRejectCount?.()),
        transientRejections: unsigned(core._DolphinWeb_JitTransientRejectCount?.()),
      };
    }),
    compiler: read(() => {
      const compiler = record(core.dolphinCompiler?.());
      if (!compiler) return null;
      return {
        policy: flag(compiler.policy),
        requested: flag(compiler.requested),
        queuedFragments: {
          rewritten: count(compiler.rewritten),
          direct: count(compiler.direct),
        },
        // Compiler setup can fail before the first region is queued.
        fallbackEvents: count(compiler.fallbacks),
      };
    }),
    regions: read(() => {
      const regions = record(core.dolphinRegions?.());
      if (!regions) return null;
      const chained = count(regions.chained);
      return {
        state: state(regions.state, [
          'preparing',
          'ready',
          'fallback',
          'failed',
          'closed',
        ]),
        chainingObserved: chained === null ? null : chained > 0,
        preparationMs: count(regions.ms),
        modules: count(regions.modules),
        warmed: count(regions.warmed),
        // The optimizer can defer or refuse planned modules. Compiled
        // modules can also fail admission even when others are ready.
        deferred: count(regions.deferred),
        refused: count(regions.refused),
        declined: count(regions.declined),
        invalid: count(regions.invalid),
        stale: count(regions.stale),
        // Retrying assembly inline is independent of the Rust compiler.
        assemblyFallback: flag(regions.assemblyFallback),
      };
    }),
    presentation: read(() => {
      const stats = record(core.presentation?.stats);
      if (!stats) return null;
      const epoch = count(stats.epoch);
      const applied = count(stats.appliedEpoch);
      return {
        active: flag(stats.active),
        direct: flag(stats.direct),
        stalePicturesHeld: unsigned(core._DolphinWeb_StaleXfbHeld?.()),
        stalePicturesHeldAcrossLoad: unsigned(core._DolphinWeb_StaleXfbHeldPreload?.()),
        restoreAcknowledged: epoch && applied !== null ? applied === epoch : null,
      };
    }),
    audioDriver: read(() => audioDriver(core)),
    audioContext: read(() =>
      state(record(record(core.AL?.currentCtx)?.audioCtx)?.state, [
        'running',
        'suspended',
        'interrupted',
        'closed',
      ]),
    ),
  };
}

export function installGameCubeDiagnostics(
  view: Window,
  core: DolphinDiagnosticsSource,
  signal: AbortSignal,
  gpuStartupMs?: number,
): void {
  if (signal.aborted) return;
  const doc = view.document;
  const panel = doc.createElement('details');
  panel.className = 'romd-diagnostics';
  const summary = doc.createElement('summary');
  summary.textContent = 'Diagnostics';
  const hint = doc.createElement('p');
  hint.textContent =
    'Save a local report of GameCube playback and compiler settings. No game or account names are included. Nothing is uploaded.';
  const download = doc.createElement('button');
  download.type = 'button';
  download.textContent = 'Download diagnostics';
  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  panel.append(summary, hint, download, status);
  doc.body.append(panel);

  download.addEventListener(
    'click',
    () => {
      try {
        const link = doc.createElement('a');
        const json = JSON.stringify(gameCubeDiagnostics(core, gpuStartupMs), null, 2);
        const url = URL.createObjectURL(
          new Blob(
            [
              json,
            ],
            {
              type: 'application/json',
            },
          ),
        );
        try {
          link.href = url;
          link.download = 'romd-gamecube-diagnostics.json';
          link.click();
          status.textContent = 'Download requested.';
        } finally {
          view.setTimeout(() => URL.revokeObjectURL(url), 0);
        }
      } catch {
        status.textContent = 'Could not prepare the report.';
      }
    },
    {
      signal,
    },
  );
  // Activation keys also have game bindings. Leave every other input,
  // including controller events, with the existing runtime and shell.
  function key(event: KeyboardEvent) {
    if (event.target !== summary && event.target !== download) return;
    if (event.key === 'Escape' && panel.open) {
      event.preventDefault();
      panel.open = false;
      summary.focus();
    } else if (event.key !== 'Enter' && event.key !== ' ') return;
    event.stopImmediatePropagation();
  }
  view.addEventListener('keydown', key, {
    capture: true,
    signal,
  });
  view.addEventListener('keyup', key, {
    capture: true,
    signal,
  });
  panel.addEventListener('focusout', (event) => {
    if (event.relatedTarget !== summary && event.relatedTarget !== download) panel.open = false;
  });
  signal.addEventListener('abort', () => panel.remove(), {
    once: true,
  });
}
