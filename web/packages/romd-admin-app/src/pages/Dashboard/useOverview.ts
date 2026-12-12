import { listAuditEvents, listDats } from '@romd/admin-api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../contexts/AuthContext';
import { dashboardStatusBarKeys } from '../../hooks/api/useDashboardStatusBar';
import { datKeys } from '../../hooks/api/useDats';
import { useEnrichmentStats } from '../../hooks/api/useEnrichmentStats';
import { enrichmentWorkspaceCountsQuery } from '../../hooks/api/useEnrichmentWorkspace';
import { useHealthStats } from '../../hooks/api/useHealthStats';
import { useJobHistory } from '../../hooks/api/useJobHistory';
import { useLibraries, useLibrary } from '../../hooks/api/useLibraryManagement';
import { useDatSubscriptions, useManagedSystems } from '../../hooks/api/useManagedSystems';
import { useTrackedCollectionStats } from '../../hooks/api/useTrackedCollection';
import { usePermissions } from '../../hooks/usePermissions';

/** Composes existing domain summaries without downloading title lists or probing dependencies. */
export function useOverview() {
  const client = useQueryClient();
  const { user } = useAuth();
  const permissions = usePermissions();
  const assignedLibraryId = permissions.canManageUsers ? (user?.libraryId ?? null) : null;
  const assignedLibrary = useLibrary(assignedLibraryId);
  const libraries = useLibraries(permissions.canManageUsers);
  const systems = useManagedSystems('', {
    enabled: permissions.canManageUsers,
    pollProcessing: false,
  });
  const subscriptions = useDatSubscriptions({
    enabled: permissions.canManageUsers,
  });
  // Keep the summary bounded even when the inbox spans many pages.
  const unroutedDats = useQuery({
    queryKey: [
      ...datKeys.unrouted(),
      'overview',
    ],
    enabled: permissions.canManageTitles,
    queryFn: async ({ signal }) => {
      const response = await listDats({
        query: {
          unrouted: true,
          limit: 5,
        },
        signal,
      });
      if (response.error || !response.data) throw new Error('Could not load unrouted catalogs.');
      return response.data;
    },
    staleTime: 60_000,
  });
  const health = useHealthStats();
  const enrichment = useEnrichmentStats();
  // Shares the workspace's cache entry; the overview reads it on demand instead of polling.
  const enrichmentCounts = useQuery({
    ...enrichmentWorkspaceCountsQuery(''),
    enabled: permissions.canManageTitles,
    staleTime: 60_000,
  });
  const collection = useTrackedCollectionStats();
  const running = useJobHistory({
    outcome: 'running',
    archive: 'active',
    limit: 5,
  });
  const queued = useJobHistory({
    outcome: 'queued',
    archive: 'active',
    limit: 5,
  });
  const deferred = useJobHistory(
    {
      outcome: 'deferred',
      jobType: 'materialization',
      archive: 'active',
      limit: 5,
    },
    permissions.canManageUsers,
  );
  const partial = useJobHistory({
    outcome: 'partial',
    archive: 'active',
    limit: 5,
  });
  const audit = useQuery({
    queryKey: [
      'admin-audit',
      'overview',
    ],
    enabled: permissions.canManageUsers,
    queryFn: async ({ signal }) => {
      const response = await listAuditEvents({
        query: {
          limit: 5,
        },
        signal,
      });
      if (response.error || !response.data)
        throw new Error('Could not load administrative changes.');
      return response.data;
    },
    staleTime: 60_000,
  });
  const queries = [
    health,
    enrichment,
    collection,
    running,
    queued,
    partial,
    ...(permissions.canManageTitles
      ? [
          enrichmentCounts,
          unroutedDats,
        ]
      : []),
    ...(permissions.canManageUsers
      ? [
          audit,
          deferred,
          libraries,
          systems,
          subscriptions,
        ]
      : []),
    ...(assignedLibraryId
      ? [
          assignedLibrary,
        ]
      : []),
  ];
  return {
    permissions,
    consumerPortalUrl: user?.consumerPortalUrl,
    assignedLibrary,
    libraries,
    systems,
    subscriptions,
    unroutedDats,
    health,
    enrichment,
    enrichmentCounts,
    collection,
    running,
    queued,
    deferred,
    partial,
    audit,
    refreshing: queries.some((query) => query.isFetching),
    refresh: () =>
      Promise.allSettled([
        ...queries.map((query) => query.refetch()),
        client.refetchQueries({
          queryKey: dashboardStatusBarKeys.all,
          type: 'active',
        }),
      ]),
  };
}
