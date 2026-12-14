import type { ConsumerPlatformBiosItem } from '@romd/consumer-api-client';
import { describe, expect, it, vi } from 'vitest';
import {
  browserFirmwareRequest,
  matchesFirmware,
  planFirmware,
  resolveFirmware,
} from './browserFirmware';

const item: ConsumerPlatformBiosItem = {
  biosId: 'sample',
  name: 'Example firmware',
  fileName: 'firmware.bin',
  isAvailable: true,
  sizeBytes: '4096',
  sha256: 'a'.repeat(64),
  contentGrant: {
    downloadUrl: '/delivery/bios/example',
    expiresAt: '2099-01-01T00:00:00Z',
  },
};

describe('browser firmware', () => {
  it('requests a BIOS only for a configured runtime', async () => {
    expect(await browserFirmwareRequest('gearcoleco', 'server', 'user')).toMatchObject({
      systemKey: 'coleco',
      bytes: 8192,
    });
    expect(await browserFirmwareRequest('melonds', 'server', 'user')).toBeUndefined();
  });

  it('filters by the requested byte count and lets the user override a sole match', () => {
    const items = [
      item,
      {
        ...item,
        sha256: 'A'.repeat(64),
      },
    ];
    expect(planFirmware(items, 8192, null, false).kind).toBe('no-match');
    expect(planFirmware(items, 4096, null, false).kind).toBe('automatic');
    expect(planFirmware(items, 4096, null, true)).toEqual({
      kind: 'choose',
      initial: item,
      items: [
        item,
      ],
    });
  });

  it('uses the remembered match as the default when reopened manually', () => {
    const other = {
      ...item,
      sha256: 'b'.repeat(64),
    };
    const items = [
      item,
      other,
    ];
    expect(planFirmware(items, 4096, other.sha256, false)).toEqual({
      kind: 'automatic',
      item: other,
    });
    expect(planFirmware(items, 4096, other.sha256, true)).toEqual({
      kind: 'choose',
      items,
      initial: other,
    });
  });

  it('does not redeem a stale selection against new grants', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const request = {
      systemKey: 'sample',
      label: 'Example',
      bytes: 4096,
      preferenceKey: 'example',
    };
    const plan = planFirmware(
      [
        item,
      ],
      request.bytes,
      null,
      true,
    );
    await expect(
      resolveFirmware(request, plan, 'b'.repeat(64), new AbortController().signal),
    ).rejects.toThrow(/available BIOS/);
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem(request.preferenceKey)).toBeNull();
  });
});

it('scopes firmware to disc platforms even on cores shared with cartridges', async () => {
  for (const core of [
    'genesis_plus_gx',
    'mednafen_pce',
  ] as const)
    expect(await browserFirmwareRequest(core, 'id', 'user')).toBeUndefined();
  expect(await browserFirmwareRequest('mednafen_pce', 'id', 'user', 'tgcd')).toMatchObject({
    bytes: 262144,
    optional: false,
    systemKey: 'tgcd',
  });
  expect(await browserFirmwareRequest('mednafen_pce', 'id', 'user', 'segacd')).toBeUndefined();
  const opera = await browserFirmwareRequest('opera', 'id', 'user', '3do');
  if (!opera) throw new Error('Missing firmware');
  expect(
    matchesFirmware(opera, {
      ...item,
      fileName: 'panafz1-kanji.bin',
    }),
  ).toBe(false);
  expect(
    matchesFirmware(opera, {
      ...item,
      fileName: 'panafz1.bin',
    }),
  ).toBe(true);
  for (const [core, system] of [
    [
      'pcsx_rearmed',
      'psx',
    ],
    [
      'yabause',
      'saturn',
    ],
  ] as const) {
    const request = await browserFirmwareRequest(core, 'id', 'user', system);
    if (!request) throw new Error('Missing firmware');
    expect(request).toMatchObject({
      bytes: 524288,
      optional: true,
      systemKey: system,
    });
    expect(
      await resolveFirmware(
        request,
        {
          kind: 'no-match',
        },
        null,
        new AbortController().signal,
      ),
    ).toEqual({
      source: 'builtin',
    });
  }
});

it('keeps Sega CD region choices separate and skips known mismatches', async () => {
  const request = await browserFirmwareRequest('genesis_plus_gx', 'id', 'user', 'segacd', [
    'US',
  ]);
  const jp = await browserFirmwareRequest('genesis_plus_gx', 'id', 'user', 'segacd', [
    'JP',
  ]);
  if (!request || !jp) throw new Error('Missing firmware');
  expect(request.preferenceKey).not.toEqual(jp.preferenceKey);
  expect(
    matchesFirmware(request, {
      ...item,
      fileName: 'bios_CD_U.bin',
    }),
  ).toBe(true);
  expect(
    matchesFirmware(request, {
      ...item,
      fileName: 'bios_CD_E.bin',
    }),
  ).toBe(false);
  expect(
    matchesFirmware(request, {
      ...item,
      name: 'Mega CD (Japan)',
    }),
  ).toBe(false);
  expect(
    matchesFirmware(jp, {
      ...item,
      fileName: 'bios_CD_J.bin',
    }),
  ).toBe(true);
});

it('lets an individual Sega CD filename override a shared group label', async () => {
  const us = await browserFirmwareRequest('genesis_plus_gx', 'server', 'user', 'segacd', [
    'USA',
  ]);
  const jp = await browserFirmwareRequest('genesis_plus_gx', 'server', 'user', 'segacd', [
    'JP',
  ]);
  if (!us || !jp) throw new Error('Missing firmware');
  for (const fileName of [
    'bios_CD_J.bin',
    'Mega CD (Japan).bin',
  ]) {
    const japanese = {
      ...item,
      fileName,
      name: 'Sega CD (USA, Japan)',
    };
    expect(matchesFirmware(us, japanese)).toBe(false);
    expect(matchesFirmware(jp, japanese)).toBe(true);
  }
  const ambiguous = {
    ...item,
    name: 'Sega CD (USA, Japan)',
  };
  expect(matchesFirmware(jp, ambiguous)).toBe(true);
  expect(matchesFirmware(us, ambiguous)).toBe(true);
  expect(
    matchesFirmware(us, {
      ...item,
      fileName: 'bios_CD_E.bin',
      name: 'USA',
    }),
  ).toBe(false);
});
