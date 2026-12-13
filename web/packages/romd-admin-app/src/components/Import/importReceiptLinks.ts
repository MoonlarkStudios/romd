export const importHistoryUrl = '/jobs?type=upload';
export const uploadImportUrl = '/roms/import';
export const serverImportUrl = `${uploadImportUrl}?source=server`;

/** Only pass the Jobs list or the server import tab through file and catalog review. */
export function importHistoryState(state: unknown) {
  if (!state || typeof state !== 'object' || !('historyUrl' in state)) return undefined;
  const { historyUrl } = state;
  return typeof historyUrl === 'string' &&
    (historyUrl === serverImportUrl || historyUrl === '/jobs' || historyUrl.startsWith('/jobs?'))
    ? {
        historyUrl,
      }
    : undefined;
}

export function importReceiptUrl(
  jobId: string,
  filter = 'all',
  search = '',
  cursor?: string,
  item?: string,
): string {
  const query = receiptFilters(filter, search, cursor, item).toString();
  return `/jobs/${encodeURIComponent(jobId)}${query ? `?${query}` : ''}#import-results`;
}

export function receiptFilters(
  filter: string,
  search: string,
  cursor?: string,
  item?: string,
): URLSearchParams {
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('fileOutcome', filter);
  if (search) params.set('fileQuery', search.slice(0, 200));
  if (cursor) params.set('fileCursor', cursor);
  if (item) params.set('fileItem', item);
  return params;
}

export function importResultTarget(path: string, jobId: string, receipt: URLSearchParams) {
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('importJob', jobId);
  for (const [key, value] of receipt) params.set(key, value);
  return `${pathname}?${params}`;
}

export function importReceiptReturn(params: URLSearchParams): string | undefined {
  const id = params.get('importJob');
  return id && /^[a-z0-9-]+$/i.test(id)
    ? importReceiptUrl(
        id,
        params.get('fileOutcome') || 'all',
        params.get('fileQuery') ?? '',
        params.get('fileCursor') || undefined,
        params.get('fileItem') || undefined,
      )
    : undefined;
}
