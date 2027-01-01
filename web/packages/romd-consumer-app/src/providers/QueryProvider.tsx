import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';

const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60 * 3,
        retry: 1,
      },
      mutations: {
        retry: false,
      },
    },
  });

interface QueryProviderProps {
  children: ReactNode;
}

export function QueryProvider({ children }: QueryProviderProps) {
  const [queryClient] = useState(createQueryClient);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // A library owns this client. Release reads after observers detach instead
      // of retaining every visited catalog until its cache timers expire.
      // Strict Mode reconnects synchronously. Leave pending writes alone.
      queueMicrotask(() => {
        if (!mounted.current) queryClient.getQueryCache().clear();
      });
    };
  }, [
    queryClient,
  ]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
