import { useQuery, useQueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { QueryProvider } from './QueryProvider';

it('keeps the active library through Strict Mode replay and releases its queries on exit', async () => {
  const key = [
    'catalog',
  ];
  const { result, unmount } = renderHook(
    () => {
      useQuery({
        queryKey: key,
        initialData: 'Family',
        queryFn: async () => 'Family',
      });
      return useQueryClient();
    },
    {
      wrapper: QueryProvider,
      reactStrictMode: true,
    },
  );
  const client = result.current;
  await Promise.resolve();
  expect(client.getQueryData(key)).toBe('Family');

  unmount();
  await Promise.resolve();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});
