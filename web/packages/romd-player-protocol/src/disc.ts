export const DISC_FEATURE = 'disc-media';
export const DOLPHIN_CORE = 'dolphin';
export const DOLPHIN_STORED_FORMAT = 'rvz';

/** Both the portal and the embedded player must support the threaded JSPI build. */
export function supportsDolphin(): boolean {
  const wasm = globalThis.WebAssembly;
  return (
    globalThis.crossOriginIsolated === true &&
    typeof WebGL2RenderingContext === 'function' &&
    typeof HTMLCanvasElement === 'function' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function' &&
    typeof SharedArrayBuffer === 'function' &&
    typeof DecompressionStream === 'function' &&
    typeof wasm !== 'undefined' &&
    'Suspending' in wasm &&
    typeof wasm.Suspending === 'function' &&
    !!globalThis.navigator &&
    'gpu' in navigator &&
    !!navigator.gpu
  );
}

export const DISC_LIMITS = {
  // An 80-minute CD at 75 raw 2,352-byte sectors per second fits here.
  bytes: 832 * 1024 * 1024,
  // One full-size GameCube optical disc.
  gameCubeBytes: 1_459_978_240,
  cueBytes: 128 * 1024,
  tracks: 99,
} as const;

export interface FirmwareSpec {
  label: string;
  bytes: number;
  paths: readonly string[];
  optional: boolean;
}

// A core alone cannot identify the medium. Genesis Plus GX and Beetle PCE
// also run cartridges that must never prompt for disc firmware.
export const DISC_SYSTEMS = {
  gc: {
    core: DOLPHIN_CORE,
    controls: 'gc',
    extensions: [
      DOLPHIN_STORED_FORMAT,
      'iso',
      'gcm',
    ],
    firmware: undefined,
  },
  psx: {
    core: 'pcsx_rearmed',
    controls: 'psx',
    extensions: [
      'cue',
      'chd',
      'iso',
    ],
    firmware: {
      label: 'PlayStation BIOS',
      bytes: 524288,
      paths: [
        '/scph5501.bin',
      ],
      optional: true,
    },
  },
  saturn: {
    core: 'yabause',
    controls: 'segaSaturn',
    extensions: [
      'cue',
      'chd',
      'iso',
    ],
    firmware: {
      label: 'Saturn BIOS',
      bytes: 524288,
      paths: [
        '/saturn_bios.bin',
      ],
      optional: true,
    },
  },
  segacd: {
    core: 'genesis_plus_gx',
    controls: 'segaCD',
    sharedWithCartridges: true,
    extensions: [
      'cue',
      'chd',
      'iso',
    ],
    // The core picks a filename from the region encoded on the disc.
    firmware: {
      label: 'Sega CD BIOS',
      bytes: 131072,
      paths: [
        '/bios_CD_U.bin',
        '/bios_CD_E.bin',
        '/bios_CD_J.bin',
      ],
      optional: false,
    },
  },
  tgcd: {
    core: 'mednafen_pce',
    controls: 'pce',
    sharedWithCartridges: true,
    extensions: [
      'cue',
      'chd',
    ],
    firmware: {
      label: 'TurboGrafx-CD System Card',
      bytes: 262144,
      paths: [
        '/syscard3.pce',
      ],
      optional: false,
    },
  },
  '3do': {
    core: 'opera',
    controls: '3do',
    extensions: [
      'cue',
      'chd',
      'iso',
    ],
    firmware: {
      label: '3DO BIOS',
      bytes: 1048576,
      paths: [
        '/panafz1.bin',
      ],
      optional: false,
    },
  },
} as const;

export type DiscSystem = keyof typeof DISC_SYSTEMS;

export function discByteLimit(system: DiscSystem): number {
  return system === 'gc' ? DISC_LIMITS.gameCubeBytes : DISC_LIMITS.bytes;
}

export interface PlayerDisc {
  system: DiscSystem;
  /** Anonymous BINs in the order of FILE directives in the verified CUE. */
  tracks: Blob[];
  /** Only available on cores with BIOS emulation. Otherwise prompt locally. */
  builtin?: boolean;
  /** Account-scoped save identity used before layout normalization. */
  previousSaveId?: string;
}

// An absent disc is valid only for non-disc loads. Older peers may know a
// shared cartridge core without understanding the firmware or track fields.
export function parsePlayerDisc(
  value: unknown,
  core: string,
  path: string,
  rom: Blob,
): PlayerDisc | undefined | null {
  if (value === undefined) {
    const spec = Object.values(DISC_SYSTEMS).find((candidate) => candidate.core === core);
    if (!spec) return undefined;
    if (
      !('sharedWithCartridges' in spec) ||
      spec.extensions.some((ext) => path.toLowerCase().endsWith(`.${ext}`))
    )
      return null;
    return undefined;
  }

  if (
    !value ||
    typeof value !== 'object' ||
    !('system' in value) ||
    typeof value.system !== 'string' ||
    !Object.hasOwn(DISC_SYSTEMS, value.system) ||
    !('tracks' in value) ||
    !Array.isArray(value.tracks)
  )
    return null;
  const system = value.system as DiscSystem;
  const spec = DISC_SYSTEMS[system];
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  const tracks: Blob[] = value.tracks;
  const previousSaveId = 'previousSaveId' in value ? value.previousSaveId : undefined;
  if (
    previousSaveId !== undefined &&
    (extension !== 'cue' ||
      typeof previousSaveId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(previousSaveId))
  )
    return null;
  if (
    spec.core !== core ||
    !spec.extensions.some((ext) => ext === extension) ||
    !rom.size ||
    ('builtin' in value && (value.builtin !== true || !spec.firmware?.optional)) ||
    (extension === 'cue'
      ? !tracks.length || tracks.length > DISC_LIMITS.tracks || rom.size > DISC_LIMITS.cueBytes
      : tracks.length !== 0)
  )
    return null;
  let bytes = rom.size;
  for (const track of tracks) {
    if (!(track instanceof Blob) || !track.size) return null;
    bytes += track.size;
  }
  if (bytes > discByteLimit(system)) return null;
  return {
    system,
    tracks: [
      ...tracks,
    ],
    ...(previousSaveId
      ? {
          previousSaveId,
        }
      : {}),
    ...('builtin' in value
      ? {
          builtin: true,
        }
      : {}),
  };
}

export function trackName(index: number) {
  return `romd-track-${index + 1}.bin`;
}

/** Parse only flat binary CD layouts. Rebuild the sheet so the core never
 * interprets user-supplied filenames, paths, metadata or unknown directives. */
export function parseDiscCue(text: string) {
  const files: string[] = [];
  const lines: string[] = [];
  let track = 0;
  let needsTrack = false;
  let lastIndex = -1;
  let lastFrame = -1;
  let pregap = false;
  let postgap = false;
  let data = false;
  const invalid = () => new Error('Expected a single CD cue sheet with matching BIN tracks.');
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line || /^(REM|TITLE|PERFORMER|SONGWRITER|ISRC|CATALOG)\b/i.test(line)) continue;
    const file = /^FILE\s+(?:"([^"]+)"|([^"\s]+))\s+BINARY$/i.exec(line);
    if (file) {
      const name = file[1] ?? file[2];
      if (
        needsTrack ||
        (track && lastIndex < 1) ||
        !/^[^/:\\"]+\.bin$/i.test(name) ||
        files.includes(name) ||
        files.length >= DISC_LIMITS.tracks
      )
        throw invalid();
      lines.push(`FILE "${trackName(files.length)}" BINARY`);
      files.push(name);
      needsTrack = true;
      lastFrame = -1;
      continue;
    }
    const command = line.toUpperCase().replace(/\s+/g, ' ');
    const next = /^TRACK (\d{2}) (AUDIO|MODE1\/(?:2048|2352)|MODE2\/(?:2336|2352))$/.exec(command);
    if (next) {
      if (!files.length || (track && lastIndex < 1) || Number(next[1]) !== track + 1)
        throw invalid();
      track++;
      needsTrack = false;
      lastIndex = -1;
      pregap = false;
      postgap = false;
      if (next[2] !== 'AUDIO') data = true;
    } else {
      if (needsTrack || !track || postgap) throw invalid();
      const timing = /^(INDEX (\d\d)|PREGAP|POSTGAP) (\d\d):([0-5]\d):([0-6]\d|7[0-4])$/.exec(
        command,
      );
      if (!timing) {
        if (lastIndex >= 0 || !/^FLAGS(?: (?:DCP|PRE|4CH|SCMS))+$/.test(command)) throw invalid();
      } else if (timing[1] === 'PREGAP') {
        if (pregap || lastIndex >= 0) throw invalid();
        pregap = true;
      } else if (timing[1] === 'POSTGAP') {
        if (lastIndex < 1) throw invalid();
        postgap = true;
      } else {
        // Index numbers restart per track. Sector offsets restart only at FILE.
        const index = Number(timing[2]);
        const frame = (Number(timing[3]) * 60 + Number(timing[4])) * 75 + Number(timing[5]);
        if ((lastIndex < 0 ? index > 1 : index !== lastIndex + 1) || frame <= lastFrame)
          throw invalid();
        lastIndex = index;
        lastFrame = frame;
      }
    }
    lines.push(command);
  }
  if (!data || lastIndex < 1 || needsTrack) throw invalid();
  return {
    files,
    sheet: `${lines.join('\n')}\n`,
  };
}
