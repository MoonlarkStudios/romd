import { configureDolphin, prepareDolphinPackage } from './dolphin';
import { dolphinRuntime } from './dolphinRuntime';

function setup(rustEnabled = true) {
  const failed = vi.fn();
  const assets = {
    probeRelaxedMadd: () => 'fused',
    startDolphinGPU: vi.fn().mockResolvedValue(undefined),
    capturePNG: vi.fn().mockResolvedValue(
      new Uint8Array([
        42,
      ]),
    ),
  };
  const session = configureDolphin(window, assets, failed, rustEnabled);
  const stats = {
    active: true,
    epoch: 0,
  };
  const emulator = {
    paused: false,
    started: true,
    canvas: document.createElement('canvas'),
    gameManager: {
      screenshot: vi.fn(),
      toggleMainLoop: vi.fn(),
    },
    Module: {
      AL: {
        currentCtx: {
          gain: {
            gain: {
              value: 0.75,
            },
          },
          sources: [
            {
              gain: {
                gain: {
                  value: 0.5,
                },
              },
            },
          ],
        },
      },
      canvas: document.createElement('canvas'),
      _DolphinWeb_SetFusedMadd: vi.fn(),
      presentation: {
        stats,
      },
      retireDolphin: vi.fn(),
    },
  };
  document.body.replaceChildren(emulator.canvas);
  const gpu = window.EJS_dolphinWebGPU;
  if (!gpu) throw new Error('Missing Dolphin GPU configuration.');
  return {
    gpu,
    session,
    emulator,
    stats,
    assets,
    failed,
  };
}

describe('Dolphin package adapter', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refuses unsupported canvases before opening a disc', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(prepareDolphinPackage(document, new File([], 'disc.iso'))).rejects.toThrow(
      'WebGL 2',
    );
  });

  it.each([
    [
      true,
      false,
      true,
    ],
    [
      false,
      false,
      false,
    ],
    [
      true,
      true,
      false,
    ],
  ])('sets the compiler before GPU startup (enabled %s, lab %s)', async (enabled, lab, expected) => {
    const { gpu, session, emulator, assets } = setup(enabled);
    const original = dolphinRuntime.lab;
    dolphinRuntime.lab = lab;
    assets.startDolphinGPU.mockImplementationOnce(async (runtime) => {
      expect(runtime.dolphinRustEnabled).toBe(expected);
    });
    try {
      await gpu.start(emulator);
      expect(assets.startDolphinGPU).toHaveBeenCalledOnce();
      expect(Boolean(document.querySelector('.romd-diagnostics'))).toBe(!lab);
    } finally {
      dolphinRuntime.lab = original;
      session.dispose();
      expect(document.querySelector('.romd-diagnostics')).toBeNull();
    }
  });

  it('presents and captures the visible canvas and retires the worker once', async () => {
    const { gpu, session, emulator, assets, failed } = setup();
    expect(gpu).toMatchObject({
      direct: true,
      worker: true,
    });
    await gpu.start(emulator);
    expect(emulator.Module._DolphinWeb_SetFusedMadd).toHaveBeenCalledWith(1);
    expect(emulator.canvas.nextSibling).toBe(emulator.Module.canvas);
    expect(emulator.Module.canvas.style.visibility).toBe('hidden');
    expect(assets.startDolphinGPU).toHaveBeenCalledWith(emulator.Module, expect.any(Function), {
      display: emulator.canvas,
    });
    await emulator.gameManager.screenshot();
    expect(assets.capturePNG).toHaveBeenCalledWith(emulator.canvas);
    const loseGPU = assets.startDolphinGPU.mock.calls[0][1];
    loseGPU();
    expect(failed).toHaveBeenCalledWith(expect.stringContaining('WebGPU'));
    session.dispose();
    session.dispose();
    loseGPU();
    expect(failed).toHaveBeenCalledOnce();
    expect(emulator.started).toBe(false);
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
  });

  it('waits for an accepted restore and returns a paused menu to pause', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats } = setup();
    emulator.paused = true;
    await gpu.start(emulator);
    const { gain, sources } = emulator.Module.AL.currentCtx;
    const load = vi.fn(() => expect(gain.gain.value).toBe(0));
    emulator.gameManager.toggleMainLoop.mockImplementation(() => expect(gain.gain.value).toBe(0));
    const confirmed = vi.fn();
    const pending = session.restore(load).then(confirmed);
    await vi.advanceTimersByTimeAsync(100);
    expect(load).toHaveBeenCalledOnce();
    expect(confirmed).not.toHaveBeenCalled();
    expect(gain.gain.value).toBe(0);
    sources[0].gain.gain.value = 0;
    expect(emulator.gameManager.toggleMainLoop).toHaveBeenCalledWith(1);
    stats.epoch++;
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    expect(confirmed).toHaveBeenCalledOnce();
    expect(gain.gain.value).toBe(0.75);
    expect(sources[0].gain.gain.value).toBe(0);
    expect(emulator.gameManager.toggleMainLoop).toHaveBeenLastCalledWith(0);
    session.dispose();
  });

  it('holds the listener from startup until the resumed scene replaces the boot game', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats } = setup();
    await gpu.start(emulator);
    const listener = emulator.Module.AL.currentCtx.gain.gain;
    session.silenceUntilRestore();
    await vi.advanceTimersByTimeAsync(500);
    expect(listener.value).toBe(0);
    const pending = session.restore(vi.fn());
    expect(listener.value).toBe(0);
    stats.epoch++;
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    expect(listener.value).toBe(0.75);
    session.dispose();
  });

  it('re-pauses on core acceptance but keeps audio held until the replay worker resets', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats } = setup();
    const replay = Object.assign(stats, {
      appliedEpoch: 0,
    });
    emulator.paused = true;
    await gpu.start(emulator);
    const listener = emulator.Module.AL.currentCtx.gain.gain;
    const confirmed = vi.fn();
    const pending = session.restore(vi.fn()).then(confirmed);
    stats.epoch++;
    await vi.advanceTimersByTimeAsync(80);
    expect(emulator.gameManager.toggleMainLoop.mock.calls).toEqual([
      [
        1,
      ],
      [
        0,
      ],
    ]);
    expect(confirmed).not.toHaveBeenCalled();
    expect(listener.value).toBe(0);
    replay.appliedEpoch = stats.epoch;
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    expect(confirmed).toHaveBeenCalledOnce();
    expect(listener.value).toBe(0.75);
    expect(emulator.gameManager.toggleMainLoop).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it('resumes from notifications outside the core callback without a polling delay', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats } = setup();
    const events = new EventTarget();
    Object.assign(emulator.Module.presentation, {
      resetEvents: events,
    });
    const replay = Object.assign(stats, {
      appliedEpoch: 0,
    });
    emulator.paused = true;
    await gpu.start(emulator);
    const listener = emulator.Module.AL.currentCtx.gain.gain;
    const pending = session.restore(vi.fn());
    stats.epoch++;
    events.dispatchEvent(new Event('change'));
    expect(emulator.gameManager.toggleMainLoop).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(emulator.gameManager.toggleMainLoop).toHaveBeenLastCalledWith(0);
    expect(listener.value).toBe(0);
    replay.appliedEpoch = stats.epoch;
    events.dispatchEvent(new Event('change'));
    await pending;
    expect(listener.value).toBe(0.75);
    expect(vi.getTimerCount()).toBe(0);
    session.dispose();
  });

  it('cancels a pending notification before native shutdown and ignores late acknowledgements', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats, failed } = setup();
    const events = new EventTarget();
    Object.assign(emulator.Module.presentation, {
      resetEvents: events,
    });
    const replay = Object.assign(stats, {
      appliedEpoch: 0,
    });
    await gpu.start(emulator);
    const pending = expect(session.restore(vi.fn())).rejects.toThrow('did not restore');
    stats.epoch++;
    events.dispatchEvent(new Event('change'));
    await Promise.resolve();
    session.beginShutdown();
    replay.appliedEpoch = stats.epoch;
    events.dispatchEvent(new Event('change'));
    await pending;
    expect(failed).not.toHaveBeenCalled();
    expect(emulator.Module.retireDolphin).not.toHaveBeenCalled();
    expect(emulator.Module.AL.currentCtx.gain.gain.value).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    session.dispose();
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
  });

  it('rejects a missing replay acknowledgement within the original restore deadline', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats, failed } = setup();
    const replay = Object.assign(stats, {
      appliedEpoch: 0,
    });
    await gpu.start(emulator);
    const pending = expect(session.restore(vi.fn())).rejects.toThrow('did not restore');
    await vi.advanceTimersByTimeAsync(4000);
    stats.epoch++;
    await vi.advanceTimersByTimeAsync(1100);
    await pending;
    replay.appliedEpoch = stats.epoch;
    expect(failed).toHaveBeenCalledOnce();
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
    expect(emulator.Module.AL.currentCtx.gain.gain.value).toBe(0);
  });

  it('cannot confirm a superseded restore with the next state’s acknowledgement', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats } = setup();
    const replay = Object.assign(stats, {
      appliedEpoch: 0,
    });
    await gpu.start(emulator);
    const pending = expect(session.restore(vi.fn())).rejects.toThrow('did not restore');
    stats.epoch = 2;
    replay.appliedEpoch = 2;
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
    expect(emulator.Module.AL.currentCtx.gain.gain.value).toBe(0);
  });

  it('retires a stalled restore so a delayed result cannot affect a later request', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, stats, failed } = setup();
    await gpu.start(emulator);
    const pending = expect(session.restore(vi.fn())).rejects.toThrow('did not restore');
    await vi.advanceTimersByTimeAsync(5100);
    await pending;
    expect(emulator.Module.AL.currentCtx.gain.gain.value).toBe(0);
    expect(emulator.gameManager.toggleMainLoop).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith(expect.stringContaining('could not confirm'));
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
    stats.epoch++;
    const later = vi.fn();
    await expect(session.restore(later)).rejects.toThrow('unavailable');
    expect(later).not.toHaveBeenCalled();
    session.dispose();
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
  });

  it('does not report a restore failure when the user closes an active session', async () => {
    vi.useFakeTimers();
    const { gpu, session, emulator, failed } = setup();
    await gpu.start(emulator);
    const pending = expect(session.restore(vi.fn())).rejects.toThrow();
    session.dispose();
    await vi.advanceTimersByTimeAsync(20);
    await pending;
    expect(emulator.Module.AL.currentCtx.gain.gain.value).toBe(0);
    expect(failed).not.toHaveBeenCalled();
    expect(emulator.Module.retireDolphin).toHaveBeenCalledOnce();
  });
});
