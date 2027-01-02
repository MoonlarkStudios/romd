import type { Library } from '@romd/admin-api-client';

export function collectionRole(library: Library, id: string) {
  const config = library.configuration;
  if (
    config?.sourceCollectionIds?.includes(id) ||
    config?.bundles?.some(
      (bundle) => bundle.collectionIds.includes(id) && !bundle.skippedCollectionIds?.includes(id),
    )
  )
    return 'Includes';
  if (config?.excludedCollectionIds?.includes(id)) return 'Excludes';
  if (config?.requiredCollectionIds?.includes(id)) return 'Requires';
  return null;
}
