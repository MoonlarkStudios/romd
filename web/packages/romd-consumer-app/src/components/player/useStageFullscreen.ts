import { useCallback, useEffect, useRef, useState } from 'react';

interface KeyboardLock {
  lock(keys: string[]): Promise<void>;
  unlock(): void;
}

export interface StageFullscreen {
  /** False where element fullscreen is unavailable, such as iPhone. */
  supported: boolean;
  active: boolean;
  /** Resolves false when the browser refuses, as it does for a request that
   * didn't come from a click or a key press. */
  toggle: () => Promise<boolean>;
}

/** Fullscreen for the player stage, so the game and ROMD's chrome go together.
 * Where Keyboard Lock exists (Chromium), Esc reaches the page instead of
 * leaving fullscreen. Elsewhere Esc leaves, and `onExternalExit` reports any
 * exit this hook did not ask for. */
export function useStageFullscreen(
  stage: HTMLElement | null,
  onExternalExit: () => void,
): StageFullscreen {
  const [active, setActive] = useState(false);
  const exitRequestedRef = useRef(false);
  const onExternalExitRef = useRef(onExternalExit);
  useEffect(() => {
    onExternalExitRef.current = onExternalExit;
  });

  useEffect(() => {
    if (!stage) return;
    let wasActive = document.fullscreenElement === stage;
    const handleChange = () => {
      const nowActive = document.fullscreenElement === stage;
      setActive(nowActive);
      if (wasActive && !nowActive) {
        keyboardLock()?.unlock();
        if (!exitRequestedRef.current) onExternalExitRef.current();
        exitRequestedRef.current = false;
      }
      wasActive = nowActive;
    };
    document.addEventListener('fullscreenchange', handleChange);
    return () => document.removeEventListener('fullscreenchange', handleChange);
  }, [
    stage,
  ]);

  const toggle = useCallback(async () => {
    if (!stage) return false;
    if (document.fullscreenElement === stage) {
      exitRequestedRef.current = true;
      return document.exitFullscreen().then(
        () => true,
        () => {
          exitRequestedRef.current = false;
          return false;
        },
      );
    }
    return stage
      .requestFullscreen({
        navigationUI: 'hide',
      })
      .then(
        () => {
          void keyboardLock()
            ?.lock([
              'Escape',
            ])
            .catch(() => undefined);
          return true;
        },
        () => false,
      );
  }, [
    stage,
  ]);

  return {
    supported: document.fullscreenEnabled === true,
    active,
    toggle,
  };
}

function keyboardLock(): KeyboardLock | null {
  const keyboard: unknown = 'keyboard' in navigator ? navigator.keyboard : null;
  return isKeyboardLock(keyboard) ? keyboard : null;
}

function isKeyboardLock(value: unknown): value is KeyboardLock {
  return (
    typeof value === 'object' &&
    value !== null &&
    'lock' in value &&
    typeof value.lock === 'function' &&
    'unlock' in value &&
    typeof value.unlock === 'function'
  );
}
