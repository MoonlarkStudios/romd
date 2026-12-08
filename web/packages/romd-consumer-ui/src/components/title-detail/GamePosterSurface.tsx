import type { ReactNode } from 'react';

/** Shared library-card frame; navigation belongs to the host. */
export function GamePosterSurface({ children }: { children: ReactNode }) {
  return <div className="romd-game-poster-surface">{children}</div>;
}
