// One budget for this portal origin. Only the account and installation that
// downloaded a file can reuse it. The player has no access to this database.
const database = 'romd-browser-game-cache';
const storeName = 'games';
const indexKey = 'index';
const defaultLimit = 2 * 1024 ** 3;
// Reads return Blob handles. Committing a full disc can take longer.
const lookupTimeoutMs = 5_000;
const writeTimeoutMs = 15_000;

interface CacheIndex {
  limitBytes: number;
  generation: number;
  // Oldest first. Keep the index separate so eviction never reads game data.
  entries: {
    key: string;
    size: number;
  }[];
}

export interface GameCache {
  read(sha256: string): Promise<Blob | undefined>;
  write(sha256: string, blob: Blob): Promise<void>;
}

export interface GameCacheUsage {
  limitBytes: number;
  usedBytes: number;
}

function validIndex(index: CacheIndex) {
  return (
    Number.isSafeInteger(index?.generation) &&
    Number.isSafeInteger(index.limitBytes) &&
    index.limitBytes >= 0 &&
    Array.isArray(index.entries) &&
    index.entries.every(
      (entry) =>
        typeof entry?.key === 'string' && Number.isSafeInteger(entry.size) && entry.size > 0,
    )
  );
}

function cancelOnAbort(
  signal: AbortSignal | undefined,
  transaction: () => IDBTransaction | null,
  reject: (reason: unknown) => void,
) {
  const cancel = () => {
    // A stuck transaction may never send an abort event.
    reject(signal?.reason);
    try {
      transaction()?.abort();
    } catch {
      // A transaction already committing can no longer be aborted.
    }
  };
  signal?.addEventListener('abort', cancel);
  return () => signal?.removeEventListener('abort', cancel);
}

function openDatabase(signal?: AbortSignal) {
  signal?.throwIfAborted();
  let cleanup: (() => void) | undefined;
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    cleanup = cancelOnAbort(signal, () => request.transaction, reject);
    let blocked = false;
    // An open request cannot itself be cancelled. Refuse a late upgrade and
    // close a late connection before it can start any cache work.
    request.onupgradeneeded = () => {
      if (blocked || signal?.aborted) request.transaction?.abort();
      else request.result.createObjectStore(storeName);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Game cache is busy.'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked || signal?.aborted) request.result.close();
      else resolve(request.result);
    };
  }).finally(() => cleanup?.());
}

// Serialize the index and its Blobs in the same transaction across tabs.
// Never hold a transaction open while downloading or hashing a file.
async function transact<T>(
  mode: IDBTransactionMode,
  run: (index: CacheIndex, store: IDBObjectStore) => () => T,
  signal?: AbortSignal,
): Promise<T> {
  const db = await openDatabase(signal);
  let cleanup: (() => void) | undefined;
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      cleanup = cancelOnAbort(signal, () => tx, reject);
      const store = tx.objectStore(storeName);
      const request = store.get(indexKey);
      tx.onabort = () => reject(tx.error ?? new Error('Game cache transaction aborted.'));
      request.onsuccess = () => {
        if (signal?.aborted) return;
        try {
          let index: CacheIndex =
            request.result === undefined
              ? {
                  limitBytes: defaultLimit,
                  generation: 0,
                  entries: [],
                }
              : request.result;
          if (!validIndex(index)) {
            // No reliable budget or opt-in remains. Discard only this cache
            // and leave it off until the user chooses a new limit.
            if (mode === 'readonly') throw new Error('Unreadable game cache index.');
            store.clear();
            index = {
              limitBytes: 0,
              generation: 0,
              entries: [],
            };
            store.put(index, indexKey);
          }
          const result = run(index, store);
          tx.oncomplete = () => {
            try {
              resolve(result());
            } catch (error) {
              reject(error);
            }
          };
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  } finally {
    cleanup?.();
    db.close();
  }
}

function usedBytes(index: CacheIndex) {
  return index.entries.reduce((total, entry) => total + entry.size, 0);
}

function trim(index: CacheIndex, store: IDBObjectStore) {
  let size = usedBytes(index);
  while (size > index.limitBytes) {
    const oldest = index.entries.shift();
    if (!oldest) break;
    store.delete(oldest.key);
    size -= oldest.size;
  }
  store.put(index, indexKey);
  return size;
}

export function gameCacheUsage(): Promise<GameCacheUsage> {
  return transact('readwrite', (index) => () => ({
    limitBytes: index.limitBytes,
    usedBytes: usedBytes(index),
  }));
}

export function updateGameCache(change: number | 'clear'): Promise<GameCacheUsage> {
  return transact('readwrite', (index, store) => {
    if (change !== 'clear') {
      if (!Number.isSafeInteger(change) || change < 0) throw new Error('Invalid game cache size.');
      index.limitBytes = change;
    }
    // A launch already in progress must not repopulate a cleared cache.
    index.generation++;
    if (change === 'clear' || change === 0) {
      store.clear();
      index.entries = [];
    }
    const size = trim(index, store);
    return () => ({
      limitBytes: index.limitBytes,
      usedBytes: size,
    });
  });
}

export async function gameCacheForPlayback(
  account: string,
  gameBytes: number,
  launch?: AbortSignal,
): Promise<GameCache | undefined> {
  if (!account) return;
  // A timeout disables optional storage for the rest of this launch. Keep
  // the download and digest checks on the independent playback signal.
  const timeout = new AbortController();
  const signal = launch
    ? AbortSignal.any([
        launch,
        timeout.signal,
      ])
    : timeout.signal;
  async function optional<T>(ms: number, operation: () => Promise<T>) {
    if (signal.aborted) return;
    const timer = window.setTimeout(() => timeout.abort(), ms);
    try {
      return await operation();
    } catch {
      return;
    } finally {
      window.clearTimeout(timer);
    }
  }

  // Skip the whole release if its tracks would evict each other on every play.
  const generation = await optional(lookupTimeoutMs, () =>
    transact(
      'readonly',
      (index) => () =>
        index.limitBytes > 0 && gameBytes <= index.limitBytes ? index.generation : undefined,
      signal,
    ),
  );
  if (generation === undefined) return;

  function lookup(key: string, mode: 'readonly' | 'readwrite') {
    return transact(
      mode,
      (index, store) => {
        if (index.generation !== generation) return () => undefined;
        const position = index.entries.findIndex((entry) => entry.key === key);
        if (position < 0) return () => undefined;
        const request = store.get(key);
        if (mode === 'readwrite' && position !== index.entries.length - 1) {
          index.entries.push(...index.entries.splice(position, 1));
          store.put(index, indexKey);
        }
        return () => request.result as Blob | undefined;
      },
      signal,
    );
  }

  return {
    read(sha256) {
      const key = `${account}:${sha256}`;
      // A failed recency update (e.g. quota pressure) need not cost a download.
      return optional(lookupTimeoutMs, () =>
        lookup(key, 'readwrite').catch(() => lookup(key, 'readonly')),
      );
    },
    write(sha256, blob) {
      const key = `${account}:${sha256}`;
      return optional(writeTimeoutMs, () =>
        transact(
          'readwrite',
          (index, store) => {
            if (index.generation === generation && blob.size <= index.limitBytes) {
              index.entries = index.entries.filter((entry) => entry.key !== key);
              index.entries.push({
                key,
                size: blob.size,
              });
              trim(index, store);
              store.put(blob, key);
            }
            return () => undefined;
          },
          signal,
        ),
      );
    },
  };
}
