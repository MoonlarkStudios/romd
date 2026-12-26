import { Badge, Box, Button, Group, Modal, Popover, Stack, Text } from '@mantine/core';
import romdLogo from '@romd/foundation/brand/romd-lockup-horizontal-dark.svg';
import {
  DOLPHIN_CORE,
  type LaunchNavigation,
  launchNavigationKey,
  type PlayerBindingsMessage,
  type PlayerEventName,
  type PlayerTransportMessage,
  type ResumePoint,
  SHIPWEB_RUNTIME,
  type TimelineMoment,
} from '@romd/player-protocol';
import {
  IconArrowLeft,
  IconDeviceGamepad2,
  IconPlayerPause,
  IconPlayerPlayFilled,
  IconPlayerTrackNextFilled,
  IconPower,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Link,
  type Location,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { FirmwarePicker } from '../components/player/FirmwarePicker';
import { FaceButtonGlyph } from '../components/player/PadGlyphs';
import { PlayerCase } from '../components/player/PlayerCase';
import {
  PlayerMenu,
  type PlayerMenuItem,
  type PlayerSaves,
  type PlayerSound,
} from '../components/player/PlayerMenu';
import { PlayerMenuHint, PlayerShortcuts } from '../components/player/PlayerShortcuts';
import { PlayerTimeline } from '../components/player/PlayerTimeline';
import { PlayerTopBar } from '../components/player/PlayerTopBar';
import { useIdleChrome } from '../components/player/useIdleChrome';
import {
  type MenuPadInput,
  selectMenuFocus,
  stepMenuFocus,
  useForegroundGamepad,
} from '../components/player/useMenuGamepad';
import { useStageFullscreen } from '../components/player/useStageFullscreen';
import { useWakeLock } from '../components/player/useWakeLock';
import { StatusState } from '../components/status/StatusState';
import { useAuth } from '../contexts/AuthContext';
import { type ControlChange, editorBindings } from '../controls/editor';
import { shortcutKey } from '../controls/emulatorjs/actions';
import { readGamepads } from '../controls/gamepads';
import {
  acceptLegacy,
  type ControlProfile,
  type ControlSelection,
  controlAccount,
  controlProfile,
  editControls,
  inheritControls,
  playbackLayout,
  readControls,
  saveControls,
} from '../controls/profiles';
import { issueReleaseManifest, useTitleDetail } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { putPlaySessionSnapshot } from '../hooks/usePlayActivity';
import {
  browserFirmwareRequest,
  type FirmwareRequest,
  type FirmwareSource,
} from '../services/browserFirmware';
import { type VerifiedGame, verifyBrowserMedia } from '../services/browserMedia';
import { createBrowserPlayActivity } from '../services/browserPlayActivity';
import {
  type BrowserPlaybackCandidate,
  getBrowserPlaybackFileName,
  getBrowserPlaybackGameName,
  getBrowserPlaybackPreflight,
  getBrowserPlaybackSupport,
  getPlaybackGraphicsError,
} from '../services/browserPlayback';
import { rememberSave, requestedResume } from '../services/browserResume';
import { createBrowserSaveId } from '../services/browserSaveIdentity';
import {
  getDownloadVerificationUnavailableReason,
  revokeVerifiedDownload,
  type VerifiedDownload,
} from '../services/downloadVerification';
import { confirmExitSave } from '../services/exitSave';
import { checkPlaybackManifest, requestPlaybackMetadata } from '../services/playbackMetadata';
import {
  createPlayerBridge,
  fetchPlayerCapability,
  type PlayerBridge,
  type PlayerCapability,
  playerDocumentUrl,
} from '../services/playerBridge';
import { getShipWebPlaybackSupport } from '../services/shipWebPlayback';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { formatBytes } from '../utils/format';
import classes from './BrowserPlayer.module.css';

type PlayerStatus =
  | {
      status: 'idle';
    }
  | {
      status: 'discovering-player';
    }
  | {
      status: 'requesting-manifest';
    }
  | {
      status: 'verifying';
      fileNumber?: number;
      candidate: BrowserPlaybackCandidate;
    }
  | {
      status: 'loading-emulator';
      candidate: BrowserPlaybackCandidate;
      fileName: string;
    }
  | {
      status: 'awaiting-start';
      candidate: BrowserPlaybackCandidate;
      fileName: string;
    }
  | {
      status: 'playing';
      candidate: BrowserPlaybackCandidate;
      fileName: string;
    }
  | {
      status: 'stopped';
    }
  | {
      status: 'failed';
      message: string;
    };

interface PlayerSession {
  capability: PlayerCapability;
  candidate: BrowserPlaybackCandidate;
  displayName: string;
  file: VerifiedGame;
  firmware?: {
    request: FirmwareRequest;
    choice:
      | FirmwareSource
      | {
          source: 'pending';
          manual: boolean;
        };
  };
  fileName: string;
  saveId: string;
  resume?: ResumePoint;
  release: ConsumerTitleDetail['releases'][number];
  profile: ControlProfile;
  previousSaveId?: string;
}

export function BrowserPlayer() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const [searchParams] = useSearchParams();
  const shipWeb = searchParams.get('runtime') === SHIPWEB_RUNTIME;
  if (isLoading)
    return (
      <StatusState
        kind="loading"
        label="Loading your account…"
      />
    );
  if (!isAuthenticated || !user?.id)
    return (
      <StatusState
        kind="error"
        message="Sign in to use your browser saves."
      />
    );
  return (
    <AccountBrowserPlayer
      key={JSON.stringify([
        user.id,
        shipWeb,
      ])}
      userId={user.id}
      shipWeb={shipWeb}
    />
  );
}

function AccountBrowserPlayer({ userId, shipWeb }: { userId: string; shipWeb: boolean }) {
  const { titleId, releaseId } = useParams();
  const navigate = useNavigate();
  const { state: navigationState } = useLocation();
  const titleQuery = useTitleDetail(titleId, {
    playbackAccountId: userId,
  });
  const title = titleQuery.data;
  useDocumentTitle(title?.name);
  const release = title?.releases.find((candidate) => candidate.id === releaseId) ?? null;
  const abortRef = useRef<AbortController | null>(null);
  const verifiedFileRef = useRef<VerifiedDownload | null>(null);
  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);
  const playerBridgeRef = useRef<PlayerBridge | null>(null);
  const shutdownPromiseRef = useRef<Promise<boolean> | null>(null);
  const romdShutdownRef = useRef(false);
  const navigationShutdownRef = useRef(false);
  const cache = useQueryClient();
  const [playActivity] = useState(() =>
    createBrowserPlayActivity({
      recordSnapshot: async (id, snapshot) => {
        await putPlaySessionSnapshot(id, snapshot);
        void cache.invalidateQueries({
          queryKey: [
            'consumer',
            'playActivity',
          ],
        });
      },
      utcNow: () => new Date().toISOString(),
      monotonicNow: () => performance.now(),
      createSessionId: () => crypto.randomUUID(),
    }),
  );
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>({
    status: 'idle',
  });
  const [controlsAvailable, setControlsAvailable] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  // The session shell: ROMD's own menu, top bar and fullscreen around the game.
  const [shellAvailable, setShellAvailable] = useState(false);
  const [overlay, setOverlay] = useState<'none' | 'menu' | 'controls' | 'timeline'>('none');
  const [transport, setTransport] = useState<PlayerTransportMessage | null>(null);
  const [moments, setMoments] = useState<TimelineMoment[]>([]);
  const [timelineBusy, setTimelineBusy] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const finishPending = useRef(false);
  // Where a cancelled rewind goes back to, and whether the last finish was one.
  const timelineFromMenu = useRef(false);
  const timelineCancelled = useRef(false);
  const [menuFocus, setMenuFocus] = useState<PlayerMenuItem>('resume');
  const [topBarHeld, setTopBarHeld] = useState(false);
  const [sharedShortcuts, setSharedShortcuts] = useState<ControlSelection | null>(null);
  const [selection, setSelection] = useState<ControlSelection | null>(null);
  const [bindings, setBindings] = useState<PlayerBindingsMessage | null>(null);
  const [sound, setSound] = useState<PlayerSound | null>(null);
  const [saves, setSaves] = useState<PlayerSaves | null>(null);
  const [stageNotice, setStageNotice] = useState<{
    text: string;
    at: number;
  } | null>(null);
  // The controller's shortcut layer is open: Select is held in the player.
  const [shortcutsShown, setShortcutsShown] = useState(false);
  const [shortcutFired, setShortcutFired] = useState<{
    event: PlayerEventName;
    at: number;
  } | null>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const leaveIntentRef = useRef<{
    resume: boolean;
  } | null>(null);
  const [canCheckpoint, setCanCheckpoint] = useState(false);
  const [savingExit, setSavingExit] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const checkpointButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saveError) checkpointButton.current?.focus();
  }, [
    saveError,
  ]);
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const leaveActionsRef = useRef<HTMLDivElement | null>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const [playerSession, setPlayerSession] = useState<PlayerSession | null>(null);

  const shellActive = shellAvailable && controlsAvailable && playerStatus.status === 'playing';
  const shellMode =
    overlay === 'controls' && !showLeaveDialog
      ? 'panel'
      : overlay === 'menu' || overlay === 'timeline' || showLeaveDialog
        ? 'menu'
        : 'play';
  const chrome = useIdleChrome(shellActive, topBarHeld || shellMode !== 'play');
  // The player drops its shortcut layer without a word once the game loses the pad.
  useEffect(() => {
    if (shellMode !== 'play') setShortcutsShown(false);
  }, [
    shellMode,
  ]);
  const bumpChrome = chrome.bump;
  const cursorHidden = shellActive && !chrome.visible;
  useEffect(() => {
    if (!transport?.speeding) return;
    const release = () =>
      playerBridgeRef.current?.transport({
        type: 'fast-forward',
        held: false,
      });
    window.addEventListener('blur', release);
    return () => window.removeEventListener('blur', release);
  }, [
    transport?.speeding,
  ]);
  useWakeLock(shellActive && !isPaused);
  useEffect(() => {
    if (shellActive) playerBridgeRef.current?.setShell(shellMode, cursorHidden);
  }, [
    shellActive,
    shellMode,
    cursorHidden,
  ]);

  const openMenu = (focus: PlayerMenuItem) => {
    if (!shellActive || overlay === 'timeline' || showLeaveDialog || isLeaving) return;
    playerBridgeRef.current?.control(overlay === 'controls' ? 'close-controls' : 'pause');
    setMenuFocus(focus);
    setOverlay('menu');
  };
  const resumeGame = () => {
    playerBridgeRef.current?.control('resume');
    setOverlay('none');
    bumpChrome();
    playerFrameRef.current?.focus();
  };
  const openControls = () => {
    playerBridgeRef.current?.control('open-controls');
    setOverlay('controls');
    playerFrameRef.current?.focus();
  };
  const openTimeline = () => {
    if (
      shellActive &&
      transport?.rewind &&
      !showLeaveDialog &&
      !isLeaving &&
      (overlay === 'menu' || overlay === 'none')
    ) {
      timelineFromMenu.current = overlay === 'menu';
      playerBridgeRef.current?.transport({
        type: 'open-timeline',
      });
    }
  };
  const finishTimeline = (index: number | null) => {
    if (finishPending.current || overlay !== 'timeline') return;
    finishPending.current = true;
    timelineCancelled.current = index === null;
    setTimelineError(null);
    setTimelineBusy(true);
    playerBridgeRef.current?.transport({
      type: 'finish-timeline',
      index,
    });
  };
  // Esc, Home or Select with the top face button: open the menu, or step back to it.
  const handleMenuRequested = () => {
    if (showLeaveDialog) return;
    if (overlay === 'timeline') finishTimeline(null);
    else if (overlay === 'menu') resumeGame();
    else openMenu(overlay === 'controls' ? 'controls' : 'resume');
  };
  // Quick save and load, asked for with a controller shortcut while playing.
  // The game keeps running, so a short notice is the only sign it happened.
  const quickState = (action: 'save-state' | 'load-state') => {
    if (overlay !== 'none' || showLeaveDialog || !saves) return;
    const say = (text: string) =>
      setStageNotice({
        text,
        at: Date.now(),
      });
    if (action === 'load-state' && !saves.states.some((state) => state.slot === 'quick')) {
      say('No quick save yet');
      return;
    }
    void playerBridgeRef.current
      ?.requestSaves({
        action,
        slot: 'quick',
      })
      .then(({ ok }) =>
        say(
          action === 'save-state'
            ? ok
              ? 'Quick saved'
              : "Couldn't quick save"
            : ok
              ? 'Quick save loaded'
              : "Couldn't load the quick save",
        ),
      );
  };
  const shellEvents = {
    menuRequested: handleMenuRequested,
    openTimeline,
    closeTimeline: () => {
      if (overlay !== 'timeline') return;
      finishPending.current = false;
      setTimelineBusy(false);
      setTimelineError(null);
      setMoments([]);
      if (showLeaveDialog) {
        setOverlay('none');
        if (leaveIntentRef.current) leaveIntentRef.current.resume = true;
      } else if (timelineCancelled.current && timelineFromMenu.current) {
        // Still paused: the menu the player came from takes over again.
        setMenuFocus('rewind');
        setOverlay('menu');
      } else resumeGame();
    },
    failTimeline: () => {
      finishPending.current = false;
      setTimelineBusy(false);
      if (overlay === 'timeline')
        setTimelineError("Couldn't back up your game save. Nothing was changed.");
      else
        setStageNotice({
          text: 'Nothing to rewind to yet',
          at: Date.now(),
        });
    },
    quickSave: () => quickState('save-state'),
    quickLoad: () => quickState('load-state'),
  };
  const shellEventsRef = useRef(shellEvents);
  useEffect(() => {
    shellEventsRef.current = shellEvents;
  });
  useEffect(() => {
    if (!stageNotice) return;
    const timer = setTimeout(() => setStageNotice(null), 1800);
    return () => clearTimeout(timer);
  }, [
    stageNotice,
  ]);
  // Browser Back and the fallback player can open this dialog without ROMD's pause menu.
  const leaveActive = showLeaveDialog && !isLeaving && !savingExit;
  useForegroundGamepad(leaveActive, (input) => {
    if (input === 'left' || input === 'up') stepMenuFocus(leaveActionsRef.current, -1);
    if (input === 'right' || input === 'down') stepMenuFocus(leaveActionsRef.current, 1);
    if (input === 'select') selectMenuFocus(leaveActionsRef.current);
    if (input === 'back') keepPlaying();
  });
  // Where Esc leaves fullscreen (Firefox, Safari), land in the menu instead.
  const fullscreen = useStageFullscreen(stage, () => openMenu('fullscreen'));

  const clearVerifiedFile = useCallback(() => {
    if (verifiedFileRef.current) {
      revokeVerifiedDownload(verifiedFileRef.current);
      verifiedFileRef.current = null;
    }
  }, []);

  const replaceVerifiedFile = useCallback(
    (file: VerifiedDownload) => {
      clearVerifiedFile();
      verifiedFileRef.current = file;
    },
    [
      clearVerifiedFile,
    ],
  );

  const stopPlayback = useCallback((): Promise<boolean> => {
    if (shutdownPromiseRef.current) {
      return shutdownPromiseRef.current;
    }

    setIsLeaving(true);
    romdShutdownRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    const bridge = playerBridgeRef.current;
    playerBridgeRef.current = null;
    const shutdown = (async () => {
      if (bridge) {
        try {
          await bridge.shutdown();
        } catch (error) {
          clearVerifiedFile();
          setPlayerSession(null);
          setPlayerStatus({
            status: 'failed',
            message:
              error instanceof Error ? error.message : 'Browser saves could not be persisted.',
          });
          setIsLeaving(false);
          return false;
        }
      }
      clearVerifiedFile();
      setPlayerSession(null);
      setPlayerStatus({
        status: 'stopped',
      });
      return true;
    })();
    shutdownPromiseRef.current = shutdown;
    const clearShutdown = () => {
      if (shutdownPromiseRef.current === shutdown) {
        shutdownPromiseRef.current = null;
      }
    };
    void shutdown.then(clearShutdown, clearShutdown);
    return shutdown;
  }, [
    clearVerifiedFile,
  ]);

  const navigationBlocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: Location; nextLocation: Location }) =>
        playerSession !== null &&
        `${currentLocation.pathname}${currentLocation.search}${currentLocation.hash}` !==
          `${nextLocation.pathname}${nextLocation.search}${nextLocation.hash}`,
      [
        playerSession,
      ],
    ),
  );

  const requestLeave = useCallback(() => {
    if (leaveIntentRef.current) {
      return;
    }
    const resume = controlsAvailable && !isPaused;
    leaveIntentRef.current = {
      resume,
    };
    if (resume) playerBridgeRef.current?.control('pause');
    setSaveError(false);
    setShowLeaveDialog(true);
  }, [
    controlsAvailable,
    isPaused,
  ]);

  useEffect(() => {
    if (navigationBlocker.state !== 'blocked') {
      navigationShutdownRef.current = false;
      return;
    }
    if (navigationShutdownRef.current) {
      return;
    }

    if (playerStatus.status === 'playing' && playActivity.isActive && !romdShutdownRef.current) {
      requestLeave();
      return;
    }

    navigationShutdownRef.current = true;
    const proceed = navigationBlocker.proceed;
    const reset = navigationBlocker.reset;
    void stopPlayback().then((stopped) => {
      if (stopped) proceed();
      else reset();
    });
  }, [
    navigationBlocker,
    playActivity,
    playerStatus.status,
    requestLeave,
    stopPlayback,
  ]);

  const preparePlayer = useCallback((session: PlayerSession) => {
    setPlayerSession(session);
    setPlayerStatus({
      status: 'loading-emulator',
      candidate: session.candidate,
      fileName: session.fileName,
    });
  }, []);

  const startPlayback = useCallback(
    async (intent?: 'retry') => {
      if (!title || !release) {
        return;
      }

      abortRef.current?.abort();
      const abortController = new AbortController();
      abortRef.current = abortController;
      romdShutdownRef.current = false;
      playActivity.interrupt();
      setControlsAvailable(false);
      setShellAvailable(false);
      setSelection(null);
      setSharedShortcuts(null);
      setBindings(null);
      setSound(null);
      setTransport(null);
      setMoments([]);
      finishPending.current = false;
      setTimelineBusy(false);
      setTimelineError(null);
      setSaves(null);
      setCanCheckpoint(false);
      setShortcutsShown(false);
      setOverlay('none');
      setIsPaused(false);
      clearVerifiedFile();
      playerBridgeRef.current?.dispose();
      playerBridgeRef.current = null;
      setPlayerSession(null);

      const verificationUnavailableReason = getDownloadVerificationUnavailableReason();
      if (verificationUnavailableReason) {
        setPlayerStatus({
          status: 'failed',
          message: verificationUnavailableReason,
        });
        return;
      }

      let preflight = getBrowserPlaybackPreflight(title, release);
      if (preflight.status === 'download-only') {
        setPlayerStatus({
          status: 'failed',
          message: preflight.reason,
        });
        return;
      }

      setPlayerStatus({
        status: 'discovering-player',
      });

      try {
        const capabilityResult = await requestPlaybackMetadata(
          abortController.signal,
          fetchPlayerCapability,
        );
        if (abortController.signal.aborted) {
          return;
        }
        if (capabilityResult.status === 'unavailable') {
          setPlayerStatus({
            status: 'failed',
            message: capabilityResult.reason,
          });
          return;
        }

        const capability = capabilityResult.capability;
        preflight = getBrowserPlaybackPreflight(title, release, capability);
        if (shipWeb && !capability.shipWeb) {
          setPlayerStatus({
            status: 'failed',
            message: 'Ship of Harkinian is unavailable on this browser player.',
          });
          return;
        }
        if (!shipWeb && preflight.status === 'download-only') {
          setPlayerStatus({
            status: 'failed',
            message: preflight.reason,
          });
          return;
        }

        if (!shipWeb) {
          const message = await getPlaybackGraphicsError(title.system.key, abortController.signal);
          if (abortController.signal.aborted) return;
          if (message) {
            setPlayerStatus({
              status: 'failed',
              message,
            });
            return;
          }
        }

        setPlayerStatus({
          status: 'requesting-manifest',
        });
        // Grants belong only to this launch, including any expired-track renewal.
        const issue = async (releaseId: string) => {
          const grant = await requestPlaybackMetadata(abortController.signal, (signal) =>
            issueReleaseManifest({
              accountId: userId,
              releaseId,
              signal,
            }),
          );
          checkPlaybackManifest(title, release.id, grant);
          return grant;
        };
        const manifest = await issue(release.id);
        if (abortController.signal.aborted) {
          return;
        }

        const support = shipWeb
          ? getShipWebPlaybackSupport(title, release, manifest)
          : getBrowserPlaybackSupport(title, release, manifest, capability);
        if (support.status === 'unsupported') {
          setPlayerStatus({
            status: 'failed',
            message: support.reason,
          });
          return;
        }

        setPlayerStatus({
          status: 'verifying',
          candidate: support.candidate,
        });

        const account = await controlAccount(manifest.serverInstanceId, userId);
        if (abortController.signal.aborted) return;
        const verification = await verifyBrowserMedia(support.candidate, abortController.signal, {
          account,
          renewal: {
            manifest,
            issue,
          },
          onFile: (fileNumber) => {
            if (!abortController.signal.aborted)
              setPlayerStatus({
                status: 'verifying',
                candidate: support.candidate,
                fileNumber,
              });
          },
        });
        if (abortController.signal.aborted) {
          if (verification.status === 'verified') revokeVerifiedDownload(verification.file);
          return;
        }

        if (verification.status !== 'verified') {
          setPlayerStatus({
            status: 'failed',
            message: verification.failure.message,
          });
          return;
        }

        let resume: ResumePoint | undefined;
        let saveId: string;
        let previousSaveId: string | undefined;
        let request: FirmwareRequest | undefined;
        try {
          saveId = await createBrowserSaveId(
            manifest.serverInstanceId,
            userId,
            verification.file.contentSha256,
          );
          if (verification.file.previousContentSha256) {
            previousSaveId = await createBrowserSaveId(
              manifest.serverInstanceId,
              userId,
              verification.file.previousContentSha256,
            );
          }
          request = await browserFirmwareRequest(
            support.candidate.core,
            manifest.serverInstanceId,
            userId,
            support.candidate.disc?.system,
            release.regions,
          );
          if (!shipWeb) resume = requestedResume(navigationState, release.id, saveId);
        } catch (error) {
          revokeVerifiedDownload(verification.file);
          throw error;
        }
        if (abortController.signal.aborted) {
          revokeVerifiedDownload(verification.file);
          return;
        }
        replaceVerifiedFile(verification.file);
        preparePlayer({
          capability,
          candidate: support.candidate,
          displayName: getBrowserPlaybackGameName(title, release),
          file: verification.file,
          fileName: getBrowserPlaybackFileName(verification.file),
          saveId,
          resume,
          release,
          profile: controlProfile(account, title.system.key, {
            id: saveId,
            name: getBrowserPlaybackGameName(title, release),
          }),
          previousSaveId,
          firmware: request
            ? {
                request,
                choice: {
                  source: 'pending',
                  manual: intent === 'retry',
                },
              }
            : undefined,
        });
      } catch (error) {
        if (abortController.signal.aborted) {
          return;
        }

        setPlayerStatus({
          status: 'failed',
          message: error instanceof Error ? error.message : 'Browser playback failed to start.',
        });
      } finally {
        if (abortRef.current === abortController) {
          abortRef.current = null;
        }
      }
    },
    [
      clearVerifiedFile,
      navigationState,
      playActivity,
      preparePlayer,
      release,
      replaceVerifiedFile,
      shipWeb,
      title,
      userId,
    ],
  );

  // Auto-start once the selected version resolves. Keyed on the release id (not on
  // `startPlayback`) so React StrictMode's remount re-triggers a fresh run instead
  // of getting stuck on an aborted first attempt, and so a flipping mutation
  // identity doesn't restart playback mid-flight.
  const startPlaybackRef = useRef(startPlayback);
  useEffect(() => {
    startPlaybackRef.current = startPlayback;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally keyed on release id only
  useEffect(() => {
    if (!release) {
      return;
    }

    void startPlaybackRef.current();
    return () => abortRef.current?.abort();
  }, [
    release?.id,
  ]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      // Unmount cannot await a save acknowledgement; normal exits await
      // stopPlayback. Account replacement must still discard the old frame.
      void playerBridgeRef.current?.shutdown().catch(() => undefined);
      playerBridgeRef.current = null;
      clearVerifiedFile();
    },
    [
      clearVerifiedFile,
    ],
  );

  const handleFrameNavigation = useEffectEvent((input: LaunchNavigation) => {
    if (launchActive && isReady && document.activeElement === playerFrameRef.current)
      navigateLaunch(input);
  });

  useEffect(() => {
    const frame = playerFrameRef.current;
    if (!frame || !playerSession) {
      return;
    }

    let active = true;
    const controls = readControls(playerSession.profile);
    const shortcuts = readControls(controlProfile(playerSession.profile.account, shortcutKey));
    let receivedLayout = false;
    const bridge = createPlayerBridge(
      frame,
      playerSession.capability,
      {
        core: playerSession.candidate.core,
        displayName: playerSession.displayName,
        verifiedFile: playerSession.file,
        ...(playerSession.file.disc
          ? {
              disc: {
                ...playerSession.file.disc,
                ...(playerSession.previousSaveId
                  ? {
                      previousSaveId: playerSession.previousSaveId,
                    }
                  : {}),
                ...(playerSession.firmware?.choice.source === 'builtin'
                  ? {
                      builtin: true,
                    }
                  : {}),
              },
            }
          : {}),
        ...(playerSession.firmware?.choice.source === 'romd'
          ? {
              verifiedBios: playerSession.firmware.choice.blob,
            }
          : {}),
        saveId: playerSession.saveId,
        ...(playerSession.resume && {
          resume: playerSession.resume,
        }),
        controls: {
          layout: playbackLayout(controls, shortcuts),
          importLegacy: controls.importLegacy,
        },
      },
      (event) => {
        if (!active) return;
        if (event.type === 'transport') {
          setTransport(event);
          return;
        }
        if (event.type === 'timeline') {
          setTimelineError(null);
          setMoments(event.moments);
          setOverlay('timeline');
          return;
        }
        if (event.type === 'saves') {
          const latest = Math.max(0, ...event.states.map((state) => state.savedAt ?? 0));
          rememberSave(
            playerSession.profile.account,
            playerSession.release,
            playerSession.file.contentSha256,
            latest || null,
          );
          setSaves({
            states: event.states,
            gameSave: event.gameSave,
          });
          return;
        }
        if (event.type === 'bindings') {
          if (event.layout && !receivedLayout) {
            receivedLayout = true;
            const selected = acceptLegacy(
              playerSession.profile,
              controls,
              event.imported ? event.layout : undefined,
            );
            setSelection(selected);
            setSharedShortcuts(shortcuts);
            if (event.imported && shortcuts.layout)
              playerBridgeRef.current?.setLayout(playbackLayout(selected, shortcuts));
          }
          setBindings(event);
          return;
        }
        if (event.type === 'sound') {
          setSound({
            volume: event.volume,
            muted: event.muted,
          });
          return;
        }
        if (
          event.event === 'launch-back' ||
          event.event === 'launch-previous' ||
          event.event === 'launch-next'
        )
          return handleFrameNavigation(event.event);
        if (event.event === 'controls-ready') setControlsAvailable(true);
        if (event.event === 'controls-unavailable') setControlsAvailable(false);
        if (event.event === 'shell-ready') setShellAvailable(true);
        if (event.event === 'shell-unavailable') {
          setShellAvailable(false);
          setOverlay('none');
        }
        if (event.event === 'timeline-requested') shellEventsRef.current.openTimeline();
        if (event.event === 'timeline-closed') shellEventsRef.current.closeTimeline();
        if (event.event === 'timeline-failed') shellEventsRef.current.failTimeline();
        if (event.event === 'menu-requested') shellEventsRef.current.menuRequested();
        if (event.event === 'quick-save-requested') shellEventsRef.current.quickSave();
        if (event.event === 'quick-load-requested') shellEventsRef.current.quickLoad();
        if (event.event === 'shortcuts-shown') {
          setShortcutFired(null);
          setShortcutsShown(true);
        }
        if (event.event === 'quick-save-requested' || event.event === 'quick-load-requested')
          setShortcutFired({
            event: event.event,
            at: Date.now(),
          });
        if (event.event === 'shortcuts-hidden') setShortcutsShown(false);
        if (event.event === 'activity') bumpChrome();
        if (event.event === 'controls-closed') {
          setMenuFocus('controls');
          setOverlay((current) => (current === 'controls' ? 'menu' : current));
        }
        if (event.event === 'paused') {
          setIsPaused(true);
          playActivity.pause();
        }
        if (event.event === 'resumed') {
          setIsPaused(false);
          playActivity.resume();
        }
        if (event.event === 'exit') {
          if (playActivity.isActive) {
            void playActivity
              .finish()
              .catch(() => undefined)
              .finally(() => {
                if (active && !romdShutdownRef.current) {
                  navigate(titleId ? `/titles/${titleId}` : '/library', {
                    state: navigationState,
                  });
                }
              });
          } else if (!romdShutdownRef.current) {
            navigate(titleId ? `/titles/${titleId}` : '/library', {
              state: navigationState,
            });
          }
          return;
        }
        if (event.event === 'ready') {
          setPlayerStatus((current) =>
            current.status === 'loading-emulator'
              ? {
                  ...current,
                  status: 'awaiting-start',
                }
              : current,
          );
        }
        if (event.event === 'game-started') {
          if (titleId && releaseId) playActivity.start(titleId, releaseId);
          setPlayerStatus((current) =>
            current.status === 'loading-emulator' || current.status === 'awaiting-start'
              ? {
                  status: 'playing',
                  candidate: current.candidate,
                  fileName: current.fileName,
                }
              : current,
          );
        }
        if (event.event === 'error') {
          // Preserve any already-sent open snapshot as crash/interruption evidence,
          // but allow a subsequent real start to receive a fresh session identity.
          playActivity.interrupt();
          setPlayerStatus({
            status: 'failed',
            message: playerErrorMessage(event.code, event.message),
          });
          playerBridgeRef.current = null;
          setPlayerSession(null);
          clearVerifiedFile();
        }
      },
    );
    playerBridgeRef.current = bridge;
    void bridge.ready
      .then((hello) => {
        if (
          active &&
          playerBridgeRef.current === bridge &&
          hello.features?.includes('session-resume')
        )
          setCanCheckpoint(true);
      })
      .catch((error: unknown) => {
        if (!active || playerBridgeRef.current !== bridge) {
          return;
        }
        playerBridgeRef.current = null;
        setPlayerSession(null);
        clearVerifiedFile();
        setPlayerStatus({
          status: 'failed',
          message:
            error instanceof Error ? error.message : 'The browser player failed to initialize.',
        });
      });

    return () => {
      active = false;
      if (playerBridgeRef.current === bridge) {
        bridge.dispose();
        playerBridgeRef.current = null;
      }
    };
  }, [
    bumpChrome,
    clearVerifiedFile,
    navigate,
    navigationState,
    playActivity,
    playerSession,
    releaseId,
    titleId,
  ]);

  const quitGame = async () => {
    if (playerStatus.status === 'playing' && !isLeaving) {
      requestLeave();
      return;
    }
    if (!(await stopPlayback())) return;
    navigate(titleId ? `/titles/${titleId}` : '/library', {
      state: navigationState,
    });
  };

  const keepPlaying = () => {
    if (isLeaving || savingExit) return;
    const intent = leaveIntentRef.current;
    leaveIntentRef.current = null;
    if (navigationBlocker.state === 'blocked') navigationBlocker.reset();
    setShowLeaveDialog(false);
    if (intent?.resume) playerBridgeRef.current?.control('resume');
    // With ROMD's menu open underneath, focus returns to the menu instead.
    if (overlay === 'none' || overlay === 'controls') playerFrameRef.current?.focus();
  };

  const confirmLeave = async (checkpoint = false) => {
    if (!leaveIntentRef.current || isLeaving || savingExit) return;
    const requestedAt = Date.now();
    const seconds = playActivity.activeSeconds;
    if (checkpoint) {
      const bridge = playerBridgeRef.current;
      if (!bridge || !playerSession) return;
      setSavingExit(true);
      setSaveError(false);
      const result = await bridge
        .requestSaves({
          action: 'save-state',
          slot: 'resume',
        })
        .catch(() => ({
          ok: false,
        }));
      setSavingExit(false);
      if (playerBridgeRef.current !== bridge) return;
      if (
        !result.ok ||
        !rememberSave(
          playerSession.profile.account,
          playerSession.release,
          playerSession.file.contentSha256,
          Date.now(),
        )
      ) {
        setSaveError(true);
        return;
      }
    }
    const proceed = navigationBlocker.state === 'blocked' ? navigationBlocker.proceed : null;
    navigationShutdownRef.current = true;
    if (!(await stopPlayback())) {
      leaveIntentRef.current = null;
      setShowLeaveDialog(false);
      if (navigationBlocker.state === 'blocked') navigationBlocker.reset();
      return;
    }
    if (checkpoint && playerSession)
      confirmExitSave(cache, playerSession.saveId, requestedAt, seconds);
    leaveIntentRef.current = null;
    setShowLeaveDialog(false);
    if (proceed) proceed();
    else
      navigate(titleId ? `/titles/${titleId}` : '/library', {
        state: navigationState,
      });
  };

  const offerCheckpoint = canCheckpoint && !!saves && shellAvailable;
  const isPlaying = playerStatus.status === 'playing';
  const isReady = playerStatus.status === 'awaiting-start';
  const launchActive = !isLeaving && !isPlaying && !showLeaveDialog;
  const launchDeck = useRef<HTMLDivElement>(null);
  const launchBack = useRef<HTMLButtonElement>(null);
  const [secondaryFocused, setSecondaryFocused] = useState(false);
  const [padConnected, setPadConnected] = useState(false);
  const showLaunchPad = launchActive && padConnected;
  useEffect(() => {
    const update = () =>
      setPadConnected(readGamepads()?.some((pad) => pad.mapping === 'standard') ?? false);
    update();
    window.addEventListener('gamepadconnected', update);
    window.addEventListener('gamepaddisconnected', update);
    return () => {
      window.removeEventListener('gamepadconnected', update);
      window.removeEventListener('gamepaddisconnected', update);
    };
  }, []);
  const failed = playerStatus.status === 'failed';
  useEffect(() => {
    if (!launchActive || document.activeElement !== document.body) return;
    if (isReady) {
      setSecondaryFocused(false);
      playerFrameRef.current?.focus();
    } else if (failed) launchDeck.current?.querySelector('button')?.focus();
  }, [
    failed,
    isReady,
    launchActive,
  ]);

  // The frame owns Start. Back and Retry belong to the launch screen
  // until the game takes over, even when the frame has keyboard focus.
  function launchInput(input: MenuPadInput) {
    if (input === 'back') return void quitGame();
    if (input === 'select' && document.activeElement === launchBack.current) return void quitGame();
    if (input === 'select' && titleQuery.isError) return void titleQuery.refetch();
    if (input === 'select' && failed) return void startPlayback('retry');
    const frame = playerFrameRef.current;
    if (input === 'start' && isReady) return frame?.focus();
    const controls = Array.from(
      launchDeck.current?.querySelectorAll<HTMLElement>(
        ':is(iframe[data-ready], input[type="radio"]:enabled, button:enabled)',
      ) ?? [],
    );
    const active = document.activeElement;
    if (active === launchBack.current) {
      if (input === 'down' || input === 'right') controls[0]?.focus();
      return;
    }
    const index = active instanceof HTMLElement ? controls.indexOf(active) : -1;
    if (index < 0) {
      controls[0]?.focus();
      return;
    }
    if (input === 'select' && controls[index] !== frame) return controls[index].click();
    if (input === 'down' || input === 'right') controls[index + 1]?.focus();
    if (input === 'up' || input === 'left') (controls[index - 1] ?? launchBack.current)?.focus();
  }
  useForegroundGamepad(showLaunchPad, launchInput);

  function navigateLaunch(action: LaunchNavigation) {
    launchInput(action === 'launch-back' ? 'back' : action === 'launch-previous' ? 'up' : 'down');
  }
  const launchKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.type === 'radio' &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    )
      return;
    const action = launchNavigationKey(event);
    if (!action) return;
    event.preventDefault();
    navigateLaunch(action);
  });
  useEffect(() => {
    if (!launchActive) return;
    const keydown = (event: KeyboardEvent) => launchKey(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [
    launchActive,
  ]);

  if (titleQuery.isLoading || titleQuery.isError || !title || !release) {
    return (
      <PlayShell>
        {titleQuery.isLoading ? (
          <StatusState
            kind="loading"
            label="Loading your game…"
          />
        ) : titleQuery.isError || !title ? (
          <StatusState
            kind="error"
            message="This title could not be loaded."
            onRetry={() => void titleQuery.refetch()}
          />
        ) : (
          <StatusState
            kind="empty"
            title="Version unavailable"
            message="This version could not be found."
          />
        )}
        <Button
          component={Link}
          state={navigationState}
          to={titleId ? `/titles/${titleId}` : '/library'}
          variant="subtle"
          leftSection={
            showLaunchPad ? <FaceButtonGlyph lit="right" /> : <IconArrowLeft size={16} />
          }
        >
          Back to game
        </Button>
      </PlayShell>
    );
  }

  const region = release.regions[0];
  const gameDetail = [
    title.system.name,
    region,
  ]
    .filter(Boolean)
    .join(' · ');
  const firmware = playerSession?.firmware;
  const pendingFirmware = firmware?.choice.source === 'pending' ? firmware.choice : undefined;
  const isStarting = [
    'discovering-player',
    'requesting-manifest',
    'verifying',
    'loading-emulator',
  ].includes(playerStatus.status);

  const changeBindings = (change: ControlChange) => {
    if (
      !selection ||
      !sharedShortcuts ||
      !playerSession ||
      !bindings?.layout ||
      change.action === 'assign' ||
      change.action === 'touch'
    ) {
      if (change.action !== 'axis') playerBridgeRef.current?.changeBinding(change);
      return;
    }
    const next = editControls(playerSession.profile, selection, bindings.layout, change);
    setSelection(next);
    if (next.issue !== 'key')
      playerBridgeRef.current?.setLayout(playbackLayout(next, sharedShortcuts));
  };
  const changeShortcuts = (change: ControlChange) => {
    if (!playerSession || !selection || !sharedShortcuts || !bindings?.layout) return;
    const next = editControls(
      controlProfile(playerSession.profile.account, shortcutKey),
      sharedShortcuts,
      bindings.layout,
      change,
    );
    setSharedShortcuts(next);
    if (next.issue !== 'key') playerBridgeRef.current?.setLayout(playbackLayout(selection, next));
  };
  const switchScope = () => {
    if (!selection || !sharedShortcuts || !playerSession || !bindings?.layout) return;
    const next = selection.override
      ? inheritControls(playerSession.profile)
      : saveControls(playerSession.profile, bindings.layout, true, selection.legacyShortcuts);
    if (next.issue) {
      // Keep the previous target. A failed revert must never redirect the
      // next game edit into the shared layout.
      setSelection({
        ...selection,
        issue: next.issue,
        saved: false,
      });
      return;
    }
    setSelection(next);
    playerBridgeRef.current?.setLayout(playbackLayout(next, sharedShortcuts));
  };

  const changeSound = (next: PlayerSound) => {
    setSound(next);
    playerBridgeRef.current?.setSound(next.volume, next.muted);
  };

  return (
    <Box
      id="romd-browser-player"
      className={classes.page}
      data-playing={isPlaying || undefined}
    >
      <Modal
        opened={showLeaveDialog}
        onClose={keepPlaying}
        onKeyDown={(event) => {
          // The buttons handle Enter and Space, and the dialog handles Tab and Escape.
          if (
            !leaveActive ||
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
          if (!previous && event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          stepMenuFocus(leaveActionsRef.current, previous ? -1 : 1);
        }}
        returnFocus={false}
        onExitTransitionEnd={() => {
          if (!isLeaving && (overlay === 'none' || overlay === 'controls'))
            playerFrameRef.current?.focus();
        }}
        // Fullscreen shows only the stage, so the dialog has to live inside it.
        portalProps={
          shellActive && stage
            ? {
                target: stage,
              }
            : undefined
        }
        classNames={{
          content: classes.leaveDialog,
          header: classes.leaveHeader,
          title: 'romd-section-heading',
        }}
        title="Leave this game?"
        centered
        size={offerCheckpoint ? 'lg' : 'sm'}
        closeOnEscape={leaveActive}
        closeOnClickOutside={leaveActive}
        withCloseButton={leaveActive}
      >
        <Stack gap="lg">
          <Text>
            {offerCheckpoint
              ? 'Save this moment to resume from the game page in this browser. Your quick save and numbered slots stay separate.'
              : 'Unsaved progress may be lost when you leave.'}
          </Text>
          {saveError && (
            <Text role="alert">
              Couldn’t confirm a resume point. Your game is still open. Try again or save in the
              game before leaving.
            </Text>
          )}
          <Group
            ref={leaveActionsRef}
            className={classes.leaveActions}
            justify="flex-end"
          >
            <Button
              variant="subtle"
              color="gray"
              loading={isLeaving}
              disabled={savingExit}
              onClick={() => void confirmLeave()}
            >
              {offerCheckpoint ? 'Leave without saving' : 'Leave game'}
            </Button>
            {offerCheckpoint && (
              <Button
                ref={checkpointButton}
                loading={savingExit}
                disabled={isLeaving}
                onClick={() => void confirmLeave(true)}
              >
                {saveError ? 'Retry save & quit' : 'Save & quit'}
              </Button>
            )}
            <Button
              data-autofocus
              variant={offerCheckpoint ? 'default' : 'filled'}
              disabled={isLeaving || savingExit}
              onClick={keepPlaying}
            >
              Keep playing
            </Button>
          </Group>
        </Stack>
      </Modal>
      <section
        className={classes.player}
        aria-label={`${title.name} browser player`}
      >
        {!isPlaying && (
          <div
            className={classes.backdrop}
            aria-hidden="true"
          >
            <ArtworkImage
              artwork={title.artwork}
              artworkRole={
                title.artwork?.some(
                  (art) => art.role === 'Backdrop' && (art.url || art.variants.length),
                )
                  ? 'Backdrop'
                  : 'Hero'
              }
              priority
              style={{
                height: '100%',
                aspectRatio: 'auto',
              }}
            />
          </div>
        )}
        <div>
          {!isPlaying ? (
            <header className={classes.launchHeader}>
              <button
                ref={launchBack}
                type="button"
                className={classes.back}
                onFocus={() => setSecondaryFocused(true)}
                onBlur={() => setSecondaryFocused(false)}
                aria-label="Back to game details"
                disabled={isLeaving}
                onClick={quitGame}
              >
                {showLaunchPad ? (
                  <FaceButtonGlyph lit="right" />
                ) : (
                  <IconArrowLeft
                    size={20}
                    aria-hidden="true"
                  />
                )}
                Game details
                {!showLaunchPad && <kbd className={classes.key}>Esc</kbd>}
              </button>
              <div className={classes.brand}>
                {(isReady || failed) && (
                  <span
                    className={`romd-eyebrow ${classes.padHint}`}
                    data-keys={!showLaunchPad || undefined}
                  >
                    {showLaunchPad ? (
                      <FaceButtonGlyph lit="bottom" />
                    ) : (
                      <kbd className={classes.key}>Enter</kbd>
                    )}
                    {secondaryFocused
                      ? 'Select'
                      : isReady
                        ? playerSession?.resume
                          ? 'Resume'
                          : 'Start'
                        : 'Retry'}
                  </span>
                )}
                {isReady && !showLaunchPad && (
                  <span className={`romd-eyebrow ${classes.ready}`}>Ready</span>
                )}
                <img
                  src={romdLogo}
                  alt="ROMD"
                />
              </div>
            </header>
          ) : (
            !shellActive && (
              <header className={classes.header}>
                <div>
                  <Text
                    component="h1"
                    className="romd-card-title"
                    truncate
                  >
                    {title.name}
                  </Text>
                  <Text
                    className="romd-metadata"
                    truncate
                  >
                    {gameDetail}
                  </Text>
                </div>
                <Group gap="xs">
                  <Badge
                    visibleFrom="sm"
                    color="mint"
                    variant="light"
                  >
                    {isLeaving
                      ? 'Closing'
                      : controlsAvailable && isPaused
                        ? 'Paused'
                        : 'In session'}
                  </Badge>
                  {controlsAvailable && (
                    <>
                      <Button
                        variant="light"
                        disabled={isLeaving}
                        leftSection={
                          isPaused ? (
                            <IconPlayerPlayFilled size={18} />
                          ) : (
                            <IconPlayerPause size={18} />
                          )
                        }
                        onClick={() => {
                          playerBridgeRef.current?.control(isPaused ? 'resume' : 'pause');
                          if (isPaused) playerFrameRef.current?.focus();
                        }}
                      >
                        {isPaused ? 'Resume' : 'Pause'}
                      </Button>
                      <Button
                        variant="subtle"
                        color="gray"
                        disabled={isLeaving}
                        leftSection={<IconDeviceGamepad2 size={18} />}
                        onClick={() => playerBridgeRef.current?.control('open-controls')}
                      >
                        Controls
                      </Button>
                    </>
                  )}
                  {!controlsAvailable && (
                    <Popover
                      width={300}
                      position="bottom-end"
                      withArrow
                      trapFocus
                      returnFocus
                    >
                      <Popover.Target>
                        <Button
                          variant="subtle"
                          color="gray"
                          leftSection={<IconDeviceGamepad2 size={18} />}
                        >
                          Player help
                        </Button>
                      </Popover.Target>
                      <Popover.Dropdown>
                        <Stack
                          gap="sm"
                          tabIndex={-1}
                          data-autofocus
                        >
                          {shipWeb ? (
                            <Text size="sm">
                              Click the game to focus it. Press Esc to open the Ship of Harkinian
                              menu and use Settings to configure your controller.
                            </Text>
                          ) : (
                            <>
                              <Text className="romd-card-title">Make it yours</Text>
                              <Text size="sm">
                                Move your pointer over the game or tap it to reveal the player
                                toolbar. Use Tab to navigate its controls.
                              </Text>
                              <Text size="sm">
                                Open Control Settings to view keyboard mappings and configure your
                                controller.
                              </Text>
                              <Text size="sm">
                                Choose Fullscreen in the game toolbar. Press Esc to return to ROMD.
                              </Text>
                            </>
                          )}
                        </Stack>
                      </Popover.Dropdown>
                    </Popover>
                  )}
                  <Button
                    variant="subtle"
                    color="gray"
                    leftSection={<IconPower size={16} />}
                    onClick={quitGame}
                    loading={isLeaving}
                  >
                    Quit
                  </Button>
                </Group>
              </header>
            )
          )}
          {playerSession?.capability.saveStorageWarning && (
            <Text
              role="status"
              size="sm"
              px="md"
              py="xs"
            >
              {playerSession.capability.saveStorageWarning}
            </Text>
          )}
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: catches Esc and pointer activity bubbling from ROMD's own controls over the game */}
        <div
          ref={setStage}
          className={classes.stage}
          data-testid="player-stage"
          data-cursor-hidden={cursorHidden || undefined}
          data-menu-open={(shellActive && (overlay === 'menu' || showLeaveDialog)) || undefined}
          onPointerMove={shellActive ? bumpChrome : undefined}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !shellActive || shellMode !== 'play') return;
            event.preventDefault();
            openMenu('resume');
          }}
        >
          <div
            className={classes.launch}
            data-playing={isPlaying || undefined}
            data-testid="player-launch"
          >
            {!isPlaying && (
              <div className={classes.art}>
                <PlayerCase title={title} />
              </div>
            )}
            {/* Keep the same frame mounted from the real start gesture through play. */}
            <div
              ref={launchDeck}
              className={classes.deck}
              data-launch-pad={showLaunchPad || undefined}
            >
              {!isPlaying && (
                <div className={classes.identity}>
                  <div className={`romd-eyebrow ${classes.platform}`}>
                    <IconDeviceGamepad2
                      size={22}
                      aria-hidden="true"
                    />
                    {gameDetail}
                  </div>
                  <h1
                    className={`romd-hero ${classes.logo}`}
                    aria-label={title.name}
                  >
                    <ArtworkImage
                      artwork={title.artwork}
                      artworkRole="Logo"
                      priority
                      style={{
                        aspectRatio: 'auto',
                        overflow: 'visible',
                      }}
                      fallback={title.name}
                    />
                  </h1>
                </div>
              )}
              {pendingFirmware && firmware && playerSession && (
                <div className={classes.launchState}>
                  <FirmwarePicker
                    key={playerSession.file.objectUrl}
                    request={firmware.request}
                    manual={pendingFirmware.manual}
                    onChoose={(choice) =>
                      setPlayerSession((current) =>
                        current === playerSession
                          ? {
                              ...current,
                              firmware: {
                                ...firmware,
                                choice,
                              },
                            }
                          : current,
                      )
                    }
                  />
                </div>
              )}
              {!pendingFirmware && playerSession && (
                <iframe
                  key={playerSession.file.objectUrl}
                  data-local-firmware={
                    (isReady && firmware?.choice.source === 'local') || undefined
                  }
                  ref={playerFrameRef}
                  className={classes.frame}
                  data-ready={isReady || isPlaying || undefined}
                  title={`${title.name} browser player`}
                  src={playerDocumentUrl(playerSession.capability, shipWeb)}
                  sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"
                  allow={`autoplay; gamepad; fullscreen; screen-wake-lock${playerSession.candidate.core === DOLPHIN_CORE ? '; cross-origin-isolated' : ''}`}
                  referrerPolicy="no-referrer"
                />
              )}
              {isReady && playerSession && firmware && (
                <button
                  type="button"
                  className={classes.changeBios}
                  onFocus={() => setSecondaryFocused(true)}
                  onBlur={() => setSecondaryFocused(false)}
                  onClick={() =>
                    preparePlayer({
                      ...playerSession,
                      firmware: {
                        ...firmware,
                        choice: {
                          source: 'pending',
                          manual: true,
                        },
                      },
                    })
                  }
                >
                  Change BIOS
                </button>
              )}
              {!pendingFirmware && !isReady && !isPlaying && (
                <div className={classes.launchState}>
                  {playerStatus.status === 'failed' ? (
                    <StatusState
                      kind="error"
                      message={playerStatus.message}
                      onRetry={() => void startPlayback('retry')}
                    />
                  ) : isStarting ? (
                    <StatusState
                      kind="loading"
                      label={statusText(playerStatus)}
                      skeleton={
                        <div
                          className={`romd-loading-placeholder ${classes.loading}`}
                          aria-hidden="true"
                        >
                          <span className="romd-card-title">{statusText(playerStatus)}</span>
                          <div className={classes.loadingTrack} />
                        </div>
                      }
                    />
                  ) : (
                    <Button
                      size="lg"
                      leftSection={<IconPlayerPlayFilled size={18} />}
                      onClick={() => void startPlayback()}
                    >
                      Start game
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
          {shellActive && !isLeaving && (
            <>
              {playerSession && (
                <PlayerMenuHint
                  key={playerSession.profile.account}
                  account={playerSession.profile.account}
                  controller={padConnected}
                  dismissed={
                    shellMode !== 'play' ||
                    shortcutsShown ||
                    !!stageNotice ||
                    transport?.speeding === true
                  }
                />
              )}
              {stageNotice && (
                <output
                  key={stageNotice.at}
                  className={classes.stageNotice}
                >
                  {stageNotice.text}
                </output>
              )}
              {transport?.speeding && shellMode === 'play' && (
                <output
                  className={classes.speedBadge}
                  aria-label="Fast-forward"
                >
                  <IconPlayerTrackNextFilled
                    size={16}
                    aria-hidden="true"
                  />
                  2×
                </output>
              )}
              {overlay === 'timeline' && moments.length > 0 && (
                <PlayerTimeline
                  moments={moments}
                  busy={timelineBusy}
                  error={timelineError}
                  active={!showLeaveDialog}
                  onFinish={finishTimeline}
                />
              )}
              {shortcutsShown && shellMode === 'play' && (
                <PlayerShortcuts
                  quickSaves={saves !== null}
                  rewind={transport?.rewind === true}
                  fastForward={transport?.fastForward === true}
                  fired={shortcutFired}
                />
              )}
              <PlayerTopBar
                title={title.name}
                detail={gameDetail}
                hidden={!chrome.visible || shellMode !== 'play'}
                inert={shellMode !== 'play'}
                fullscreen={{
                  ...fullscreen,
                  toggle: () => {
                    const entered = fullscreen.toggle();
                    playerFrameRef.current?.focus();
                    return entered;
                  },
                }}
                onRewind={transport?.rewind ? openTimeline : undefined}
                sound={sound}
                onSoundChange={(next) => {
                  changeSound(next);
                  playerFrameRef.current?.focus();
                }}
                speeding={transport?.speeding === true}
                onSpeed={
                  transport?.fastForward
                    ? (held) =>
                        playerBridgeRef.current?.transport({
                          type: 'fast-forward',
                          held,
                        })
                    : undefined
                }
                onMenu={() => openMenu('resume')}
                onHeldChange={setTopBarHeld}
              />
              {overlay === 'menu' && !showLeaveDialog && (
                <PlayerMenu
                  title={title.name}
                  detail={gameDetail}
                  cover={<PlayerCase title={title} />}
                  initialItem={menuFocus}
                  fullscreen={fullscreen}
                  sound={sound}
                  onSoundChange={changeSound}
                  saves={saves}
                  stateOnly={playerSession?.candidate.core === DOLPHIN_CORE}
                  onSavesRequest={(request) =>
                    playerBridgeRef.current?.requestSaves(request) ??
                    Promise.resolve({
                      ok: false,
                    })
                  }
                  onRewind={transport ? openTimeline : undefined}
                  rewindUnavailable={
                    transport?.rewind
                      ? undefined
                      : transport?.rewindMode === 'auto'
                        ? 'Nothing recorded yet'
                        : transport?.rewindMode === 'off'
                          ? 'Recording is off'
                          : 'Not available'
                  }
                  rewindMode={transport?.rewindMode}
                  onRewindChange={(mode) =>
                    playerBridgeRef.current?.transport({
                      type: 'set-rewind',
                      mode,
                    })
                  }
                  onResume={resumeGame}
                  scope={
                    selection && playerSession
                      ? {
                          system: title.system.compactLabel || title.system.name,
                          game: playerSession.displayName,
                          override: selection.override,
                          saved: selection.saved,
                          onSwitch: switchScope,
                        }
                      : undefined
                  }
                  bindings={
                    bindings ? editorBindings(title.system.key, bindings, selection?.issue) : null
                  }
                  onBindingChange={changeBindings}
                  shortcuts={
                    bindings?.layout && sharedShortcuts
                      ? {
                          bindings: editorBindings(shortcutKey, bindings, sharedShortcuts.issue),
                          saved: sharedShortcuts.saved,
                          onChange: changeShortcuts,
                        }
                      : undefined
                  }
                  onControls={openControls}
                  onQuit={() => {
                    setMenuFocus('quit');
                    void quitGame();
                  }}
                />
              )}
            </>
          )}
          {isLeaving && (
            <div className={classes.leaving}>
              <StatusState
                kind="loading"
                label="Closing your game…"
              />
            </div>
          )}
        </div>
      </section>
    </Box>
  );
}

function PlayShell({ children }: { children: ReactNode }) {
  return (
    <div className={classes.page}>
      <Stack align="center">{children}</Stack>
    </div>
  );
}

function statusText(status: PlayerStatus): string {
  switch (status.status) {
    case 'discovering-player':
      return 'Connecting to your player…';
    case 'requesting-manifest':
      return 'Preparing your game…';
    case 'verifying': {
      const { disc, sizeBytes } = status.candidate;
      if (!disc) return 'Checking your game…';
      const progress = disc.tracks.length
        ? ` · file ${status.fileNumber ?? 1} of ${disc.tracks.length + 1}`
        : '';
      return `Checking disc (${formatBytes(sizeBytes)})${progress}…`;
    }
    case 'loading-emulator':
      return 'Loading your player…';
    default:
      return 'Preparing your game…';
  }
}

function playerErrorMessage(code: string, message: string): string {
  if (code.includes('asset') || code.includes('loader') || code.includes('cdn')) {
    return 'The player could not load. Check your connection and try again.';
  }
  return message;
}
