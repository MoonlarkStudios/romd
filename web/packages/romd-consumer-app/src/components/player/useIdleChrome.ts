import { useCallback, useEffect, useRef, useState } from 'react';

export const IDLE_CHROME_MS = 2500;

/** Hides the player's chrome and cursor after a quiet spell. `bump` reports
 * activity; `held` keeps the chrome up, for an open menu or focus in the bar. */
export function useIdleChrome(
  active: boolean,
  held: boolean,
): {
  visible: boolean;
  bump: () => void;
} {
  const [idle, setIdle] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const countingRef = useRef(false);

  const arm = useCallback(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setIdle(true), IDLE_CHROME_MS);
  }, []);
  const bump = useCallback(() => {
    setIdle(false);
    if (countingRef.current) arm();
  }, [
    arm,
  ]);

  useEffect(() => {
    countingRef.current = active && !held;
    setIdle(false);
    if (countingRef.current) arm();
    return () => window.clearTimeout(timerRef.current);
  }, [
    active,
    held,
    arm,
  ]);

  return {
    visible: held || !idle,
    bump,
  };
}
