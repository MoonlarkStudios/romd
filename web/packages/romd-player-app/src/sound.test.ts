import { describe, expect, it, vi } from 'vitest';
import { createSessionSound } from './sound';

function runtime(volume = 0.5, muted = false) {
  const saved: Array<{
    volume: number;
    muted: boolean;
  }> = [];
  const emulator = {
    volume,
    muted,
    played: muted ? 0 : volume,
    // 4.2.3 stores settings before it updates `muted`.
    setVolume(next: number) {
      emulator.saveSettings();
      emulator.muted = next === 0;
      emulator.played = next;
    },
    saveSettings: vi.fn(() => {
      saved.push({
        volume: emulator.volume,
        muted: emulator.muted,
      });
    }),
  };
  return {
    emulator,
    saved,
  };
}

describe('createSessionSound', () => {
  it('refuses other versions and runtime shapes', () => {
    expect(createSessionSound(runtime().emulator, '4.3.0')).toBeNull();
    expect(createSessionSound({}, '4.2.3')).toBeNull();
    expect(
      createSessionSound(
        {
          ...runtime().emulator,
          saveSettings: undefined,
        },
        '4.2.3',
      ),
    ).toBeNull();
  });

  it('reports what the player remembered', () => {
    expect(createSessionSound(runtime(0.3, true).emulator, '4.2.3')?.state()).toEqual({
      volume: 0.3,
      muted: true,
    });
  });

  it('changes the level and stores it', () => {
    const { emulator, saved } = runtime();
    createSessionSound(emulator, '4.2.3')?.set(0.8, false);
    expect(emulator.played).toBe(0.8);
    expect(saved.at(-1)).toEqual({
      volume: 0.8,
      muted: false,
    });
  });

  it('mutes without losing the level, and stores the mute', () => {
    const { emulator, saved } = runtime(0.6);
    const sound = createSessionSound(emulator, '4.2.3');
    sound?.set(0.6, true);
    expect(emulator.played).toBe(0);
    expect(sound?.state()).toEqual({
      volume: 0.6,
      muted: true,
    });
    expect(saved.at(-1)).toEqual({
      volume: 0.6,
      muted: true,
    });

    sound?.set(0.6, false);
    expect(emulator.played).toBe(0.6);
    expect(saved.at(-1)).toEqual({
      volume: 0.6,
      muted: false,
    });
  });
});
