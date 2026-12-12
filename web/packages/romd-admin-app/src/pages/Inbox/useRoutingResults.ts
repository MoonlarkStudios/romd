import type { Dat, SystemResource } from '@romd/admin-api-client';
import { useState } from 'react';
import { useAddPlatformAlias } from '../../hooks/api/usePlatformManagement';

type Destination = Pick<SystemResource, 'name' | 'key'>;
export type OnAssigned = (dat: Dat, system: Destination, rememberAlias: boolean) => void;

interface RoutingResult {
  dat: Dat;
  system: Destination;
  saving?: boolean;
  error?: string;
}

// A successful assignment removes the card from the queue, even if its alias is still saving.
export function useRoutingResults() {
  const [results, setResults] = useState<RoutingResult[]>([]);
  const addAlias = useAddPlatformAlias();
  const show = (result: RoutingResult) =>
    setResults((current) => [
      result,
      ...current.filter((item) => item.dat.id !== result.dat.id && (item.saving || item.error)),
    ]);

  const onAssigned: OnAssigned = async (dat, system, rememberAlias) => {
    if (!rememberAlias) {
      show({
        dat,
        system,
      });
      return;
    }
    show({
      dat,
      system,
      saving: true,
    });
    try {
      await addAlias.mutateAsync({
        systemKey: system.key,
        type: 'name',
        value: dat.name,
      });
      show({
        dat,
        system,
      });
    } catch (error) {
      show({
        dat,
        system,
        error: error instanceof Error ? error.message : 'Could not save the alias.',
      });
    }
  };

  return {
    results,
    onAssigned,
    dismiss: (id: string) => setResults((current) => current.filter((item) => item.dat.id !== id)),
  };
}
