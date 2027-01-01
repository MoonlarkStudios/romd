import { afterEach, expect, it } from 'vitest';
import schema from '../../../../schemas/consumer-v1.json';
import {
  bindLibrary,
  enterLibrary,
  libraryHeader,
  rememberChoice,
  savedChoice,
} from './librarySelection';

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

it('scopes reads and aborts the old generation without redirecting submitted writes', () => {
  const leave = enterLibrary('server.account.one', 'one');
  const scoped = (path: string, method = 'GET') =>
    bindLibrary(
      new Request(new URL(path, location.origin), {
        method,
      }),
    );
  const read = scoped('/api/catalog?query=game');
  const write = scoped('/api/me/play-later/test', 'PUT');
  expect(read.headers.get(libraryHeader)).toBe('one');
  expect(scoped('/api/me/libraries').headers.has(libraryHeader)).toBe(false);
  expect(scoped('/api/me/settings').headers.has(libraryHeader)).toBe(false);
  expect(scoped('https://example.org/api/catalog').headers.has(libraryHeader)).toBe(false);
  leave();
  const exit = enterLibrary('server.account.two', 'two');
  expect(read.signal.aborted).toBe(true);
  expect(write.headers.get(libraryHeader)).toBe('one');
  expect(scoped('/api/releases/x/manifest', 'POST').headers.get(libraryHeader)).toBe('two');
  expect(scoped('/api/me/library/publication').headers.get(libraryHeader)).toBe('two');
  exit();
  expect(() => scoped('/api/collections')).toThrow('Choose a library');
});

it('keeps the current tab independent of another tab’s last selection', () => {
  rememberChoice('server.account', 'family');
  localStorage.setItem('server.account', 'archive');
  expect(savedChoice('server.account')).toBe('family');
  expect(savedChoice('server.other')).toBeNull();
  sessionStorage.clear();
  expect(savedChoice('server.account')).toBe('archive');
});

it('matches the library metadata declared by every consumer operation', () => {
  const leave = enterLibrary('server.account.family', 'family');
  try {
    for (const [path, operations] of Object.entries(schema.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const endpoint = new URL(path.replaceAll(/\{[^}]+\}/g, 'test'), location.origin);
        const request = bindLibrary(
          new Request(endpoint, {
            method: method.toUpperCase(),
          }),
        );
        const parameters = (
          operation as {
            parameters?: {
              name: string;
            }[];
          }
        ).parameters;
        const declared = parameters?.some((p) => p.name === libraryHeader) ?? false;
        expect(request.headers.has(libraryHeader), `${method} ${path}`).toBe(declared);
      }
    }
  } finally {
    leave();
  }
});
