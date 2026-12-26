import { getConsumerPlaybackConfig } from '@romd/consumer-api-client';
import {
  type BindingChange,
  type BindingLayout,
  COLECO_BIOS,
  DISC_FEATURE,
  DOLPHIN_CORE,
  type InitialLayout,
  PLAYER_PROTOCOL_LIMITS,
  PLAYER_PROTOCOL_VERSION,
  type PlayerBindingsMessage,
  type PlayerControlAction,
  type PlayerDisc,
  type PlayerEventMessage,
  type PlayerHelloMessage,
  type PlayerSavesMessage,
  type PlayerSavesRequestMessage,
  type PlayerSavesResultMessage,
  type PlayerShellMode,
  type PlayerSoundMessage,
  type PlayerTimelineMessage,
  type PlayerTransportMessage,
  parsePlayerDisc,
  parsePlayerToParentMessage,
  playerFirmware,
  type ResumePoint,
  SHIPWEB_PLAYER_PATH,
  SHIPWEB_RUNTIME,
  supportsDolphin,
  type TransportCommand,
} from '@romd/player-protocol';
import { consumerServerOrigin } from '../api/server';
import type { BrowserPlaybackRuntime } from './browserPlayback';
import type { VerifiedDownload } from './downloadVerification';

const frameLoadTimeoutMs = 10_000;
const handshakeTimeoutMs = 5_000;
const emulatorLoadTimeoutMs = 30_000;
const shutdownTimeoutMs = 5_000;

export interface PlayerCapability {
  playerOrigin: string;
  entrySha256?: string;
  saveStorageWarning?: string;
  discMedia?: boolean;
  shipWeb?: boolean;
  emulatorJs: {
    version: string;
    source: 'cdn' | 'bundled';
    dataPath: string;
  };
  cores: string[];
}

// A cached frame at / can select a retired script bundle after an upgrade.
// Keep the origin stable for storage and use only the public document digest.
export function playerDocumentUrl(capability: PlayerCapability, shipWeb = false): string {
  const url = new URL(shipWeb ? SHIPWEB_PLAYER_PATH : '/', capability.playerOrigin);
  if (capability.entrySha256) url.searchParams.set('v', capability.entrySha256);
  return url.href;
}

export type PlayerCapabilityResult =
  | {
      status: 'available';
      capability: PlayerCapability;
    }
  | {
      status: 'unavailable';
      reason: string;
      retryable?: true;
    };

export interface PlayerBridgeLoad {
  core: BrowserPlaybackRuntime;
  displayName: string;
  verifiedFile: Pick<VerifiedDownload, 'blob' | 'sha256' | 'relativePath'> & {
    contentSha256?: string;
  };
  verifiedBios?: Blob;
  disc?: PlayerDisc;
  saveId: string;
  resume?: ResumePoint;
  controls?: InitialLayout;
}

/** One change to the saves: an action with the slot or file it needs. */
export type PlayerSavesRequest = PlayerSavesRequestMessage extends infer Request
  ? Request extends unknown
    ? Omit<Request, 'type' | 'id'>
    : never
  : never;
/** Whether it worked, with the file when the request was an export. */
export type PlayerSavesResult = Omit<PlayerSavesResultMessage, 'type' | 'id'>;

export interface PlayerBridge {
  transport: (command: TransportCommand) => void;
  control: (action: PlayerControlAction) => void;
  /** Tells the player who owns input and whether to hide its cursor. A no-op
   * until the player reports `shell-ready`. */
  setShell: (mode: PlayerShellMode, cursorHidden: boolean) => void;
  changeBinding: (change: BindingChange) => void;
  setLayout: (layout: BindingLayout | null) => void;
  /** Sets the game's volume (0 to 1) and mute. A no-op until the player has
   * reported its sound. */
  setSound: (volume: number, muted: boolean) => void;
  /** Changes the saves and settles with the outcome. It fails until the
   * player has reported its saves, and for a file the player would refuse. */
  requestSaves: (request: PlayerSavesRequest) => Promise<PlayerSavesResult>;
  ready: Promise<PlayerHelloMessage>;
  shutdown: () => Promise<void>;
  dispose: () => void;
}

interface PlayerRuntimeConfig {
  schemaVersion: 1;
  entrySha256?: string;
  protocol: typeof PLAYER_PROTOCOL_VERSION;
  emulatorJs: {
    version: string;
    source: 'cdn' | 'bundled';
    dataPath: string;
  };
  cores: string[];
  allowedParents: string[];
  discMedia?: boolean;
  shipWeb?: boolean;
}

export class PlayerBridgeError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PlayerBridgeError';
  }
}

function temporaryFailure(response?: Response) {
  return (
    !response ||
    response.status === 0 ||
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500
  );
}

export async function fetchPlayerCapability(signal?: AbortSignal): Promise<PlayerCapabilityResult> {
  const originResponse = await getConsumerPlaybackConfig({
    baseUrl: consumerServerOrigin(),
    signal,
  });
  signal?.throwIfAborted();
  if (originResponse.error || !originResponse.data) {
    const { response, error } = originResponse;
    return unavailable(
      'Browser playback configuration could not be loaded.',
      temporaryFailure(response) || (response?.ok && error instanceof TypeError),
    );
  }

  const originConfig = parseOriginConfig(originResponse.data);
  if (!originConfig) {
    return unavailable('Browser playback is not configured for this portal origin.');
  }

  const playerUrl = new URL(import.meta.env.ROMD_LOCAL_PLAYER_ORIGIN ?? originConfig.playerOrigin);
  if (playerUrl.origin === window.location.origin) {
    return unavailable(
      'Browser playback requires a dedicated origin and refuses this same-origin configuration.',
    );
  }
  const saveStorageWarning = isLikelySameSite(window.location.hostname, playerUrl.hostname)
    ? undefined
    : 'This player runs on a different site. Your browser may keep its saves separate for each portal. Export important saves before switching portals.';

  let configResponse: Response;
  try {
    configResponse = await fetch(new URL('/player-config.json', playerUrl.origin), {
      cache: 'no-store',
      credentials: 'omit',
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      signal,
    });
  } catch {
    signal?.throwIfAborted();
    return unavailable('The dedicated browser player could not be reached.', true);
  }

  signal?.throwIfAborted();
  if (!configResponse.ok) {
    return unavailable(
      'The dedicated browser player did not advertise its capabilities.',
      temporaryFailure(configResponse),
    );
  }

  let runtimeConfig: PlayerRuntimeConfig | null;
  try {
    runtimeConfig = parseRuntimeConfig(await configResponse.json());
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TypeError)
      return unavailable('The dedicated browser player could not be reached.', true);
    runtimeConfig = null;
  }
  signal?.throwIfAborted();
  if (!runtimeConfig) {
    return unavailable('The dedicated browser player returned an invalid capability document.');
  }
  if (!runtimeConfig.allowedParents.includes(window.location.origin)) {
    return unavailable('The dedicated browser player does not allow this portal origin.');
  }

  const dolphin =
    runtimeConfig.discMedia && runtimeConfig.cores.includes(DOLPHIN_CORE) && supportsDolphin();
  return {
    status: 'available',
    capability: {
      playerOrigin: playerUrl.origin,
      ...(runtimeConfig.entrySha256 && {
        entrySha256: runtimeConfig.entrySha256,
      }),
      ...(saveStorageWarning
        ? {
            saveStorageWarning,
          }
        : {}),
      emulatorJs: runtimeConfig.emulatorJs,
      cores: runtimeConfig.cores.filter((core) => core !== DOLPHIN_CORE || dolphin),
      ...(runtimeConfig.discMedia && {
        discMedia: true,
      }),
      ...(runtimeConfig.shipWeb && {
        shipWeb: true,
      }),
    },
  };
}

export function createPlayerBridge(
  frame: HTMLIFrameElement,
  capability: PlayerCapability,
  load: PlayerBridgeLoad,
  onEvent: (
    event:
      | PlayerEventMessage
      | PlayerBindingsMessage
      | PlayerSoundMessage
      | PlayerSavesMessage
      | PlayerTimelineMessage
      | PlayerTransportMessage,
  ) => void,
): PlayerBridge {
  if (new URL(capability.playerOrigin).origin === window.location.origin) {
    throw new PlayerBridgeError(
      'Browser playback refuses to connect to a same-origin player.',
      'same-origin-player',
    );
  }

  let port: MessagePort | null = null;
  let hello: PlayerHelloMessage | null = null;
  let disposed = false;
  let exited = false;
  let readySettled = false;
  let controlsReady = false;
  let controlsNegotiated = false;
  let shellReady = false;
  let shellNegotiated = false;
  let bindingsNegotiated = false;
  let bindingsReady = false;
  let layoutsNegotiated = false;
  let soundReady = false;
  let soundNegotiated = false;
  let savesReady = false;
  let savesNegotiated = false;
  let transportNegotiated = false;
  let savesRequests = 0;
  const savesPending = new Map<number, (result: PlayerSavesResult) => void>();
  const failSavesRequests = () => {
    for (const settle of savesPending.values())
      settle({
        ok: false,
      });
    savesPending.clear();
  };
  let shutdownResolve: (() => void) | null = null;
  let shutdownReject: ((error: Error) => void) | null = null;
  let frameTimer: ReturnType<typeof setTimeout> | null = null;
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let emulatorTimer: ReturnType<typeof setTimeout> | null = null;
  let shutdownTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveReady: (message: PlayerHelloMessage) => void = () => undefined;
  let rejectReady: (error: Error) => void = () => undefined;

  const ready = new Promise<PlayerHelloMessage>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null) => {
    if (timer) {
      clearTimeout(timer);
    }
  };

  const settleFailure = (error: PlayerBridgeError) => {
    if (!readySettled) {
      readySettled = true;
      rejectReady(error);
    } else {
      onEvent({
        type: 'event',
        event: 'error',
        code: error.code,
        message: error.message,
      });
    }
    dispose();
  };

  const handlePortMessage = (messageEvent: MessageEvent<unknown>) => {
    const message = parsePlayerToParentMessage(messageEvent.data);
    if (!message) {
      settleFailure(
        new PlayerBridgeError(
          'The browser player sent an invalid protocol message.',
          'invalid-message',
        ),
      );
      return;
    }

    if (message.type === 'hello') {
      if (hello) {
        settleFailure(
          new PlayerBridgeError('The browser player repeated its handshake.', 'duplicate-hello'),
        );
        return;
      }
      clearTimer(handshakeTimer);
      hello = message;
      if (
        message.emulatorJs.version !== capability.emulatorJs.version ||
        message.emulatorJs.source !== capability.emulatorJs.source
      ) {
        settleFailure(
          new PlayerBridgeError(
            'The browser player handshake did not match its capabilities.',
            'hello-mismatch',
          ),
        );
        return;
      }
      const advertised =
        load.core === SHIPWEB_RUNTIME
          ? capability.shipWeb === true
          : capability.cores.includes(load.core) &&
            (load.core !== DOLPHIN_CORE || capability.discMedia);
      if (!message.cores.includes(load.core) || !advertised) {
        settleFailure(
          new PlayerBridgeError('The selected emulator core is not available.', 'unsupported-core'),
        );
        return;
      }

      const { blob, sha256, relativePath } = load.verifiedFile;
      const disc = parsePlayerDisc(load.disc, load.core, relativePath, blob);
      if (disc === null || (disc && !message.features?.includes(DISC_FEATURE))) {
        settleFailure(
          new PlayerBridgeError('This player cannot launch the selected disc.', 'unsupported-disc'),
        );
        return;
      }
      const bios = load.verifiedBios;
      const firmware = playerFirmware(load.core, disc?.system);
      if (
        bios &&
        (!firmware ||
          (!disc && !message.features?.includes(COLECO_BIOS.feature)) ||
          disc?.builtin ||
          bios.size !== firmware.bytes)
      ) {
        settleFailure(
          new PlayerBridgeError(
            'This player cannot use the ROMD BIOS. Retry and choose a local file.',
            'unsupported-bios',
          ),
        );
        return;
      }

      controlsNegotiated = message.features?.includes('session-controls') === true;
      if (controlsNegotiated)
        port?.postMessage({
          type: 'enable-controls',
        });
      shellNegotiated = controlsNegotiated && message.features?.includes('session-shell') === true;
      if (shellNegotiated)
        port?.postMessage({
          type: 'enable-shell',
        });
      bindingsNegotiated =
        shellNegotiated && message.features?.includes('session-bindings') === true;
      if (bindingsNegotiated)
        port?.postMessage({
          type: 'enable-bindings',
        });
      layoutsNegotiated =
        bindingsNegotiated &&
        !!load.controls &&
        message.features?.includes('session-layouts') === true;
      if (layoutsNegotiated && load.controls)
        port?.postMessage({
          type: 'enable-layouts',
          layout: load.controls.layout,
          importLegacy: load.controls.importLegacy,
        });
      // Volume lives in ROMD's menu, so it is only useful with the shell.
      soundNegotiated = shellNegotiated && message.features?.includes('session-sound') === true;
      if (soundNegotiated)
        port?.postMessage({
          type: 'enable-sound',
        });
      // Save states are managed from ROMD's menu, so they follow the shell too.
      savesNegotiated = shellNegotiated && message.features?.includes('session-saves') === true;
      const resumeEnabled = savesNegotiated && message.features?.includes('session-resume');
      if (load.resume && !resumeEnabled) {
        settleFailure(
          new PlayerBridgeError(
            'This player cannot resume a saved game. Return to the game page to start normally.',
            'resume-unavailable',
          ),
        );
        return;
      }
      if (savesNegotiated)
        port?.postMessage({
          type: 'enable-saves',
        });
      transportNegotiated =
        shellNegotiated && message.features?.includes('session-transport') === true;
      if (transportNegotiated) {
        let off = false;
        try {
          off = window.localStorage.getItem('romd.player.rewind') === 'off';
        } catch {
          /* Storage may be unavailable in a private session. */
        }
        port?.postMessage({
          ...(off
            ? {
                mode: 'off',
              }
            : {}),
          type: 'enable-transport',
        });
      }
      port?.postMessage({
        type: 'load',
        core: load.core,
        displayName: load.displayName,
        contentSha256: load.verifiedFile.contentSha256 ?? sha256,
        ...(disc
          ? {
              disc,
            }
          : {}),
        saveId: load.saveId,
        ...(message.features?.includes('launch-navigation') && {
          launchNavigation: true,
        }),
        ...(resumeEnabled && {
          resumeEnabled: true,
        }),
        ...(load.resume && {
          resume: load.resume,
        }),
        relativePath,
        rom: blob,
        ...(bios
          ? {
              bios: bios.slice(),
            }
          : {}),
      });
      emulatorTimer = setTimeout(() => {
        settleFailure(
          new PlayerBridgeError(
            'The emulator assets did not finish loading. ' +
              'The configured CDN or asset mirror may be unavailable.',
            'asset-load-timeout',
          ),
        );
      }, emulatorLoadTimeoutMs);
      return;
    }

    if (message.type === 'resume-preview') return;
    if (message.type === 'transport' || message.type === 'timeline') {
      if (transportNegotiated && shellReady && !exited) onEvent(message);
      return;
    }
    if (message.type === 'bindings') {
      if (bindingsNegotiated && shellReady && !exited) {
        bindingsReady = true;
        if (!layoutsNegotiated) {
          delete message.layout;
          delete message.imported;
        }
        onEvent(message);
      }
      return;
    }
    if (message.type === 'sound') {
      // Only a player that was asked for its sound may report it.
      if (soundNegotiated && !exited) {
        soundReady = true;
        onEvent(message);
      }
      return;
    }

    if (message.type === 'saves') {
      if (savesNegotiated && !exited) {
        savesReady = true;
        onEvent(message);
      }
      return;
    }

    if (message.type === 'saves-result') {
      const { type: _type, id, ...result } = message;
      savesPending.get(id)?.(result);
      savesPending.delete(id);
      return;
    }

    if (message.event === 'controls-ready') controlsReady = controlsNegotiated;
    if (message.event === 'controls-unavailable' || message.event === 'exit') controlsReady = false;
    if (message.event === 'shell-ready') shellReady = shellNegotiated;
    if (message.event === 'shell-unavailable' || message.event === 'exit') shellReady = false;
    if (message.event === 'exit') soundReady = false;
    if (message.event === 'exit') {
      savesReady = false;
      failSavesRequests();
    }
    if (message.event === 'exit') {
      exited = true;
      shutdownResolve?.();
      shutdownResolve = null;
    }

    if (message.event === 'error') {
      let messageText = message.message;
      if (isAssetLoadCode(message.code))
        messageText =
          'The emulator assets could not be loaded from the configured CDN or asset mirror.';
      // Earlier v2 frames reject the account-only load request during a rolling upgrade.
      if (
        !readySettled &&
        message.code === 'invalid-message' &&
        hello &&
        !hello.features?.includes('launch-navigation')
      )
        messageText =
          'The game page and browser player may be different versions. Refresh the page and try again after the player updates.';
      const error = new PlayerBridgeError(messageText, message.code);
      shutdownReject?.(error);
      settleFailure(error);
      return;
    }

    if (message.event === 'ready' || message.event === 'game-started') {
      clearTimer(emulatorTimer);
      if (!readySettled && hello) {
        readySettled = true;
        resolveReady(hello);
      }
    }
    onEvent(message);
  };

  const handleFrameLoad = () => {
    clearTimer(frameTimer);
    const target = frame.contentWindow;
    if (!target) {
      settleFailure(
        new PlayerBridgeError(
          'The browser player frame did not initialize.',
          'missing-frame-window',
        ),
      );
      return;
    }

    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = handlePortMessage;
    port.start();
    target.postMessage(
      {
        type: 'init',
        protocol: PLAYER_PROTOCOL_VERSION,
      },
      capability.playerOrigin,
      [
        channel.port2,
      ],
    );
    handshakeTimer = setTimeout(() => {
      settleFailure(
        new PlayerBridgeError(
          'The browser player did not complete its handshake.',
          'handshake-timeout',
        ),
      );
    }, handshakeTimeoutMs);
  };

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    frame.removeEventListener('load', handleFrameLoad);
    clearTimer(frameTimer);
    clearTimer(handshakeTimer);
    clearTimer(emulatorTimer);
    clearTimer(shutdownTimer);
    port?.close();
    port = null;
    failSavesRequests();
  }

  const shutdown = async () => {
    if (disposed || exited || !port) {
      dispose();
      return;
    }

    port.postMessage({
      type: 'shutdown',
    });
    try {
      await new Promise<void>((resolve, reject) => {
        shutdownResolve = resolve;
        shutdownReject = reject;
        shutdownTimer = setTimeout(
          () =>
            reject(
              new PlayerBridgeError(
                'Browser save persistence could not be confirmed before exit.',
                'shutdown-timeout',
              ),
            ),
          shutdownTimeoutMs,
        );
      });
    } finally {
      shutdownResolve = null;
      shutdownReject = null;
      dispose();
    }
  };

  frame.addEventListener('load', handleFrameLoad, {
    once: true,
  });
  frameTimer = setTimeout(() => {
    settleFailure(
      new PlayerBridgeError(
        'The dedicated browser player could not be loaded.',
        'frame-load-timeout',
      ),
    );
  }, frameLoadTimeoutMs);

  const control = (action: PlayerControlAction) => {
    if (!disposed && !exited && controlsReady)
      port?.postMessage({
        type: 'control',
        action,
      });
  };
  const setShell = (mode: PlayerShellMode, cursorHidden: boolean) => {
    if (!disposed && !exited && shellReady)
      port?.postMessage({
        type: 'shell',
        mode,
        cursorHidden,
      });
  };
  const setSound = (volume: number, muted: boolean) => {
    if (!disposed && !exited && soundReady)
      port?.postMessage({
        type: 'sound',
        volume,
        muted,
      });
  };
  const requestSaves = (request: PlayerSavesRequest) => {
    const fileRefused =
      'file' in request &&
      (request.file.size === 0 || request.file.size > PLAYER_PROTOCOL_LIMITS.saveFileBytes);
    if (disposed || exited || !savesReady || !port || fileRefused)
      return Promise.resolve({
        ok: false,
      });
    const id = savesRequests++;
    port.postMessage({
      type: 'saves-request',
      id,
      ...request,
    });
    return new Promise<PlayerSavesResult>((resolve) => {
      if (request.action !== 'save-state' || request.slot !== 'resume') {
        savesPending.set(id, resolve);
        return;
      }
      // A blocked browser store must not strand a player in the quit dialog.
      const timer = setTimeout(() => {
        savesPending.delete(id);
        resolve({
          ok: false,
        });
      }, shutdownTimeoutMs);
      savesPending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  };
  return {
    ready,
    shutdown,
    dispose,
    control,
    setShell,
    setSound,
    setLayout(layout) {
      if (layoutsNegotiated && bindingsReady && shellReady && !disposed && !exited)
        port?.postMessage({
          type: 'set-layout',
          layout,
        });
    },
    changeBinding(change) {
      if (bindingsReady && shellReady && !disposed && !exited)
        port?.postMessage({
          type: 'binding',
          change,
        });
    },
    requestSaves,
    transport(command) {
      if (!transportNegotiated || !shellReady || exited || disposed) return;
      if (command.type === 'set-rewind') {
        try {
          window.localStorage.setItem('romd.player.rewind', command.mode);
        } catch {
          /* The setting still applies to the current session. */
        }
      }
      port?.postMessage(command);
    },
  };
}

function parseOriginConfig(value: unknown): {
  playerOrigin: string;
} | null {
  if (!isRecord(value) || typeof value.playerOrigin !== 'string') {
    return null;
  }

  try {
    const url = new URL(value.playerOrigin);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.origin !== value.playerOrigin
    ) {
      return null;
    }
    return {
      playerOrigin: url.origin,
    };
  } catch {
    return null;
  }
}

function parseRuntimeConfig(value: unknown): PlayerRuntimeConfig | null {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    value.protocol !== PLAYER_PROTOCOL_VERSION ||
    (Object.hasOwn(value, 'entrySha256') &&
      (typeof value.entrySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.entrySha256))) ||
    !isRecord(value.emulatorJs) ||
    typeof value.emulatorJs.version !== 'string' ||
    value.emulatorJs.source !== 'cdn' ||
    typeof value.emulatorJs.dataPath !== 'string' ||
    !isStringArray(value.cores) ||
    value.cores.length === 0 ||
    !isStringArray(value.allowedParents)
  ) {
    return null;
  }

  return {
    schemaVersion: 1,
    protocol: PLAYER_PROTOCOL_VERSION,
    ...(typeof value.entrySha256 === 'string' && {
      entrySha256: value.entrySha256,
    }),
    emulatorJs: {
      version: value.emulatorJs.version,
      source: value.emulatorJs.source,
      dataPath: value.emulatorJs.dataPath,
    },
    cores: [
      ...value.cores,
    ],
    allowedParents: [
      ...value.allowedParents,
    ],
    ...(value.discMedia === true && {
      discMedia: true,
    }),
    ...(value.shipWeb === true && {
      shipWeb: true,
    }),
  };
}

function isLikelySameSite(portalHost: string, playerHost: string): boolean {
  return (
    portalHost === playerHost ||
    portalHost === 'localhost' ||
    playerHost === 'localhost' ||
    portalHost.endsWith(`.${playerHost}`) ||
    playerHost.endsWith(`.${portalHost}`) ||
    portalHost.split('.').slice(-2).join('.') === playerHost.split('.').slice(-2).join('.')
  );
}

function isAssetLoadCode(code: string): boolean {
  return code.includes('asset') || code.includes('loader') || code.includes('cdn');
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry.length > 0)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unavailable(reason: string, retryable = false): PlayerCapabilityResult {
  return {
    status: 'unavailable',
    reason,
    ...(retryable && {
      retryable: true,
    }),
  };
}
