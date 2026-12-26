import {
  COLECO_BIOS,
  DISC_FEATURE,
  DISC_SYSTEMS,
  DOLPHIN_CORE,
  DOLPHIN_STATE_BYTES,
  type FirmwareSpec,
  type InitialLayout,
  type LaunchNavigation,
  PLAYER_PROTOCOL_VERSION,
  type PlayerErrorEventMessage,
  type PlayerEventMessage,
  type PlayerHelloMessage,
  type PlayerLoadMessage,
  type PlayerSavedState,
  type PlayerSavesRequestMessage,
  type PlayerSavesResultMessage,
  type PlayerToParentMessage,
  parseDiscCue,
  parseParentToPlayerMessage,
  parsePlayerInitMessage,
  playerFirmware,
  type RewindMode,
  SHIPWEB_PLAYER_PATH,
  SHIPWEB_RUNTIME,
  supportsDolphin,
  trackName,
} from '@romd/player-protocol';
import { createSessionBindings } from './bindings';
import type { PlayerRuntimeConfig } from './config';
import { createSessionControls } from './controls';
import {
  configureDolphin,
  DOLPHIN_STATE_VERSION,
  type DolphinSession,
  dolphinControlLabels,
  prepareDolphinPackage,
} from './dolphin';
import { createExternalFiles, requestLocalFirmware } from './firmware';
import { repairGamepads } from './gamepads';
import { watchLaunchInput } from './launchPad';
import { previewResume } from './resume';
import {
  browserSaveName,
  hasNativeState,
  readNativeState,
  resolveDiscSaveId,
  scopeBrowserSaveDatabase,
} from './saveStorage';
import { createSessionSaves, rewindKeepingGameSave, type SessionSaves } from './saves';
import { installSessionShell, type SessionShell } from './shell';
import { type ShipWebSession, startShipWeb } from './shipWeb';
import {
  type EmulatorJsExitApi,
  EmulatorJsShutdownAdapter,
  PINNED_SHUTDOWN_EMULATORJS_VERSION,
} from './shutdown';
import { createSessionSound, type SessionSound } from './sound';
import { openStateStorage, type StateStorage } from './stateStorage';
import { SessionTransport } from './transport';

export const ASSET_LOADING_TIMEOUT_MS = 20_000;
export const CORE_LOADING_TIMEOUT_MS = 30_000;
// Disc startup copies all tracks into the core's filesystem after the Start gesture.
const DISC_LOADING_TIMEOUT_MS = 120_000;
const dolphinRequirements =
  'GameCube requires a cross-origin isolated player with shared memory, WebGPU, WebGL 2, OffscreenCanvas and WebAssembly JSPI.';

// Preserve the original four cores' extensionless save identities.
const extensionlessCores = new Set([
  'fceumm',
  'snes9x',
  'gambatte',
  'mgba',
]);

interface EmulatorJsApi extends EmulatorJsExitApi {
  on(event: string, callback: (data?: unknown) => void): void;
}

declare global {
  interface Window {
    EJS_player?: string;
    EJS_core?: string;
    EJS_controlScheme?: string;
    EJS_disableCue?: boolean;
    EJS_defaultOptions?: Record<string, string>;
    EJS_externalFiles?: Record<string, Blob>;
    EJS_gameName?: string;
    EJS_gameUrl?: string | File;
    EJS_pathtodata?: string;
    EJS_startOnLoaded?: boolean;
    EJS_color?: string;
    EJS_backgroundColor?: string;
    EJS_alignStartButton?: string;
    EJS_startButtonName?: string;
    EJS_Buttons?: Record<string, boolean>;
    EJS_disableAutoLang?: boolean;
    EJS_cacheConfig?: {
      enabled: boolean;
    };
    EJS_ready?: () => void;
    EJS_onGameStart?: () => void;
    EJS_emulator?: unknown;
  }
}

export interface PlayerBridgeDependencies {
  window: Window;
  document: Document;
  parentWindow: WindowProxy;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
  scopeSaveDatabase: typeof scopeBrowserSaveDatabase;
}

const defaultDependencies = (): PlayerBridgeDependencies => ({
  window,
  document,
  parentWindow: window.parent,
  createObjectURL: URL.createObjectURL.bind(URL),
  revokeObjectURL: URL.revokeObjectURL.bind(URL),
  setTimeout: window.setTimeout.bind(window),
  clearTimeout: window.clearTimeout.bind(window),
  scopeSaveDatabase: scopeBrowserSaveDatabase,
});

export class PlayerBridge {
  private stopLaunchInput: (() => void) | undefined;
  private navigateLaunch?: (event: LaunchNavigation) => void;
  private disposeGamepads: (() => void) | null = null;
  private controlsEnabled = false;
  private controls: ReturnType<typeof createSessionControls> = null;
  private shellEnabled = false;
  private shell: SessionShell | null = null;
  private bindingsEnabled = false;
  private initialLayout?: InitialLayout;
  private bindings: ReturnType<typeof createSessionBindings> = null;
  private soundEnabled = false;
  private sound: SessionSound | null = null;
  private transportEnabled = false;
  private rewindMode: RewindMode = 'auto';
  private transport: SessionTransport | null = null;
  private savesEnabled = false;
  // The portal has been sent the saves, so it can act on a quick save or load.
  private gameSaveExists: boolean | undefined;
  private saves: SessionSaves | null = null;
  private stateStorage: Promise<StateStorage> | null = null;
  private savesWork: Promise<void> = Promise.resolve();
  private localFirmware?: FirmwareSpec;
  private discSession = false;
  private loaded: Pick<PlayerLoadMessage, 'core' | 'saveId' | 'resumeEnabled'> | null = null;
  private pendingResume?: PlayerLoadMessage['resume'];
  private restoring = false;
  private controlRequests = 0;
  private readonly allowedParents: Set<string>;
  private readonly shutdownAdapter: EmulatorJsShutdownAdapter;
  private port: MessagePort | undefined;
  private acceptedInit = false;
  private acceptedLoad = false;
  private ready = false;
  private registeringReady = false;
  private failed = false;
  private exited = false;
  private romUrl: string | undefined;
  private loader: HTMLScriptElement | undefined;
  private displayName: string | undefined;
  private assetTimer: number | undefined;
  private coreTimer: number | undefined;
  private readonly savePreparation = new AbortController();
  private shipWebSession: ShipWebSession | undefined;
  private dolphin: DolphinSession | undefined;
  private dolphinWork: Promise<void> = Promise.resolve();
  private readonly shipWebFrame: boolean;
  private readonly runtimes: string[];

  constructor(
    private readonly config: PlayerRuntimeConfig,
    private readonly dependencies: PlayerBridgeDependencies = defaultDependencies(),
  ) {
    this.allowedParents = new Set(config.allowedParents);
    this.shipWebFrame = dependencies.window.location.pathname === SHIPWEB_PLAYER_PATH;
    this.runtimes = this.shipWebFrame
      ? config.shipWeb
        ? [
            SHIPWEB_RUNTIME,
          ]
        : []
      : config.cores.filter(
          (core) => core !== DOLPHIN_CORE || (config.discMedia && supportsDolphin()),
        );
    this.shutdownAdapter = new EmulatorJsShutdownAdapter({
      emulatorJsVersion: config.emulatorJs.version,
      setTimeout: dependencies.setTimeout,
      clearTimeout: dependencies.clearTimeout,
      onComplete: () => this.finishExit(),
      onFailure: (message) => this.sendError('shutdown-failed', message),
    });
  }

  start(): void {
    this.dependencies.window.addEventListener('message', this.handleWindowMessage);
  }

  /** Delivers a window message captured before the bridge was listening. */
  replayWindowMessage(event: MessageEvent): void {
    this.handleWindowMessage(event);
  }

  dispose(): void {
    this.shipWebSession?.dispose();
    this.dolphin?.dispose();
    this.savePreparation.abort();
    this.closeSaves();
    this.disposeShell();
    this.disposeGamepads?.();
    this.disposeGamepads = null;
    this.controls?.dispose();
    this.controls = null;
    this.dependencies.window.removeEventListener('message', this.handleWindowMessage);
    this.clearLoadingTimers();
    this.removeLoader();
    this.port?.close();
    this.revokeRomUrl();
  }

  private readonly handleWindowMessage = (event: MessageEvent): void => {
    if (
      this.acceptedInit ||
      event.source !== this.dependencies.parentWindow ||
      !this.allowedParents.has(event.origin) ||
      event.ports.length !== 1 ||
      parsePlayerInitMessage(event.data) === null
    ) {
      return;
    }

    this.acceptedInit = true;
    this.port = event.ports[0];
    this.port.onmessage = this.handlePortMessage;
    this.port.start();
    if (this.shipWebFrame && !this.config.shipWeb) {
      this.failLoading(
        'unsupported-core',
        'Ship of Harkinian is unavailable on this browser player.',
      );
      return;
    }
    if (!this.runtimes.length) {
      this.failLoading('unsupported-core', dolphinRequirements);
      return;
    }
    this.post({
      type: 'hello',
      features: this.shipWebFrame
        ? [
            'launch-navigation',
          ]
        : [
            'launch-navigation',
            'session-controls',
            ...(this.runtimes.includes(COLECO_BIOS.core)
              ? [
                  COLECO_BIOS.feature,
                ]
              : []),
            ...(Object.values(DISC_SYSTEMS).some((spec) => this.runtimes.includes(spec.core))
              ? [
                  DISC_FEATURE,
                ]
              : []),
            ...(this.config.emulatorJs.version === PINNED_SHUTDOWN_EMULATORJS_VERSION
              ? [
                  'session-shell',
                  'session-bindings',
                  'session-layouts',
                  'session-sound',
                  'session-saves',
                  'session-resume',
                  'session-transport',
                ]
              : []),
          ],
      protocol: PLAYER_PROTOCOL_VERSION,
      emulatorJs: {
        version: this.config.emulatorJs.version,
        source: this.config.emulatorJs.source,
      },
      cores: this.runtimes,
    } satisfies PlayerHelloMessage);
  };

  private readonly handlePortMessage = (event: MessageEvent): void => {
    if (this.failed || this.exited) {
      return;
    }

    const message = parseParentToPlayerMessage(event.data);
    if (!message) {
      this.sendError('invalid-message', 'The player rejected an invalid parent message.');
      return;
    }

    if (message.type === 'resume-preview') {
      if (this.acceptedLoad || this.shipWebFrame || !this.runtimes.includes(message.core)) return;
      // Use a dedicated one-shot frame. No game can be loaded on this port.
      this.acceptedLoad = true;
      void this.sendResumePreview(message.saveId, message.core);
      return;
    }
    if (message.type === 'enable-transport') {
      this.transportEnabled = true;
      this.rewindMode = message.mode ?? 'auto';
      return;
    }
    if (message.type === 'set-rewind') {
      this.rewindMode = message.mode;
      this.transport?.setRewind(this.rewindMode);
      return;
    }
    if (message.type === 'fast-forward') {
      this.transport?.setSpeed(message.held, 'parent');
      return;
    }
    if (message.type === 'open-timeline') {
      this.queueSavesWork(async () => {
        if (!this.transport || !this.controls || this.transport.browsing) return;
        const moments = this.transport.open();
        if (!moments.length) {
          this.postEvent('timeline-failed');
          return;
        }
        ++this.controlRequests;
        this.shell?.setMode('menu', false);
        this.controls.control('pause');
        if (this.transport)
          this.post({
            type: 'timeline',
            moments,
          });
      });
      return;
    }
    if (message.type === 'finish-timeline') {
      this.queueSavesWork(async () => {
        const transport = this.transport;
        if (!transport?.browsing) {
          // Nothing is open to finish, so only a cancel can be honoured.
          this.postEvent(message.index === null ? 'timeline-closed' : 'timeline-failed');
          return;
        }
        let ok = false;
        try {
          ok = await transport.finish(message.index, (state) => this.rewindTo(state));
        } finally {
          if (transport === this.transport)
            this.postEvent(ok ? 'timeline-closed' : 'timeline-failed');
        }
        if (ok && message.index !== null && this.savesEnabled) await this.reportSaves();
      });
      return;
    }
    if (message.type === 'enable-controls') {
      this.controlsEnabled = true;
      return;
    }
    if (message.type === 'enable-shell') {
      this.shellEnabled = true;
      return;
    }
    if (message.type === 'enable-layouts') {
      if (!this.loaded && this.bindingsEnabled) this.initialLayout = message;
      return;
    }
    if (message.type === 'set-layout') {
      if (this.initialLayout) this.bindings?.setLayout(message.layout);
      return;
    }
    if (message.type === 'enable-bindings') {
      this.bindingsEnabled = true;
      return;
    }
    if (message.type === 'binding') {
      this.bindings?.change(message.change);
      return;
    }
    if (message.type === 'enable-sound') {
      this.soundEnabled = true;
      return;
    }
    if (message.type === 'sound') {
      try {
        this.sound?.set(message.volume, message.muted);
      } catch {
        this.sound = null;
      }
      return;
    }
    if (message.type === 'enable-saves') {
      this.savesEnabled = true;
      return;
    }
    if (message.type === 'saves-request') {
      this.queueSavesWork(() => this.handleSavesRequest(message));
      return;
    }
    if (message.type === 'shell') {
      if (message.mode !== 'play') this.transport?.stopSpeed();
      this.shell?.setMode(this.transport?.browsing ? 'menu' : message.mode, message.cursorHidden);
      return;
    }
    if (message.type === 'control') {
      if (this.transport?.browsing) return;
      const request = ++this.controlRequests;
      if (this.dolphin && this.saves) {
        // RetroArch skips its task queue while paused. Serialize menu controls
        // with GameCube loads, including pauses delayed by thumbnail capture.
        const saves = this.saves;
        void this.queueDolphinWork(async () => {
          if (request !== this.controlRequests || this.saves !== saves) return;
          if (message.action === 'pause') await saves.captureFrame();
          if (request !== this.controlRequests || this.saves !== saves) return;
          // Returning from controls keeps the menu paused even if opening
          // the controls was superseded while a quick load was pending.
          if (message.action === 'close-controls') this.controls?.control('pause');
          this.controls?.control(message.action);
        });
      } else if (message.action === 'pause' && this.saves) {
        // The frame for a save's thumbnail can only be taken while the game
        // runs. A later control message overrules the delayed pause.
        void this.saves.captureFrame().then(() => {
          if (request !== this.controlRequests || !this.controls) return;
          this.controls.control('pause');
          // The core may still hold its first in-game save in memory when
          // the menu opens, before the runtime's periodic flush.
          if (this.gameSaveExists === false) this.queueSavesWork(() => this.reportSaves(true));
        });
      } else {
        this.controls?.control(message.action);
      }
      return;
    }
    if (message.type === 'shutdown') {
      if (this.shipWebFrame) {
        if (this.shipWebSession) this.shipWebSession.shutdown();
        else this.finishExit();
        return;
      }
      this.clearLoadingTimers();
      this.savePreparation.abort();
      this.closeSaves();
      this.disposeShell();
      this.disposeGamepads?.();
      this.disposeGamepads = null;
      this.controls?.dispose();
      this.controls = null;
      const emulator = this.dependencies.window.EJS_emulator;
      this.shutdownAdapter.request(isEmulatorJsApi(emulator) ? emulator : undefined);
      return;
    }

    if (this.acceptedLoad) {
      this.sendError('already-loaded', 'The player accepts one ROM load per frame.');
      return;
    }
    if (!this.runtimes.includes(message.core)) {
      this.sendError(
        'unsupported-core',
        message.core === DOLPHIN_CORE && this.config.cores.includes(DOLPHIN_CORE)
          ? dolphinRequirements
          : `The configured player does not advertise ${message.core}.`,
      );
      return;
    }

    this.acceptedLoad = true;
    if (message.launchNavigation) this.navigateLaunch = (event) => this.postEvent(event);
    if (message.resume && (this.shipWebFrame || !this.savesEnabled || !this.shellEnabled)) {
      this.failResume();
      return;
    }
    if (this.shipWebFrame) {
      try {
        this.shipWebSession = startShipWeb(
          message,
          this.dependencies.window,
          this.dependencies.document,
          {
            ready: () => this.postEvent('ready'),
            navigate: this.navigateLaunch,
            started: () => this.postEvent('game-started'),
            exit: () => this.finishExit(),
            fail: (code, text) => this.failLoading(code, text),
          },
        );
      } catch (error) {
        this.failLoading('shipweb-runtime-failed', toErrorMessage(error));
      }
      return;
    }
    void this.load(message);
  };

  private stateVersion(core: string): string {
    return core === DOLPHIN_CORE ? DOLPHIN_STATE_VERSION : this.config.emulatorJs.version;
  }

  private async sendResumePreview(saveId: string, core: string): Promise<void> {
    try {
      const storageId = await resolveDiscSaveId(this.dependencies.window, saveId);
      const point = await previewResume(
        this.dependencies.window.indexedDB,
        storageId,
        core,
        this.stateVersion(core),
      );
      this.post({
        type: 'resume-preview',
        point,
      });
    } catch {
      this.sendError('save-storage-failed', 'Unable to read browser saves.');
    }
  }

  private async load(message: PlayerLoadMessage): Promise<void> {
    try {
      this.displayName = message.displayName;
      this.pendingResume = message.resume;
      this.dependencies.document.title = `${message.displayName} — ROMD Player`;
      this.setStatus(`Loading ${message.displayName}…`);

      const playerWindow = this.dependencies.window;
      playerWindow.EJS_player = '#game';
      playerWindow.EJS_core = message.core;
      const disc = message.disc && DISC_SYSTEMS[message.disc.system];
      this.discSession = !!disc;
      const firmware = playerFirmware(message.core, message.disc?.system);
      this.localFirmware = message.bios || message.disc?.builtin ? undefined : firmware;
      const files = firmware
        ? createExternalFiles(firmware, message.bios, this.savePreparation.signal)
        : undefined;
      playerWindow.EJS_externalFiles = files;
      // ROMD supplies the launch file, including any required CUE. Otherwise
      // EmulatorJS can wrap a cartridge in a disc image on dual-purpose cores.
      playerWindow.EJS_disableCue = true;
      let rom = message.rom;
      if (message.disc?.tracks.length && files) {
        try {
          const cue = parseDiscCue(await rom.text());
          if (this.savePreparation.signal.aborted) return;
          if (cue.files.length !== message.disc.tracks.length)
            throw new Error('Missing disc track.');
          message.disc.tracks.forEach((track, index) => {
            files[`/${trackName(index)}`] = track;
          });
          rom = new Blob([
            cue.sheet,
          ]);
        } catch {
          this.failLoading(
            'invalid-message',
            'The player could not prepare the CUE and BIN tracks.',
          );
          return;
        }
      }
      let saveId = message.saveId;
      if (message.disc?.previousSaveId) {
        try {
          saveId = await resolveDiscSaveId(playerWindow, saveId, message.disc.previousSaveId);
        } catch (error) {
          if (!this.savePreparation.signal.aborted)
            this.failLoading('save-storage-failed', toErrorMessage(error));
          return;
        }
        if (this.savePreparation.signal.aborted) return;
      }
      this.loaded = {
        core: message.core,
        resumeEnabled: message.resumeEnabled,
        saveId,
      };
      const saveName = browserSaveName(saveId);
      playerWindow.EJS_gameName = saveName;
      // 4.2.3 uses the name of a File to detect its media format.
      const extension = /\.([a-z0-9]+)$/i.exec(message.relativePath)?.[1].toLowerCase();
      playerWindow.EJS_pathtodata = this.config.emulatorJs.dataPath;
      playerWindow.EJS_defaultOptions =
        message.disc?.system === 'saturn'
          ? {
              yabause_force_hle_bios: message.disc.builtin ? 'enabled' : 'disabled',
            }
          : message.core === 'melonds'
            ? {
                lockMouse: 'disabled',
                melonds_touch_mode: 'Touch',
              }
            : undefined;
      if (message.core === DOLPHIN_CORE) {
        const file = new File(
          [
            rom,
          ],
          `${saveName}.${extension}`,
        );
        const assets = await prepareDolphinPackage(this.dependencies.document, file);
        if (this.savePreparation.signal.aborted || this.failed || this.exited) return;
        this.dolphin = configureDolphin(
          playerWindow,
          assets,
          (text) => this.failLoading('dolphin-runtime-failed', text),
          this.config.dolphinRustEnabled === true,
        );
        // The staged frontend takes ownership of a blob URL's buffer, avoiding
        // another full disc copy. It derives the extension from gameName.
        this.romUrl = this.dependencies.createObjectURL(rom);
        playerWindow.EJS_gameUrl = this.romUrl;
        playerWindow.EJS_gameName = file.name;
      } else if (extensionlessCores.has(message.core)) {
        this.romUrl = this.dependencies.createObjectURL(message.rom);
        playerWindow.EJS_gameUrl = this.romUrl;
      } else if (extension) {
        playerWindow.EJS_gameUrl = new File(
          [
            rom,
          ],
          `${saveName}.${extension}`,
        );
      } else {
        this.failLoading('invalid-message', 'The game needs a file extension.');
        return;
      }
      // 4.2.3 infers controls from the first system using the core. Both
      // Genesis Plus GX and PicoDrive would otherwise default to Master System.
      playerWindow.EJS_controlScheme = undefined;
      if (disc) {
        playerWindow.EJS_controlScheme = disc.controls;
      } else if (message.core === 'genesis_plus_gx') {
        playerWindow.EJS_controlScheme = extension === 'gg' ? 'segaGG' : 'segaMD';
      } else if (message.core === 'smsplus') {
        playerWindow.EJS_controlScheme = 'segaMS';
      } else if (message.core === 'mupen64plus_next') {
        playerWindow.EJS_controlScheme = 'n64';
      } else if (message.core === 'picodrive') {
        playerWindow.EJS_controlScheme = 'sega32x';
      }
      playerWindow.EJS_startOnLoaded = false;
      // Supported by the pinned 4.2.3 loader; leave the real start gesture inside
      // the iframe so audio and fullscreen activation keep their browser semantics.
      playerWindow.EJS_color = playerWindow
        .getComputedStyle(this.dependencies.document.documentElement)
        .getPropertyValue('--romd-accent')
        .trim();
      playerWindow.EJS_backgroundColor = 'transparent';
      playerWindow.EJS_alignStartButton = 'center';
      playerWindow.EJS_startButtonName = message.resume ? 'Resume game' : 'Start game';
      playerWindow.EJS_Buttons = {
        cacheManager: false,
      };

      playerWindow.EJS_disableAutoLang = false;
      playerWindow.EJS_cacheConfig = {
        enabled: false,
      };
      playerWindow.EJS_ready = this.handleEmulatorReady;
      playerWindow.EJS_onGameStart = this.handleGameStart;

      const loader = this.dependencies.document.createElement('script');
      this.loader = loader;
      const dataUrl = new URL(playerWindow.EJS_pathtodata, this.dependencies.window.location.href);
      loader.src = new URL('loader.js', dataUrl).href;
      loader.async = true;
      loader.addEventListener('error', () => {
        this.failLoading(
          'asset-loading-failed',
          'The pinned EmulatorJS loader could not be loaded.',
        );
      });
      try {
        await this.dependencies.scopeSaveDatabase(playerWindow.indexedDB, saveId);
      } catch {
        if (!this.savePreparation.signal.aborted)
          this.failLoading(
            'save-storage-failed',
            'The player couldn’t open your saves. Allow site storage, close other game tabs and retry.',
          );
        return;
      }
      if (this.savePreparation.signal.aborted || this.failed || this.exited) return;
      this.assetTimer = this.dependencies.setTimeout(() => {
        this.failLoading(
          'asset-loading-timeout',
          'The pinned EmulatorJS assets did not become ready in time.',
        );
      }, ASSET_LOADING_TIMEOUT_MS);
      this.dependencies.document.head.appendChild(loader);
    } catch (error) {
      this.failLoading('asset-loading-failed', toErrorMessage(error));
    }
  }

  private readonly handleEmulatorReady = (): void => {
    if (
      this.ready ||
      this.registeringReady ||
      this.failed ||
      this.exited ||
      this.savePreparation.signal.aborted
    ) {
      return;
    }
    this.registeringReady = true;
    const emulator = this.dependencies.window.EJS_emulator;
    if (!isEmulatorJsApi(emulator)) {
      this.failLoading(
        'asset-loading-failed',
        'EmulatorJS reported ready with an invalid emulator API.',
      );
      return;
    }

    try {
      this.disposeGamepads = repairGamepads(emulator, this.config.emulatorJs.version);
      emulator.on('start-clicked', this.handleStartClicked);
      emulator.on('saveSaveFiles', this.handleSaveUpdated);
      emulator.on('exit', this.handleEmulatorExit);
      const start = this.enhanceStartButton();
      const watch = (element: HTMLElement) => {
        this.stopLaunchInput?.();
        this.stopLaunchInput = watchLaunchInput(
          element,
          this.dependencies.window,
          this.navigateLaunch,
        );
      };
      if (this.localFirmware) {
        const files = this.dependencies.window.EJS_externalFiles;
        if (!start || !files)
          throw new Error(`The ${this.localFirmware.label} prompt could not be opened.`);
        const input = requestLocalFirmware(
          this.localFirmware,
          start,
          files,
          this.savePreparation.signal,
          () => watch(start),
        );
        if (input) watch(input);
      } else if (start) {
        watch(start);
      }
    } catch (error) {
      this.failLoading('asset-loading-failed', toErrorMessage(error));
      return;
    }

    this.ready = true;
    this.registeringReady = false;
    this.clearAssetTimer();
    this.setStatus('');
    this.postEvent('ready');
  };

  // EmulatorJS 4.2.3 renders a clickable div. Preserve its click handler and
  // user activation while giving keyboard and assistive-tech users a button.
  private enhanceStartButton(): HTMLElement | null {
    const button = this.dependencies.document.querySelector<HTMLElement>('.ejs_start_button');
    if (!button) return null;
    button.setAttribute('role', 'button');
    button.tabIndex = 0;
    button.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
        event.preventDefault();
        button.click();
      }
    });
    return button;
  }

  private readonly handleStartClicked = (): void => {
    if (
      !this.ready ||
      this.coreTimer !== undefined ||
      this.failed ||
      this.exited ||
      this.savePreparation.signal.aborted
    ) {
      return;
    }
    this.stopLaunchInput?.();
    this.stopLaunchInput = undefined;
    this.coreTimer = this.dependencies.setTimeout(
      () => {
        this.failLoading(
          'core-loading-timeout',
          'The configured EmulatorJS core did not start in time.',
        );
      },
      this.discSession ? DISC_LOADING_TIMEOUT_MS : CORE_LOADING_TIMEOUT_MS,
    );
  };

  private failResume(): void {
    this.failLoading(
      'resume-unavailable',
      'This save point could not be restored. Return to the game page to check your saves or start normally.',
    );
  }

  private readonly handleGameStart = (): void => {
    if (
      !this.ready ||
      this.failed ||
      this.exited ||
      this.restoring ||
      this.savePreparation.signal.aborted
    ) {
      return;
    }
    if (this.dolphin) this.revokeRomUrl();
    if (this.coreTimer !== undefined) {
      this.dependencies.clearTimeout(this.coreTimer);
      this.coreTimer = undefined;
    }
    this.stopLaunchInput?.();
    this.stopLaunchInput = undefined;
    const resume = this.pendingResume;
    if (resume) {
      // The core is already running while IndexedDB reads the resume slot.
      this.dolphin?.silenceUntilRestore();
      this.pendingResume = undefined;
      this.restoring = true;
      this.saves = createSessionSaves(
        this.dependencies.window.EJS_emulator,
        this.config.emulatorJs.version,
        this.dependencies,
      );
      this.queueSavesWork(async () => {
        const result = await this.changeSaves(
          {
            type: 'saves-request',
            id: 0,
            action: 'load-state',
            slot: resume.slot,
          },
          resume.savedAt,
        ).catch(() => failedSaves);
        this.restoring = false;
        if (this.savePreparation.signal.aborted || this.exited || this.failed) return;
        if (!result.ok) this.failResume();
        else this.finishStart();
      });
      return;
    }
    this.finishStart();
  };

  private finishStart(): void {
    this.setStatus('');
    this.dependencies.document.body.dataset.playing = 'true';
    this.postEvent('game-started');
    if (this.controlsEnabled && !this.controls) {
      this.controls = createSessionControls(
        this.dependencies.window.EJS_emulator,
        this.config.emulatorJs.version,
        this.dependencies,
        (paused) => {
          this.transport?.setPaused(paused);
          this.postEvent(paused ? 'paused' : 'resumed');
        },
        () => {
          this.postEvent('controls-unavailable');
          if (this.shell) {
            this.disposeShell();
            this.postEvent('shell-unavailable');
          }
        },
        () => {
          if (this.shell) this.postEvent('controls-closed');
        },
      );
      if (this.controls) this.postEvent('controls-ready');
    }
    // The portal's menu pauses through the session controls, so the shell
    // never takes the toolbar's place without them.
    if (this.shellEnabled && !this.shell) {
      this.shell = this.controls
        ? installSessionShell(
            this.dependencies.window.EJS_emulator,
            this.config.emulatorJs.version,
            this.dependencies.document,
            this.dependencies,
            (event) => this.postEvent(event),
            () => this.saves !== null && this.gameSaveExists !== undefined,
            {
              rewind: () => this.transport?.available === true,
              fastForward: () => this.transport?.canSpeed === true,
              setSpeed: (held) => this.transport?.setSpeed(held, 'pad'),
            },
            (source) => this.bindings?.inputs(source),
          )
        : null;
      this.postEvent(this.shell ? 'shell-ready' : 'shell-unavailable');
    }
    if (this.bindingsEnabled && this.shell && !this.bindings) {
      this.bindings = createSessionBindings(
        this.dependencies.window.EJS_emulator,
        this.config.emulatorJs.version,
        (message) => this.post(message),
        this.initialLayout,
        this.dolphin ? dolphinControlLabels : undefined,
      );
    }
    if (this.soundEnabled && !this.sound) {
      this.sound = createSessionSound(
        this.dependencies.window.EJS_emulator,
        this.config.emulatorJs.version,
      );
      // The report doubles as "sound is available": without it the portal
      // offers no volume control.
      if (this.sound)
        this.post({
          type: 'sound',
          ...this.sound.state(),
        });
    }
    // Save states are reached from ROMD's menu, so they follow the shell.
    if (
      (this.savesEnabled || this.transportEnabled) &&
      this.shell &&
      this.gameSaveExists === undefined
    ) {
      this.saves ??= createSessionSaves(
        this.dependencies.window.EJS_emulator,
        this.config.emulatorJs.version,
        this.dependencies,
      );
      // The report doubles as "save states are available".
      if (this.saves && this.savesEnabled) this.queueSavesWork(() => this.reportSaves());
    }
    if (this.transportEnabled && this.shell && !this.transport && this.loaded) {
      this.transport = new SessionTransport(
        this.dependencies.window.EJS_emulator,
        this.loaded.core,
        this.dolphin ? null : this.saves,
        this.dependencies.window,
        (message) => this.post(message),
        this.rewindMode,
      );
    }
  }

  // Keep only operations that can change the running state in this queue.
  // Menu controls must remain responsive while IndexedDB reads or writes.
  private queueDolphinWork(work: () => Promise<void>): Promise<void> {
    const result = this.dolphinWork.then(work);
    this.dolphinWork = result.catch(() => undefined);
    return result;
  }

  private queueSavesWork(work: () => Promise<void>): void {
    this.savesWork = this.savesWork.then(work).catch(() => undefined);
  }

  private states(saveId: string): Promise<StateStorage> {
    this.stateStorage ??= openStateStorage(this.dependencies.window.indexedDB, saveId);
    return this.stateStorage;
  }

  private async handleSavesRequest(message: PlayerSavesRequestMessage): Promise<void> {
    let outcome: SavesOutcome = failedSaves;
    try {
      outcome = await this.changeSaves(message);
    } catch {
      outcome = failedSaves;
    }
    if (this.dolphin && !this.saves) return;
    this.post({
      type: 'saves-result',
      id: message.id,
      ...outcome,
    });
    await this.reportSaves();
  }

  private async backUpGameSave(saveId: string, save: Uint8Array<ArrayBuffer>) {
    const storage = await this.states(saveId);
    await storage.writeBackup({
      savedAt: Date.now(),
      save,
    });
  }

  private async keepGameSave() {
    if (this.dolphin) return;
    if (!this.saves || !this.loaded) throw new Error('Save session has ended');
    const save = this.saves.readGameSave(true);
    if (save) await this.backUpGameSave(this.loaded.saveId, save);
  }

  private async rewindTo(checkpoint: Uint8Array<ArrayBuffer>) {
    if (!this.saves || !this.loaded) throw new Error('Save session has ended');
    const { saveId } = this.loaded;
    await rewindKeepingGameSave(this.saves, checkpoint, (save) =>
      this.backUpGameSave(saveId, save),
    );
  }

  private async restoreState(saves: SessionSaves, state: Uint8Array<ArrayBuffer>): Promise<void> {
    const dolphin = this.dolphin;
    if (dolphin) {
      await this.queueDolphinWork(async () => {
        if (this.saves !== saves) throw new Error('Save session has ended');
        await dolphin.restore(() => saves.loadState(state));
      });
    } else saves.loadState(state);
    this.transport?.reset();
  }

  private async changeSaves(
    message: PlayerSavesRequestMessage,
    savedAt?: number,
  ): Promise<SavesOutcome> {
    const saves = this.saves;
    const loaded = this.loaded;
    if (!saves || !loaded || !this.savesEnabled || this.transport?.browsing) return failedSaves;
    // Dolphin exposes save states, but no Libretro save memory. A stray file
    // in the virtual filesystem must never be treated as a GameCube card.
    if (
      this.dolphin &&
      (message.action === 'export-game-save' ||
        message.action === 'insert-game-save' ||
        message.action === 'restore-game-save')
    )
      return failedSaves;
    if ('slot' in message && message.slot === 'resume' && !loaded.resumeEnabled) return failedSaves;
    const storage = await this.states(loaded.saveId);
    const done = (ok: boolean): SavesOutcome => ({
      ok: ok && this.saves === saves,
    });
    const exported = (bytes: Uint8Array<ArrayBuffer> | null, fileName?: string): SavesOutcome =>
      bytes
        ? {
            ok: true,
            file: new Blob([
              bytes,
            ]),
            ...(fileName && {
              fileName,
            }),
          }
        : failedSaves;
    const stored = (slot: PlayerSavedState['slot']) =>
      slot === 'earlier'
        ? readNativeState(this.dependencies.window.indexedDB, loaded.saveId)
        : storage.read(slot);
    // The pinned Dolphin package has a fixed-size RetroArch container. Avoid
    // allocating a second 64 MiB snapshot solely to validate its size.
    const expectedStateBytes = () =>
      this.dolphin ? DOLPHIN_STATE_BYTES : saves.captureState().byteLength;

    switch (message.action) {
      case 'load-state': {
        const state =
          message.slot === 'earlier'
            ? await stored(message.slot)
            : await storage.read(message.slot, {
                core: loaded.core,
                emulatorJs: this.stateVersion(loaded.core),
                savedAt,
              });
        if (
          !state?.byteLength ||
          this.saves !== saves ||
          ((this.dolphin || savedAt !== undefined) && expectedStateBytes() !== state.byteLength)
        )
          return failedSaves;
        await this.keepGameSave();
        if (this.saves !== saves) return failedSaves;
        await this.restoreState(saves, state);
        return done(true);
      }
      case 'export-state':
        return exported(await stored(message.slot));
      case 'delete-state':
        if (message.slot === 'earlier') return failedSaves;
        await storage.remove(message.slot);
        return done(true);
      case 'save-state': {
        if (message.slot === 'earlier') return failedSaves;
        // The state is the moment of the request. A quick save arrives while
        // the game runs, with no frame held yet: its thumbnail may be a few
        // frames later, or missing.
        const state = saves.captureState();
        if (!state.byteLength || (this.dolphin && state.byteLength !== DOLPHIN_STATE_BYTES))
          return failedSaves;
        await saves.captureFrame();
        await storage.write(message.slot, state, {
          savedAt: Date.now(),
          thumbnail: saves.frame(),
          core: loaded.core,
          emulatorJs: this.stateVersion(loaded.core),
        });
        return done(true);
      }
      case 'import-state': {
        const state = new Uint8Array(await message.file.arrayBuffer());
        // The pinned runtime does not say whether a load took. A state made
        // by this core for this game is the size of the one it would make now.
        if (state.byteLength !== expectedStateBytes() || this.saves !== saves) return failedSaves;
        await this.keepGameSave();
        if (this.saves !== saves) return failedSaves;
        await this.restoreState(saves, state);
        return done(true);
      }
      case 'export-game-save':
        return exported(saves.readGameSave(true), saves.gameSaveName());
      case 'insert-game-save': {
        const save = new Uint8Array(await message.file.arrayBuffer());
        if (this.saves !== saves) return failedSaves;
        await this.keepGameSave();
        if (this.saves !== saves) return failedSaves;
        saves.insertGameSave(save);
        this.transport?.reset();
        return done(true);
      }
      case 'restore-game-save': {
        const backup = await storage.readBackup();
        if (!backup || this.saves !== saves) return failedSaves;
        // Keeping the current save in its place makes a restore undoable.
        await this.keepGameSave();
        if (this.saves !== saves) return failedSaves;
        saves.insertGameSave(backup.save);
        this.transport?.reset();
        return done(true);
      }
    }
  }

  private async reportSaves(flushGameSave = false): Promise<void> {
    const loaded = this.loaded;
    if (!this.saves || !loaded) return;
    const storage = await this.states(loaded.saveId);
    const states: PlayerSavedState[] = (await storage.list())
      .filter((state) => state.slot !== 'resume' || loaded.resumeEnabled)
      .map(({ slot, savedAt, thumbnail }) => ({
        slot: slot as PlayerSavedState['slot'],
        savedAt,
        ...(thumbnail && {
          thumbnail: new Blob(
            [
              thumbnail,
            ],
            {
              type: 'image/png',
            },
          ),
        }),
      }));
    if (await hasNativeState(this.dependencies.window.indexedDB, loaded.saveId))
      states.push({
        slot: 'earlier',
        savedAt: null,
      });
    const backup = this.dolphin ? null : await storage.readBackup();
    if (this.saves) {
      const exists = !this.dolphin && this.saves.readGameSave(flushGameSave) !== null;
      this.gameSaveExists = exists;
      this.post({
        type: 'saves',
        states,
        gameSave: {
          exists,
          backupSavedAt: backup?.savedAt ?? null,
        },
      });
    }
  }

  private closeSaves(): void {
    this.dolphin?.beginShutdown();
    this.saves = null;
    this.gameSaveExists = undefined;
    void this.stateStorage?.then((storage) => storage.close()).catch(() => undefined);
    this.stateStorage = null;
  }

  private readonly handleSaveUpdated = (save?: unknown): void => {
    if (this.dolphin || !this.ready || this.failed || this.exited) {
      return;
    }
    this.postEvent('save-updated');
    if (
      this.gameSaveExists !== undefined &&
      (save === null || ArrayBuffer.isView(save)) &&
      (save !== null) !== this.gameSaveExists
    )
      this.queueSavesWork(() => this.reportSaves());
  };

  private readonly handleEmulatorExit = (): void => {
    this.clearLoadingTimers();
    this.savePreparation.abort();
    this.sound = null;
    this.closeSaves();
    this.disposeShell();
    this.disposeGamepads?.();
    this.disposeGamepads = null;
    this.controls?.dispose();
    this.controls = null;
    if (!this.ready || this.failed || this.exited) {
      return;
    }
    const emulator = this.dependencies.window.EJS_emulator;
    this.shutdownAdapter.observeExit(isEmulatorJsApi(emulator) ? emulator : undefined);
  };

  private disposeShell(): void {
    this.stopLaunchInput?.();
    this.stopLaunchInput = undefined;
    this.bindings?.dispose();
    this.bindings = null;
    this.transport?.dispose();
    this.transport = null;
    this.shell?.dispose();
    this.shell = null;
  }

  private failLoading(code: string, message: string): void {
    this.disposeShell();
    this.disposeGamepads?.();
    this.disposeGamepads = null;
    this.controls?.dispose();
    this.controls = null;
    if (this.failed || this.exited) {
      return;
    }
    this.failed = true;
    if (this.dolphin) this.closeSaves();
    this.dolphin?.dispose();
    this.clearLoadingTimers();
    this.removeLoader();
    this.revokeRomUrl();
    this.setStatus(message);
    this.sendError(code, message);
  }

  private finishExit(): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    this.dolphin?.dispose();
    this.clearLoadingTimers();
    this.removeLoader();
    this.revokeRomUrl();
    this.postEvent('exit');
  }

  private clearLoadingTimers(): void {
    this.clearAssetTimer();
    if (this.coreTimer !== undefined) {
      this.dependencies.clearTimeout(this.coreTimer);
      this.coreTimer = undefined;
    }
  }

  private clearAssetTimer(): void {
    if (this.assetTimer !== undefined) {
      this.dependencies.clearTimeout(this.assetTimer);
      this.assetTimer = undefined;
    }
  }

  private removeLoader(): void {
    this.loader?.remove();
    this.loader = undefined;
  }

  private revokeRomUrl(): void {
    if (this.romUrl) {
      this.dependencies.revokeObjectURL(this.romUrl);
      this.romUrl = undefined;
    }
  }

  private setStatus(message: string): void {
    const status = this.dependencies.document.querySelector<HTMLElement>('#status');
    if (status) {
      status.textContent = message;
      status.hidden = !message;
    }
  }

  private postEvent(event: Exclude<PlayerEventMessage['event'], 'error'>): void {
    this.post({
      type: 'event',
      event,
    });
  }

  private sendError(code: string, message: string): void {
    this.post({
      type: 'event',
      event: 'error',
      code,
      message,
    } satisfies PlayerErrorEventMessage);
  }

  private post(message: PlayerToParentMessage): void {
    this.port?.postMessage(message);
  }
}

type SavesOutcome = Omit<PlayerSavesResultMessage, 'type' | 'id'>;
const failedSaves: SavesOutcome = {
  ok: false,
};

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The EmulatorJS runtime failed to load.';
}

function isEmulatorJsApi(value: unknown): value is EmulatorJsApi {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  try {
    const candidate = value as Record<string, unknown>;
    return typeof candidate.on === 'function' && typeof candidate.callEvent === 'function';
  } catch {
    return false;
  }
}
