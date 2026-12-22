const storageKey = 'romd.auth.returnPath';

/** An in-app path. A leading `//` would otherwise navigate to another site after sign-in. */
export function returnPath({
  pathname,
  search,
  hash,
}: Pick<Location, 'pathname' | 'search' | 'hash'>): string {
  return `/${pathname.replace(/^\/+/, '')}${search}${hash}`;
}

/** Keeps the current page across a full load of the login page, which discards router state. */
export function rememberReturnPath(): void {
  window.sessionStorage.setItem(storageKey, returnPath(window.location));
}

export function rememberedReturnPath(): string | null {
  return window.sessionStorage.getItem(storageKey);
}

export function forgetReturnPath(): void {
  window.sessionStorage.removeItem(storageKey);
}
