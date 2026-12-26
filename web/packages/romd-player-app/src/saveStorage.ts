import { browserStateDatabase } from './stateStorage';

// EmulatorJS 4.2.3: IDBFS stores in-game saves in FILE_DATA; browser states
// live separately in EmulatorJS-states. Do not upgrade or delete either DB.
const fileDatabase = '/data/saves';
const stateDatabase = 'EmulatorJS-states';
const maximumNativeStateBytes = 128 * 1024 * 1024;
const stateStore = 'states';

export function browserSaveName(saveId: string): string {
  return `romd-v2-${saveId}`;
}

export function browserSaveDatabase(saveId: string): string {
  return `romd-browser-saves-v2-${saveId}`;
}

// Older CUE launches keyed all stores by the exact descriptor bytes. When
// that scoped database exists, reuse it for equivalent sheets on this device.
// Never copy, rename or overwrite progress, and prefer an existing canonical DB.
export async function resolveDiscSaveId(
  window: Pick<Window, 'indexedDB' | 'localStorage'>,
  canonical: string,
  previous?: string,
) {
  const key = `romd.player.disc.${canonical}`;
  const factory = window.indexedDB;
  if (!factory) return canonical;
  let alias: string | null = null;
  try {
    alias = window.localStorage.getItem(key);
  } catch {
    // Browser policies can disable local storage independently of IndexedDB.
  }
  if (!previous && !alias) return canonical;
  const databases =
    typeof factory.databases === 'function'
      ? new Set((await factory.databases()).map((db) => db.name))
      : undefined;
  async function exists(id: string) {
    for (const name of [
      browserSaveDatabase(id),
      browserStateDatabase(id),
    ]) {
      if (databases) {
        if (databases.has(name)) return true;
      } else {
        const db = await openExisting(factory, name);
        if (db) {
          db.close();
          return true;
        }
      }
    }
    return false;
  }
  if (await exists(canonical)) return canonical;
  if (alias && /^[a-f0-9]{64}$/.test(alias) && (await exists(alias))) return alias;
  if (!previous || !(await exists(previous))) return canonical;
  try {
    window.localStorage.setItem(key, previous);
  } catch {
    // The original sheet can still access its existing saves.
  }
  return previous;
}

/** Pinned 4.2.3 adapter: IDBFS opens the mountpoint as its database name.
 * Keep this redirect for the frame's lifetime, including late native flushes.
 * Sharing that database would let one tab's whole-filesystem sync erase another's files.
 */
export async function scopeBrowserSaveDatabase(factory: IDBFactory, saveId: string): Promise<void> {
  if (!factory) throw new Error('Browser saves are unavailable. Allow site storage and retry.');
  const open = factory.open;
  const remove = factory.deleteDatabase;
  const scoped = browserSaveDatabase(saveId);
  // Some browsers expose indexedDB but deny open(). Check only this account's
  // mount before starting the core. IDBFS owns creation and schema upgrades.
  const existing = await openExisting(factory, scoped);
  existing?.close();
  factory.open = (name, version) => {
    const target = name === fileDatabase ? scoped : name;
    return version === undefined ? open.call(factory, target) : open.call(factory, target, version);
  };
  factory.deleteDatabase = (name) => remove.call(factory, name === fileDatabase ? scoped : name);
}

/** The single state EmulatorJS's own toolbar stored for this save identity,
 * read without changing it. */
export async function readNativeState(
  factory: IDBFactory,
  saveId: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const value = await nativeState(factory, saveId, (store, key) => store.get(key));
  return value === undefined ? null : saveBytes(value);
}

export async function hasNativeState(factory: IDBFactory, saveId: string): Promise<boolean> {
  return (await nativeState(factory, saveId, (store, key) => store.getKey(key))) !== undefined;
}

async function nativeState<T>(
  factory: IDBFactory,
  saveId: string,
  request: (store: IDBObjectStore, key: string) => IDBRequest<T>,
): Promise<T | undefined> {
  const db = await openExisting(factory, stateDatabase);
  if (!db) return undefined;
  try {
    if (!db.objectStoreNames.contains(stateStore)) return undefined;
    const transaction = db.transaction(stateStore, 'readonly');
    const completed = transactionComplete(transaction);
    const pending = request(
      transaction.objectStore(stateStore),
      `${browserSaveName(saveId)}.state`,
    );
    await completed;
    return pending.result;
  } finally {
    db.close();
  }
}

function openExisting(factory: IDBFactory, name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name);
    let missing = false;
    let blocked = false;
    request.onupgradeneeded = () => {
      missing = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => (blocked ? request.result.close() : resolve(request.result));
    request.onerror = () => (missing ? resolve(null) : reject(request.error));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Another tab is updating browser saves. Close it and retry.'));
    };
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('The save transaction was interrupted.'));
    transaction.onerror = () => {
      /* onabort reports the final transaction outcome. */
    };
  });
}

function saveBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (
    (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) &&
    value.byteLength > maximumNativeStateBytes
  ) {
    throw new Error('The emulator save state is too large to load.');
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value))
    return new Uint8Array(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  throw new Error('The emulator save state has an unsupported format.');
}
