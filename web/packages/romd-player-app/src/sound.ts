import { PINNED_SHUTDOWN_EMULATORJS_VERSION } from './shutdown';

interface SoundRuntime {
  volume: number;
  muted: boolean;
  setVolume(volume: number): void;
  saveSettings(): void;
}

export interface SessionSound {
  /** What the player remembered from the last session, or its default. */
  state(): {
    volume: number;
    muted: boolean;
  };
  set(volume: number, muted: boolean): void;
}

/** Adapter for the pinned 4.2.3 runtime, which keeps the level in `volume` and
 * plays `setVolume`'s argument, so muting plays 0 and leaves the level alone.
 * `setVolume` stores its settings before it updates `muted`; store them again
 * so a mute survives a reload. */
export function createSessionSound(runtime: unknown, version: string): SessionSound | null {
  if (version !== PINNED_SHUTDOWN_EMULATORJS_VERSION || !isSoundRuntime(runtime)) return null;
  return {
    state: () => ({
      volume: Math.min(1, Math.max(0, runtime.volume)),
      muted: runtime.muted,
    }),
    set(volume, muted) {
      runtime.volume = volume;
      runtime.setVolume(muted ? 0 : volume);
      runtime.saveSettings();
    },
  };
}

function isSoundRuntime(value: unknown): value is SoundRuntime {
  if (!value || typeof value !== 'object') return false;
  const runtime = value as Partial<SoundRuntime>;
  return (
    typeof runtime.volume === 'number' &&
    Number.isFinite(runtime.volume) &&
    typeof runtime.muted === 'boolean' &&
    typeof runtime.setVolume === 'function' &&
    typeof runtime.saveSettings === 'function'
  );
}
