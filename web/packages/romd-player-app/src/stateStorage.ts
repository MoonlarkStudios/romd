// ROMD's own save states: one database per save identity, apart from the
// EmulatorJS databases, which this never opens.
const stateStore = 'states';
const detailStore = 'details';
const backupStore = 'backups';
const gameSaveBackup = 'game-save';
const stores = [
  stateStore,
  detailStore,
  backupStore,
];

export interface StateDetails {
  savedAt: number;
  thumbnail: Uint8Array<ArrayBuffer> | null;
  core: string;
  emulatorJs: string;
}

type StateRuntime = Pick<StateDetails, 'core' | 'emulatorJs'> & {
  savedAt?: number;
};

export interface StoredState extends StateDetails {
  slot: string;
}

export interface GameSaveBackup {
  savedAt: number;
  save: Uint8Array<ArrayBuffer>;
}

export interface StateStorage {
  /** Every filled slot, without its state bytes. */
  list(): Promise<StoredState[]>;
  read(slot: string, runtime?: StateRuntime): Promise<Uint8Array<ArrayBuffer> | null>;
  write(slot: string, state: Uint8Array<ArrayBuffer>, details: StateDetails): Promise<void>;
  remove(slot: string): Promise<void>;
  /** The game save as it was before the last load replaced it. */
  readBackup(): Promise<GameSaveBackup | null>;
  writeBackup(backup: GameSaveBackup): Promise<void>;
  close(): void;
}

export function browserStateDatabase(saveId: string): string {
  return `romd-browser-states-v1-${saveId}`;
}

export async function openStateStorage(factory: IDBFactory, saveId: string): Promise<StateStorage> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(browserStateDatabase(saveId), 2);
    request.onupgradeneeded = () => {
      for (const store of stores)
        if (!request.result.objectStoreNames.contains(store))
          request.result.createObjectStore(store);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error('Another tab is updating save states. Close it and retry.'));
  });
  // The state and its details change together, so a slot never lists a
  // thumbnail and time that belong to different bytes.
  const run = async <T>(mode: IDBTransactionMode, work: (stores: Stores) => () => T) => {
    const transaction = db.transaction(stores, mode);
    const completed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('The save state could not be stored.'));
    });
    const result = work({
      states: transaction.objectStore(stateStore),
      details: transaction.objectStore(detailStore),
      backups: transaction.objectStore(backupStore),
    });
    await completed;
    return result();
  };
  return {
    list: () =>
      run('readonly', ({ details }) => {
        const keys = details.getAllKeys();
        const values = details.getAll();
        return () =>
          (values.result as StateDetails[]).map((value, index) => ({
            ...value,
            thumbnail: value.thumbnail && new Uint8Array(value.thumbnail),
            slot: String(keys.result[index]),
          }));
      }),
    read: (slot, runtime) =>
      run('readonly', ({ states, details }) => {
        const request = states.get(slot);
        const metadata = runtime ? details.get(slot) : null;
        return () => {
          const recorded = metadata?.result as StateDetails | undefined;
          if (
            runtime &&
            (recorded?.core !== runtime.core ||
              recorded?.emulatorJs !== runtime.emulatorJs ||
              (runtime.savedAt !== undefined && recorded.savedAt !== runtime.savedAt))
          )
            return null;
          const stored: unknown = request.result;
          // IndexedDB has already cloned the state for this request. A
          // second full-size copy costs over 64 MiB on a GameCube load.
          if (
            !ArrayBuffer.isView(stored) ||
            Object.prototype.toString.call(stored) !== '[object Uint8Array]'
          )
            return null;
          if (
            stored instanceof Uint8Array &&
            stored.buffer instanceof ArrayBuffer &&
            stored.byteOffset === 0 &&
            stored.byteLength === stored.buffer.byteLength
          )
            return new Uint8Array(stored.buffer);
          // Isolate partial views and normalize bytes from other realms.
          return new Uint8Array(
            new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength),
          );
        };
      }),
    write: (slot, state, details) =>
      run('readwrite', (stores) => {
        stores.states.put(state, slot);
        stores.details.put(details, slot);
        return () => undefined;
      }),
    remove: (slot) =>
      run('readwrite', (stores) => {
        stores.states.delete(slot);
        stores.details.delete(slot);
        return () => undefined;
      }),
    readBackup: () =>
      run('readonly', ({ backups }) => {
        const request = backups.get(gameSaveBackup);
        return () => {
          const stored = request.result as GameSaveBackup | undefined;
          return stored
            ? {
                savedAt: stored.savedAt,
                save: new Uint8Array(stored.save),
              }
            : null;
        };
      }),
    writeBackup: (backup) =>
      run('readwrite', ({ backups }) => {
        backups.put(backup, gameSaveBackup);
        return () => undefined;
      }),
    close: () => db.close(),
  };
}

interface Stores {
  states: IDBObjectStore;
  details: IDBObjectStore;
  backups: IDBObjectStore;
}
