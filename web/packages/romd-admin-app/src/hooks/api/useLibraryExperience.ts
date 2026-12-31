import {
  type LibraryAttachmentRequest,
  listLibraryAttachments,
  replaceLibraryAttachments,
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

async function saveAttachments(libraryId: string, collections: LibraryAttachmentRequest[]) {
  const response = await replaceLibraryAttachments({
    path: {
      libraryId,
    },
    body: {
      collections,
    },
  });
  if (response.error)
    throw new Error(response.error.detail ?? 'Could not save collection placement.');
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
  const current = (await readAttachments(libraryId)).map(({ collectionId, isFeatured }) => ({
    collectionId,
    isFeatured,
  }));
  if ('append' in edit) {
    if (current.some((row) => row.collectionId === edit.append)) return;
    return saveAttachments(libraryId, [
      ...current,
      {
        collectionId: edit.append,
        isFeatured: true,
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
    return saveAttachments(libraryId, remaining);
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
  return saveAttachments(libraryId, edit.collections);
}

export function useSetLibraryAttachments(libraryId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (edit: PlacementEdit) => editAttachments(libraryId, edit),
    onSettled: () => invalidateLibraries(client),
  });
}

export function useAttachCollectionToLibraries(collectionId: string, confirmSmart = false) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (libraryIds: string[]) => {
      const results = await Promise.allSettled(
        libraryIds.map((libraryId) =>
          editAttachments(libraryId, {
            append: collectionId,
            confirmSmart,
          }),
        ),
      );
      return results.flatMap((result, index) =>
        result.status === 'fulfilled'
          ? []
          : [
              {
                libraryId: libraryIds[index],
                message:
                  result.reason instanceof Error
                    ? result.reason.message
                    : 'Could not attach collection.',
              },
            ],
      );
    },
    onSuccess: () => invalidateLibraries(client),
  });
}
