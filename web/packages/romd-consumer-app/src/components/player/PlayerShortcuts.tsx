import { PLAYER_PAD_SHORTCUTS, type PlayerEventName } from '@romd/player-protocol';
import type { ReactNode } from 'react';
import { FaceButtonGlyph, SelectGlyph, ShoulderGlyph } from './PadGlyphs';
import classes from './PlayerShell.module.css';

type PadShortcut = (typeof PLAYER_PAD_SHORTCUTS)[number];

/** Controllers disagree on what they print on a button, so each is drawn by
 * where it sits. */
const glyphs: Record<PadShortcut['button'], ReactNode> = {
  3: <FaceButtonGlyph lit="top" />,
  4: <ShoulderGlyph lit="left" />,
  5: <ShoulderGlyph lit="right" />,
};

interface PlayerShortcutsProps {
  /** Whether quick save and quick load are on. */
  quickSaves: boolean;
  /** The shortcut that was last used while the dock was up. */
  fired: {
    event: PlayerEventName;
    at: number;
  } | null;
}

/** What each button does while Select is held, docked under the running game. */
export function PlayerShortcuts({ quickSaves, fired }: PlayerShortcutsProps) {
  return (
    <div className={classes.shortcuts}>
      <div className={classes.shortcutsDock}>
        <span className={classes.shortcutsHold}>
          <span className={classes.shortcutButton}>
            <SelectGlyph />
          </span>
          Hold
        </span>
        <ul
          className={classes.shortcutsList}
          aria-label="Controller shortcuts"
        >
          {PLAYER_PAD_SHORTCUTS.filter(
            (shortcut) => shortcut.event === 'menu-requested' || quickSaves,
          ).map((shortcut, index) => (
            <li
              // A new key restarts the flash each time the shortcut is used.
              key={
                fired?.event === shortcut.event ? `${shortcut.event}-${fired.at}` : shortcut.event
              }
              className={classes.shortcut}
              aria-label={`${shortcut.control}: ${shortcut.label}`}
              data-fired={fired?.event === shortcut.event || undefined}
              style={{
                animationDelay:
                  fired?.event === shortcut.event ? undefined : `${(index + 1) * 45}ms`,
              }}
            >
              <span className={classes.shortcutButton}>{glyphs[shortcut.button]}</span>
              {shortcut.label}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
