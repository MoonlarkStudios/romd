import { Blob as NativeBlob } from 'node:buffer';
import { IDBFactory, IDBObjectStore, IDBOpenDBRequest, IDBTransaction } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gameCacheForPlayback, gameCacheUsage, updateGameCache } from './gameCache';

const blob = (text: string) =>
  new NativeBlob([
    text,
  ]);

describe('browser game cache', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores a stalled open and closes the connection if it arrives late', async () => {
    vi.useFakeTimers();
    const request = new IDBOpenDBRequest();
    const connection = {
      close: vi.fn(),
      transaction: vi.fn(),
    };
    Object.defineProperty(request, 'result', {
      value: connection,
    });
    vi.spyOn(indexedDB, 'open').mockReturnValue(request);
    const playback = gameCacheForPlayback('user', 3);
    vi.advanceTimersByTime(5_000);
    expect(await playback).toBeUndefined();
    request.onsuccess?.(new Event('success'));
    expect(connection.close).toHaveBeenCalledOnce();
    expect(connection.transaction).not.toHaveBeenCalled();
  });

  it('stops a stalled Blob read without a retry or later writes on this launch', async () => {
    const cache = await gameCacheForPlayback('user', 3);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
      ],
    });
    const open = vi.spyOn(indexedDB, 'open');
    const abort = vi.spyOn(IDBTransaction.prototype, 'abort');
    const pending = Promise.withResolvers<void>();
    const get = IDBObjectStore.prototype.get;
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (
      this: IDBObjectStore,
      key,
    ) {
      const request = get.call(this, key);
      if (key === 'user:one') pending.resolve();
      return request;
    });
    const read = cache.read('one');
    await pending.promise;
    vi.advanceTimersByTime(5_000);
    expect(await read).toBeUndefined();
    expect(abort).toHaveBeenCalledOnce();
    await cache.write('two', blob('def'));
    expect(open).toHaveBeenCalledOnce();
  });

  it.each([
    'timeout',
    'cancel',
  ])('rolls back evictions on a pending write after %s', async (stop) => {
    const launch = new AbortController();
    await updateGameCache(3);
    const cache = await gameCacheForPlayback('user', 3, launch.signal);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
      ],
    });
    const abort = vi.spyOn(IDBTransaction.prototype, 'abort');
    const pending = Promise.withResolvers<void>();
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      const request = put.call(this, value, key);
      if (key === 'user:two') pending.resolve();
      return request;
    });
    const write = cache.write('two', blob('def'));
    await pending.promise;
    vi.advanceTimersByTime(14_999);
    expect(abort).not.toHaveBeenCalled();
    if (stop === 'cancel') launch.abort();
    else vi.advanceTimersByTime(1);
    await write;
    expect(abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(launch.signal.aborted).toBe(stop === 'cancel');
    const fresh = await gameCacheForPlayback('user', 3);
    expect(await (await fresh?.read('one'))?.text()).toBe('abc');
    expect(await fresh?.read('two')).toBeUndefined();
  });

  it('shares one budget but isolates accounts and refreshes recency on a hit', async () => {
    await updateGameCache(6);
    const first = await gameCacheForPlayback('a', 3);
    const second = await gameCacheForPlayback('b', 3);
    if (!first || !second) throw new Error('Cache unavailable');
    await first.write('one', blob('abc'));
    expect(await second.read('one')).toBeUndefined();
    await second.write('two', blob('def'));
    expect(await (await first.read('one'))?.text()).toBe('abc');
    await second.write('three', blob('ghi'));
    expect(await second.read('two')).toBeUndefined();
    expect(await first.read('one')).toBeDefined();
    expect(await gameCacheUsage()).toEqual({
      limitBytes: 6,
      usedBytes: 6,
    });
    expect(await updateGameCache(3)).toEqual({
      limitBytes: 3,
      usedBytes: 3,
    });
    const next = await gameCacheForPlayback('a', 3);
    expect(await next?.read('one')).toBeDefined();
    expect(await gameCacheForPlayback('b', 4)).toBeUndefined();
  });

  it('serializes simultaneous writes and replaces duplicate files without double counting', async () => {
    await updateGameCache(6);
    const a = await gameCacheForPlayback('user', 3);
    const b = await gameCacheForPlayback('user', 3);
    if (!a || !b) throw new Error('Cache unavailable');
    await Promise.all([
      a.write('one', blob('abc')),
      b.write('two', blob('def')),
    ]);
    await b.write('one', blob('abc'));
    expect(await gameCacheUsage()).toEqual({
      limitBytes: 6,
      usedBytes: 6,
    });
    await a.write('three', blob('ghi'));
    expect(await a.read('two')).toBeUndefined();
    expect(await b.read('one')).toBeDefined();
    expect(await b.read('three')).toBeDefined();
  });

  it('clears across launches and ignores late writes even after re-enabling', async () => {
    const initial = await gameCacheUsage();
    const cache = await gameCacheForPlayback('user', 3);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    expect(await updateGameCache('clear')).toEqual(initial);
    await cache.write('two', blob('def'));
    expect(await gameCacheUsage()).toEqual(initial);
    const fresh = await gameCacheForPlayback('user', 3);
    if (!fresh) throw new Error('Cache unavailable');
    expect(await fresh.read('one')).toBeUndefined();
    await fresh.write('one', blob('abc'));
    expect(await updateGameCache(0)).toEqual({
      limitBytes: 0,
      usedBytes: 0,
    });
    expect(await gameCacheForPlayback('user', 3)).toBeUndefined();
    await updateGameCache(initial.limitBytes);
    await fresh.write('two', blob('def'));
    expect(await gameCacheUsage()).toEqual(initial);
  });

  it('rolls back evictions and ignores write failures when out of storage', async () => {
    await updateGameCache(3);
    const cache = await gameCacheForPlayback('user', 3);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      if (value instanceof NativeBlob) throw new DOMException('Full', 'QuotaExceededError');
      return original.call(this, value, key);
    });
    await cache.write('two', blob('def'));
    expect(await cache.read('one')).toBeDefined();
    expect(await cache.read('two')).toBeUndefined();
    expect(await gameCacheUsage()).toEqual({
      limitBytes: 3,
      usedBytes: 3,
    });
  });

  it('can read an older file when quota prevents the recency update', async () => {
    const cache = await gameCacheForPlayback('user', 3);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    await cache.write('two', blob('def'));
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    expect(await (await cache.read('one'))?.text()).toBe('abc');
    expect(put).toHaveBeenCalledOnce();
  });

  it('bypasses a broken index and recovers with caching off when settings open', async () => {
    const cache = await gameCacheForPlayback('user', 3);
    if (!cache) throw new Error('Cache unavailable');
    await cache.write('one', blob('abc'));
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('romd-browser-game-cache');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('games', 'readwrite');
        tx.objectStore('games').put(
          {
            limitBytes: 100,
            generation: 0,
          },
          'index',
        );
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        request.result.close();
      };
    });
    expect(await gameCacheForPlayback('user', 3)).toBeUndefined();
    expect(await gameCacheUsage()).toEqual({
      limitBytes: 0,
      usedBytes: 0,
    });
    await updateGameCache(100);
    const recovered = await gameCacheForPlayback('user', 3);
    if (!recovered) throw new Error('Cache unavailable');
    expect(await recovered.read('one')).toBeUndefined();
    await recovered.write('two', blob('def'));
    expect(await gameCacheUsage()).toEqual({
      limitBytes: 100,
      usedBytes: 3,
    });
  });

  it('bypasses blocked storage for playback but reports the failure to settings', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(await gameCacheForPlayback('user', 3)).toBeUndefined();
    await expect(gameCacheUsage()).rejects.toThrow('Blocked');
  });
});
