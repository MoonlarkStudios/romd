import { type ConsumerPlatformBiosItem, getConsumerSystemBios } from '@romd/consumer-api-client';
import { systemKeys } from '@romd/foundation/catalog';
import { type DiscSystem, playerFirmware } from '@romd/player-protocol';
import { consumerServerOrigin } from '../api/server';
import type { BrowserPlaybackRuntime } from './browserPlayback';
import { createBrowserBiosPreferenceKey } from './browserSaveIdentity';
import { verifyContentDownload } from './downloadVerification';

export interface FirmwareRequest {
  systemKey: string;
  label: string;
  bytes: number;
  preferenceKey: string;
  optional?: boolean;
  region?: string;
}

export type FirmwareSource =
  | {
      source: 'builtin';
    }
  | {
      source: 'local';
    }
  | {
      source: 'romd';
      blob: Blob;
    };

export async function browserFirmwareRequest(
  core: BrowserPlaybackRuntime,
  serverInstanceId: string,
  userId: string,
  disc?: DiscSystem,
  regions: readonly string[] = [],
): Promise<FirmwareRequest | undefined> {
  const firmware = playerFirmware(core, disc);
  if (!firmware) return undefined;
  const systemKey = disc ?? systemKeys.ColecoVision;
  const region =
    disc === systemKeys.SegaCd && regions.length === 1 ? segaRegion(regions[0]) : undefined;
  return {
    systemKey,
    label: region ? `${firmware.label} (${region})` : firmware.label,
    region,
    bytes: firmware.bytes,
    optional: firmware.optional,
    preferenceKey: await createBrowserBiosPreferenceKey(
      serverInstanceId,
      userId,
      region ? `${systemKey}/${region}` : systemKey,
    ),
  };
}

function segaRegion(text: string) {
  const regions: string[] = [];
  if (/\b(?:USA?|North America)\b/i.test(text)) regions.push('USA');
  if (/\b(?:EU|EUR|Europe|PAL)\b/i.test(text)) regions.push('Europe');
  if (/\b(?:JP|JPN|Japan)\b/i.test(text)) regions.push('Japan');
  return regions.length === 1 ? regions[0] : undefined;
}

function segaFirmwareRegion(item: ConsumerPlatformBiosItem) {
  // A BIOS group can list multiple regions. Prefer the individual file.
  switch (/^bios_cd_([uej])\.bin$/i.exec(item.fileName)?.[1].toUpperCase()) {
    case 'U':
      return 'USA';
    case 'E':
      return 'Europe';
    case 'J':
      return 'Japan';
  }
  return segaRegion(item.fileName) ?? segaRegion(item.name);
}

export function matchesFirmware(request: FirmwareRequest, item: ConsumerPlatformBiosItem) {
  const description = `${item.fileName} ${item.name}`;
  if (request.region) {
    const region = segaFirmwareRegion(item);
    if (region && region !== request.region) return false;
  }
  if (request.systemKey === systemKeys.ThreeDo && /kanji|font/i.test(description)) return false;
  return true;
}

export type FirmwareItem = ConsumerPlatformBiosItem & {
  sha256: string;
};

export type FirmwarePlan =
  | {
      kind: 'no-match';
    }
  | {
      kind: 'automatic';
      item: FirmwareItem;
    }
  | {
      kind: 'choose';
      items: FirmwareItem[];
      initial: FirmwareItem;
    };

function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Resolve preferences against this launch's grants, after collapsing duplicate DAT entries. */
export function planFirmware(
  items: ConsumerPlatformBiosItem[],
  bytes: number,
  preferred: string | null,
  manual: boolean,
): FirmwarePlan {
  const matches = new Map<string, FirmwareItem>();
  for (const item of items) {
    const hash = item.sha256?.toLowerCase();
    if (
      item.isAvailable &&
      item.sizeBytes === String(bytes) &&
      hash &&
      /^[a-f0-9]{64}$/.test(hash) &&
      item.contentGrant &&
      /^\/delivery\/bios\/[\w-][\w.-]*$/.test(item.contentGrant.downloadUrl) &&
      !matches.has(hash)
    ) {
      matches.set(hash, {
        ...item,
        sha256: hash,
      });
    }
  }
  const choices = Array.from(matches.values());
  if (!choices.length)
    return {
      kind: 'no-match',
    };
  const remembered = preferred ? matches.get(preferred) : undefined;
  const initial = remembered ?? choices[0];
  if (!manual && (choices.length === 1 || remembered)) {
    return {
      kind: 'automatic',
      item: initial,
    };
  }
  return {
    kind: 'choose',
    items: choices,
    initial,
  };
}

export async function fetchFirmwarePlan(
  request: FirmwareRequest,
  manual: boolean,
  signal: AbortSignal,
) {
  const { data, error } = await getConsumerSystemBios({
    baseUrl: consumerServerOrigin(),
    path: {
      systemKey: request.systemKey,
    },
    cache: 'no-store',
    signal,
  });
  if (error || data?.systemKey !== request.systemKey) throw new Error('BIOS list unavailable');
  return planFirmware(
    data.items.filter((item) => matchesFirmware(request, item)),
    request.bytes,
    readPreference(request.preferenceKey),
    manual,
  );
}

/** Only an explicit, verified choice between distinct files changes the preference. */
export async function resolveFirmware(
  request: FirmwareRequest,
  plan: FirmwarePlan,
  confirmedHash: string | null,
  signal: AbortSignal,
): Promise<FirmwareSource> {
  if (plan.kind === 'no-match')
    return {
      source: request.optional ? 'builtin' : 'local',
    };
  const item =
    plan.kind === 'automatic'
      ? plan.item
      : plan.items.find((candidate) => candidate.sha256 === confirmedHash);
  if (!item) throw new Error('Choose an available BIOS.');
  const result = await verifyContentDownload(item, signal);
  signal.throwIfAborted();
  if (result.status !== 'verified') throw new Error('Could not download and verify the BIOS.');
  if (plan.kind === 'choose' && plan.items.length > 1) {
    try {
      window.localStorage.setItem(request.preferenceKey, result.file.sha256);
    } catch {
      // Blocked storage must not prevent playback.
    }
  }
  return {
    source: 'romd',
    blob: result.file.blob,
  };
}
