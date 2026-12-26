import {
  isPadShortcutEnabled,
  PLAYER_PAD_SHORTCUTS,
  type PlayerEventName,
} from '@romd/player-protocol';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { FaceButtonGlyph, ShoulderGlyph } from './PadGlyphs';
import classes from './PlayerShell.module.css';

type PadShortcut = (typeof PLAYER_PAD_SHORTCUTS)[number];

const hintDuration = 5000;

/** The player shell owns this hint, so it never appears over a native emulator menu. */
export function PlayerMenuHint({
  account,
  controller,
  dismissed,
}: {
  account: string;
  controller: boolean;
  dismissed: boolean;
}) {
  const key = `romd.player.menuHint.v1.${account}`;
  const [visible, setVisible] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'seen';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    if (!visible) return;
    const finish = () => {
      setVisible(false);
      try {
        localStorage.setItem(key, 'seen');
      } catch {
        // The hint can still dismiss for this game when preferences are blocked.
      }
    };
    if (dismissed) return finish();
    const timer = window.setTimeout(finish, hintDuration);
    return () => window.clearTimeout(timer);
  }, [
    dismissed,
    key,
    visible,
  ]);

  if (!visible || dismissed) return null;
  const touch = window.matchMedia('(pointer: coarse)').matches;
  return (
    <output className={classes.shortcuts}>
      <span className={`romd-body ${classes.shortcut}`}>
        {controller ? (
          <>
            <kbd className={classes.key}>Select</kbd>+
            <span
              role="img"
              aria-label="Top face button"
              className={classes.hintButton}
            >
              <FaceButtonGlyph lit="top" />
            </span>
            Open game menu
          </>
        ) : touch ? (
          'Tap the game to show the menu button'
        ) : (
          <>
            <kbd className={classes.key}>Esc</kbd> Open game menu
          </>
        )}
      </span>
    </output>
  );
}

/** Face-button letters vary by controller, so Menu shows the button's position. */
const glyphs: Record<PadShortcut['button'], ReactNode> = {
  3: <FaceButtonGlyph lit="top" />,
  4: <ShoulderGlyph side="left" />,
  5: <ShoulderGlyph side="right" />,
  6: <kbd className={classes.key}>LT</kbd>,
  7: <kbd className={classes.key}>RT</kbd>,
};

interface PlayerShortcutsProps {
  /** Whether quick save and quick load are on. */
  quickSaves: boolean;
  rewind: boolean;
  fastForward: boolean;
  /** The shortcut that was last used while the helper was visible. */
  fired: {
    event: PlayerEventName;
    at: number;
  } | null;
}

export function PlayerShortcuts({ quickSaves, rewind, fastForward, fired }: PlayerShortcutsProps) {
  return (
    <ul
      className={classes.shortcuts}
      aria-label="Controller shortcuts"
    >
      {PLAYER_PAD_SHORTCUTS.filter((shortcut) =>
        isPadShortcutEnabled(shortcut.event, quickSaves, rewind, fastForward),
      ).map((shortcut) => (
        <li
          key={shortcut.event}
          className={`romd-card-title ${classes.shortcut}`}
          aria-label={`${shortcut.control}: ${shortcut.label}`}
          data-fired={fired?.event === shortcut.event || undefined}
        >
          {/* Replay the glyph's press feedback while keeping the list item in place. */}
          <Fragment key={fired?.event === shortcut.event ? fired.at : undefined}>
            {glyphs[shortcut.button]}
          </Fragment>
          {shortcut.label}
        </li>
      ))}
    </ul>
  );
}
