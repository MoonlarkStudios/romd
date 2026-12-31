import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { useMutation } from '@tanstack/react-query';
import { loadCollectionDetail } from '../../hooks/api/useCollectionManagement';
import type { LibraryFormState } from './libraryForm';

export function conversionDelta(handpicks: string[], members: Set<string>) {
  const original = new Set(handpicks);
  return {
    includeTitleIds: handpicks.filter((id) => !members.has(id)),
    excludeTitleIds: [
      ...members,
    ].filter((id) => !original.has(id)),
  };
}

export function HandpickConversion({
  form,
  library,
  preserve,
  apply,
}: {
  form: LibraryFormState;
  library: Library;
  preserve: boolean;
  apply: (patch: Partial<LibraryFormState>, guard: boolean) => void;
}) {
  const config = library.configuration;
  const picks = (config?.includeTitleIds ?? []).filter(
    (id) => !config?.excludeTitleIds?.includes(id),
  );
  const ids = form.sourceCollectionIds;
  const compare = useMutation({
    mutationFn: async () => {
      const members = new Set<string>();
      for (const id of ids) {
        const detail = await loadCollectionDetail(id);
        for (const item of detail.items) members.add(item.titleId);
      }
      return {
        key: JSON.stringify([
          ids,
          picks,
        ]),
        delta: conversionDelta(picks, members),
      };
    },
  });
  const delta =
    compare.data?.key ===
    JSON.stringify([
      ids,
      picks,
    ])
      ? compare.data.delta
      : null;
  const compatible =
    !form.includeMatchingGames &&
    !form.includeAllTrackedGames &&
    !form.bundles.length &&
    !form.libraryInputs.length &&
    !form.excludedCollectionIds.length &&
    !form.requiredCollectionIds.length;
  return (
    <Alert
      title="Convert handpicks"
      color={preserve ? 'teal' : 'blue'}
    >
      <Stack gap="xs">
        <Text size="sm">
          {preserve
            ? 'The original selection will be checked again when you save.'
            : 'Individual additions stay included when a game leaves a list. Choose collections below to compare them with your ' +
              picks.length +
              ' original handpicks.'}
        </Text>
        {!compatible ? (
          <Text size="sm">
            For an exact conversion, start with just collections. You can combine other sources
            after saving.
          </Text>
        ) : (
          <Group gap="xs">
            <Button
              type="button"
              size="compact-sm"
              variant="light"
              disabled={!ids.length}
              loading={compare.isPending}
              onClick={() => compare.mutate()}
            >
              Compare handpicks
            </Button>
            <Button
              type="button"
              size="compact-sm"
              variant="subtle"
              onClick={() =>
                apply(
                  {
                    includeTitleIds: [],
                    excludeTitleIds: [],
                  },
                  false,
                )
              }
            >
              Start from collections only
            </Button>
          </Group>
        )}
        {compare.isError && (
          <Text role="alert">Could not check every collection. Try comparing again.</Text>
        )}
        {compatible && delta && (
          <>
            <Text size="sm">
              {picks.length - delta.includeTitleIds.length} follow collections ·{' '}
              {delta.includeTitleIds.length} kept individually · {delta.excludeTitleIds.length} new
              games excluded. Audience limits still apply.
            </Text>
            {!preserve && (
              <Button
                type="button"
                onClick={() => apply(delta, true)}
              >
                Keep exact selection
              </Button>
            )}
          </>
        )}
      </Stack>
    </Alert>
  );
}
