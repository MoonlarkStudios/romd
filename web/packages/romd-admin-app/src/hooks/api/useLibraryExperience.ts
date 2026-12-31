import {
  getLibrarySetup,
  type LibraryAttachmentRequest,
  listLibraryAttachments,
  updateLibrarySetup,
} from '@romd/admin-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invalidateLibraries, libraryManagementKeys } from './useLibraryManagement';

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

type PlacementEdit =
  | {
      append: string;
      confirmSmart?: boolean;
      created?: boolean;
    }
  | {
      detach: string;
    }
  | {
      expected: LibraryAttachmentRequest[];
      collections: LibraryAttachmentRequest[];
    };

async function editAttachments(libraryId: string, edit: PlacementEdit) {
  // The endpoint replaces the full list. Append and detach against current order.
  // Refuse a reorder or featured change if its starting layout has since changed.
  const path = {
    libraryId,
  };
  const { data } = await getLibrarySetup({
    path,
  });
  if (!data?.revision || !data.configuration?.shelves)
    throw new Error('Could not load the latest shelf layout.');
  const { configuration, revision } = data;
  const current = data.configuration.shelves;
  async function saveAttachments(collections: LibraryAttachmentRequest[]) {
    const response = await updateLibrarySetup({
      path,
      headers: {
        'If-Match': `"${revision}"`,
      },
      body: {
        ...configuration,
        shelves: collections,
      },
    });
    if (response.error || !response.data)
      throw new Error(response.error?.detail ?? 'Check the shelf layout before trying again.');
    return response.data;
  }
  if ('append' in edit) {
    if (current.some((row) => row.collectionId === edit.append)) return;
    return saveAttachments([
      ...current,
      {
        collectionId: edit.append,
        isFeatured: false,
        ...(edit.confirmSmart
          ? {
              confirmSmart: true,
            }
          : {}),
      },
    ]);
  }
  if ('detach' in edit) {
    const remaining = current.filter((row) => row.collectionId !== edit.detach);
    if (remaining.length === current.length) return;
    return saveAttachments(remaining);
  }
  if (
    current.length !== edit.expected.length ||
    current.some(
      (row, i) =>
        row.collectionId !== edit.expected[i].collectionId ||
        row.isFeatured !== edit.expected[i].isFeatured,
    )
  ) {
    throw new Error(
      'The shelf order or featured settings changed. Check the latest placements and try again.',
    );
  }
  return saveAttachments(edit.collections);
}

export function useSetLibraryAttachments(libraryId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (edit: PlacementEdit) => editAttachments(libraryId, edit),
    onSettled: () => invalidateLibraries(client),
  });
}
