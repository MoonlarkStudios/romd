import type { LaunchNavigation, PlayerLoadMessage } from '@romd/player-protocol';
import { watchLaunchInput } from './launchPad';

const startupTimeoutMs = 180_000;

interface ShipWebModule {
  canvas: HTMLCanvasElement;
  romSetupUI: {
    show: (setup: { onRomChosen: (file: Blob) => void }) => void;
    setProgress: (fraction: number, label: string) => void;
    showError: (message: string) => void;
    hide: () => void;
  };
  onRuntimeInitialized: () => void;
  onAbort: () => void;
  romdStorageError: () => void;
}

// ShipWeb's pinned classic script exposes its Module and queued IDBFS flush here.
type ShipWebWindow = Window & {
  Module?: ShipWebModule;
  shipSaveData?: (onSaved: (error?: unknown) => void) => void;
};

export interface ShipWebSession {
  shutdown(): void;
  dispose(): void;
}

export function startShipWeb(
  message: PlayerLoadMessage,
  window: ShipWebWindow,
  document: Document,
  events: {
    ready: () => void;
    navigate?: (event: LaunchNavigation) => void;
    started: () => void;
    exit: () => void;
    fail: (code: string, message: string) => void;
  },
): ShipWebSession {
  const host = document.querySelector('#game');
  if (!host) throw new Error('The browser player is missing its game surface.');
  const status = document.querySelector('#status');
  const showStatus = (text: string) => {
    if (status) status.textContent = text;
  };
  const startButton = document.createElement('button');
  startButton.className = 'shipweb-start';
  startButton.textContent = 'Start game';
  host.replaceChildren(startButton);
  const stopLaunchInput = watchLaunchInput(startButton, window, events.navigate);
  showStatus('');

  let stopped = false;
  let started = false;
  let timer: number | undefined;
  let releaseLock: (() => void) | undefined;
  const script = document.createElement('script');
  const canvas = document.createElement('canvas');
  canvas.id = 'canvas';
  canvas.className = 'shipweb-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', message.displayName);
  canvas.addEventListener('pointerdown', () => canvas.focus());
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('webglcontextlost', () => {
    fail('shipweb-runtime-failed', 'Ship of Harkinian lost its graphics context.');
  });

  function fail(code: string, text: string) {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    events.fail(code, text);
  }

  function loadRuntime() {
    scopeShipWebStorage(window.indexedDB, message.saveId);
    window.Module = {
      canvas,
      romSetupUI: {
        show: ({ onRomChosen }) => {
          if (!stopped) onRomChosen(message.rom);
        },
        setProgress: (_fraction, label) => showStatus(label),
        showError: (text) => fail('shipweb-extraction-failed', text),
        hide: () => showStatus('Starting Ship of Harkinian…'),
      },
      onRuntimeInitialized: () => {
        // Emscripten calls this immediately before invoking the game entry point.
        window.requestAnimationFrame(() => {
          if (stopped) return;
          started = true;
          window.clearTimeout(timer);
          showStatus('');
          document.body.dataset.playing = 'true';
          canvas.focus();
          events.started();
        });
      },
      onAbort: () => fail('shipweb-runtime-failed', 'Ship of Harkinian stopped unexpectedly.'),
      romdStorageError: () =>
        fail('save-storage-failed', 'Ship of Harkinian could not open browser storage.'),
    };
    script.src = '/shipweb/soh.js';
    script.addEventListener('error', () =>
      fail('shipweb-assets-failed', 'The staged ShipWeb runtime could not be loaded.'),
    );
    document.head.appendChild(script);
  }

  startButton.addEventListener(
    'click',
    () => {
      stopLaunchInput();
      host.replaceChildren(canvas);
      canvas.focus();
      showStatus('Preparing Ship of Harkinian…');
      timer = window.setTimeout(() => {
        fail('shipweb-load-timeout', 'Ship of Harkinian did not start in time.');
      }, startupTimeoutMs);
      // IDBFS syncs a whole mount. Avoid concurrent writers for the same save slot.
      const locks = window.navigator.locks;
      if (!locks) {
        fail('save-storage-failed', 'This browser cannot lock Ship of Harkinian saves.');
        return;
      }
      void locks
        .request(
          `romd-shipweb-${message.saveId}`,
          {
            ifAvailable: true,
          },
          async (lock) => {
            if (stopped) return;
            if (!lock) {
              fail(
                'save-storage-busy',
                'This Ship of Harkinian save is already open in another player.',
              );
              return;
            }
            const untilDisposed = new Promise<void>((resolve) => {
              releaseLock = resolve;
            });
            loadRuntime();
            await untilDisposed;
          },
        )
        .catch(() =>
          fail('save-storage-failed', 'Ship of Harkinian could not open browser storage.'),
        );
    },
    {
      once: true,
    },
  );

  events.ready();
  return {
    shutdown() {
      if (stopped) return;
      stopped = true;
      stopLaunchInput();
      window.clearTimeout(timer);
      if (!started) {
        events.exit();
        return;
      }
      const flush = window.shipSaveData;
      const reportFailure = () =>
        events.fail('shutdown-failed', 'Ship of Harkinian could not save to browser storage.');
      if (!flush) {
        reportFailure();
        return;
      }
      try {
        flush((error) => {
          if (error) reportFailure();
          else events.exit();
        });
      } catch {
        reportFailure();
      }
    },
    dispose() {
      stopped = true;
      stopLaunchInput();
      window.clearTimeout(timer);
      script.remove();
      releaseLock?.();
    },
  };
}

export function scopeShipWebStorage(factory: IDBFactory, saveId: string): void {
  const open = factory.open.bind(factory);
  const scopedName = (name: string) => {
    // In the pinned ShipWeb build, IDBFS uses each mountpoint as its database name.
    if (name === '/data') return `romd-shipweb-data-${saveId}`;
    if (name === '/assets') return `romd-shipweb-assets-${saveId}`;
    return name;
  };
  factory.open = (name, version) => open(scopedName(name), version);
}
