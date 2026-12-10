import {
  IconDeviceGamepad2,
  IconMaximize,
  IconMinimize,
  IconPlayerPlayFilled,
  IconPower,
} from '@tabler/icons-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import classes from './PlayerShell.module.css';
import { selectMenuFocus, stepMenuFocus, useMenuGamepad } from './useMenuGamepad';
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

const KEY_HINTS = [
  [
    '↑↓',
    'Move',
  ],
  [
    'Enter',
    'Select',
  ],
  [
    'Esc',
    'Back',
  ],
] as const;
// Face buttons by position, since controllers disagree on their letters.
const PAD_HINTS = [
  [
    'D-pad',
    'Move',
  ],
  [
    'Bottom button',
    'Select',
  ],
  [
    'Right button',
    'Back',
  ],
] as const;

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
  const [usingPad, setUsingPad] = useState(false);
  const [fullscreenRefused, setFullscreenRefused] = useState(false);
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus once, when the menu opens
  useEffect(() => {
    const buttons = Array.from(
      panelRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    (buttons.find((button) => button.dataset.item === initialItem) ?? buttons[0])?.focus();
  }, []);

  useMenuGamepad(true, (input) => {
    setUsingPad(true);
    if (input === 'up') stepMenuFocus(panelRef.current, -1);
    if (input === 'down') stepMenuFocus(panelRef.current, 1);
    if (input === 'select') selectMenuFocus(panelRef.current);
    if (input === 'back' || input === 'start') onResume();
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setUsingPad(false);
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
    stepMenuFocus(panelRef.current, step);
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
        {fullscreenRefused && (
          <output className={classes.menuNote}>
            Your browser needs a click or a key press to change full screen.
          </output>
        )}
        <div
          className={classes.menuHints}
          aria-hidden="true"
        >
          {(usingPad ? PAD_HINTS : KEY_HINTS).map(([key, action]) => (
            <span key={action}>
              <kbd className={classes.key}>{key}</kbd>
              {action}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
