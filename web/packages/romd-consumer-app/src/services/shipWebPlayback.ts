import type {
  ConsumerRelease,
  ConsumerReleaseManifest,
  ConsumerTitleDetail,
} from '@romd/consumer-api-client';
import { systemKeys } from '@romd/foundation/catalog';
import { SHIPWEB_RUNTIME } from '@romd/player-protocol';
import type { BrowserPlaybackSupport } from './browserPlayback';

const romSizes = new Set(
  [
    32,
    54,
    64,
  ].map((size) => size * 1024 * 1024),
);
// Harbour Masters' docs/supportedHashes.json. ShipWeb also validates the
// normalized ROM against its own version and whole-file CRC tables at launch.
const supportedSha1 = new Set([
  '328a1f1beba30ce5e178f031662019eb32c5f3b5',
  'cfbb98d392e4a9d39da8285d10cbef3974c2f012',
  '0227d7c0074f2d0ac935631990da8ec5914597b4',
  'f46239439f59a2a594ef83cf68ef65043b1bffe2',
  'cee6bc3c2a634b41728f2af8da54d9bf8cc14099',
  '079b855b943d6ad8bd1eb026c0ed169ecbdac7da',
  '50bebedad9e0f10746a52b07239e47fa6c284d03',
  'cfecfdc58d650e71a200c81f033de4e6d617a9f6',
  'ad69c91157f6705e8ab06c79fe08aad47bb57ba7',
  'd3ecb253776cd847a5aa63d859d8c89a2f37b364',
  '41b3bdc48d98c48529219919015a1af22f5057c2',
  'c892bbda3993e66bd0d56a10ecd30b1ee612210f',
  'dbfc81f655187dc6fefd93fa6798face770d579d',
  'fa5f5942b27480d60243c2d52c0e93e26b9e6b86',
  'b82710ba2bd3b4c6ee8aa1a7e9acf787dfc72e9b',
  '8b5d13aac69bfbf989861cfdc50b1d840945fc1d',
  '0769c84615422d60f16925cd859593cdfa597f84',
  '2ce2d1a9f0534c9cd9fa04ea5317b80da21e5e73',
  'dd14e143c4275861fe93ea79d0c02e36ae8c6c2f',
]);

function isShipWebReleaseCandidate(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
): boolean {
  return (
    title.system.key === systemKeys.N64 &&
    release.isComplete &&
    romSizes.has(Number(release.sizeBytes))
  );
}

function isSupportedShipWebRom(fileName: string, sizeBytes: number, sha1?: string | null): boolean {
  return (
    /\.(?:z64|n64|v64)$/i.test(fileName) &&
    romSizes.has(sizeBytes) &&
    supportedSha1.has(sha1?.toLowerCase() ?? '')
  );
}

export function canPlayWithShipWeb(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
): boolean {
  const rom = release.originalRom;
  return (
    isShipWebReleaseCandidate(title, release) &&
    Boolean(rom && isSupportedShipWebRom(rom.fileExtension, Number(rom.sizeBytes), rom.sha1))
  );
}

export function getShipWebPlaybackSupport(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
  manifest: ConsumerReleaseManifest,
): BrowserPlaybackSupport {
  const [item] = manifest.items;
  const sha256 = item?.sha256?.toLowerCase();
  const sizeBytes = Number(item?.sizeBytes);
  const original = item?.formats.find((format) => format.format === 'original');
  if (
    !isShipWebReleaseCandidate(title, release) ||
    manifest.releaseId !== release.id ||
    manifest.systemKey !== title.system.key ||
    !manifest.isComplete ||
    !manifest.isDeliveryComplete ||
    manifest.items.length !== 1 ||
    !item ||
    item.provenance !== 'Original' ||
    !item.isAvailable ||
    !item.contentGrant ||
    !sha256 ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    original?.state !== 'available' ||
    original.relativePath !== item.relativePath ||
    original.sha256?.toLowerCase() !== sha256 ||
    !isSupportedShipWebRom(item.relativePath, sizeBytes, original.sha1)
  ) {
    return {
      status: 'unsupported',
      reason: 'Ship of Harkinian requires a supported Ocarina of Time ROM dump.',
    };
  }
  return {
    status: 'supported',
    candidate: {
      item,
      core: SHIPWEB_RUNTIME,
      sizeBytes,
      systemName: title.system.name,
    },
  };
}
