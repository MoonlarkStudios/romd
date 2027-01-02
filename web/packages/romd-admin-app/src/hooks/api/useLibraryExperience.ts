import { listLibraryAttachments } from '@romd/admin-api-client';
import { useQuery } from '@tanstack/react-query';
import { libraryManagementKeys } from './useLibraryManagement';

async function readAttachments(libraryId: string) {
  const response = await listLibraryAttachments({
    path: {
      libraryId,
    },
  });
  if (response.error || !response.data) throw new Error('Could not load attached collections.');
  return response.data;
}

export function useLibraryAttachments(libraryId: string) {
  return useQuery({
    queryKey: [
      ...libraryManagementKeys.all,
      'attachments',
      libraryId,
    ],
    queryFn: () => readAttachments(libraryId),
  });
}
