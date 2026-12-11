import {
  PLAYER_PROTOCOL_LIMITS,
  type PlayerTransportMessage,
  type RewindMode,
  TIMELINE_BYTES,
  TIMELINE_CHECKPOINTS,
  TIMELINE_WINDOW_MS,
  type TimelineMoment,
} from '@romd/player-protocol';
import type { SessionSaves } from './saves';
import { createStateArchive, type StateArchive } from './stateArchive';
import { createTimelinePreview, type TimelinePreview } from './timelinePreview';

const SAMPLE_MS = 1000;
const SLOW_SAMPLE_MS = 2000;
const PREVIEW_TIMEOUT_MS = 1000;
// Refreshes in a row on which a frame the core did not present is retried.
const MISSED_FRAME_RETRIES = 4;
const CAPTURE_FAILURES = 3;
// The time between frames is learned, from 240 Hz down to 30 Hz. Anything
// slower is a game that cannot keep up, not a slow display.
const DEFAULT_INTERVAL_MS = 1000 / 60;
const MIN_INTERVAL_MS = 1000 / 240;
const MAX_INTERVAL_MS = 34;
const rewindCores = new Set([
  'fceumm',
  'snes9x',
  'gambatte',
  'mgba',
  'genesis_plus_gx',
]);

interface Checkpoint {
  time: number;
  state: Uint8Array<ArrayBuffer>;
  packed: boolean;
  image: Blob;
}

export type SpeedSource = 'pad' | 'parent';

interface SpeedRuntime {
  gameManager: {
    toggleFastForward(active: number): void;
    setFastForwardRatio(ratio: number): void;
  };
  settings?: Record<string, unknown>;
  isFastForward?: boolean;
}

interface MainLoop {
  preMainLoop?: () => unknown;
  postMainLoop?: () => unknown;
}

/** Twice the core's own rows, as rows of a canvas that may letterbox it. */
function usefulHeight(canvas: HTMLCanvasElement, runtime: unknown) {
  const manager = (
    runtime as {
      gameManager?: {
        getVideoDimensions?: (type: string) => unknown;
      };
    } | null
  )?.gameManager;
  if (typeof manager?.getVideoDimensions !== 'function') return undefined;
  const rows = Number(manager.getVideoDimensions('height'));
  const aspect = Number(manager.getVideoDimensions('aspect'));
  if (!(rows > 0)) return undefined;
  const drawn = aspect > 0 ? Math.min(canvas.height, canvas.width / aspect) : canvas.height;
  return (2 * rows * canvas.height) / drawn;
}

function speedRuntime(runtime: unknown): SpeedRuntime | null {
  const manager = (runtime as Partial<SpeedRuntime> | null)?.gameManager;
  return typeof manager?.toggleFastForward === 'function' &&
    typeof manager.setFastForwardRatio === 'function'
    ? (runtime as SpeedRuntime)
    : null;
}

/** Checkpoint bytes stay in this frame. Timeline offsets count visible playing
 * time and freeze across pauses, hidden tabs and selection. */
export class SessionTransport {
  private history: Checkpoint[] = [];
  private bytes = 0;
  private generation = 0;
  private capturing = false;
  private due = 0;
  private lastFrame = 0;
  private lastLoop = 0;
  private loopStart?: number;
  private looped = false;
  private interval = DEFAULT_INTERVAL_MS;
  private unwatchLoop?: () => void;
  private backOffUntil = 0;
  private opened = false;
  private clock = 0;
  private runningSince: number | null = null;
  private paused = false;
  private readonly speed: SpeedRuntime | null;
  private speeding = false;
  private readonly holds = new Set<SpeedSource>();
  private speedFailed = false;
  private lastReport?: PlayerTransportMessage;
  private readonly preview: TimelinePreview | null;
  private rewindFailed = false;
  private failures = 0;
  private missedFrames = 0;
  private timer?: number;
  private rejoin?: number;
  private disposed = false;

  constructor(
    runtime: unknown,
    core: string,
    private readonly saves: Pick<SessionSaves, 'captureState'> | null,
    private readonly view: Window,
    private readonly report: (message: PlayerTransportMessage) => void,
    private mode: RewindMode = 'auto',
    preview?: TimelinePreview,
    private readonly archive: StateArchive | null = createStateArchive(),
  ) {
    this.speed = speedRuntime(runtime);
    const canvas = (
      runtime as {
        canvas?: HTMLCanvasElement;
      } | null
    )?.canvas;
    this.preview =
      saves && rewindCores.has(core)
        ? (preview ??
          (canvas ? createTimelinePreview(canvas, () => usefulHeight(canvas, runtime)) : null))
        : null;
    if (this.preview) this.watchMainLoop(runtime);
    this.paused =
      (
        runtime as {
          paused?: boolean;
        } | null
      )?.paused === true;
    this.updateClock();
    view.document.addEventListener('visibilitychange', this.updateClock);
    view.addEventListener('blur', this.stopSpeed);
    this.publish();
  }

  get available() {
    return this.history.length > 0;
  }
  get canSpeed() {
    return this.speed !== null && !this.speedFailed;
  }
  get browsing() {
    return this.opened;
  }

  private publish() {
    const next: PlayerTransportMessage = {
      type: 'transport',
      rewind: this.available,
      ...(this.preview && !this.rewindFailed
        ? {
            rewindMode: this.mode,
          }
        : {}),
      fastForward: this.canSpeed,
      speeding: this.speeding,
    };
    if (
      !this.disposed &&
      (next.rewindMode !== this.lastReport?.rewindMode ||
        next.rewind !== this.lastReport?.rewind ||
        next.fastForward !== this.lastReport?.fastForward ||
        next.speeding !== this.lastReport?.speeding)
    )
      this.report(next);
    this.lastReport = next;
  }

  /** The pad chord and the portal's button hold speed independently: it
   * lasts until both have let go. */
  setSpeed(held: boolean, source: SpeedSource) {
    if (held) this.holds.add(source);
    else this.holds.delete(source);
    this.applySpeed();
  }
  stopSpeed = () => {
    this.holds.clear();
    this.applySpeed();
  };
  private applySpeed() {
    const held = this.holds.size > 0;
    if (!this.speed || held === this.speeding) return;
    if (
      held &&
      (!this.canSpeed || this.opened || this.paused || this.view.document.hidden || this.disposed)
    ) {
      this.holds.clear();
      return;
    }
    const manager = this.speed.gameManager;
    try {
      if (held) {
        manager.setFastForwardRatio(2);
        manager.toggleFastForward(1);
      } else {
        manager.toggleFastForward(0);
        const ratio = this.speed.settings?.['ff-ratio'];
        manager.setFastForwardRatio(ratio === 'unlimited' ? 0 : Number(ratio) || 3);
        if (this.speed.isFastForward) manager.toggleFastForward(1);
      }
      this.speeding = held;
      // Frames arrive at another rate now. Too long a guess is harmless.
      this.interval = DEFAULT_INTERVAL_MS;
    } catch {
      this.holds.clear();
      this.speeding = false;
      this.speedFailed = true;
      try {
        manager.toggleFastForward(0);
      } catch {
        /* Runtime lost its speed control. */
      }
    }
    this.publish();
  }
  private time() {
    return (
      this.clock +
      (this.runningSince === null ? 0 : this.view.performance.now() - this.runningSince)
    );
  }
  private updateClock = () => {
    this.clock = this.time();
    const running = !this.disposed && !this.paused && !this.opened && !this.view.document.hidden;
    if (!running && this.runningSince !== null) this.generation++;
    this.runningSince = running ? this.view.performance.now() : null;
    if (!running) {
      this.stopCapture();
      this.stopSpeed();
    } else if (
      this.preview &&
      !this.rewindFailed &&
      this.mode === 'auto' &&
      this.timer === undefined &&
      this.rejoin === undefined
    ) {
      this.lastFrame = this.view.performance.now();
      this.lastLoop = this.lastFrame;
      this.due = this.lastFrame + SAMPLE_MS;
      this.timer = this.view.requestAnimationFrame(this.onFrame);
    }
  };
  /** The pinned runtime runs these around each emulated frame. Sampling
   * right after one pairs the state with the picture that frame drew and
   * times the frame itself. */
  private watchMainLoop(runtime: unknown) {
    const loop = (
      runtime as {
        Module?: MainLoop;
      } | null
    )?.Module;
    if (!loop || typeof loop !== 'object') return;
    const { preMainLoop, postMainLoop } = loop;
    const before = () => {
      this.loopStart = this.view.performance.now();
      return preMainLoop?.call(loop);
    };
    const after = () => {
      const result = postMainLoop?.call(loop);
      this.onLoop();
      return result;
    };
    loop.preMainLoop = before;
    loop.postMainLoop = after;
    this.unwatchLoop = () => {
      if (loop.preMainLoop === before) loop.preMainLoop = preMainLoop;
      if (loop.postMainLoop === after) loop.postMainLoop = postMainLoop;
    };
  }
  private onLoop() {
    if (this.timer === undefined && this.rejoin === undefined) return;
    const now = this.view.performance.now();
    const gap = now - this.lastLoop;
    this.lastLoop = now;
    this.looped = true;
    this.sample(now, gap, this.loopStart === undefined ? 0 : now - this.loopStart);
    this.loopStart = undefined;
  }
  /** The display refresh samples only for a runtime whose main loop is not
   * reporting, where it can run before that refresh's frame is drawn. */
  private onFrame = (frame: number) => {
    const gap = frame - this.lastFrame;
    this.lastFrame = frame;
    this.timer = this.view.requestAnimationFrame(this.onFrame);
    const looped = this.looped;
    this.looped = false;
    if (looped) return;
    const now = this.view.performance.now();
    this.sample(now, gap, now - frame);
  };
  /** `gap` is the time since the last frame and `spent` how much of this
   * one is already used, both judged against the usual time between frames. */
  private sample(now: number, gap: number, spent: number) {
    if (gap < 3 * this.interval)
      this.interval = Math.min(
        MAX_INTERVAL_MS,
        Math.max(MIN_INTERVAL_MS, this.interval + (gap - this.interval) * 0.05),
      );
    // A single late frame earns a quieter period. Don't serialize at all
    // after a missed frame or when emulation already consumed the frame budget.
    if (gap > 1.45 * this.interval || spent > 0.6 * this.interval) this.backOffUntil = now + 4000;
    if (now < this.due) return;
    const elapsed = Math.round(this.time());
    this.trim(elapsed);
    if (!this.available) this.publish();
    if (gap > 2.1 * this.interval || spent > 0.85 * this.interval || this.capturing) {
      this.due = now + 250;
      return;
    }
    this.due = now + (now < this.backOffUntil ? SLOW_SAMPLE_MS : SAMPLE_MS);
    void this.capture(elapsed);
  }
  private stopCapture() {
    if (this.timer !== undefined) this.view.cancelAnimationFrame(this.timer);
    this.timer = undefined;
    if (this.rejoin !== undefined) this.view.clearTimeout(this.rejoin);
    this.rejoin = undefined;
  }
  private settle(pending: Promise<Blob | null>) {
    return new Promise<Blob | null>((resolve, reject) => {
      const timer = this.view.setTimeout(() => {
        // Frees the encoder's one slot so that the next capture can start.
        this.preview?.dispose();
        reject(new Error('Preview timed out'));
      }, PREVIEW_TIMEOUT_MS);
      pending.then(resolve, reject).finally(() => this.view.clearTimeout(timer));
    });
  }
  private disableRewind() {
    this.rewindFailed = true;
    this.reset();
    this.preview?.dispose();
    this.archive?.dispose();
  }
  setRewind(mode: RewindMode) {
    if (this.mode === mode || this.opened) return;
    this.mode = mode;
    this.reset();
    if (mode === 'off') {
      this.preview?.dispose();
      this.archive?.dispose();
    }
  }
  setPaused(paused: boolean) {
    this.paused = paused;
    this.updateClock();
  }

  private trim(now: number) {
    while (
      this.history.length &&
      (now - this.history[0].time > TIMELINE_WINDOW_MS ||
        this.history.length > TIMELINE_CHECKPOINTS ||
        this.bytes > TIMELINE_BYTES)
    ) {
      const oldest = this.history.shift();
      if (oldest) this.bytes -= oldest.state.byteLength + oldest.image.size;
    }
  }
  private async capture(time: number) {
    if (
      !this.saves ||
      !this.preview ||
      this.runningSince === null ||
      this.capturing ||
      this.disposed
    )
      return;
    const generation = this.generation;
    this.capturing = true;
    try {
      const start = this.view.performance.now();
      const state = this.saves.captureState();
      // No later capture of this game would be a usable size either.
      if (!state.byteLength || state.byteLength >= TIMELINE_BYTES) {
        this.disableRewind();
        return;
      }
      const pending = this.preview.capture();
      const end = this.view.performance.now();
      if (end - start > 5) {
        this.backOffUntil = end + 4000;
        this.due = end + SLOW_SAMPLE_MS;
      }
      const image = await this.settle(pending);
      if (
        generation !== this.generation ||
        this.opened ||
        this.disposed ||
        this.runningSince === null
      )
        return;
      if (!image) {
        // A WebGL drawing buffer is clear after presentation. Two recurring
        // rAF callbacks can keep us ahead of the emulator on every refresh.
        // Rejoin from a task of its own, behind the draw the emulator queues
        // in this refresh: the fallback encoder settles before that draw.
        this.stopCapture();
        if (++this.missedFrames <= MISSED_FRAME_RETRIES) this.due = 0;
        this.rejoin = this.view.setTimeout(() => {
          this.rejoin = undefined;
          this.timer = this.view.requestAnimationFrame(this.onFrame);
        });
        return;
      }
      this.missedFrames = 0;
      if (!image.size || image.size > PLAYER_PROTOCOL_LIMITS.thumbnailBytes) return;
      this.failures = 0;
      const point: Checkpoint = {
        state,
        packed: false,
        time,
        image,
      };
      this.history.push(point);
      this.bytes += state.byteLength + image.size;
      this.trim(time);
      void this.pack(point);
    } catch {
      if (generation === this.generation) {
        if (++this.failures >= CAPTURE_FAILURES) this.disableRewind();
        else {
          const now = this.view.performance.now();
          this.backOffUntil = now + 4000;
          this.due = now + SLOW_SAMPLE_MS;
        }
      }
    } finally {
      this.capturing = false;
      this.publish();
    }
  }
  private async pack(point: Checkpoint) {
    const packed = await this.archive?.pack(point.state).catch(() => null);
    if (!packed || packed.byteLength >= point.state.byteLength || !this.history.includes(point))
      return;
    this.bytes -= point.state.byteLength - packed.byteLength;
    point.state = packed;
    point.packed = true;
  }
  open(): TimelineMoment[] {
    const now = Math.round(this.time());
    this.trim(now);
    if (!this.available || this.opened) return [];
    this.opened = true;
    this.generation++;
    this.updateClock();
    return this.history.map((point) => ({
      agoMs: Math.max(1, now - point.time),
      image: point.image,
    }));
  }
  async finish(index: number | null, restore: (state: Uint8Array<ArrayBuffer>) => Promise<void>) {
    if (!this.opened || this.disposed) return false;
    if (index !== null) {
      const point = this.history[index];
      if (!point) return false;
      const generation = this.generation;
      await restore(
        point.packed && this.archive ? await this.archive.unpack(point.state) : point.state,
      );
      if (this.generation !== generation || this.disposed) return false;
      this.history.splice(index);
      this.bytes = this.history.reduce(
        (sum, entry) => sum + entry.image.size + entry.state.byteLength,
        0,
      );
      this.clock = point.time;
    }
    this.opened = false;
    this.updateClock();
    this.publish();
    return true;
  }
  reset() {
    this.generation++;
    this.history = [];
    this.bytes = 0;
    this.opened = false;
    this.stopCapture();
    this.updateClock();
    this.publish();
  }
  dispose() {
    this.disposed = true;
    this.unwatchLoop?.();
    this.preview?.dispose();
    this.archive?.dispose();
    this.view.removeEventListener('blur', this.stopSpeed);
    this.view.document.removeEventListener('visibilitychange', this.updateClock);
    this.reset();
  }
}
