import type { LibraryPreviewStatsView } from '@romd/admin-api-client';

export function collectionDirectory(params: URLSearchParams) {
  const search = params.get('q') ?? '';
  const query = search
    ? new URLSearchParams({
        q: search,
      })
    : new URLSearchParams();
  const suffix = query.size ? `?${query}` : '';
  return {
    search,
    directoryPath: `/collections${suffix}`,
    suffix,
  };
}

export function collectionTab(params: URLSearchParams, tab: string) {
  const next = new URLSearchParams(params);
  next.set('tab', tab);
  return next;
}

// Keep a selected game across audiences, but start a fresh evaluation of this shelf.
export function selectAudience(params: URLSearchParams, libraryId?: string) {
  const next = new URLSearchParams(params);
  if (libraryId) next.set('library', libraryId);
  else next.delete('library');
  for (const key of [
    'mode',
    'filter',
    'reason',
    'search',
  ])
    next.delete(key);
  return next;
}

export function shelfPreview(
  params: URLSearchParams,
  collectionId: string,
  libraryId: string,
  mode?: LibraryPreviewStatsView,
) {
  const next = selectAudience(params, libraryId);
  next.set('tab', 'preview');
  next.set('section', 'shelf');
  next.set('shelf', collectionId);
  if (mode) next.set('mode', mode);
  return next;
}

export function libraryPlacementReturn(value: unknown) {
  if (typeof value !== 'string' || !/^\/libraries\/[a-z0-9-]+\?/i.test(value)) return;
  const tab = new URLSearchParams(value.slice(value.indexOf('?') + 1)).get('tab');
  if (tab === 'collections' || tab === 'preview') return value;
}
