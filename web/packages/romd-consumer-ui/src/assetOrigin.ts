import { createContext, useContext } from 'react';

/** Separately hosted portals resolve server-provided asset paths against their API origin. */
export const AssetOriginContext = createContext<string | null>(null);

export function useAssetUrl(path: string | undefined): string | undefined {
  const origin = useContext(AssetOriginContext);
  return origin && path?.startsWith('/') && !path.startsWith('//')
    ? new URL(path, origin).href
    : path;
}
