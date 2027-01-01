import { consumerServerOrigin } from './server';

export const libraryHeader = 'Romd-Library-Id';

// A browsing session belongs to this tab. A fresh object also distinguishes A → B → A.
let active:
  | {
      id: string;
      scope: string;
      reads: AbortController;
    }
  | undefined;

export function activeLibrary() {
  return active;
}

export function enterLibrary(scope: string, id: string) {
  const selection = {
    id,
    scope,
    reads: new AbortController(),
  };
  active = selection;
  return () => {
    if (active === selection) active = undefined;
    selection.reads.abort();
  };
}

export function bindLibrary(request: Request) {
  const url = new URL(request.url);
  if (
    !/^\/api\/(?:me\/(?:library|play-later|activity)|catalog|collections|titles|releases|disc-sets|systems\/[^/]+\/bios)(?:\/|$)/.test(
      url.pathname,
    ) ||
    url.origin !== new URL(consumerServerOrigin()).origin
  )
    return request;

  const selected = active;
  if (!selected) throw new DOMException('Choose a library first.', 'AbortError');
  request.headers.set(libraryHeader, selected.id);
  if (request.method !== 'GET') return request;
  return new Request(request, {
    signal: AbortSignal.any([
      request.signal,
      selected.reads.signal,
    ]),
  });
}

export function savedChoice(key: string) {
  try {
    return sessionStorage.getItem(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function rememberChoice(key: string, id: string) {
  try {
    sessionStorage.setItem(key, id);
    localStorage.setItem(key, id);
  } catch {
    // Storage can be disabled. Keep the current tab's in-memory choice.
  }
}
