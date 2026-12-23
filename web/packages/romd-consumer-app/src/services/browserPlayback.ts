import type {
  ConsumerRelease,
  ConsumerReleaseManifest,
  ConsumerReleaseManifestItem,
  ConsumerTitleDetail,
} from '@romd/consumer-api-client';
import { systemKeys } from '@romd/foundation/catalog';
import {
  DISC_LIMITS,
  DISC_SYSTEMS,
  type DiscSystem,
  DOLPHIN_CORE,
  DOLPHIN_STORED_FORMAT,
  discByteLimit,
  PLAYER_PROTOCOL_LIMITS,
  type SHIPWEB_RUNTIME,
} from '@romd/player-protocol';
import {
  type DownloadableFile,
  getDownloadFileName,
  parseSizeBytes,
  type VerifiedDownload,
} from './downloadVerification';

type SystemKey = (typeof systemKeys)[keyof typeof systemKeys];

function cartridge<Core extends string>(
  systemKey: SystemKey,
  systemName: string,
  core: Core,
  ...extensions: string[]
) {
  return {
    systemKey,
    systemName,
    core,
    extensions,
  };
}

function disc(systemKey: DiscSystem & SystemKey, systemName: string) {
  const { core, extensions } = DISC_SYSTEMS[systemKey];
  return {
    systemKey,
    systemName,
    core,
    extensions: Array.from<string>(extensions),
    disc: systemKey,
  };
}

const pcEngineName = 'TurboGrafx-16 / PC Engine';

// Restrict each system to its own media even when a core runs multiple systems.
export const browserPlaybackPlatforms = [
  cartridge(systemKeys.N64, 'Nintendo 64', 'mupen64plus_next', 'z64', 'n64', 'v64'),
  cartridge(systemKeys.Snes, 'SNES', 'snes9x', 'sfc', 'smc', 'fig', 'swc'),
  cartridge(systemKeys.Nes, 'NES', 'fceumm', 'nes', 'fds'),
  cartridge(systemKeys.GameBoyAdvance, 'Game Boy Advance', 'mgba', 'gba'),
  cartridge(systemKeys.GameBoy, 'Game Boy', 'gambatte', 'gb', 'gbc'),
  cartridge(systemKeys.GameBoyColor, 'Game Boy Color', 'gambatte', 'gb', 'gbc'),
  cartridge(
    systemKeys.Genesis,
    'Genesis / Mega Drive',
    'genesis_plus_gx',
    'md',
    'gen',
    'bin',
    'smd',
  ),
  cartridge(systemKeys.MasterSystem, 'Master System', 'smsplus', 'sms'),
  cartridge(systemKeys.GameGear, 'Game Gear', 'genesis_plus_gx', 'gg'),
  cartridge(systemKeys.Atari2600, 'Atari 2600', 'stella2014', 'a26', 'bin'),
  cartridge(systemKeys.Atari5200, 'Atari 5200', 'a5200', 'a52', 'bin'),
  cartridge(systemKeys.Atari7800, 'Atari 7800', 'prosystem', 'a78', 'bin'),
  cartridge(systemKeys.Jaguar, 'Atari Jaguar', 'virtualjaguar', 'j64', 'jag', 'rom', 'bin'),
  cartridge(systemKeys.Lynx, 'Atari Lynx', 'handy', 'lnx', 'lyx'),
  cartridge(systemKeys.ColecoVision, 'ColecoVision', 'gearcoleco', 'col', 'cv', 'rom', 'bin'),
  cartridge(systemKeys.Commodore64, 'Commodore 64', 'vice_x64sc', 'crt'),
  cartridge(systemKeys.Sega32X, 'Sega 32X', 'picodrive', '32x'),
  cartridge(systemKeys.TurboGrafx16, pcEngineName, 'mednafen_pce', 'pce'),
  cartridge(systemKeys.SuperGrafx, 'SuperGrafx', 'mednafen_pce', 'sgx', 'pce'),
  cartridge(systemKeys.VirtualBoy, 'Virtual Boy', 'beetle_vb', 'vb', 'vboy', 'bin'),
  cartridge(systemKeys.NeoGeoPocket, 'Neo Geo Pocket', 'mednafen_ngp', 'ngp'),
  cartridge(
    systemKeys.NeoGeoPocketColor,
    'Neo Geo Pocket Color',
    'mednafen_ngp',
    'ngc',
    'ngpc',
    'npc',
  ),
  cartridge(systemKeys.WonderSwan, 'WonderSwan', 'mednafen_wswan', 'ws'),
  cartridge(systemKeys.WonderSwanColor, 'WonderSwan Color', 'mednafen_wswan', 'wsc'),
  cartridge(systemKeys.NintendoDs, 'Nintendo DS', 'melonds', 'nds'),
  disc(systemKeys.PlayStation, 'PlayStation'),
  disc(systemKeys.Saturn, 'Saturn'),
  disc(systemKeys.SegaCd, 'Sega CD'),
  disc(systemKeys.TurboGrafxCd, 'TurboGrafx-CD / PC Engine CD'),
  disc(systemKeys.ThreeDo, '3DO'),
  disc(systemKeys.GameCube, 'GameCube'),
] as const;

type CoreMapping = (typeof browserPlaybackPlatforms)[number];
export type EmulatorJsCore = CoreMapping['core'];
export type BrowserPlaybackRuntime = EmulatorJsCore | typeof SHIPWEB_RUNTIME;

export const browserPlaybackMaxBytes = PLAYER_PROTOCOL_LIMITS.romBytes;

interface BrowserCores {
  cores: readonly string[];
  discMedia?: boolean;
}

export type BrowserPlaybackPreflight =
  | {
      status: 'needs-manifest' | 'needs-player';
    }
  | {
      status: 'playable';
      systemName: string;
      maxBytes: number;
    }
  | {
      status: 'download-only';
      reason: string;
    };

export interface BrowserPlaybackCandidate {
  item: ConsumerReleaseManifestItem;
  disc?: {
    system: DiscSystem;
    tracks: ConsumerReleaseManifestItem[];
    storedImage?: DownloadableFile;
  };
  core: BrowserPlaybackRuntime;
  systemName: string;
  sizeBytes: number;
}

export type BrowserPlaybackSupport =
  | {
      status: 'supported';
      candidate: BrowserPlaybackCandidate;
    }
  | {
      status: 'unsupported';
      reason: string;
    };

// API presence doesn't guarantee that the browser will allocate graphics
// resources. Only probe on launch, before issuing a potentially large disc
// grant. The isolated player still checks its own context and device.
export async function getPlaybackGraphicsError(
  system: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (platformForSystem(system)?.core !== DOLPHIN_CORE) return;
  const available = await canRequestAdapter(signal);
  if (signal.aborted) return;
  if (!available) {
    return 'GameCube requires a working WebGPU adapter. Check browser hardware acceleration and try again.';
  }
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (gl && !gl.isContextLost()) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return;
    }
  } catch {
    // Browser policy can also reject context creation with an exception.
  }
  return 'GameCube requires a working WebGL 2 context. Check browser hardware acceleration and try again.';
}

async function canRequestAdapter(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const gpu = (
    navigator as Navigator & {
      gpu?: {
        requestAdapter(): Promise<unknown>;
      };
    }
  ).gpu;
  if (!gpu) return false;
  let timer: number | undefined;
  let cancel: (() => void) | undefined;
  try {
    const stopped = new Promise<null>((resolve) => {
      cancel = () => resolve(null);
      timer = window.setTimeout(cancel, 5000);
      signal.addEventListener('abort', cancel, {
        once: true,
      });
    });
    return Boolean(
      await Promise.race([
        gpu.requestAdapter(),
        stopped,
      ]),
    );
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

export function getBrowserPlaybackPreflight(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
  capability?: BrowserCores,
  manifest?: ConsumerReleaseManifest,
): BrowserPlaybackPreflight {
  const mapping = platformForSystem(title.system.key);
  const isDisc = mapping && 'disc' in mapping;
  const maxBytes = isDisc ? discByteLimit(mapping.disc) : browserPlaybackMaxBytes;
  // A missing original CUE can be replaced by a delivery-complete ROMD descriptor.
  if (
    !release.isComplete &&
    (!isDisc || !mapping.extensions.includes('cue') || release.originalRom)
  ) {
    return downloadOnly('Incomplete Releases are Download-only until all files are available.');
  }

  if (
    toBrowserPlaybackSize(release.sizeBytes, maxBytes) === null ||
    (release.originalRom && toBrowserPlaybackSize(release.originalRom.sizeBytes, maxBytes) === null)
  ) {
    return downloadOnly(
      `Large releases are download-only. Browser playback supports up to ${maxBytes / (1024 * 1024)} MiB.`,
    );
  }

  // A direct launch checks the release once before discovering the player.
  if (mapping?.core === DOLPHIN_CORE && !capability) {
    return {
      status: 'needs-player',
    };
  }
  if (!mapping || (capability && !capability.cores.includes(mapping.core))) {
    return downloadOnly(
      mapping?.core === DOLPHIN_CORE
        ? 'GameCube requires the Dolphin core and an isolated browser with WebGPU and WebAssembly JSPI.'
        : 'This platform is not mapped to a browser emulator core yet.',
    );
  }

  if (isDisc && capability && !capability.discMedia) {
    return downloadOnly('This browser player needs an update to support disc games.');
  }
  if (!release.isComplete) {
    if (!manifest)
      return {
        status: 'needs-manifest',
      };
    const support = getBrowserPlaybackSupport(title, release, manifest, capability);
    if (support.status === 'unsupported') return downloadOnly(support.reason);
  }

  // Rule out known mismatches before requesting a grant. The launch path
  // checks the manifest even when the title includes original ROM metadata.
  if (
    release.originalRom &&
    !mapping.extensions.includes(release.originalRom.fileExtension.replace(/^\./, '').toLowerCase())
  ) {
    return downloadOnly('This file format is not supported for browser playback on this system.');
  }

  return {
    status: 'playable',
    systemName: mapping.systemName,
    maxBytes,
  };
}

export function getBrowserPlaybackSupport(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
  manifest: ConsumerReleaseManifest,
  capability?: BrowserCores,
): BrowserPlaybackSupport {
  const mapping = findPlatformMapping(title.system.key, capability);
  if (mapping && 'disc' in mapping && manifest.systemKey.toLowerCase() === mapping.systemKey) {
    return getDiscSupport(mapping, release, manifest);
  }
  if (!release.isComplete || !manifest.isComplete || !manifest.isDeliveryComplete) {
    return unsupported('Only complete cartridge Releases are eligible for browser playback.');
  }

  // Single-file-ness follows the backend's own definition (item count), not the
  // runtime string vocabulary: the API emits packaging "direct_files" for every
  // manifest and carries the kind in contentType ("single_rom" | "unknown").
  if (manifest.items.length !== 1) {
    return unsupported('Multi-file Releases are Download-only for browser playback.');
  }

  const [item] = manifest.items;
  if (
    !mapping ||
    manifest.releaseId !== release.id ||
    manifest.systemKey.toLowerCase() !== mapping.systemKey ||
    item.role !== 'rom' ||
    item.provenance !== 'Original' ||
    !item.isAvailable ||
    !item.sha256 ||
    !item.contentGrant ||
    !mapping.extensions.includes(getFileExtension(item.relativePath))
  ) {
    return unsupported('No available manifest item maps to a cartridge emulator core.');
  }

  const sizeBytes = toBrowserPlaybackSize(item.sizeBytes);
  if (sizeBytes === null || toBrowserPlaybackSize(release.sizeBytes) === null) {
    return unsupported(
      'The available manifest item is too large for full-object browser playback.',
    );
  }

  return {
    status: 'supported',
    candidate: {
      item,
      core: mapping.core,
      systemName: mapping.systemName,
      sizeBytes,
    },
  };
}

function getDiscSupport(
  mapping: Extract<
    CoreMapping,
    {
      disc: DiscSystem;
    }
  >,
  release: ConsumerRelease,
  manifest: ConsumerReleaseManifest,
): BrowserPlaybackSupport {
  const maxBytes = discByteLimit(mapping.disc);
  const incomplete = 'This release needs a complete, supported single-disc launch target.';
  const { launch, packaging } = manifest.runtime;
  const item = manifest.items.find((entry) => entry.relativePath === launch?.relativePath);
  if (
    manifest.releaseId !== release.id ||
    packaging !== 'direct_files' ||
    launch?.type !== 'file' ||
    !item ||
    !mapping.extensions.includes(getFileExtension(item.relativePath)) ||
    !toBrowserPlaybackSize(release.sizeBytes, maxBytes)
  ) {
    return unsupported(incomplete);
  }
  if (!manifest.isDeliveryComplete) {
    // A retained disc can be complete while the server cannot currently read
    // either format. The manifest does not establish why delivery was denied.
    if (
      mapping.core === DOLPHIN_CORE &&
      release.isComplete &&
      manifest.isComplete &&
      manifest.items.length === 1 &&
      hasUnavailableRvz(item)
    ) {
      return unsupported(
        'ROMD cannot deliver this disc. Ask your administrator to check media verification, then try again.',
      );
    }
    return unsupported(incomplete);
  }
  const cue = getFileExtension(item.relativePath) === 'cue';
  const derived = cue && item.provenance === 'Derived';
  const tracks = manifest.items.filter((entry) => entry !== item);
  if (
    (!derived && (!manifest.isComplete || !release.isComplete)) ||
    (cue
      ? !tracks.length ||
        tracks.length > DISC_LIMITS.tracks ||
        Number(item.sizeBytes) > DISC_LIMITS.cueBytes
      : tracks.length > 0)
  ) {
    return unsupported('Choose one complete disc image or a single CUE with its BIN tracks.');
  }

  const directory = item.relativePath.slice(0, item.relativePath.lastIndexOf('/') + 1);
  const names = new Set<string>();
  let sizeBytes = 0;
  for (const entry of manifest.items) {
    const size = toBrowserPlaybackSize(entry.sizeBytes, maxBytes);
    if (!size || sizeBytes + size > maxBytes)
      return unsupported(
        'The disc exceeds the browser playback size limit or has an invalid file size.',
      );
    sizeBytes += size;
    const path = entry.relativePath;
    if (
      !entry.isAvailable ||
      !entry.contentGrant ||
      !entry.sha256 ||
      (entry.role !== 'rom' && entry.role !== 'disk') ||
      (entry.provenance !== 'Original' && !(entry === item && derived)) ||
      path.includes('\\') ||
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      names.has(path.toLowerCase()) ||
      (entry !== item &&
        (getFileExtension(path) !== 'bin' || path !== directory + getDownloadFileName(path)))
    ) {
      return unsupported('All disc files must be available together with unique names.');
    }
    names.add(path.toLowerCase());
  }
  const storedImage = mapping.core === DOLPHIN_CORE ? dolphinImage(item, sizeBytes) : undefined;
  return {
    status: 'supported',
    candidate: {
      core: mapping.core,
      systemName: mapping.systemName,
      sizeBytes: storedImage ? parseSizeBytes(storedImage.sizeBytes) : sizeBytes,
      item,
      disc: {
        storedImage,
        system: mapping.disc,
        tracks,
      },
    },
  };
}

function hasUnavailableRvz(item: ConsumerReleaseManifestItem): boolean {
  const { formats } = item;
  return (
    (item.role === 'rom' || item.role === 'disk') &&
    item.provenance === 'Original' &&
    item.isAvailable === false &&
    !item.contentGrant &&
    Array.isArray(formats) &&
    formats.length === 2 &&
    formats.every((entry) => entry?.state === 'unsupported' && !entry.contentGrant) &&
    formats.some((entry) => entry.format === 'original') &&
    formats.some((entry) => entry.format === DOLPHIN_STORED_FORMAT)
  );
}

// A stored representation has its own launch path, grant and digest. Only
// choose it after validating the original single-disc release above.
function dolphinImage(
  item: ConsumerReleaseManifestItem,
  originalBytes: number,
): DownloadableFile | undefined {
  if (!item.sha256 || !/^[0-9a-f]{64}$/i.test(item.sha256)) return;
  if (!Array.isArray(item.formats)) return;
  const images = item.formats.filter((format) => format?.format === DOLPHIN_STORED_FORMAT);
  if (images.length !== 1) return;
  const { relativePath, runtime, state, runtimeApplicability, sha256, sizeBytes, contentGrant } =
    images[0];
  if (
    state !== 'available' ||
    !Array.isArray(runtimeApplicability) ||
    !runtimeApplicability.includes(DOLPHIN_CORE) ||
    !contentGrant?.downloadUrl ||
    !sha256 ||
    !/^[0-9a-f]{64}$/i.test(sha256) ||
    !sizeBytes ||
    !toBrowserPlaybackSize(sizeBytes, originalBytes - 1) ||
    runtime?.contentType !== 'single_rom' ||
    runtime.packaging !== 'direct_files' ||
    runtime.minimumInstallBytes !== sizeBytes ||
    runtime.launch?.type !== 'file' ||
    runtime.launch.relativePath !== relativePath ||
    typeof relativePath !== 'string' ||
    getFileExtension(relativePath) !== DOLPHIN_STORED_FORMAT ||
    relativePath.includes('\\') ||
    relativePath.split('/').some((part) => !part || part === '.' || part === '..')
  )
    return;
  return {
    relativePath,
    isAvailable: true,
    sizeBytes,
    sha256,
    contentGrant,
  };
}

function toBrowserPlaybackSize(
  value: string,
  maxBytes: number = browserPlaybackMaxBytes,
): number | null {
  try {
    const size = BigInt(value);
    if (size < 0n || size > BigInt(maxBytes)) {
      return null;
    }

    return Number(size);
  } catch {
    return null;
  }
}

export function browserPlaybackCore(systemKey: string, capability: BrowserCores) {
  return findPlatformMapping(systemKey, capability)?.core;
}

export function hasBrowserPlaybackPlatform(systemKey: string, capability: BrowserCores): boolean {
  return findPlatformMapping(systemKey, capability) !== undefined;
}

export function getBrowserPlaybackGameName(
  title: Pick<ConsumerTitleDetail, 'name'>,
  release: ConsumerRelease,
): string {
  return release.revision ? `${title.name} ${release.revision}` : title.name;
}

export function getBrowserPlaybackFileName(file: VerifiedDownload): string {
  return getDownloadFileName(file.relativePath);
}

function platformForSystem(systemKey: string) {
  const key = systemKey.toLowerCase();
  return browserPlaybackPlatforms.find((mapping) => mapping.systemKey === key);
}

function findPlatformMapping(
  systemKey: string,
  capability?: BrowserCores,
): CoreMapping | undefined {
  const mapping = platformForSystem(systemKey);
  if (!mapping || (mapping.core === DOLPHIN_CORE && !capability)) return;
  if (
    capability &&
    (!capability.cores.includes(mapping.core) || ('disc' in mapping && !capability.discMedia))
  )
    return;
  return mapping;
}

function getFileExtension(relativePath: string): string {
  const fileName = getDownloadFileName(relativePath).toLowerCase();
  const extensionStart = fileName.lastIndexOf('.');

  return extensionStart >= 0 ? fileName.slice(extensionStart + 1) : '';
}

function unsupported(reason: string): BrowserPlaybackSupport {
  return {
    status: 'unsupported',
    reason,
  };
}

function downloadOnly(reason: string): BrowserPlaybackPreflight {
  return {
    status: 'download-only',
    reason,
  };
}
