import { createBrowserBiosPreferenceKey, createBrowserSaveId } from './browserSaveIdentity';

const content = 'a'.repeat(64);

describe('browser save ownership', () => {
  it('stays stable across sign-in sessions', async () => {
    const first = await createBrowserSaveId('https://romd.example', 'person-a', content);
    expect(first).toBe('0785ad1b08131b08e5972d0b3a9b454acd28cfad46de1e61fee26a06cb37453d');
    expect(await createBrowserSaveId('https://romd.example', 'person-a', content)).toBe(first);
    expect(first).not.toBe(content);
  });

  it('separates accounts, installations and different ROM revisions', async () => {
    const identities = await Promise.all([
      createBrowserSaveId('https://romd.example', 'person-a', content),
      createBrowserSaveId('https://romd.example', 'person-b', content),
      createBrowserSaveId('https://other.example', 'person-a', content),
      createBrowserSaveId('https://romd.example', 'person-a', 'b'.repeat(64)),
    ]);
    expect(new Set(identities).size).toBe(4);
  });

  it('has no anonymous fallback or unverified-content identity', async () => {
    await expect(createBrowserSaveId('https://romd.example', '', content)).rejects.toThrow(
      /signed-in account/,
    );
    await expect(
      createBrowserSaveId('https://romd.example', 'person-a', 'invalid'),
    ).rejects.toThrow(/verified game/);
  });
});

it('scopes a BIOS preference by installation, account and system without raw identifiers', async () => {
  const key = await createBrowserBiosPreferenceKey('server-a', 'person-a', 'coleco');
  expect(key).toMatch(/^romd\.player\.bios\.[a-f0-9]{64}$/);
  expect(await createBrowserBiosPreferenceKey('server-a', 'person-a', 'coleco')).toBe(key);
  expect(await createBrowserBiosPreferenceKey('server-b', 'person-a', 'coleco')).not.toBe(key);
  expect(await createBrowserBiosPreferenceKey('server-a', 'person-b', 'coleco')).not.toBe(key);
  expect(await createBrowserBiosPreferenceKey('server-a', 'person-a', 'nes')).not.toBe(key);
});
