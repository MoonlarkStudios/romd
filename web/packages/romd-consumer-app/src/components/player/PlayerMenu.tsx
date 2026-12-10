import {
  IconChevronRight,
  IconDeviceGamepad2,
  IconMaximize,
  IconMinimize,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPower,
  IconVolume,
  IconVolumeOff,
} from '@tabler/icons-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import classes from './PlayerShell.module.css';
import { selectMenuFocus, stepMenuFocus, useMenuGamepad } from './useMenuGamepad';
import type { StageFullscreen } from './useStageFullscreen';

export type PlayerMenuItem = 'resume' | 'controls' | 'audio' | 'fullscreen' | 'quit';

/** The game's volume, from 0 to 1, and whether it is muted. */
export interface PlayerSound {
  volume: number;
  muted: boolean;
}

const VOLUME_STEP = 0.1;
// What an unmute restores when the level itself is at zero.
const UNMUTED_VOLUME = 0.5;

interface PlayerMenuProps {
  title: string;
  /** System and region, already joined. */
  detail: string;
  /** The game's cover art, shown small beside its name. */
  cover?: ReactNode;
  /** The item to focus when the menu opens, so returning from a panel or a
   * dialog lands where the player left. */
  initialItem: PlayerMenuItem;
  fullscreen: StageFullscreen;
  /** Null when the player can't report or change its sound. */
  sound: PlayerSound | null;
  onSoundChange: (sound: PlayerSound) => void;
  onResume: () => void;
  onControls: () => void;
  onQuit: () => void;
}

/** The four face buttons as a diamond with one lit. Controllers disagree on
 * the letters they print, so the hint shows which button by where it sits. */
function FaceButtonGlyph({ lit }: { lit: 'bottom' | 'right' }) {
  return (
    <svg
      className={classes.padGlyph}
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle
        cx="11"
        cy="4"
        r="3"
      />
      <circle
        cx="4"
        cy="11"
        r="3"
      />
      <circle
        cx="18"
        cy="11"
        r="3"
        data-lit={lit === 'right' || undefined}
      />
      <circle
        cx="11"
        cy="18"
        r="3"
        data-lit={lit === 'bottom' || undefined}
      />
    </svg>
  );
}

/** The D-pad with one axis lit. */
function DpadGlyph({ lit }: { lit: 'vertical' | 'horizontal' }) {
  return (
    <svg
      className={classes.padGlyph}
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect
        x="8"
        y="2"
        width="6"
        height="18"
        rx="1.5"
        data-lit={lit === 'vertical' || undefined}
      />
      <rect
        x="2"
        y="8"
        width="18"
        height="6"
        rx="1.5"
        data-lit={lit === 'horizontal' || undefined}
      />
    </svg>
  );
}

/** ROMD's pause menu, drawn over the game inside the stage so it shows in
 * fullscreen. A list runs down the left; an item with settings opens a pane
 * beside it, and Back steps out of the pane before it resumes the game. The
 * game is already paused when this mounts. */
export function PlayerMenu({
  title,
  detail,
  cover,
  initialItem,
  fullscreen,
  sound,
  onSoundChange,
  onResume,
  onControls,
  onQuit,
}: PlayerMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef<HTMLInputElement | null>(null);
  const listFocusRef = useRef<PlayerMenuItem>(initialItem);
  const volumeId = useId();
  const [pane, setPane] = useState<'audio' | null>(null);
  const [usingPad, setUsingPad] = useState(false);
  // The hints change on the volume bar, where left and right adjust it.
  const [onVolumeBar, setOnVolumeBar] = useState(false);
  const [fullscreenRefused, setFullscreenRefused] = useState(false);
  const audioOpen = pane === 'audio' && sound !== null;

  const items: Array<{
    id: PlayerMenuItem;
    label: string;
    Icon: typeof IconPower;
    onSelect: () => void;
    /** What the item is set to, shown beside it. */
    value?: string;
    opensPane?: boolean;
  }> = [
    {
      id: 'resume',
      label: 'Resume',
      Icon: IconPlayerPlayFilled,
      onSelect: onResume,
    },
    {
      id: 'controls',
      label: 'Controls',
      Icon: IconDeviceGamepad2,
      onSelect: onControls,
    },
    ...(sound
      ? [
          {
            id: 'audio' as const,
            label: 'Audio',
            Icon: sound.muted ? IconVolumeOff : IconVolume,
            value: sound.muted ? 'Muted' : `${Math.round(sound.volume * 100)}%`,
            onSelect: () => {
              listFocusRef.current = 'audio';
              setPane('audio');
              // Already open: selecting it again still moves into the pane.
              volumeRef.current?.focus();
            },
            opensPane: true,
          },
        ]
      : []),
    ...(fullscreen.supported
      ? [
          {
            id: 'fullscreen' as const,
            label: fullscreen.active ? 'Exit full screen' : 'Full screen',
            Icon: fullscreen.active ? IconMinimize : IconMaximize,
            // Browsers refuse fullscreen asked for by a controller button.
            onSelect: () =>
              void fullscreen.toggle().then((changed) => setFullscreenRefused(!changed)),
          },
        ]
      : []),
    {
      id: 'quit',
      label: 'Quit game',
      Icon: IconPower,
      onSelect: onQuit,
    },
  ];

  // Focus follows the open pane: into it when it opens, back to its item when
  // it closes, and to the starting item when the menu itself opens.
  useEffect(() => {
    if (audioOpen) {
      volumeRef.current?.focus();
      return;
    }
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    (buttons.find((button) => button.dataset.item === listFocusRef.current) ?? buttons[0])?.focus();
  }, [
    audioOpen,
  ]);

  const setVolume = (volume: number) => {
    const next = Math.min(1, Math.max(0, Math.round(volume * 100) / 100));
    onSoundChange({
      volume: next,
      muted: next === 0,
    });
  };

  const focusGroup = () =>
    paneRef.current?.contains(document.activeElement) ? paneRef.current : listRef.current;
  const onVolume = () => document.activeElement === volumeRef.current;
  const back = () => {
    if (audioOpen) setPane(null);
    else onResume();
  };
  /** Right opens the focused item's pane; Left leaves a pane, except on the
   * volume bar, where both adjust it. True when the press was used. */
  const stepAcross = (direction: 'left' | 'right') => {
    if (onVolume()) return false;
    if (direction === 'left' && focusGroup() === paneRef.current) {
      setPane(null);
      return true;
    }
    const focused = document.activeElement;
    if (
      direction === 'right' &&
      focused instanceof HTMLButtonElement &&
      focused.dataset.opensPane !== undefined
    ) {
      focused.click();
      return true;
    }
    return false;
  };

  useMenuGamepad(true, (input) => {
    setUsingPad(true);
    if (input === 'up') stepMenuFocus(focusGroup(), -1);
    if (input === 'down') stepMenuFocus(focusGroup(), 1);
    if (input === 'select') selectMenuFocus(focusGroup());
    if (input === 'left' || input === 'right') {
      if (onVolume() && sound)
        setVolume(sound.volume + (input === 'right' ? VOLUME_STEP : -VOLUME_STEP));
      else stepAcross(input);
    }
    if (input === 'back') back();
    if (input === 'start') onResume();
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setUsingPad(false);
    if (event.key === 'Escape') {
      event.preventDefault();
      back();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (stepAcross(event.key === 'ArrowLeft' ? 'left' : 'right')) event.preventDefault();
      return;
    }
    const step =
      event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)
        ? 1
        : event.key === 'ArrowUp' || event.key === 'Tab'
          ? -1
          : 0;
    if (step === 0) return;
    // Tab moves like the arrows, which also keeps focus inside the menu.
    event.preventDefault();
    stepMenuFocus(focusGroup(), step);
  };

  const keyHint = (label: string) => <kbd className={classes.key}>{label}</kbd>;
  // While muted the bar keeps the level an unmute will restore, drawn dim.
  const volumePercent = Math.round((sound?.volume ?? 0) * 100);

  return (
    <div
      className={classes.menu}
      role="dialog"
      aria-modal="true"
      aria-label="Paused"
      onKeyDown={handleKeyDown}
    >
      <div
        ref={listRef}
        className={classes.menuPanel}
      >
        <div className={classes.menuHeading}>
          {cover && <div className={classes.menuCover}>{cover}</div>}
          <div className={classes.menuIdentity}>
            <span className={`romd-eyebrow ${classes.menuEyebrow}`}>
              <IconPlayerPauseFilled
                size={12}
                aria-hidden="true"
              />
              Paused
            </span>
            <span className={`romd-section-heading ${classes.menuTitle}`}>{title}</span>
            {detail && <span className="romd-metadata">{detail}</span>}
          </div>
        </div>
        {items.map(({ id, label, Icon, onSelect, value, opensPane }, order) => (
          <button
            key={id}
            type="button"
            className={classes.menuItem}
            style={
              {
                '--order': order,
              } as CSSProperties
            }
            data-item={id}
            data-opens-pane={opensPane || undefined}
            data-active={(opensPane && audioOpen) || undefined}
            aria-expanded={opensPane ? audioOpen : undefined}
            onClick={onSelect}
          >
            <Icon
              className={classes.menuItemIcon}
              size={24}
              aria-hidden="true"
            />
            <span className={classes.menuItemLabel}>{label}</span>
            {value && <span className={classes.menuItemValue}>{value}</span>}
            {opensPane && (
              <IconChevronRight
                className={classes.menuItemChevron}
                size={18}
                aria-hidden="true"
              />
            )}
          </button>
        ))}
        {fullscreenRefused && (
          <output className={classes.menuNote}>
            Your browser needs a click or a key press to change full screen.
          </output>
        )}
        <div
          className={classes.menuHints}
          data-input={usingPad ? 'pad' : 'keys'}
          aria-hidden="true"
        >
          <span>
            {usingPad ? <DpadGlyph lit="vertical" /> : keyHint('↑↓')}
            Move
          </span>
          {onVolumeBar ? (
            <span>
              {usingPad ? <DpadGlyph lit="horizontal" /> : keyHint('←→')}
              Adjust
            </span>
          ) : (
            <span>
              {usingPad ? <FaceButtonGlyph lit="bottom" /> : keyHint('Enter')}
              Select
            </span>
          )}
          <span>
            {usingPad ? <FaceButtonGlyph lit="right" /> : keyHint('Esc')}
            {audioOpen ? 'Back' : 'Resume'}
          </span>
        </div>
      </div>
      {audioOpen && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Audio"
        >
          <h2 className={`romd-page-heading ${classes.paneHeading}`}>Audio</h2>
          <p className={classes.paneIntro}>Applies to every game you play in this browser.</p>
          <div className={classes.setting}>
            <div className={classes.settingHead}>
              <label htmlFor={volumeId}>Volume</label>
              <span className={classes.settingValue}>
                {sound.muted ? 'Muted' : `${volumePercent}%`}
              </span>
            </div>
            <input
              ref={volumeRef}
              id={volumeId}
              type="range"
              className={classes.volume}
              data-muted={sound.muted || undefined}
              style={
                {
                  '--fill': `${volumePercent}%`,
                } as CSSProperties
              }
              min={0}
              max={100}
              step={5}
              value={volumePercent}
              onChange={(event) => setVolume(Number(event.currentTarget.value) / 100)}
              onFocus={() => setOnVolumeBar(true)}
              onBlur={() => setOnVolumeBar(false)}
            />
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sound.muted}
            aria-label="Mute"
            className={classes.setting}
            onClick={() =>
              onSoundChange({
                volume: sound.volume || UNMUTED_VOLUME,
                muted: !sound.muted,
              })
            }
          >
            <span className={classes.settingHead}>
              <span>Mute</span>
              <span className={classes.switch} />
            </span>
          </button>
        </section>
      )}
    </div>
  );
}
