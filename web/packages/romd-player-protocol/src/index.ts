export { axisStrength } from './axes.js';

import {
  DISC_SYSTEMS,
  type DiscSystem,
  type FirmwareSpec,
  type PlayerDisc,
  parsePlayerDisc,
} from './disc.js';

export * from './disc.js';
export const PLAYER_PROTOCOL_VERSION = 2 as const;
export const SHIPWEB_RUNTIME = 'shipweb';
export const SHIPWEB_PLAYER_PATH = '/shipweb/play';
export const COLECO_BIOS = {
  core: 'gearcoleco',
  feature: 'coleco-bios',
  bytes: 8192,
  paths: [
    '/colecovision.rom',
  ],
  label: 'ColecoVision BIOS',
  optional: false,
} as const;

export function playerFirmware(core: string, system?: DiscSystem): FirmwareSpec | undefined {
  if (!system) return core === COLECO_BIOS.core ? COLECO_BIOS : undefined;
  const spec = DISC_SYSTEMS[system];
  return spec.core === core ? spec.firmware : undefined;
}

// RetroArch adds a 24-byte header to Dolphin's 64 MiB save state.
export const DOLPHIN_STATE_BYTES = 64 * 1024 * 1024 + 24;

export const PLAYER_PROTOCOL_LIMITS = {
  romBytes: 64 * 1024 * 1024,
  coreLength: 64,
  displayNameLength: 256,
  relativePathLength: 1024,
  versionLength: 64,
  errorCodeLength: 64,
  errorMessageLength: 1024,
  coreCount: 64,
  thumbnailBytes: 2 * 1024 * 1024,
  saveFileBytes: DOLPHIN_STATE_BYTES,
  fileNameLength: 255,
} as const;

export const PLAYER_EVENT_NAMES = [
  'ready',
  'launch-back',
  'launch-previous',
  'launch-next',
  'game-started',
  'controls-ready',
  'controls-unavailable',
  'paused',
  'resumed',
  'shell-ready',
  'shell-unavailable',
  'menu-requested',
  'quick-save-requested',
  'quick-load-requested',
  'timeline-requested',
  'timeline-closed',
  'timeline-failed',
  'fast-forward-requested',
  'shortcuts-shown',
  'shortcuts-hidden',
  'activity',
  'controls-closed',
  'save-updated',
  'exit',
  'error',
] as const;

/** Standard-layout buttons that dispatch a shortcut when pressed with the
 * modifier. The portal also uses this table to label the optional hold hint. */
export const PLAYER_PAD_SHORTCUT_MODIFIER = 8;
export const PLAYER_PAD_SHORTCUTS = [
  {
    button: 3,
    control: 'Top button',
    event: 'menu-requested',
    label: 'Menu',
  },
  {
    button: 5,
    control: 'Right shoulder',
    event: 'quick-save-requested',
    label: 'Quick save',
  },
  {
    button: 4,
    control: 'Left shoulder',
    event: 'quick-load-requested',
    label: 'Quick load',
  },
  {
    button: 6,
    control: 'Left trigger',
    event: 'timeline-requested',
    label: 'Rewind',
  },
  {
    button: 7,
    control: 'Right trigger',
    event: 'fast-forward-requested',
    label: 'Fast-forward',
  },
] as const;

export function isPadShortcutEnabled(
  event: (typeof PLAYER_PAD_SHORTCUTS)[number]['event'],
  quickSaves: boolean,
  rewind: boolean,
  fastForward: boolean,
) {
  if (event === 'timeline-requested') return rewind;
  if (event === 'fast-forward-requested') return fastForward;
  return event === 'menu-requested' || quickSaves;
}

export type PlayerEventName = (typeof PLAYER_EVENT_NAMES)[number];
export type LaunchNavigation = Extract<PlayerEventName, `launch-${string}`>;
export type EmulatorJsSource = 'cdn' | 'bundled';

/** Both documents handle the same navigation keys before the game starts.
 * Leave activation, Tab and browser shortcuts to the focused control. */
export function launchNavigationKey(event: KeyboardEvent): LaunchNavigation | undefined {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  if (event.key === 'Escape' && !event.repeat) return 'launch-back';
  if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') return 'launch-previous';
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') return 'launch-next';
}

export interface PlayerInitMessage {
  type: 'init';
  protocol: typeof PLAYER_PROTOCOL_VERSION;
}

export interface PlayerLoadMessage {
  type: 'load';
  core: string;
  displayName: string;
  contentSha256: string;
  saveId: string;
  /** Forward navigation keys from the focused launch frame to the portal. */
  launchNavigation?: true;
  /** Opt-in keeps older portals from receiving an unrecognized slot. */
  resumeEnabled?: true;
  resume?: ResumePoint;
  relativePath: string;
  rom: Blob;
  /** Optional verified firmware. The player owns its destination. */
  bios?: Blob;
  disc?: PlayerDisc;
}

export interface PlayerShutdownMessage {
  type: 'shutdown';
}

export const PLAYER_CONTROL_ACTIONS = [
  'pause',
  'resume',
  'open-controls',
  'close-controls',
] as const;
export const PLAYER_SHELL_MODES = [
  'play',
  'menu',
  'panel',
] as const;

export type PlayerControlAction = (typeof PLAYER_CONTROL_ACTIONS)[number];
/** Who owns input in the frame: the game, ROMD's menu, or an EmulatorJS panel. */
export type PlayerShellMode = (typeof PLAYER_SHELL_MODES)[number];

export interface PlayerShellMessage {
  type: 'shell';
  mode: PlayerShellMode;
  cursorHidden: boolean;
}

/** The game's volume, from 0 to 1, and whether it is muted. The parent sends
 * it to change the sound; the player sends it once, at game start, to report
 * what the player remembered. */
export interface PlayerSoundMessage {
  type: 'sound';
  volume: number;
  muted: boolean;
}

/** Where a save state is kept. `earlier` is the single state EmulatorJS's own
 * toolbar stored before ROMD's menu took its place; it can only be loaded. */
export const PLAYER_SAVE_SLOTS = [
  'resume',
  'quick',
  '1',
  '2',
  '3',
  '4',
  'earlier',
] as const;
/** Changes to one slot. `export-state` answers with the slot's bytes. */
export const PLAYER_SAVE_SLOT_ACTIONS = [
  'save-state',
  'load-state',
  'delete-state',
  'export-state',
] as const;
/** Actions that carry a file: a save state to load into the running game, or
 * a game save to put in the game's place, which restarts it. */
export const PLAYER_SAVE_FILE_ACTIONS = [
  'import-state',
  'insert-game-save',
] as const;
/** `export-game-save` answers with what the game itself has saved;
 * `restore-game-save` swaps it with the copy kept before the last load. */
export const PLAYER_GAME_SAVE_ACTIONS = [
  'export-game-save',
  'restore-game-save',
] as const;

export type PlayerSaveSlot = (typeof PLAYER_SAVE_SLOTS)[number];
export type PlayerSavesAction =
  | (typeof PLAYER_SAVE_SLOT_ACTIONS)[number]
  | (typeof PLAYER_SAVE_FILE_ACTIONS)[number]
  | (typeof PLAYER_GAME_SAVE_ACTIONS)[number];

export interface PlayerSavedState {
  slot: PlayerSaveSlot;
  /** Milliseconds since the epoch, or null when the time was not recorded. */
  savedAt: number | null;
  thumbnail?: Blob;
}

export interface ResumePoint {
  slot: Exclude<PlayerSaveSlot, 'earlier'>;
  savedAt: number;
}

export function parseResumePoint(value: unknown): ResumePoint | null {
  if (
    !isRecord(value) ||
    !isOneOf(PLAYER_SAVE_SLOTS, value.slot) ||
    value.slot === 'earlier' ||
    typeof value.savedAt !== 'number' ||
    !Number.isSafeInteger(value.savedAt) ||
    value.savedAt <= 0 ||
    value.savedAt > 8_640_000_000_000_000
  )
    return null;
  return {
    slot: value.slot,
    savedAt: value.savedAt,
  };
}

export interface ResumePreview extends ResumePoint {
  thumbnail?: Blob;
}

/** One change to the save states. The player answers each with a
 * `saves-result` carrying the same id, then reports the new `saves`. */
export type PlayerSavesRequestMessage = {
  type: 'saves-request';
  id: number;
} & (
  | {
      action: (typeof PLAYER_SAVE_SLOT_ACTIONS)[number];
      slot: PlayerSaveSlot;
    }
  | {
      action: (typeof PLAYER_SAVE_FILE_ACTIONS)[number];
      file: Blob;
    }
  | {
      action: (typeof PLAYER_GAME_SAVE_ACTIONS)[number];
    }
);

/** What the player holds for this game: the filled save state slots, and
 * whether the game has saved and has an earlier copy to go back to. */
export interface PlayerSavesMessage {
  type: 'saves';
  states: PlayerSavedState[];
  gameSave: {
    exists: boolean;
    /** When the copy kept before the last load was made, or null without one. */
    backupSavedAt: number | null;
  };
}

/** The outcome of one request. An export carries the file and the name the
 * emulator gives it. */
export interface PlayerSavesResultMessage {
  type: 'saves-result';
  id: number;
  ok: boolean;
  file?: Blob;
  fileName?: string;
}

export const TIMELINE_WINDOW_MS = 30_000;
export const TIMELINE_CHECKPOINTS = 60;
export const TIMELINE_BYTES = 24 * 1024 * 1024;

export type RewindMode = 'auto' | 'off';

export interface PlayerTransportMessage {
  rewindMode?: RewindMode;
  type: 'transport';
  rewind: boolean;
  fastForward: boolean;
  speeding: boolean;
}

export interface TimelineMoment {
  agoMs: number;
  image: Blob;
}

export interface PlayerTimelineMessage {
  type: 'timeline';
  moments: TimelineMoment[];
}

export type TransportCommand =
  | {
      type: 'set-rewind';
      mode: RewindMode;
    }
  | {
      type: 'open-timeline';
    }
  | {
      type: 'finish-timeline';
      index: number | null;
    }
  | {
      type: 'fast-forward';
      held: boolean;
    };

export type PadBinding =
  | {
      kind: 'button';
      index: number;
    }
  | {
      kind: 'axis';
      index: number;
      direction: 1 | -1;
    };

export type BindingInput =
  | PadBinding
  | {
      kind: 'key';
      code: number;
    };

export interface BindingRow {
  id: number;
  name: string;
  key: string;
  pad: PadBinding | null;
}

/** Only remappable inputs cross games. One list per player, keyed by core action ID. */
export type BindingLayout = {
  id: number;
  code: number | null;
  pad: PadBinding | null;
}[][];

export interface InitialLayout {
  layout: BindingLayout | null;
  importLegacy: boolean;
}

export interface PlayerBindingsMessage {
  layout?: BindingLayout;
  imported?: boolean;
  type: 'bindings';
  issue?: 'storage' | 'key';
  /** Browser slots only. Device identifiers stay in the frame. */
  pads: number[];
  players: {
    slot: number | null;
    rows: BindingRow[];
  }[];
  touch: boolean | null;
}

export type BindingChange =
  | {
      action: 'map';
      player: number;
      id: number;
      input: BindingInput | null;
    }
  | {
      action: 'assign';
      player: number;
      slot: number | null;
    }
  | {
      action: 'touch' | 'reset' | 'clear';
    };

export type ParentToPlayerMessage =
  | {
      type: 'resume-preview';
      saveId: string;
      core: string;
    }
  | ({
      type: 'enable-layouts';
    } & InitialLayout)
  | {
      type: 'set-layout';
      layout: BindingLayout | null;
    }
  | {
      type: 'enable-bindings';
    }
  | {
      type: 'binding';
      change: BindingChange;
    }
  | TransportCommand
  | {
      type: 'enable-transport';
      mode?: RewindMode;
    }
  | PlayerLoadMessage
  | PlayerShutdownMessage
  | PlayerShellMessage
  | PlayerSoundMessage
  | PlayerSavesRequestMessage
  | {
      type: 'enable-saves';
    }
  | {
      type: 'enable-sound';
    }
  | {
      type: 'enable-controls';
    }
  | {
      type: 'enable-shell';
    }
  | {
      type: 'control';
      action: PlayerControlAction;
    };

export interface PlayerHelloMessage {
  features?: string[];
  type: 'hello';
  protocol: typeof PLAYER_PROTOCOL_VERSION;
  emulatorJs: {
    version: string;
    source: EmulatorJsSource;
  };
  cores: string[];
}

export interface PlayerLifecycleEventMessage {
  type: 'event';
  event: Exclude<PlayerEventName, 'error'>;
}

export interface PlayerErrorEventMessage {
  type: 'event';
  event: 'error';
  code: string;
  message: string;
}

export type PlayerEventMessage = PlayerLifecycleEventMessage | PlayerErrorEventMessage;
export type PlayerToParentMessage =
  | {
      type: 'resume-preview';
      point: ResumePreview | null;
    }
  | PlayerBindingsMessage
  | PlayerTransportMessage
  | PlayerTimelineMessage
  | PlayerHelloMessage
  | PlayerEventMessage
  | PlayerSoundMessage
  | PlayerSavesMessage
  | PlayerSavesResultMessage;

const eventNames = new Set<string>(PLAYER_EVENT_NAMES);

export function parsePlayerInitMessage(value: unknown): PlayerInitMessage | null {
  if (!isRecord(value) || value.type !== 'init' || value.protocol !== PLAYER_PROTOCOL_VERSION) {
    return null;
  }
  return {
    type: 'init',
    protocol: PLAYER_PROTOCOL_VERSION,
  };
}

export function parseParentToPlayerMessage(value: unknown): ParentToPlayerMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return null;
  }

  if (
    value.type === 'set-rewind' ||
    (value.type === 'enable-transport' && value.mode !== undefined)
  )
    return value.mode === 'auto' || value.mode === 'off'
      ? {
          type: value.type,
          mode: value.mode,
        }
      : null;
  if (value.type === 'enable-transport' || value.type === 'open-timeline')
    return {
      type: value.type,
    };
  if (value.type === 'finish-timeline')
    return value.index === null || (isRequestId(value.index) && value.index < TIMELINE_CHECKPOINTS)
      ? {
          type: value.type,
          index: value.index,
        }
      : null;
  if (value.type === 'fast-forward')
    return typeof value.held === 'boolean'
      ? {
          type: value.type,
          held: value.held,
        }
      : null;
  if (value.type === 'enable-layouts' || value.type === 'set-layout') {
    const layout = parseBindingLayout(value.layout);
    if (value.layout !== null && !layout) return null;
    if (value.type === 'set-layout')
      return {
        type: value.type,
        layout,
      };
    return typeof value.importLegacy === 'boolean'
      ? {
          type: value.type,
          layout,
          importLegacy: value.importLegacy,
        }
      : null;
  }
  if (value.type === 'enable-bindings')
    return {
      type: value.type,
    };
  if (value.type === 'binding') {
    const change = parseBindingChange(value.change);
    return (
      change && {
        type: value.type,
        change,
      }
    );
  }
  if (value.type === 'enable-controls')
    return {
      type: 'enable-controls',
    };
  if (value.type === 'enable-shell')
    return {
      type: 'enable-shell',
    };
  if (value.type === 'enable-sound')
    return {
      type: 'enable-sound',
    };
  if (value.type === 'sound') return parseSoundMessage(value);
  if (value.type === 'enable-saves')
    return {
      type: 'enable-saves',
    };
  if (value.type === 'saves-request') {
    if (!isRequestId(value.id)) return null;
    const request = {
      type: 'saves-request' as const,
      id: value.id,
    };
    if (isOneOf(PLAYER_SAVE_SLOT_ACTIONS, value.action))
      return isOneOf(PLAYER_SAVE_SLOTS, value.slot)
        ? {
            ...request,
            action: value.action,
            slot: value.slot,
          }
        : null;
    if (isOneOf(PLAYER_SAVE_FILE_ACTIONS, value.action))
      return isSaveFile(value.file)
        ? {
            ...request,
            action: value.action,
            file: value.file,
          }
        : null;
    return isOneOf(PLAYER_GAME_SAVE_ACTIONS, value.action)
      ? {
          ...request,
          action: value.action,
        }
      : null;
  }
  if (value.type === 'control') {
    return isOneOf(PLAYER_CONTROL_ACTIONS, value.action)
      ? {
          type: 'control',
          action: value.action,
        }
      : null;
  }
  if (value.type === 'shell') {
    return isOneOf(PLAYER_SHELL_MODES, value.mode) && typeof value.cursorHidden === 'boolean'
      ? {
          type: 'shell',
          mode: value.mode,
          cursorHidden: value.cursorHidden,
        }
      : null;
  }

  if (value.type === 'resume-preview') {
    return isSha256(value.saveId) &&
      isBoundedString(value.core, 1, PLAYER_PROTOCOL_LIMITS.coreLength)
      ? {
          type: value.type,
          saveId: value.saveId,
          core: value.core,
        }
      : null;
  }

  if (value.type === 'shutdown') {
    return {
      type: 'shutdown',
    };
  }

  const resume = parseResumePoint(value.resume);
  if (
    (value.launchNavigation !== undefined && value.launchNavigation !== true) ||
    (value.resumeEnabled !== undefined && value.resumeEnabled !== true) ||
    (value.resume !== undefined && (!resume || !value.resumeEnabled)) ||
    value.type !== 'load' ||
    !isBoundedString(value.core, 1, PLAYER_PROTOCOL_LIMITS.coreLength) ||
    !isBoundedString(value.displayName, 1, PLAYER_PROTOCOL_LIMITS.displayNameLength) ||
    !isSha256(value.contentSha256) ||
    !isSha256(value.saveId) ||
    !isBoundedString(value.relativePath, 1, PLAYER_PROTOCOL_LIMITS.relativePathLength) ||
    !(value.rom instanceof Blob)
  ) {
    return null;
  }
  const disc = parsePlayerDisc(value.disc, value.core, value.relativePath, value.rom);
  if (disc === null || (!disc && value.rom.size > PLAYER_PROTOCOL_LIMITS.romBytes)) return null;
  const firmware = playerFirmware(value.core, disc?.system);
  if (
    value.bios !== undefined &&
    (!firmware ||
      disc?.builtin ||
      !(value.bios instanceof Blob) ||
      value.bios.size !== firmware.bytes)
  )
    return null;

  return {
    type: 'load',
    core: value.core,
    displayName: value.displayName,
    contentSha256: value.contentSha256,
    saveId: value.saveId,
    ...(value.launchNavigation && {
      launchNavigation: true as const,
    }),
    ...(value.resumeEnabled && {
      resumeEnabled: true as const,
    }),
    ...(resume && {
      resume,
    }),
    relativePath: value.relativePath,
    rom: value.rom,
    ...(disc
      ? {
          disc,
        }
      : {}),
    ...(value.bios === undefined
      ? {}
      : {
          bios: value.bios,
        }),
  };
}

export function parsePlayerToParentMessage(value: unknown): PlayerToParentMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return null;
  }

  if (value.type === 'resume-preview') {
    const raw = value.point;
    if (raw === null)
      return {
        type: value.type,
        point: null,
      };
    const point = parseResumePoint(raw);
    if (!point || !isRecord(raw)) return null;
    const image = raw.thumbnail;
    if (image === undefined)
      return {
        type: value.type,
        point,
      };
    if (
      !(image instanceof Blob) ||
      image.type !== 'image/png' ||
      image.size > PLAYER_PROTOCOL_LIMITS.thumbnailBytes
    )
      return null;
    return {
      type: value.type,
      point: {
        ...point,
        thumbnail: image,
      },
    };
  }
  if (value.type === 'transport') {
    const { rewind, fastForward, speeding, rewindMode } = value;
    return (rewindMode === undefined || rewindMode === 'auto' || rewindMode === 'off') &&
      typeof rewind === 'boolean' &&
      typeof fastForward === 'boolean' &&
      typeof speeding === 'boolean' &&
      (!speeding || fastForward)
      ? {
          type: value.type,
          rewind,
          ...(rewindMode
            ? {
                rewindMode,
              }
            : {}),
          fastForward,
          speeding,
        }
      : null;
  }
  if (value.type === 'timeline') {
    if (
      !Array.isArray(value.moments) ||
      !value.moments.length ||
      value.moments.length > TIMELINE_CHECKPOINTS
    )
      return null;
    const moments: TimelineMoment[] = [];
    let previous = TIMELINE_WINDOW_MS + 1;
    let bytes = 0;
    for (const entry of value.moments) {
      if (
        !isRecord(entry) ||
        !isRequestId(entry.agoMs) ||
        entry.agoMs === 0 ||
        entry.agoMs >= previous ||
        !(entry.image instanceof Blob) ||
        entry.image.type !== 'image/png' ||
        entry.image.size === 0 ||
        entry.image.size > PLAYER_PROTOCOL_LIMITS.thumbnailBytes
      )
        return null;
      bytes += entry.image.size;
      if (bytes > TIMELINE_BYTES) return null;
      previous = entry.agoMs;
      moments.push({
        agoMs: entry.agoMs,
        image: entry.image,
      });
    }
    return {
      type: value.type,
      moments,
    };
  }

  if (value.type === 'hello') {
    if (
      value.protocol !== PLAYER_PROTOCOL_VERSION ||
      !isRecord(value.emulatorJs) ||
      !isBoundedString(value.emulatorJs.version, 1, PLAYER_PROTOCOL_LIMITS.versionLength) ||
      !isEmulatorJsSource(value.emulatorJs.source) ||
      !isCoreList(value.cores) ||
      (value.features !== undefined &&
        (!Array.isArray(value.features) ||
          value.features.length > 16 ||
          !value.features.every((feature) => isBoundedString(feature, 1, 64))))
    ) {
      return null;
    }

    return {
      type: 'hello',
      protocol: PLAYER_PROTOCOL_VERSION,
      emulatorJs: {
        version: value.emulatorJs.version,
        source: value.emulatorJs.source,
      },
      cores: [
        ...value.cores,
      ],
      ...(value.features === undefined
        ? {}
        : {
            features: [
              ...(value.features as string[]),
            ],
          }),
    };
  }

  if (value.type === 'sound') return parseSoundMessage(value);
  if (value.type === 'bindings') return parseBindings(value);
  if (value.type === 'saves') return parseSavesMessage(value);
  if (value.type === 'saves-result') {
    return isRequestId(value.id) &&
      typeof value.ok === 'boolean' &&
      (value.file === undefined || isSaveFile(value.file)) &&
      (value.fileName === undefined ||
        isBoundedString(value.fileName, 1, PLAYER_PROTOCOL_LIMITS.fileNameLength))
      ? {
          type: 'saves-result',
          id: value.id,
          ok: value.ok,
          ...(value.file && {
            file: value.file,
          }),
          ...(value.fileName !== undefined && {
            fileName: value.fileName,
          }),
        }
      : null;
  }

  if (value.type !== 'event' || typeof value.event !== 'string' || !eventNames.has(value.event)) {
    return null;
  }

  if (value.event === 'error') {
    if (
      !isBoundedString(value.code, 1, PLAYER_PROTOCOL_LIMITS.errorCodeLength) ||
      !isBoundedString(value.message, 1, PLAYER_PROTOCOL_LIMITS.errorMessageLength)
    ) {
      return null;
    }
    return {
      type: 'event',
      event: 'error',
      code: value.code,
      message: value.message,
    };
  }

  return {
    type: 'event',
    event: value.event as PlayerLifecycleEventMessage['event'],
  };
}

export function isPlayerProtocolVersion(value: unknown): value is typeof PLAYER_PROTOCOL_VERSION {
  return value === PLAYER_PROTOCOL_VERSION;
}

function parseSoundMessage(value: Record<string, unknown>): PlayerSoundMessage | null {
  const { volume, muted } = value;
  return typeof volume === 'number' && volume >= 0 && volume <= 1 && typeof muted === 'boolean'
    ? {
        type: 'sound',
        volume,
        muted,
      }
    : null;
}

function parseSavesMessage(value: Record<string, unknown>): PlayerSavesMessage | null {
  const { states, gameSave } = value;
  if (
    !Array.isArray(states) ||
    states.length > PLAYER_SAVE_SLOTS.length ||
    !isRecord(gameSave) ||
    typeof gameSave.exists !== 'boolean' ||
    !isSavedAt(gameSave.backupSavedAt)
  )
    return null;
  const parsed: PlayerSavedState[] = [];
  for (const state of states) {
    if (
      !isRecord(state) ||
      !isOneOf(PLAYER_SAVE_SLOTS, state.slot) ||
      parsed.some((other) => other.slot === state.slot) ||
      !isSavedAt(state.savedAt) ||
      !(
        state.thumbnail === undefined ||
        (state.thumbnail instanceof Blob &&
          state.thumbnail.size <= PLAYER_PROTOCOL_LIMITS.thumbnailBytes)
      )
    )
      return null;
    parsed.push({
      slot: state.slot,
      savedAt: state.savedAt,
      ...(state.thumbnail && {
        thumbnail: state.thumbnail,
      }),
    });
  }
  return {
    type: 'saves',
    states: parsed,
    gameSave: {
      exists: gameSave.exists,
      backupSavedAt: gameSave.backupSavedAt,
    },
  };
}

function isSavedAt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && value >= 0);
}

function isSaveFile(value: unknown): value is Blob {
  return (
    value instanceof Blob && value.size > 0 && value.size <= PLAYER_PROTOCOL_LIMITS.saveFileBytes
  );
}

function isRequestId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isCoreList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= PLAYER_PROTOCOL_LIMITS.coreCount &&
    new Set(value).size === value.length &&
    value.every((core) => isBoundedString(core, 1, PLAYER_PROTOCOL_LIMITS.coreLength))
  );
}

function isEmulatorJsSource(value: unknown): value is EmulatorJsSource {
  return value === 'cdn' || value === 'bundled';
}

function isOneOf<const T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === 'string' && values.includes(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function isBoundedString(value: unknown, minimum: number, maximum: number): value is string {
  return typeof value === 'string' && value.length >= minimum && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPadIndex(index: unknown): index is number {
  return isRequestId(index) && index < 256;
}

function parsePadBinding(input: unknown): PadBinding | null {
  if (!isRecord(input) || !isPadIndex(input.index)) return null;
  if (input.kind === 'button')
    return {
      kind: input.kind,
      index: input.index,
    };
  if (input.kind === 'axis' && (input.direction === 1 || input.direction === -1))
    return {
      kind: input.kind,
      index: input.index,
      direction: input.direction,
    };
  return null;
}

export function parseBindingLayout(value: unknown): BindingLayout | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const layout: BindingLayout = [];
  for (const player of value) {
    if (!Array.isArray(player) || !player.length || player.length > 30) return null;
    const rows: BindingLayout[number] = [];
    for (const item of player) {
      if (!isRecord(item)) return null;
      const { id, code } = item;
      if (
        !isRequestId(id) ||
        id >= 30 ||
        rows.some((row) => row.id === id) ||
        (code !== null && (!isRequestId(code) || code === 0 || code >= 256 || code === 27))
      )
        return null;
      const pad = parsePadBinding(item.pad);
      if (item.pad !== null && !pad) return null;
      rows.push({
        id,
        code,
        pad,
      });
    }
    layout.push(rows);
  }
  return layout;
}

function parseBindingChange(change: unknown): BindingChange | null {
  if (!isRecord(change)) return null;
  const { action, player, slot, id, input } = change;
  if (action === 'reset' || action === 'clear' || action === 'touch')
    return {
      action,
    };
  if (!isRequestId(player) || player >= 4) return null;
  if (action === 'assign' && (slot === null || isPadIndex(slot)))
    return {
      action,
      player,
      slot,
    };
  if (action !== 'map' || !isRequestId(id) || id >= 30) return null;
  if (input === null)
    return {
      action,
      player,
      id,
      input,
    };
  if (
    isRecord(input) &&
    input.kind === 'key' &&
    isRequestId(input.code) &&
    input.code > 0 &&
    input.code < 256 &&
    input.code !== 27
  ) {
    return {
      action,
      player,
      id,
      input: {
        kind: input.kind,
        code: input.code,
      },
    };
  }
  const pad = parsePadBinding(input);
  return (
    pad && {
      action,
      player,
      id,
      input: pad,
    }
  );
}

function parseBindings(value: Record<string, unknown>): PlayerBindingsMessage | null {
  const { pads, touch, issue } = value;
  const layout = parseBindingLayout(value.layout);
  if (value.layout !== undefined && !layout) return null;
  if (value.imported !== undefined && (!layout || value.imported !== true)) return null;
  if (issue !== undefined && issue !== 'storage' && issue !== 'key') return null;
  if (
    !Array.isArray(pads) ||
    pads.length > 16 ||
    !pads.every(isPadIndex) ||
    new Set(pads).size !== pads.length ||
    (touch !== null && typeof touch !== 'boolean') ||
    !Array.isArray(value.players) ||
    value.players.length !== 4
  )
    return null;
  const players: PlayerBindingsMessage['players'] = [];
  for (const player of value.players) {
    if (
      !isRecord(player) ||
      !Array.isArray(player.rows) ||
      !player.rows.length ||
      player.rows.length > 30
    )
      return null;
    const { slot } = player;
    if (slot !== null && (!isPadIndex(slot) || !pads.includes(slot))) return null;
    const rows: BindingRow[] = [];
    for (const row of player.rows) {
      if (!isRecord(row)) return null;
      const { id, name, key } = row;
      if (
        !isRequestId(id) ||
        id >= 30 ||
        rows.some((other) => other.id === id) ||
        !isBoundedString(name, 1, 80) ||
        !isBoundedString(key, 0, 40)
      )
        return null;
      const pad = parsePadBinding(row.pad);
      if (row.pad !== null && !pad) return null;
      rows.push({
        id,
        name,
        key,
        pad,
      });
    }
    players.push({
      slot,
      rows,
    });
  }
  return {
    type: 'bindings',
    ...(layout && {
      layout,
    }),
    ...(value.imported === true && {
      imported: true,
    }),
    ...(issue && {
      issue,
    }),
    pads: [
      ...pads,
    ],
    players,
    touch,
  };
}
