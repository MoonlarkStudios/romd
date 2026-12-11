export interface TimelinePreview {
  capture(): Promise<Blob | null>;
  dispose(): void;
}

// The selected checkpoint fills the player. Keep enough detail for gameplay
// and HUD text while bounding the work and bytes of even a noisy PNG.
const MAX_LONG_EDGE = 960;
const MAX_PIXELS = 960 * 540;

/** The canvas is the core's picture scaled up to the player, so rows beyond
 * `usefulHeight` repeat what fewer already show. */
export function previewSize(width: number, height: number, usefulHeight = height) {
  const scale = Math.min(
    1,
    MAX_LONG_EDGE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
    usefulHeight > 0 ? usefulHeight / height : 1,
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Sample the presented WebGL canvas inside the drawing frame. The native
// screenshot path encodes a full resolution PNG inside the emulation loop.
export function createTimelinePreview(
  source: HTMLCanvasElement,
  usefulHeight?: () => number | undefined,
): TimelinePreview {
  let worker: Worker | undefined;
  let surface: OffscreenCanvas | HTMLCanvasElement | undefined;
  let workerUnavailable = false;
  let deliver: ((blob: Blob | null) => void) | undefined;
  const stopWorker = () => {
    worker?.terminate();
    worker = undefined;
    surface = undefined;
    deliver?.(null);
    deliver = undefined;
  };
  return {
    async capture() {
      if (deliver || !source.width || !source.height) return null;
      const { width, height } = previewSize(source.width, source.height, usefulHeight?.());
      if (
        !surface &&
        !workerUnavailable &&
        typeof OffscreenCanvas !== 'undefined' &&
        typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function' &&
        typeof Worker !== 'undefined'
      ) {
        try {
          worker = new Worker(new URL('./timelinePreview.worker.ts', import.meta.url), {
            type: 'module',
          });
          worker.onmessage = (event: MessageEvent<Blob | null>) => {
            deliver?.(event.data);
            deliver = undefined;
          };
          worker.onerror = () => {
            workerUnavailable = true;
            stopWorker();
          };
          surface = new OffscreenCanvas(width, height);
          if (!surface.getContext('2d')) {
            workerUnavailable = true;
            stopWorker();
          }
        } catch {
          workerUnavailable = true;
          stopWorker();
        }
      }
      surface ??= source.ownerDocument.createElement('canvas');
      if (surface.width !== width) surface.width = width;
      if (surface.height !== height) surface.height = height;
      const context = surface.getContext('2d') as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (!context) return null;
      context.globalCompositeOperation = 'copy';
      context.imageSmoothingEnabled = false;
      context.drawImage(source, 0, 0, width, height);
      if (worker && 'transferToImageBitmap' in surface) {
        const bitmap = surface.transferToImageBitmap();
        return new Promise((resolve) => {
          deliver = resolve;
          try {
            worker?.postMessage(bitmap, [
              bitmap,
            ]);
          } catch {
            bitmap.close();
            workerUnavailable = true;
            stopWorker();
          }
        });
      }
      if (!('toBlob' in surface) || !context.getImageData(width >> 1, height >> 1, 1, 1).data[3])
        return null;
      const canvas = surface;
      return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    },
    dispose: stopWorker,
  };
}
