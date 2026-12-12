import classes from './PlayerShell.module.css';

/** The four face buttons as a diamond with one lit. Controllers disagree on
 * the letters they print, so the hint shows which button by where it sits. */
export function FaceButtonGlyph({ lit }: { lit: 'top' | 'bottom' | 'right' | 'left' }) {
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
        data-lit={lit === 'top' || undefined}
      />
      <circle
        cx="4"
        data-lit={lit === 'left' || undefined}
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

/** Show both axes for general navigation or highlight a single axis. */
export function DpadGlyph({ lit }: { lit: 'vertical' | 'horizontal' | 'both' }) {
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
        data-lit={lit !== 'horizontal' || undefined}
      />
      <rect
        x="2"
        y="8"
        width="18"
        height="6"
        rx="1.5"
        data-lit={lit !== 'vertical' || undefined}
      />
    </svg>
  );
}

/** The outlined bumper with its shoulder letter. */
export function ShoulderGlyph({ side }: { side: 'left' | 'right' }) {
  return (
    <svg
      className={classes.padGlyph}
      width="36"
      height="30"
      viewBox="0 0 36 30"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        d="M2 20.5C3.1 12.1 9.2 7 18 7s14.9 5.1 16 13.5q.2 1.7-1.6 1.7H3.6q-1.8 0-1.6-1.7Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <text
        x="18"
        y="19"
        textAnchor="middle"
        fontSize="11"
      >
        {side === 'left' ? 'L' : 'R'}
      </text>
    </svg>
  );
}
