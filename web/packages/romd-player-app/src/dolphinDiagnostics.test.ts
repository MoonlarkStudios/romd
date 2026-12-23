import pin from '../../../tools/emulatorjs/pin.json';
import { gameCubeDiagnostics, installGameCubeDiagnostics } from './dolphinDiagnostics';

function source() {
  const privateFields = {
    title: 'private title',
    account: 'private account',
    url: 'https://private.invalid/',
    toJSON: () => 'private',
  };
  return {
    ...privateFields,
    dolphinRustEnabled: true,
    _DolphinWeb_JitTableFull: () => 0,
    _DolphinWeb_JitEngineRejectCount: () => 2,
    _DolphinWeb_JitTransientRejectCount: () => 0,
    _DolphinWeb_StaleXfbHeld: () => 7,
    _DolphinWeb_StaleXfbHeldPreload: () => 1,
    _DolphinWeb_AudioStats: vi.fn(() => 42),
    UTF8ToString: vi.fn(() =>
      JSON.stringify({
        rate: 48000,
        submitted: 24576,
        rejected: 0,
        suspended: 16,
        restarts: 1,
        resets: 3,
        details: 'private',
      }),
    ),
    HEAPU8: new Uint8Array([
      17,
      24,
      31,
    ]),
    dolphinCompiler: vi.fn(() => ({
      ...privateFields,
      policy: true,
      requested: false,
      rewritten: 7,
      direct: 3,
      fallbacks: 2,
    })),
    dolphinRegions: vi.fn(() => ({
      ...privateFields,
      state: 'ready',
      chained: 75000,
      ms: 1035,
      modules: 143,
      warmed: 0,
      deferred: 1,
      refused: 2,
      declined: 3,
      invalid: 4,
      stale: 5,
      assemblyFallback: false,
    })),
    presentation: {
      stats: {
        ...privateFields,
        direct: true,
        active: true,
        frames: 0,
        epoch: 1,
        appliedEpoch: 0,
      },
    },
    AL: {
      currentCtx: {
        audioCtx: {
          ...privateFields,
          state: 'running',
        },
      },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('only exports known signals and separates queued work from observed chaining', () => {
  const core = source();
  const report = gameCubeDiagnostics(core, 306);
  expect(report).toEqual({
    schemaVersion: 3,
    romdPlayerRevision: null,
    emulatorJsVersion: pin.version,
    packageVersion: pin.dolphin.version,
    packageManifestSha256: pin.dolphin.manifestSha256,
    gpuStartupMs: 306,
    wasmMemoryBytes: 3,
    capabilities: {
      isolated: expect.any(Boolean),
      sharedMemory: expect.any(Boolean),
      webGpu: expect.any(Boolean),
      jspi: expect.any(Boolean),
    },
    rustEnabled: true,
    blockJit: {
      tableFull: false,
      engineRejections: 2,
      transientRejections: 0,
    },
    compiler: {
      policy: true,
      requested: false,
      queuedFragments: {
        rewritten: 7,
        direct: 3,
      },
      fallbackEvents: 2,
    },
    regions: {
      state: 'ready',
      chainingObserved: true,
      preparationMs: 1035,
      modules: 143,
      warmed: 0,
      deferred: 1,
      refused: 2,
      declined: 3,
      invalid: 4,
      stale: 5,
      assemblyFallback: false,
    },
    presentation: {
      active: true,
      direct: true,
      restoreAcknowledged: false,
      stalePicturesHeld: 7,
      stalePicturesHeldAcrossLoad: 1,
    },
    audioDriver: {
      rateHz: 48000,
      submittedFrames: 24576,
      rejectedFrames: 0,
      suspendedFrames: 16,
      restarts: 1,
      resets: 3,
    },
    audioContext: 'running',
  });
  expect(JSON.stringify(report)).not.toContain('private');
  core.presentation.stats.appliedEpoch = 1;
  expect(gameCubeDiagnostics(core).presentation?.restoreAcknowledged).toBe(true);
  core.presentation.stats.epoch = 0;
  expect(gameCubeDiagnostics(core).presentation?.restoreAcknowledged).toBeNull();
});

it('omits raw failures and distinguishes unavailable counters from zero', () => {
  const missing = gameCubeDiagnostics({
    dolphinRegions() {
      throw new Error('private failure');
    },
  });
  expect(missing.regions).toBeNull();
  expect(missing.compiler).toBeNull();
  expect(missing.presentation).toBeNull();
  expect(missing.audioContext).toBeNull();
  expect(missing.audioDriver).toBeNull();
  expect(missing.gpuStartupMs).toBeNull();
  expect(missing.wasmMemoryBytes).toBeNull();
  const invalid = gameCubeDiagnostics({
    _DolphinWeb_JitTableFull: () => 2,
    _DolphinWeb_JitEngineRejectCount: () => -1,
    _DolphinWeb_JitTransientRejectCount: () => 2 ** 35,
    dolphinRegions: () => ({
      state: 'private',
      chained: 0,
      ms: 'private',
      modules: 1.5,
      warmed: -1,
      deferred: NaN,
      refused: 'private',
      declined: -1,
      invalid: 1.25,
      stale: Number.MAX_SAFE_INTEGER + 1,
      assemblyFallback: {
        toJSON: () => 'private',
      },
    }),
    dolphinCompiler: () => ({
      policy: 'private',
      requested: 1,
      rewritten: -1,
      direct: 1.5,
      fallbacks: 2 ** 54,
    }),
    presentation: {
      stats: {
        direct: 'true',
        active: 1,
      },
    },
    AL: {
      currentCtx: {
        audioCtx: {
          state: 'private',
        },
      },
    },
  });
  expect(invalid.regions).toEqual({
    state: null,
    chainingObserved: false,
    preparationMs: null,
    modules: null,
    warmed: null,
    deferred: null,
    refused: null,
    declined: null,
    invalid: null,
    stale: null,
    assemblyFallback: null,
  });
  expect(invalid.compiler).toEqual({
    policy: null,
    requested: null,
    queuedFragments: {
      rewritten: null,
      direct: null,
    },
    fallbackEvents: null,
  });
  expect(invalid.audioContext).toBeNull();
  expect(invalid.blockJit).toEqual({
    tableFull: null,
    engineRejections: 4294967295,
    transientRejections: null,
  });
  expect(invalid.presentation).toEqual({
    active: null,
    direct: null,
    stalePicturesHeld: null,
    stalePicturesHeldAcrossLoad: null,
    restoreAcknowledged: null,
  });
  expect(
    JSON.stringify([
      missing,
      invalid,
    ]),
  ).not.toContain('private');
});

it('distinguishes inline assembly retry, zero queue losses and absent planner outcomes', () => {
  const report = gameCubeDiagnostics({
    dolphinCompiler: () => ({
      fallbacks: 0,
    }),
    dolphinRegions: () => ({
      state: 'fallback',
      modules: 1,
      declined: 0,
      invalid: 0,
      stale: 0,
      assemblyFallback: true,
    }),
  });
  expect(report.compiler?.fallbackEvents).toBe(0);
  expect(report.regions).toMatchObject({
    state: 'fallback',
    deferred: null,
    refused: null,
    declined: 0,
    invalid: 0,
    stale: 0,
    assemblyFallback: true,
  });
  for (const state of [
    'preparing',
    'failed',
  ]) {
    const partial = gameCubeDiagnostics({
      dolphinRegions: () => ({
        state,
      }),
    });
    expect(partial.regions).toMatchObject({
      state,
      declined: null,
      invalid: null,
      stale: null,
      assemblyFallback: null,
    });
  }
});

it('bounds driver reads and discards malformed data without failing the report', () => {
  const core = source();
  core._DolphinWeb_AudioStats.mockReturnValueOnce(0);
  expect(gameCubeDiagnostics(core).audioDriver).toBeNull();
  expect(core.UTF8ToString).not.toHaveBeenCalled();
  core.UTF8ToString.mockReturnValueOnce('private');
  expect(gameCubeDiagnostics(core).audioDriver).toBeNull();
  expect(core.UTF8ToString).toHaveBeenCalledWith(42, 256);
  core.UTF8ToString.mockReturnValueOnce('{"rate":"private","resets":-1,"restarts":0}');
  const driver = gameCubeDiagnostics(core).audioDriver;
  expect(driver?.rateHz).toBeNull();
  expect(driver?.resets).toBeNull();
  expect(driver?.restarts).toBe(0);
});

it('reads on explicit download only, revokes the local URL and removes the control on shutdown', () => {
  vi.useFakeTimers();
  const create = vi.fn(() => 'blob:report');
  const revoke = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('URL', {
    createObjectURL: create,
    revokeObjectURL: revoke,
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const core = source();
  const closing = new AbortController();
  installGameCubeDiagnostics(window, core, closing.signal);
  const panel = document.querySelector('details');
  const button = panel?.querySelector('button');
  if (!button) throw Error('Missing diagnostics');
  panel?.querySelector('summary')?.click();
  expect(core.dolphinCompiler).not.toHaveBeenCalled();
  expect(core.dolphinRegions).not.toHaveBeenCalled();
  expect(core._DolphinWeb_AudioStats).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  button.click();
  expect(core.dolphinCompiler).toHaveBeenCalledOnce();
  expect(core.dolphinRegions).toHaveBeenCalledOnce();
  expect(core._DolphinWeb_AudioStats).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'application/json',
    }),
  );
  expect(click).toHaveBeenCalledOnce();
  expect(click.mock.contexts[0]).toMatchObject({
    download: 'romd-gamecube-diagnostics.json',
    href: 'blob:report',
  });
  expect(panel?.querySelector('[role="status"]')?.textContent).toBe('Download requested.');
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledWith('blob:report');
  closing.abort();
  expect(document.querySelector('details')).toBeNull();
  button.click();
  expect(create).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps activation keys local to the disclosure without intercepting game input', () => {
  const closing = new AbortController();
  const { signal } = closing;
  installGameCubeDiagnostics(window, source(), signal);
  const shell = vi.fn();
  window.addEventListener('keydown', shell, {
    capture: true,
    signal,
  });
  const panel = document.querySelector('details');
  const summary = panel?.querySelector('summary');
  const button = panel?.querySelector('button');
  if (!panel || !summary || !button) throw Error('Missing diagnostics');
  const press = (target: HTMLElement, key: string) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      }),
    );
  panel.open = true;
  press(summary, ' ');
  press(button, 'Enter');
  press(button, 'Escape');
  expect(panel.open).toBe(false);
  expect(shell).not.toHaveBeenCalled();
  press(document.body, 'Enter');
  press(document.body, 'Escape');
  expect(shell).toHaveBeenCalledTimes(2);
  const pad = vi.fn();
  window.addEventListener('gamepadconnected', pad, {
    signal,
  });
  window.dispatchEvent(new Event('gamepadconnected'));
  expect(pad).toHaveBeenCalledOnce();
  closing.abort();
});
