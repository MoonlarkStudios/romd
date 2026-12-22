import { type ConsumerRelease, getConsumerServerIdentity } from '@romd/consumer-api-client';
import {
  DOLPHIN_CORE,
  PLAYER_PROTOCOL_VERSION,
  parsePlayerToParentMessage,
  parseResumePoint,
  type ResumePoint,
  type ResumePreview,
} from '@romd/player-protocol';
import { controlAccount } from '../controls/profiles';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { browserPlaybackCore, getBrowserPlaybackPreflight } from './browserPlayback';
import { createBrowserSaveId } from './browserSaveIdentity';
import { type PlayerCapability, playerDocumentUrl } from './playerBridge';

const prefix = 'romd.resume.v1.';

export interface TitleResume {
  releaseId: string;
  saveId: string;
  point: ResumePreview;
}

// Once the account and file match, keep the same version selected even if
// the player cannot read its snapshot. A normal start must use that version.
export class ResumePreviewError extends Error {
  readonly releaseId: string;
  constructor(releaseId: string, cause: unknown) {
    super('Unable to check the browser save.', {
      cause,
    });
    this.releaseId = releaseId;
  }
}

export function resumeIntent(resume: TitleResume) {
  const { slot, savedAt } = resume.point;
  return {
    resume: {
      slot,
      savedAt,
      releaseId: resume.releaseId,
      saveId: resume.saveId,
    },
  };
}

/** A return through browser history must still match the newly verified file. */
export function requestedResume(
  state: unknown,
  releaseId: string,
  saveId: string,
): ResumePoint | undefined {
  if (!state || typeof state !== 'object' || !('resume' in state)) return;
  const resume = state.resume;
  const point = parseResumePoint(resume);
  if (
    !point ||
    !resume ||
    typeof resume !== 'object' ||
    !('saveId' in resume) ||
    resume.saveId !== saveId ||
    !('releaseId' in resume) ||
    resume.releaseId !== releaseId
  )
    throw new Error(
      'This save belongs to a different game or account. Return to the game page to start normally.',
    );
  return point;
}

// Only a locator lives in the portal. The title API provides SHA-1, but the
// player save identity needs the SHA-256 verified during a previous launch.
export function rememberSave(
  account: string,
  release: ConsumerRelease,
  sha256: string,
  savedAt: number | null,
) {
  try {
    const key = `${prefix + account}.${release.id}`;
    if (!savedAt) localStorage.removeItem(key);
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          sha256,
          sha1: release.originalRom?.sha1 ?? null,
          savedAt,
        }),
      );
    return true;
  } catch {
    return false;
  }
}

function readLocator(account: string, release: ConsumerRelease) {
  try {
    const item = JSON.parse(localStorage.getItem(`${prefix + account}.${release.id}`) ?? 'null');
    if (
      !item ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      item.sha1 !== (release.originalRom?.sha1 ?? null) ||
      !Number.isSafeInteger(item.savedAt)
    )
      return;
    return {
      releaseId: release.id,
      sha256: String(item.sha256),
      savedAt: Number(item.savedAt),
    };
  } catch {
    return;
  }
}

function hasSavedGames(releases: ConsumerRelease[]) {
  const ids = new Set(releases.map((release) => release.id));
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) && ids.has(key.slice(key.lastIndexOf('.') + 1))) return true;
    }
  } catch {
    // Storage can be unavailable in a private window.
  }
  return false;
}

export async function findResume(
  title: ConsumerTitleDetail,
  requested: string | null,
  userId: string,
  capability: PlayerCapability,
  signal: AbortSignal,
): Promise<TitleResume | null> {
  const core = browserPlaybackCore(title.system.key, capability);
  if (!core) return null;
  const candidates = title.releases.filter(
    (release) =>
      (!requested || release.id === requested) &&
      getBrowserPlaybackPreflight(title, release, capability).status === 'playable',
  );
  if (!candidates.length || !hasSavedGames(candidates)) return null;
  const { data } = await getConsumerServerIdentity({
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(4000),
    ]),
  });
  if (!data?.instanceId) throw new Error('Unable to check the save account.');
  const account = await controlAccount(data.instanceId, userId);
  const locators = candidates
    .map((release) => readLocator(account, release))
    .filter((locator) => locator !== undefined)
    .sort((a, b) => b.savedAt - a.savedAt);
  // A locator can outlive its compatible player state. Only an explicit
  // empty preview permits checking the next version. Errors must offer retry.
  const checked = new Set<string>();
  for (const locator of locators) {
    if (checked.has(locator.sha256)) continue;
    checked.add(locator.sha256);
    const saveId = await createBrowserSaveId(data.instanceId, userId, locator.sha256);
    const point = await previewSave(capability, core, saveId, signal).catch((error: unknown) => {
      throw new ResumePreviewError(locator.releaseId, error);
    });
    if (point)
      return {
        releaseId: locator.releaseId,
        saveId,
        point,
      };
  }
  return null;
}

/** One bounded, read-only handshake. No ROM, signed URLs or account identifiers. */
export function previewSave(
  capability: PlayerCapability,
  core: string,
  saveId: string,
  signal: AbortSignal,
): Promise<ResumePreview | null> {
  const origin = capability.playerOrigin;
  const unavailable = new Error('Unable to check the browser save.');
  if (signal.aborted || new URL(origin).origin === location.origin)
    return Promise.reject(unavailable);
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    if (core === DOLPHIN_CORE) frame.allow = 'cross-origin-isolated';
    frame.title = 'Checking local save';
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    const { port1, port2 } = new MessageChannel();
    const cancel = () => finish(undefined);
    const timeout = setTimeout(cancel, 4000);
    function finish(point: ResumePreview | null | undefined) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      port1.close();
      frame.remove();
      // Only an explicit empty preview confirms that there is no compatible save.
      if (point === undefined) reject(unavailable);
      else resolve(point);
    }
    let sent = false;
    port1.onmessage = (event) => {
      const message = parsePlayerToParentMessage(event.data);
      if (sent && message?.type === 'resume-preview') return finish(message.point);
      if (
        sent ||
        message?.type !== 'hello' ||
        !message.features?.includes('session-resume') ||
        !message.cores.includes(core) ||
        message.emulatorJs.version !== capability.emulatorJs.version ||
        message.emulatorJs.source !== capability.emulatorJs.source
      )
        return cancel();
      sent = true;
      port1.postMessage({
        type: 'resume-preview',
        core,
        saveId,
      });
    };
    signal.addEventListener('abort', cancel, {
      once: true,
    });
    frame.addEventListener('error', cancel, {
      once: true,
    });
    frame.addEventListener(
      'load',
      () => {
        frame.contentWindow?.postMessage(
          {
            type: 'init',
            protocol: PLAYER_PROTOCOL_VERSION,
          },
          origin,
          [
            port2,
          ],
        );
      },
      {
        once: true,
      },
    );
    frame.src = playerDocumentUrl(capability);
    document.body.appendChild(frame);
  });
}
