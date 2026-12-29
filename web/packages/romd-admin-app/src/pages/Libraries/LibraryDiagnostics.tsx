import { Accordion, Alert, Badge, Button, Group, Skeleton, Stack, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { TitleSearchSelect } from '../../components/TitleSearchSelect';
import {
  useLibraryTitleReleaseDiagnostics,
  useLibraryTitleVisibility,
} from '../../hooks/api/useLibraryManagement';
import { GameVisibility } from './GameVisibility';
import { exclusionReasons } from './libraryEvaluation';

export function LibraryDiagnostics({
  libraryId,
  published = true,
}: {
  libraryId: string;
  published?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const control = useRef<HTMLButtonElement>(null);
  const titleId = params.get('inspect') || null;
  useEffect(() => {
    if (titleId) control.current?.focus();
  }, [
    titleId,
  ]);
  const visibility = useLibraryTitleVisibility(libraryId, titleId);
  const query = useLibraryTitleReleaseDiagnostics(published ? libraryId : null, titleId);
  return (
    <Accordion
      variant="separated"
      radius="md"
      defaultValue={titleId ? 'diagnostics' : undefined}
    >
      <Accordion.Item value="diagnostics">
        <Accordion.Control ref={control}>Game visibility</Accordion.Control>
        <Accordion.Panel>
          <Stack>
            <TitleSearchSelect
              label={titleId ? 'Find another game' : 'Inspect a game'}
              placeholder="Search the catalog"
              value={titleId}
              clearAfterSelect
              onChange={(id) => {
                const next = new URLSearchParams(params);
                if (id) next.set('inspect', id);
                else next.delete('inspect');
                setParams(next, {
                  state,
                  preventScrollReset: true,
                });
              }}
            />
            {titleId && <GameVisibility visibility={visibility} />}
            {published && titleId && query.isPending && <Skeleton h={70} />}
            {query.isError && (
              <Alert color="red">
                Could not load published release rules.{' '}
                <Button
                  variant="subtle"
                  size="compact-sm"
                  onClick={() => void query.refetch()}
                >
                  Retry
                </Button>
              </Alert>
            )}
            {titleId &&
              visibility.data?.isPublished &&
              query.isSuccess &&
              query.data.length === 0 && (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  No release details in the last publication.
                </Text>
              )}
            {!!query.data?.length && (
              <details>
                <summary>Published release rules ({query.data.length})</summary>
                <Stack
                  mt="sm"
                  gap="xs"
                >
                  {query.data.map((row) => (
                    <Group
                      key={row.id}
                      justify="space-between"
                    >
                      <Stack gap={2}>
                        <Text
                          size="sm"
                          fw={550}
                        >
                          {row.name}
                        </Text>
                        {row.blockReason && (
                          <Text
                            size="xs"
                            c="dimmed"
                          >
                            {exclusionReasons[row.blockReason] ??
                              'Excluded by the published release rules'}
                          </Text>
                        )}
                        {row.vfsPathError && (
                          <Text
                            size="xs"
                            c="orange"
                          >
                            VFS unavailable: {row.vfsPathError}
                          </Text>
                        )}
                      </Stack>
                      <Badge color={row.isExposed ? 'green' : 'gray'}>
                        {row.isExposed ? 'Allowed' : 'Excluded'}
                      </Badge>
                    </Group>
                  ))}
                </Stack>
              </details>
            )}
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
