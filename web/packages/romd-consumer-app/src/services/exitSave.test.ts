import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { TitleResume } from './browserResume';
import { confirmExitSave, takeExitSave } from './exitSave';

describe('save and quit confirmation', () => {
  const resume: TitleResume = {
    saveId: 'verified',
    releaseId: 'one',
    point: {
      slot: 'resume',
      savedAt: Date.now(),
    },
  };
  it('announces only once, after the same account and file returns a matching checkpoint', () => {
    const cache = new QueryClient();
    expect(takeExitSave(cache, resume)).toBeUndefined();
    confirmExitSave(cache, 'verified', resume.point.savedAt, 72);
    expect(
      takeExitSave(cache, {
        ...resume,
        saveId: 'another',
      }),
    ).toBeUndefined();
    expect(takeExitSave(cache, resume)?.seconds).toBe(72);
    expect(takeExitSave(cache, resume)).toBeUndefined();
  });
  it('never announces an old, manual or unrelated snapshot', () => {
    const cache = new QueryClient();
    confirmExitSave(cache, 'verified', resume.point.savedAt + 1);
    expect(takeExitSave(cache, resume)).toBeUndefined();
    confirmExitSave(cache, 'verified', resume.point.savedAt);
    expect(
      takeExitSave(cache, {
        ...resume,
        point: {
          ...resume.point,
          slot: 'quick',
        },
      }),
    ).toBeUndefined();
  });
});
