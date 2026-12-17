import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { browserSaveName, hasNativeState, readNativeState } from './saveStorage';
import { openStateStorage } from './stateStorage';

const saveId = 'b'.repeat(64);
const state = new Uint8Array([
  4,
  8,
  15,
]);
const details = {
  savedAt: 1_800_000_000_000,
  thumbnail: new Uint8Array([
    137,
    80,
  ]),
  core: 'snes9x',
  emulatorJs: '4.2.3',
};

describe('ROMD save state storage', () => {
  let factory: IDBFactory;
  beforeEach(() => {
    factory = new IDBFactory();
  });

  it('lists a written slot with its details and reads its state back', async () => {
    const storage = await openStateStorage(factory, saveId);
    await storage.write('quick', state, details);
    expect(await storage.list()).toEqual([
      {
        slot: 'quick',
        ...details,
      },
    ]);
    expect(await storage.read('quick')).toEqual(state);
    expect(await storage.read('1')).toBeNull();
    storage.close();
  });

  it('returns isolated state bytes on every read and strips unrelated backing bytes', async () => {
    const storage = await openStateStorage(factory, saveId);
    for (const bytes of [
      state,
      new Uint8Array([
        0,
        4,
        8,
        15,
        0,
      ]).subarray(1, 4),
    ]) {
      await storage.write('quick', bytes, details);
      const first = await storage.read('quick', details);
      expect(first).toEqual(state);
      expect(first?.buffer.byteLength).toBe(state.byteLength);
      first?.fill(0);
      expect(await storage.read('quick', details)).toEqual(state);
    }
    storage.close();
  });

  it('ignores malformed non-byte state records', async () => {
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(`romd-browser-states-v1-${saveId}`, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('states').put(
          new Uint16Array([
            4,
            8,
            15,
          ]),
          'quick',
        );
        request.result.createObjectStore('details').put(details, 'quick');
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const storage = await openStateStorage(factory, saveId);
    expect(await storage.read('quick', details)).toBeNull();
    storage.close();
  });

  it('keeps slots across reopening and apart between save identities', async () => {
    const first = await openStateStorage(factory, saveId);
    await first.write('1', state, details);
    first.close();
    const reopened = await openStateStorage(factory, saveId);
    expect((await reopened.list()).map((slot) => slot.slot)).toEqual([
      '1',
    ]);
    reopened.close();
    const other = await openStateStorage(factory, 'c'.repeat(64));
    expect(await other.list()).toEqual([]);
    other.close();
  });

  it('keeps one copy of the game save, apart from the slots', async () => {
    const storage = await openStateStorage(factory, saveId);
    expect(await storage.readBackup()).toBeNull();
    await storage.writeBackup({
      savedAt: 5,
      save: state,
    });
    expect(await storage.readBackup()).toEqual({
      savedAt: 5,
      save: state,
    });
    expect(await storage.list()).toEqual([]);
    storage.close();
  });

  it('opens a database made before backups existed without losing its slots', async () => {
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(`romd-browser-states-v1-${saveId}`, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('states').put(state, 'quick');
        request.result.createObjectStore('details').put(details, 'quick');
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const storage = await openStateStorage(factory, saveId);
    expect(await storage.read('quick')).toEqual(state);
    expect(await storage.readBackup()).toBeNull();
    storage.close();
  });

  it('removes a slot and its details together', async () => {
    const storage = await openStateStorage(factory, saveId);
    await storage.write('2', state, details);
    await storage.remove('2');
    expect(await storage.list()).toEqual([]);
    expect(await storage.read('2')).toBeNull();
    storage.close();
  });
});

describe('the state EmulatorJS stored itself', () => {
  let factory: IDBFactory;
  beforeEach(() => {
    factory = new IDBFactory();
  });

  it('is absent when EmulatorJS never stored one, without creating its database', async () => {
    expect(await hasNativeState(factory, saveId)).toBe(false);
    expect(await readNativeState(factory, saveId)).toBeNull();
    expect(await factory.databases()).toEqual([]);
  });

  it('is found and read for this save identity only', async () => {
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('EmulatorJS-states', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('states');
      };
      request.onsuccess = () => {
        const transaction = request.result.transaction('states', 'readwrite');
        transaction.objectStore('states').put(state, `${browserSaveName(saveId)}.state`);
        transaction.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
      request.onerror = () => reject(request.error);
    });
    expect(await hasNativeState(factory, saveId)).toBe(true);
    expect(await readNativeState(factory, saveId)).toEqual(state);
    expect(await hasNativeState(factory, 'c'.repeat(64))).toBe(false);
  });
});
