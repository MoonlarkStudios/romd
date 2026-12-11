let canvas: OffscreenCanvas | undefined;
self.onmessage = async ({ data: frame }: MessageEvent<ImageBitmap>) => {
  try {
    if (canvas?.width !== frame.width || canvas.height !== frame.height) {
      canvas = new OffscreenCanvas(frame.width, frame.height);
    }
    const context = canvas.getContext('2d', {
      willReadFrequently: true,
    });
    if (!context) throw new Error('Missing thumbnail context');
    context.globalCompositeOperation = 'copy';
    context.drawImage(frame, 0, 0);
    // The runtime may skip presentation on a display refresh. Its cleared
    // WebGL buffer is transparent. An opaque black game frame is still valid.
    const drawn = context.getImageData(frame.width >> 1, frame.height >> 1, 1, 1).data[3];
    self.postMessage(
      drawn
        ? await canvas.convertToBlob({
            type: 'image/png',
          })
        : null,
    );
  } catch {
    self.postMessage(null);
  } finally {
    frame.close();
  }
};
