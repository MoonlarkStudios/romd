import {
  IconMaximize,
  IconMenu2,
  IconMinimize,
  IconPlayerTrackNextFilled,
} from '@tabler/icons-react';
import { useRef } from 'react';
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
        <span className={`romd-card-title ${classes.truncate}`}>{title}</span>
        {detail && <span className={`romd-metadata ${classes.truncate}`}>{detail}</span>}
      </div>
      <div
        className={classes.topBarActions}
        onPointerEnter={() => onHeldChange(true)}
        onPointerLeave={() => onHeldChange(false)}
      >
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
          className={classes.topBarButton}
          aria-label="Menu"
          aria-keyshortcuts="Escape"
          onClick={onMenu}
        >
          <IconMenu2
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
