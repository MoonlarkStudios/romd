import type { SystemHealth } from '@romd/admin-api-client';
import { getServerHealth } from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';

export interface HealthStats {
  totalRoms: number;
  identifiedCount: number;
  unidentifiedCount: number;
  routedCount: number;
  unroutedCount: number;
  failedJobCount: number;
}

export const healthStatsKeys = {
  all: [
    'dashboard',
    'health',
  ] as const,
};

export const mapHealthStats = (dto: SystemHealth): HealthStats => ({
  totalRoms: dto.totalRoms,
  identifiedCount: dto.identifiedCount,
  unidentifiedCount: dto.unidentifiedCount,
  routedCount: dto.routedCount,
  unroutedCount: dto.unroutedCount,
  failedJobCount: dto.failedJobCount,
});

export function useHealthStats() {
  return useQuery({
    queryKey: healthStatsKeys.all,
    queryFn: async ({ signal }): Promise<HealthStats> => {
      const response = await getServerHealth({
        signal,
      });
      if (response.error || !response.data) {
        throw new Error('Failed to fetch health stats');
      }
      return mapHealthStats(response.data as SystemHealth);
    },
    // File counts receive realtime signals. The per-user failure count also changes on archive.
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}
