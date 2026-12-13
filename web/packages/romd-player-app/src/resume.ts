import {
  PLAYER_PROTOCOL_LIMITS,
  parseResumePoint,
  type ResumePreview,
} from '@romd/player-protocol';
import { openStateStorage } from './stateStorage';

/** A preview never starts the emulator or transfers save bytes. The full state
 * and its timestamp are checked in the same transaction at launch. */
export async function previewResume(
  factory: IDBFactory,
  saveId: string,
  core: string,
  version: string,
): Promise<ResumePreview | null> {
  const storage = await openStateStorage(factory, saveId);
  try {
    const latest = (await storage.list())
      .filter(
        (state) => state.core === core && state.emulatorJs === version && parseResumePoint(state),
      )
      .sort((a, b) => b.savedAt - a.savedAt)[0];
    const point = parseResumePoint(latest);
    if (!point) return null;
    const image = latest.thumbnail;
    return image?.byteLength && image.byteLength <= PLAYER_PROTOCOL_LIMITS.thumbnailBytes
      ? {
          ...point,
          thumbnail: new Blob(
            [
              image,
            ],
            {
              type: 'image/png',
            },
          ),
        }
      : point;
  } finally {
    storage.close();
  }
}
