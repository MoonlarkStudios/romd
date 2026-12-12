import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize,
  IconMaximize,
  IconMinimize,
  IconPlayerPauseFilled,
  IconPlayerTrackNextFilled,
  IconPlayerTrackPrevFilled,
  IconVolume,
  IconVolumeOff,
} from '@tabler/icons-react';
import { useRef } from 'react';
import { type PlayerSound, toggleMute } from './PlayerMenu';
import classes from './PlayerShell.module.css';
import type { StageFullscreen } from './useStageFullscreen';

// A press longer than this is a hold, not a click.
const HOLD_MS = 400;

interface PlayerTopBarProps {
  title: string;
  /** System and region, already joined. */
  detail: string;
  /** Faded out while idle. It stays focusable, so Tab brings it back. */
  hidden: boolean;
  /** Out of reach entirely, while a menu or panel owns the stage. */
  inert: boolean;
  fullscreen: StageFullscreen;
  expanded: boolean;
  onResize: () => void;
  sound: PlayerSound | null;
  onSoundChange: (sound: PlayerSound) => void;
  onRewind?: () => void;
  /** Whether the game is running fast, however that was asked for. */
  speeding?: boolean;
  /** Absent when the game cannot be fast-forwarded. */
  onSpeed?: (held: boolean) => void;
  onMenu: () => void;
  /** True while the pointer or keyboard focus is on the bar. */
  onHeldChange: (held: boolean) => void;
}

/** The bar across the top of the game. Only its buttons take the pointer, so
 * the game underneath still receives clicks. */
export function PlayerTopBar({
  title,
  detail,
  hidden,
  inert,
  fullscreen,
  expanded,
  onResize,
  sound,
  onSoundChange,
  onRewind,
  speeding = false,
  onSpeed,
  onMenu,
  onHeldChange,
}: PlayerTopBarProps) {
  // A quick press latches fast-forward on and a press while it is on turns
  // it off; a press that is held lasts only as long as the hold.
  const press = useRef<{
    at: number;
    wasOn: boolean;
  } | null>(null);
  const sizeLabel = expanded ? 'Restore player size' : 'Expand player';
  const SizeIcon = expanded ? IconArrowsDiagonalMinimize : IconArrowsDiagonal;
  const soundLabel = sound?.muted ? 'Unmute' : 'Mute';
  const SoundIcon = sound?.muted ? IconVolumeOff : IconVolume;
  const fullscreenLabel = fullscreen.active ? 'Exit full screen' : 'Full screen';
  const FullscreenIcon = fullscreen.active ? IconMinimize : IconMaximize;
  return (
    <div
      className={classes.topBar}
      role="toolbar"
      aria-label="Player"
      data-hidden={hidden || undefined}
      inert={inert}
      onFocus={() => onHeldChange(true)}
      onBlur={() => onHeldChange(false)}
    >
      <div className={classes.topBarTitle}>
        <h1 className={`romd-card-title ${classes.truncate}`}>{title}</h1>
        <div className={`romd-metadata ${classes.session}`}>
          <span>In session</span>
          {detail && <span className={classes.truncate}>{detail}</span>}
        </div>
      </div>
      <div
        className={classes.topBarActions}
        onPointerEnter={() => onHeldChange(true)}
        onPointerLeave={() => onHeldChange(false)}
      >
        {onRewind && (
          <button
            type="button"
            className={classes.topBarButton}
            aria-label="Rewind"
            title="Rewind"
            onClick={onRewind}
          >
            <IconPlayerTrackPrevFilled
              size={20}
              aria-hidden="true"
            />
          </button>
        )}
        {onSpeed && (
          <button
            type="button"
            className={classes.topBarButton}
            aria-label="Fast-forward at 2×"
            aria-pressed={speeding}
            title="Fast-forward at 2×: click to switch, or hold"
            data-active={speeding || undefined}
            // Focus stays in the game, which stops fast-forward when it loses it.
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              press.current = {
                at: performance.now(),
                wasOn: speeding,
              };
              if (!speeding) onSpeed(true);
            }}
            onPointerUp={() => {
              const pressed = press.current;
              press.current = null;
              if (pressed && (pressed.wasOn || performance.now() - pressed.at > HOLD_MS))
                onSpeed(false);
            }}
            onPointerCancel={() => {
              press.current = null;
              onSpeed(false);
            }}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                if (!e.repeat) onSpeed(!speeding);
              }
            }}
          >
            <IconPlayerTrackNextFilled
              size={20}
              aria-hidden="true"
            />
          </button>
        )}
        {sound && (
          <button
            type="button"
            className={classes.topBarButton}
            aria-label={soundLabel}
            title={soundLabel}
            onClick={() => onSoundChange(toggleMute(sound))}
          >
            <SoundIcon
              size={21}
              aria-hidden="true"
            />
          </button>
        )}
        {!fullscreen.active && (
          <button
            type="button"
            className={`${classes.topBarButton} ${classes.resize}`}
            aria-label={sizeLabel}
            title={sizeLabel}
            onClick={onResize}
          >
            <SizeIcon
              size={21}
              aria-hidden="true"
            />
          </button>
        )}
        {fullscreen.supported && (
          <button
            type="button"
            className={classes.topBarButton}
            aria-label={fullscreenLabel}
            title={fullscreenLabel}
            onClick={fullscreen.toggle}
          >
            <FullscreenIcon
              size={20}
              aria-hidden="true"
            />
          </button>
        )}
        <button
          type="button"
          className={`${classes.topBarButton} ${classes.menuToggle}`}
          aria-label="Menu"
          aria-keyshortcuts="Escape"
          onClick={onMenu}
        >
          <IconPlayerPauseFilled
            size={20}
            aria-hidden="true"
          />
          Menu
          <kbd className={classes.key}>Esc</kbd>
        </button>
      </div>
    </div>
  );
}
