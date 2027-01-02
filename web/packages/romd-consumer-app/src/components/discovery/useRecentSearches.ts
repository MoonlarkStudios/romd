import { useSyncExternalStore } from 'react';
import { activeLibrary } from '../../api/librarySelection';
import { useAuth } from '../../contexts/AuthContext';
import { fold } from './collectionSearch';

const changed = 'romd:recent-searches';
function subscribe(callback: () => void) {
  window.addEventListener(changed, callback);
  return () => window.removeEventListener(changed, callback);
}

function read(key: string) {
  try {
    return key ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function terms(raw: string | null): string[] {
  try {
    const items: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(items) ? items.filter((item) => typeof item === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

// Keep queries in this tab and account only. Never remember partially typed drafts.
export function useRecentSearches() {
  const { user, isAuthenticated } = useAuth();
  const key = isAuthenticated && user?.id ? `romd.search.${activeLibrary()?.scope ?? user.id}` : '';
  const items = terms(useSyncExternalStore(subscribe, () => read(key)));
  function write(next: string[]) {
    if (!key) return;
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
      window.dispatchEvent(new Event(changed));
    } catch {
      /* Blocked storage should never prevent a search. */
    }
  }
  return {
    items,
    clear: () => write([]),
    remember: (value: string) => {
      const term = value.trim();
      if (term && term.length <= 200)
        write(
          [
            term,
            ...items.filter((item) => fold(item) !== fold(term)),
          ].slice(0, 5),
        );
    },
  };
}
