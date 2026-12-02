import type {
  ConsumerRelease,
  ConsumerReleaseManifest,
  ConsumerReleaseManifestItem,
} from '@romd/consumer-api-client';
import { canPlayWithShipWeb, getShipWebPlaybackSupport } from './shipWebPlayback';

const title = {
  name: 'The Legend of Zelda: Ocarina of Time',
  system: {
    key: 'n64',
    name: 'Nintendo 64',
    compactLabel: 'N64',
  },
};
const release: ConsumerRelease = {
  id: 'release',
  name: title.name,
  isComplete: true,
  sizeBytes: '33554432',
  regions: [],
  languages: [],
};
const sha256 = 'a'.repeat(64);
const knownSha1 = 'ad69c91157f6705e8ab06c79fe08aad47bb57ba7';
const item: ConsumerReleaseManifestItem = {
  relativePath: 'ocarina.z64',
  role: 'rom',
  provenance: 'Original',
  sizeBytes: release.sizeBytes,
  sha256,
  isAvailable: true,
  contentGrant: {
    downloadUrl: 'https://storage.test/rom',
    expiresAt: '2026-11-28T00:00:00Z',
  },
  formats: [
    {
      relativePath: 'ocarina.z64',
      format: 'original',
      label: 'Original',
      state: 'available',
      sha256,
      sha1: knownSha1,
      profileVersion: '1',
      runtimeApplicability: [],
    },
  ],
};
const manifest: ConsumerReleaseManifest = {
  serverInstanceId: 'server',
  titleId: 'title',
  releaseId: release.id,
  name: title.name,
  systemKey: 'n64',
  isComplete: true,
  isDeliveryComplete: true,
  items: [
    item,
  ],
  runtime: {
    contentType: 'single_rom',
    packaging: 'direct_files',
    minimumInstallBytes: release.sizeBytes,
  },
};

describe('ShipWeb compatibility', () => {
  it('checks catalog identity without depending on the display name', () => {
    expect(
      canPlayWithShipWeb(
        {
          system: title.system,
        },
        {
          ...release,
          originalRom: {
            fileExtension: '.z64',
            sizeBytes: release.sizeBytes,
            sha1: knownSha1,
          },
        },
      ),
    ).toBe(true);
  });

  it('selects ShipWeb for a known original ROM with a matching delivery hash', () => {
    expect(getShipWebPlaybackSupport(title, release, manifest)).toMatchObject({
      status: 'supported',
      candidate: {
        core: 'shipweb',
        item,
        sizeBytes: 33554432,
      },
    });
  });

  it('rejects a wrong revision, mismatched delivery hash, and multi-file release', () => {
    const [original] = item.formats;
    for (const items of [
      [
        {
          ...item,
          formats: [
            {
              ...original,
              sha1: 'b'.repeat(40),
            },
          ],
        },
      ],
      [
        {
          ...item,
          formats: [
            {
              ...original,
              sha256: 'b'.repeat(64),
            },
          ],
        },
      ],
      [
        item,
        item,
      ],
    ]) {
      expect(
        getShipWebPlaybackSupport(title, release, {
          ...manifest,
          items,
        }).status,
      ).toBe('unsupported');
    }
  });

  it('requires the original and complete delivery to describe the same file', () => {
    expect(
      getShipWebPlaybackSupport(title, release, {
        ...manifest,
        isDeliveryComplete: false,
      }).status,
    ).toBe('unsupported');
    expect(
      getShipWebPlaybackSupport(title, release, {
        ...manifest,
        items: [
          {
            ...item,
            formats: [
              {
                ...item.formats[0],
                relativePath: 'other.z64',
              },
            ],
          },
        ],
      }).status,
    ).toBe('unsupported');
  });
});
