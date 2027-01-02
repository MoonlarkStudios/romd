export function reviewReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/catalog?')) return;
  if (new URLSearchParams(value.slice('/catalog?'.length)).get('view') === 'review') return value;
}

export function libraryInspectionPath(titleId: string, returnPath: string): string {
  return `/libraries?${new URLSearchParams({
    inspect: titleId,
    [reviewReturnPath(returnPath) ? 'reviewReturn' : 'titleReturn']: returnPath,
  })}`;
}

export function titleReturnPath(value: string | null) {
  return value &&
    /^\/titles\/[a-z0-9-]+\/(metadata|artwork|ratings|releases)(?:[?#]|$)/i.test(value)
    ? value
    : undefined;
}

export function collectionPreviewReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\/collections\/[a-z0-9-]+\?/i.test(value)) return;
  const query = new URLSearchParams(value.slice(value.indexOf('?') + 1));
  if (query.get('tab') === 'preview' && (query.get('inspect') || query.get('library')))
    return value;
}

export function libraryPreviewReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\/libraries\/[a-z0-9]+\?/i.test(value)) return;
  const query = new URLSearchParams(value.slice(value.indexOf('?') + 1));
  if (query.get('tab') === 'browse' || (query.get('tab') === 'preview' && query.get('inspect')))
    return value;
}
