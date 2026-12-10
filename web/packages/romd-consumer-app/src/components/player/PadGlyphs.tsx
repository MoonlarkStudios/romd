import classes from './PlayerShell.module.css';

/** The four face buttons as a diamond with one lit. Controllers disagree on
 * the letters they print, so the hint shows which button by where it sits. */
export function FaceButtonGlyph({ lit }: { lit: 'top' | 'bottom' | 'right' }) {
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
export function DpadGlyph({ lit }: { lit: 'vertical' | 'horizontal' }) {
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

/** The two shoulder buttons over the top edge of a controller, one lit. */
export function ShoulderGlyph({ lit }: { lit: 'left' | 'right' }) {
  return (
    <svg
      className={classes.padGlyph}
      width="30"
      height="22"
      viewBox="0 0 30 22"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        d="M3 20v-5a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <rect
        x="3"
        y="2"
        width="10"
        height="6"
        rx="3"
        data-lit={lit === 'left' || undefined}
      />
      <rect
        x="17"
        y="2"
        width="10"
        height="6"
        rx="3"
        data-lit={lit === 'right' || undefined}
      />
    </svg>
  );
}

/** Select: the small left one of the two buttons in the middle of a controller. */
export function SelectGlyph() {
  return (
    <svg
      className={classes.padGlyph}
      width="30"
      height="22"
      viewBox="0 0 30 22"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect
        x="3"
        y="8"
        width="10"
        height="6"
        rx="3"
        data-lit=""
      />
      <rect
        x="17"
        y="8"
        width="10"
        height="6"
        rx="3"
      />
    </svg>
  );
}
