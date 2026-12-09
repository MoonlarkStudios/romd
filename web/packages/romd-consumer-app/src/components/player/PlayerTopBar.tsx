import { IconMaximize, IconMenu2, IconMinimize } from '@tabler/icons-react';
import classes from './PlayerShell.module.css';
import type { StageFullscreen } from './useStageFullscreen';

interface PlayerTopBarProps {
  title: string;
  /** System and region, already joined. */
  detail: string;
  /** Faded out while idle. It stays focusable, so Tab brings it back. */
  hidden: boolean;
  /** Out of reach entirely, while a menu or panel owns the stage. */
  inert: boolean;
  fullscreen: StageFullscreen;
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
  onMenu,
  onHeldChange,
}: PlayerTopBarProps) {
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
