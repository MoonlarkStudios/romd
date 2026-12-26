import { IconDeviceGamepad2, IconKeyboard } from '@tabler/icons-react';
import { FaceButtonGlyph, ShoulderGlyph } from '../player/PadGlyphs';
import classes from './NavigationHints.module.css';
import type { FocusHint } from './navigationActions';

export type InputMode = 'controller' | 'arrows';

export function NavigationHints({
  mode,
  hint,
  home,
}: {
  mode: InputMode;
  hint: FocusHint;
  home: boolean;
}) {
  const controller = mode === 'controller';
  // Native fields keep their editing shortcuts. Don't advertise commands
  // that directional keyboard mode deliberately passes through.
  if (!controller && hint.field) return null;
  return (
    <div
      className={classes.bar}
      aria-hidden="true"
    >
      <div className={classes.context}>
        {controller ? <IconDeviceGamepad2 size={23} /> : <IconKeyboard size={22} />}
        <span className={`romd-section-heading ${classes.title}`}>{hint.label}</span>
        {hint.system && <span className={`romd-metadata ${classes.system}`}>{hint.system}</span>}
        {hint.position && (
          <span className={`romd-metadata ${classes.position}`}>{hint.position}</span>
        )}
      </div>
      <div className={`romd-body ${classes.actions}`}>
        {hint.typing && controller && (
          <span>
            <kbd>Start</kbd> {hint.submit}
          </span>
        )}
        {!hint.overlay && controller && (
          <span className={classes.shoulders}>
            <kbd>Start</kbd> Menu
          </span>
        )}
        {controller && (!hint.overlay || hint.appearance) && (
          <span className={classes.shoulders}>
            <ShoulderGlyph side="left" />
            <ShoulderGlyph side="right" /> {hint.appearance ? 'Tabs' : 'Sections'}
          </span>
        )}
        {!hint.overlay && !controller && (
          <span className={classes.shoulders}>
            <kbd>?</kbd> Menu
          </span>
        )}
        {!hint.overlay && hint.filters && (
          <span className={classes.filters}>
            <kbd>{controller ? 'LT' : 'F'}</kbd> Filters
          </span>
        )}
        {!hint.overlay && (
          <span className={classes.search}>
            {controller ? <FaceButtonGlyph lit="top" /> : <kbd>/</kbd>} Search
          </span>
        )}
        {hint.alternate && (controller || !hint.typing) && (
          <span>
            {controller ? <FaceButtonGlyph lit="left" /> : <kbd>X</kbd>} {hint.alternate}
          </span>
        )}
        <span>
          {controller ? <FaceButtonGlyph lit="right" /> : <kbd>Esc</kbd>}
          {hint.overlay ? 'Close' : home ? 'Home' : 'Back'}
        </span>
        <span className={classes.primary}>
          {controller ? <FaceButtonGlyph lit="bottom" /> : <kbd>Enter</kbd>} {hint.select}
        </span>
      </div>
    </div>
  );
}
