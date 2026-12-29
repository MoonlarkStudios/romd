import { Alert, Badge, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { type Library, previewLibraryConfiguration } from '@romd/admin-api-client';
import { useQueries } from '@tanstack/react-query';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';

export function collectionRole(library: Library, id: string) {
  const config = library.configuration;
  if (config?.sourceCollectionIds?.includes(id)) return 'Includes';
  if (config?.excludedCollectionIds?.includes(id)) return 'Excludes';
  if (config?.requiredCollectionIds?.includes(id)) return 'Requires';
  return null;
}

// A Published edge only changes after its source publishes. Follow saved edges for this edit.
export function affectedDrafts(libraries: Library[], id: string) {
  const affected = new Set(libraries.filter((l) => collectionRole(l, id)).map((l) => l.id));
  let size = 0;
  while (affected.size !== size) {
    size = affected.size;
    for (const library of libraries) {
      const config = library.configuration;
      if (
        (config?.sourceLibraryId &&
          config.sourceMode === 'LiveRules' &&
          affected.has(config.sourceLibraryId)) ||
        config?.libraryInputs?.some(
          (input) => input.mode === 'LiveRules' && affected.has(input.libraryId),
        )
      ) {
        affected.add(library.id);
      }
    }
  }
  return libraries.filter((l) => affected.has(l.id));
}

export type PendingEdit = {
  titleIds: string[];
  adding: boolean;
  commit: () => void;
};
export function CollectionImpact({
  libraries,
  collectionId,
  audienceNames,
  edit,
  close,
  unavailable,
}: {
  libraries: Library[];
  collectionId: string;
  audienceNames?: string;
  edit: PendingEdit;
  close: () => void;
  unavailable: boolean;
}) {
  const queries = useQueries({
    queries: libraries.map((library) => ({
      queryKey: [
        'collection-impact',
        library.id,
        collectionId,
        edit.adding,
        edit.titleIds,
      ],
      staleTime: 0,
      gcTime: 0,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (!library.configuration) throw new Error('Invalid library settings');
        const result = await previewLibraryConfiguration({
          path: {
            libraryId: library.id,
          },
          signal,
          body: {
            configuration: library.configuration,
            view: 'all',
            limit: 24,
            collectionChange: {
              collectionId,
              adding: edit.adding,
              titleIds: edit.titleIds,
            },
          },
        });
        if (!result.data || result.error) throw new Error('Could not evaluate this edit.');
        return result.data;
      },
    })),
  });
  const pending = queries.some((q) => q.isFetching);
  const incomplete = unavailable || queries.some((q) => q.isError);
  return (
    <Modal
      opened
      centered
      title="Review shared edit"
      onClose={close}
    >
      <Stack>
        <Text size="sm">
          {edit.adding ? 'Adding' : 'Removing'} {edit.titleIds.length}{' '}
          {edit.titleIds.length === 1 ? 'game' : 'games'} changes shared shelves immediately for
          games people can access. Game access changes only after publication.
        </Text>
        {audienceNames && <Text size="sm">Shelves update immediately in {audienceNames}.</Text>}
        <Text
          fw={600}
          size="sm"
        >
          Draft changes for the selected games
        </Text>
        {libraries.map((library, index) => {
          const result = queries[index];
          const data = result.data;
          return (
            <Stack
              key={library.id}
              gap={4}
            >
              <Group gap="xs">
                <Text
                  fw={600}
                  size="sm"
                >
                  {library.name}
                </Text>
                <Badge variant="light">
                  {collectionRole(library, collectionId) ?? 'Via Live rules'}
                </Badge>
              </Group>
              <Text
                size="sm"
                role="status"
              >
                {result.isFetching
                  ? 'Checking draft…'
                  : !data
                    ? 'Impact unavailable'
                    : data.addedCount +
                      ' gained · ' +
                      data.removedCount +
                      ' lost · ' +
                      (data.matchingCount - data.addedCount) +
                      ' stay eligible · ' +
                      (edit.titleIds.length - data.matchingCount - data.removedCount) +
                      ' stay hidden'}
              </Text>
            </Stack>
          );
        })}
        {incomplete && (
          <Alert color="yellow">
            Some drafts could not be checked. The effects of this edit may be incomplete.
          </Alert>
        )}
        <Group justify="flex-end">
          <Button
            variant="subtle"
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            {...workspaceActionProps}
            disabled={pending}
            onClick={() => {
              close();
              edit.commit();
            }}
          >
            {incomplete
              ? 'Save without full preview'
              : edit.adding
                ? 'Add to collection'
                : 'Remove from collection'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
