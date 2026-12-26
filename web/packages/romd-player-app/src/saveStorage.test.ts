import { IDBFactory } from 'fake-indexeddb';
import {
  browserSaveDatabase,
  browserSaveName,
  hasNativeState,
  readNativeState,
  resolveDiscSaveId,
  scopeBrowserSaveDatabase,
} from './saveStorage';
import { browserStateDatabase } from './stateStorage';

const hash = 'a'.repeat(64);
const saveId = 'b'.repeat(64);
const oldPath = `/data/saves/FCEUmm/${hash}.srm`;
const accountDatabase = browserSaveDatabase(saveId);
const newPath = `/data/saves/FCEUmm/${browserSaveName(saveId)}.srm`;
const payload = {
  timestamp: new Date('2026-01-01'),
  mode: 33206,
  contents: new Uint8Array([
    4,
    8,
    15,
  ]),
};

describe('pinned EmulatorJS save storage', () => {
  let factory: IDBFactory;
  beforeEach(() => {
    factory = new IDBFactory();
  });

  it('uses a normalized disc identity for a fresh game without creating databases', async () => {
    const win = {
      indexedDB: factory,
      localStorage,
    };
    expect(await resolveDiscSaveId(win, saveId, hash)).toBe(saveId);
    expect(await factory.databases()).toEqual([]);
  });

  it.each([
    browserSaveDatabase,
    browserStateDatabase,
  ])('retains existing progress in %s across equivalent sheets and prefers canonical progress', async (database) => {
    const win = {
      indexedDB: factory,
      localStorage,
    };
    const equivalent = 'c'.repeat(64);
    const differentAccount = 'd'.repeat(64);
    await seed(database(hash), 1, 'states', []);
    expect(await resolveDiscSaveId(win, saveId, hash)).toBe(hash);
    expect(await resolveDiscSaveId(win, saveId, equivalent)).toBe(hash);
    expect(await resolveDiscSaveId(win, differentAccount, equivalent)).toBe(differentAccount);
    await seed(browserStateDatabase(saveId), 1, 'states', []);
    expect(await resolveDiscSaveId(win, saveId, hash)).toBe(saveId);
    expect(await factory.databases()).toHaveLength(2);
    localStorage.removeItem(`romd.player.disc.${saveId}`);
  });

  it('can still open an existing raw disc save when local storage is blocked', async () => {
    const win = {
      indexedDB: factory,
      get localStorage(): Storage {
        throw new Error('blocked');
      },
    };
    await seed(accountDatabase, 21, 'FILE_DATA', [
      [
        newPath,
        payload,
      ],
    ]);
    expect(await resolveDiscSaveId(win, hash, saveId)).toBe(saveId);
  });

  it('redirects the native mount database for the frame lifetime without exposing or deleting shared saves', async () => {
    await seed('/data/saves', 21, 'FILE_DATA', [
      [
        oldPath,
        payload,
      ],
    ]);
    const shared = await open('/data/saves');
    await scopeBrowserSaveDatabase(factory, saveId);
    expect((await factory.databases()).map((database) => database.name)).toEqual([
      '/data/saves',
    ]);
    await seed('/data/saves', 21, 'FILE_DATA', [
      [
        newPath,
        payload,
      ],
    ]);
    expect((await factory.databases()).map((database) => database.name)).toContain(accountDatabase);
    const readShared = () =>
      new Promise<unknown>((resolve) => {
        const request = shared.transaction('FILE_DATA').objectStore('FILE_DATA').get(oldPath);
        request.onsuccess = () => resolve(request.result);
      });
    expect(JSON.stringify(await readShared())).toBe(JSON.stringify(payload));
    await new Promise<void>((resolve, reject) => {
      const request = factory.deleteDatabase('/data/saves');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    expect(JSON.stringify(await readShared())).toBe(JSON.stringify(payload));
    shared.close();
  });

  it('only reads native states named for this account and game', async () => {
    await seed('EmulatorJS-states', 1, 'states', [
      [
        `${hash}.state`,
        new Uint8Array([
          7,
        ]),
      ],
      [
        `${browserSaveName(saveId)}.state`,
        payload.contents,
      ],
    ]);
    expect(await hasNativeState(factory, hash)).toBe(false);
    expect(await readNativeState(factory, hash)).toBeNull();
    expect(await hasNativeState(factory, saveId)).toBe(true);
    expect(await readNativeState(factory, saveId)).toEqual(payload.contents);
  });

  async function seed(
    name: string,
    version: number,
    store: string,
    rows: [
      string,
      unknown,
    ][],
  ) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, version);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(store);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, 'readwrite');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      for (const [key, value] of rows) transaction.objectStore(store).put(value, key);
    });
    db.close();
  }

  async function open(name: string) {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
});
