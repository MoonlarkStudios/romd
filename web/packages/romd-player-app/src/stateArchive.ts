export interface StateArchive {
  /** Settles with a smaller form of the state, or null when none is to be had. */
  pack(state: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null>;
  unpack(packed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  dispose(): void;
}

export interface PackRequest {
  id: number;
  state: Uint8Array<ArrayBuffer>;
}

export interface PackReply {
  id: number;
  packed: Uint8Array<ArrayBuffer> | null;
}

async function transform(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
) {
  const piped = new Blob([
    bytes,
  ])
    .stream()
    .pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

export const packState = (state: Uint8Array<ArrayBuffer>) =>
  transform(state, new CompressionStream('deflate-raw'));
export const unpackState = (packed: Uint8Array<ArrayBuffer>) =>
  transform(packed, new DecompressionStream('deflate-raw'));

/** A core's state is mostly memory that compresses well, and a second of play
 * retains one. They are packed on a worker, away from the emulation loop, and
 * only the one a player resumes from is unpacked. */
export function createStateArchive(): StateArchive | null {
  if (
    typeof Worker === 'undefined' ||
    typeof CompressionStream === 'undefined' ||
    typeof DecompressionStream === 'undefined'
  )
    return null;
  let worker: Worker | undefined;
  let unavailable = false;
  let requests = 0;
  const waiting = new Map<number, (packed: Uint8Array<ArrayBuffer> | null) => void>();
  const stop = () => {
    worker?.terminate();
    worker = undefined;
    for (const settle of waiting.values()) settle(null);
    waiting.clear();
  };
  const start = () => {
    const started = new Worker(new URL('./stateArchive.worker.ts', import.meta.url), {
      type: 'module',
    });
    started.onmessage = ({ data }: MessageEvent<PackReply>) => {
      waiting.get(data.id)?.(data.packed);
      waiting.delete(data.id);
    };
    started.onerror = () => {
      unavailable = true;
      stop();
    };
    return started;
  };
  return {
    pack(state) {
      if (unavailable) return Promise.resolve(null);
      return new Promise((resolve) => {
        try {
          worker ??= start();
          const request: PackRequest = {
            id: ++requests,
            state,
          };
          // Posted as a copy: the state stays loadable while it is packed.
          worker.postMessage(request);
          waiting.set(request.id, resolve);
        } catch {
          unavailable = true;
          stop();
          resolve(null);
        }
      });
    },
    unpack: unpackState,
    dispose: stop,
  };
}
