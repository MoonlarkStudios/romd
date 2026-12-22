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
    schemaVersion: 2,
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
    },
    presentation: {
      active: true,
      direct: true,
      restoreAcknowledged: false,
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
  expect(missing.gpuStartupMs).toBeNull();
  expect(missing.wasmMemoryBytes).toBeNull();
  const invalid = gameCubeDiagnostics({
    dolphinRegions: () => ({
      state: 'private',
      chained: 0,
      ms: 'private',
      modules: 1.5,
      warmed: -1,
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
  expect(invalid.presentation).toEqual({
    active: null,
    direct: null,
    restoreAcknowledged: null,
  });
  expect(
    JSON.stringify([
      missing,
      invalid,
    ]),
  ).not.toContain('private');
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
  expect(create).not.toHaveBeenCalled();
  button.click();
  expect(core.dolphinCompiler).toHaveBeenCalledOnce();
  expect(core.dolphinRegions).toHaveBeenCalledOnce();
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
