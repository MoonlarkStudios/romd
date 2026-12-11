import { describe, expect, it, vi } from 'vitest';
import type { SessionSaves } from './saves';
import type { StateArchive } from './stateArchive';
import type { TimelinePreview } from './timelinePreview';
import { SessionTransport } from './transport';

function session(size = 1, core = 'fceumm', mainLoop?: object, archive?: StateArchive) {
  let frame = 0;
  const saves = {
    captureState: vi.fn(() => new Uint8Array(size).fill(++frame)),
  } satisfies Partial<SessionSaves>;
  const preview = {
    capture: vi.fn(
      async (): Promise<Blob | null> =>
        new Blob(
          [
            Uint8Array.of(frame),
          ],
          {
            type: 'image/png',
          },
        ),
    ),
    dispose: vi.fn(),
  } satisfies TimelinePreview;
  const speed = {
    setFastForwardRatio: vi.fn(),
    toggleFastForward: vi.fn(),
  };
  const report = vi.fn();
  const transport = new SessionTransport(
    {
      gameManager: speed,
      Module: mainLoop,
    },
    core,
    saves,
    window,
    report,
    'auto',
    preview,
    archive,
  );
  return {
    transport,
    preview,
    speed,
    saves,
    report,
  };
}

describe('emulator transport', () => {
  let frameMs = 10;
  beforeEach(() => {
    vi.useFakeTimers();
    frameMs = 10;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) =>
      window.setTimeout(() => callback(performance.now()), frameMs),
    );
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => window.clearTimeout(id));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    'fceumm',
    'snes9x',
    'gambatte',
    'mgba',
    'genesis_plus_gx',
  ])('%s previews without loading and branches only after the restore succeeds', async (core) => {
    const { transport } = session(1, core);
    await vi.advanceTimersByTimeAsync(4050);
    const first = transport.open();
    expect(first.map((point) => point.agoMs)).toEqual([
      3050,
      2050,
      1050,
      50,
    ]);
    await vi.advanceTimersByTimeAsync(10000);
    const restore = vi.fn(async () => {});
    expect(await transport.finish(null, restore)).toBe(true);
    expect(restore).not.toHaveBeenCalled();
    expect(transport.open()).toEqual(first);
    await expect(
      transport.finish(1, async () => {
        throw new Error('storage full');
      }),
    ).rejects.toThrow('storage full');
    expect(transport.browsing).toBe(true);
    expect(await transport.finish(1, restore)).toBe(true);
    expect(restore).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(2));
    expect(transport.open().map((point) => point.agoMs)).toEqual([
      1000,
    ]);
    transport.dispose();
  });

  it('waits a full sampling interval after resuming a restored checkpoint', async () => {
    const { transport, preview } = session(1, 'mgba');
    await vi.advanceTimersByTimeAsync(1990);
    expect(transport.open()).toHaveLength(1);
    transport.setPaused(true);
    expect(await transport.finish(0, vi.fn())).toBe(true);
    preview.capture.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    transport.setPaused(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(preview.capture).not.toHaveBeenCalled();
    expect(transport.available).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(transport.open()).toHaveLength(1);
    transport.dispose();
  });

  it('recovers when its display callback runs before the emulator draws', async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.mocked(window.requestAnimationFrame).mockImplementation((callback) => {
      callbacks.set(++id, callback);
      return id;
    });
    vi.mocked(window.cancelAnimationFrame).mockImplementation((handle) => {
      callbacks.delete(handle);
    });
    let drawnAt = -1;
    const { transport, preview } = session();
    const draw: FrameRequestCallback = (time) => {
      drawnAt = time;
      window.requestAnimationFrame(draw);
    };
    window.requestAnimationFrame(draw);
    preview.capture.mockImplementation(async () =>
      drawnAt === performance.now()
        ? new Blob([
            'frame',
          ])
        : null,
    );
    for (let frame = 0; frame < 200; frame++) {
      vi.advanceTimersByTime(10);
      const due = [
        ...callbacks.values(),
      ];
      callbacks.clear();
      // The browser empties the microtask queue after each callback, so a
      // preview that settles there is seen before the emulator draws.
      for (const callback of due) {
        callback(performance.now());
        for (let tick = 0; tick < 5; tick++) await Promise.resolve();
      }
    }
    expect(preview.capture).toHaveBeenCalledTimes(2);
    // The missed frame is retried on the next refresh, not a second later.
    expect(transport.open().map((point) => point.agoMs)).toEqual([
      990,
    ]);
    transport.dispose();
  });

  it('keeps recording after one failed capture and stops after repeated failures', async () => {
    const { transport, saves, report } = session();
    saves.captureState.mockImplementationOnce(() => {
      throw new Error('serialize failed');
    });
    await vi.advanceTimersByTimeAsync(3100);
    expect(transport.available).toBe(true);
    expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rewindMode: 'auto',
      }),
    );
    saves.captureState.mockImplementation(() => {
      throw new Error('serialize failed');
    });
    await vi.advanceTimersByTimeAsync(40000);
    expect(transport.available).toBe(false);
    expect(report.mock.lastCall?.[0]).not.toHaveProperty('rewindMode');
    transport.dispose();
  });

  it('abandons a preview that never settles and records again', async () => {
    const { transport, preview } = session();
    preview.capture.mockImplementationOnce(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(preview.dispose).toHaveBeenCalledTimes(1);
    expect(transport.available).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(transport.available).toBe(true);
    transport.dispose();
  });

  it('bounds history by both time and retained bytes and discards a late capture after a load', async () => {
    const { transport, preview } = session(1024 * 1024);
    await vi.advanceTimersByTimeAsync(31050);
    expect(transport.open()).toHaveLength(23);
    await transport.finish(null, vi.fn());
    transport.reset();
    let deliver = (_value: Blob) => {};
    preview.capture.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    transport.reset();
    deliver(
      new Blob([
        'png',
      ]),
    );
    await Promise.resolve();
    expect(transport.available).toBe(false);
    transport.dispose();
    const second = session();
    await vi.advanceTimersByTimeAsync(36000);
    expect(second.transport.open()).toHaveLength(31);
    second.transport.dispose();
  });

  it('samples after the frame the emulator has just drawn, and lets go on disposal', async () => {
    const postMainLoop = vi.fn();
    const loop: {
      preMainLoop?: () => unknown;
      postMainLoop?: () => unknown;
    } = {
      postMainLoop,
    };
    const { transport, preview } = session(1, 'fceumm', loop);
    let inFrame = false;
    const capturedInFrame: boolean[] = [];
    preview.capture.mockImplementation(async () => {
      capturedInFrame.push(inFrame);
      return new Blob([
        'frame',
      ]);
    });
    const emulator = window.setInterval(() => {
      inFrame = true;
      loop.preMainLoop?.();
      loop.postMainLoop?.();
      inFrame = false;
    }, 10);
    await vi.advanceTimersByTimeAsync(3050);
    expect(capturedInFrame).toEqual([
      true,
      true,
      true,
    ]);
    expect(postMainLoop).toHaveBeenCalledTimes(305);
    transport.dispose();
    expect(loop.postMainLoop).toBe(postMainLoop);
    expect(loop.preMainLoop).toBeUndefined();
    window.clearInterval(emulator);
  });

  it('leaves a frame alone when emulation has used most of its time', async () => {
    const loop: {
      preMainLoop?: () => unknown;
      postMainLoop?: () => unknown;
    } = {};
    const { transport, preview } = session(1, 'fceumm', loop);
    let frameCost = 9;
    let spent = 0;
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + spent);
    const emulator = window.setInterval(() => {
      loop.preMainLoop?.();
      spent = frameCost;
      loop.postMainLoop?.();
      spent = 0;
    }, 10);
    await vi.advanceTimersByTimeAsync(3000);
    expect(preview.capture).not.toHaveBeenCalled();
    frameCost = 1;
    await vi.advanceTimersByTimeAsync(3000);
    expect(preview.capture).toHaveBeenCalled();
    transport.dispose();
    window.clearInterval(emulator);
  });

  it('retains packed states, so large ones still fill the window, and resumes from the original', async () => {
    const archive = {
      pack: vi.fn(async (state: Uint8Array<ArrayBuffer>) => state.slice(0, 1)),
      unpack: vi.fn(async (packed: Uint8Array<ArrayBuffer>) =>
        new Uint8Array(1024 * 1024).fill(packed[0]),
      ),
      dispose: vi.fn(),
    } satisfies StateArchive;
    const { transport } = session(1024 * 1024, 'snes9x', undefined, archive);
    await vi.advanceTimersByTimeAsync(31050);
    expect(transport.open()).toHaveLength(30);
    const restore = vi.fn(async () => {});
    expect(await transport.finish(4, restore)).toBe(true);
    expect(archive.unpack).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(6));
    expect(restore).toHaveBeenCalledExactlyOnceWith(new Uint8Array(1024 * 1024).fill(6));
    transport.dispose();
    expect(archive.dispose).toHaveBeenCalled();
  });

  it('keeps a state as it is when packing fails or does not help', async () => {
    const archive = {
      pack: vi
        .fn(
          async (state: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> => state,
        )
        .mockRejectedValueOnce(new Error('worker lost'))
        .mockResolvedValueOnce(null),
      unpack: vi.fn(),
      dispose: vi.fn(),
    } satisfies StateArchive;
    const { transport } = session(4, 'snes9x', undefined, archive);
    await vi.advanceTimersByTimeAsync(3050);
    expect(transport.open()).toHaveLength(3);
    const restore = vi.fn(async () => {});
    expect(await transport.finish(0, restore)).toBe(true);
    expect(archive.unpack).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledExactlyOnceWith(new Uint8Array(4).fill(1));
    transport.dispose();
  });

  it('skips overloaded frames, backs off to two seconds, then recovers to one', async () => {
    frameMs = 80;
    const { transport, preview } = session();
    await vi.advanceTimersByTimeAsync(2000);
    expect(preview.capture).not.toHaveBeenCalled();
    frameMs = 10;
    await vi.advanceTimersByTimeAsync(2600);
    expect(preview.capture).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(preview.capture).toHaveBeenCalledTimes(5);
    transport.dispose();
  });

  it('has at most one capture outstanding and discards it when switched off', async () => {
    const { transport, preview, report } = session();
    let deliver = (_value: Blob) => {};
    preview.capture.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    // Inside the time a preview is given to settle.
    await vi.advanceTimersByTimeAsync(1900);
    expect(preview.capture).toHaveBeenCalledTimes(1);
    transport.setRewind('off');
    deliver(
      new Blob([
        'png',
      ]),
    );
    await vi.advanceTimersByTimeAsync(6000);
    expect(preview.capture).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rewind: false,
        rewindMode: 'off',
      }),
    );
    transport.setRewind('auto');
    await vi.advanceTimersByTimeAsync(1000);
    expect(transport.available).toBe(true);
    transport.dispose();
  });

  it('allows speed independently of rewind and stops on blur, pause or disposal', async () => {
    const { transport, speed } = session(1, 'mupen64plus_next');
    await vi.advanceTimersByTimeAsync(1000);
    expect(transport.available).toBe(false);
    transport.setSpeed(true, 'pad');
    expect(speed.setFastForwardRatio).toHaveBeenCalledWith(2);
    window.dispatchEvent(new Event('blur'));
    expect(speed.toggleFastForward).toHaveBeenLastCalledWith(0);
    transport.setSpeed(true, 'pad');
    transport.setPaused(true);
    transport.setSpeed(true, 'pad');
    expect(speed.toggleFastForward).toHaveBeenLastCalledWith(0);
    transport.setPaused(false);
    transport.setSpeed(true, 'pad');
    transport.dispose();
    expect(speed.toggleFastForward).toHaveBeenLastCalledWith(0);
  });

  it('keeps speeding until every source of the hold has let go', () => {
    const { transport, speed } = session();
    transport.setSpeed(true, 'pad');
    transport.setSpeed(true, 'parent');
    transport.setSpeed(false, 'pad');
    expect(speed.toggleFastForward).toHaveBeenLastCalledWith(1);
    transport.setSpeed(false, 'parent');
    expect(speed.toggleFastForward).toHaveBeenLastCalledWith(0);
    transport.dispose();
  });
});
