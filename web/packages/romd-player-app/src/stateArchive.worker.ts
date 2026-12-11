import { type PackReply, type PackRequest, packState } from './stateArchive';

self.onmessage = async ({ data }: MessageEvent<PackRequest>) => {
  let packed: PackReply['packed'] = null;
  try {
    packed = await packState(data.state);
  } catch {
    packed = null;
  }
  const reply: PackReply = {
    id: data.id,
    packed,
  };
  self.postMessage(reply, {
    transfer: packed
      ? [
          packed.buffer,
        ]
      : [],
  });
};
