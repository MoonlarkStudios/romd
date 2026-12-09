import {
  IconDeviceGamepad2,
  IconMaximize,
  IconMinimize,
  IconPlayerPlayFilled,
  IconPower,
} from '@tabler/icons-react';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import classes from './PlayerShell.module.css';
import type { StageFullscreen } from './useStageFullscreen';

export type PlayerMenuItem = 'resume' | 'controls' | 'fullscreen' | 'quit';

interface PlayerMenuProps {
  title: string;
  /** The item to focus when the menu opens, so returning from a panel or a
   * dialog lands where the player left. */
  initialItem: PlayerMenuItem;
  fullscreen: StageFullscreen;
  onResume: () => void;
  onControls: () => void;
  onQuit: () => void;
}

/** ROMD's pause menu, drawn over the game inside the stage so it shows in
 * fullscreen. The game is already paused when this mounts. */
export function PlayerMenu({
  title,
  initialItem,
  fullscreen,
  onResume,
  onControls,
  onQuit,
}: PlayerMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const items: Array<{
    id: PlayerMenuItem;
    label: string;
    Icon: typeof IconPower;
    onSelect: () => void;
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
    ...(fullscreen.supported
      ? [
          {
            id: 'fullscreen' as const,
            label: fullscreen.active ? 'Exit full screen' : 'Full screen',
            Icon: fullscreen.active ? IconMinimize : IconMaximize,
            onSelect: fullscreen.toggle,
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

  const menuButtons = () =>
    Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus once, when the menu opens
  useEffect(() => {
    const buttons = menuButtons();
    (buttons.find((button) => button.dataset.item === initialItem) ?? buttons[0])?.focus();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onResume();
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
    const buttons = menuButtons();
    const current = buttons.findIndex((button) => button.matches(':focus'));
    buttons[(current + step + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div
      className={classes.menu}
      role="dialog"
      aria-modal="true"
      aria-label="Paused"
      onKeyDown={handleKeyDown}
    >
      <div
        ref={panelRef}
        className={classes.menuPanel}
      >
        <div className={classes.menuHeading}>
          <span className={`romd-eyebrow ${classes.menuEyebrow}`}>Paused</span>
          <span className="romd-card-title">{title}</span>
        </div>
        {items.map(({ id, label, Icon, onSelect }) => (
          <button
            key={id}
            type="button"
            className={classes.menuItem}
            data-item={id}
            onClick={onSelect}
          >
            <Icon
              size={22}
              aria-hidden="true"
            />
            {label}
          </button>
        ))}
        <div
          className={classes.menuHints}
          aria-hidden="true"
        >
          <span>
            <kbd className={classes.key}>↑↓</kbd>Move
          </span>
          <span>
            <kbd className={classes.key}>Enter</kbd>Select
          </span>
          <span>
            <kbd className={classes.key}>Esc</kbd>Back
          </span>
        </div>
      </div>
    </div>
  );
}
