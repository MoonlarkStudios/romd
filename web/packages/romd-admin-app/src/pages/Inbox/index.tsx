import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  Menu,
  Modal,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { Dat } from '@romd/admin-api-client';
import { IconArrowLeft, IconDots, IconInboxOff, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { AsyncBoundary } from '../../components/AsyncBoundary';
import { EmptyState } from '../../components/EmptyState';
import {
  importHistoryState,
  importReceiptReturn,
} from '../../components/Import/importReceiptLinks';
import workspace from '../../components/Workspace/Workspace.module.css';
import { useUnroutedDats } from '../../hooks/api/useDats';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { useLibraryStats, usePurgeUnidentifiedRoms } from '../../hooks/api/useRoms';
import { usePermissions } from '../../hooks/usePermissions';
import { NewSystemModal } from './NewSystemModal';
import { UnidentifiedList } from './UnidentifiedList';
import { UnroutedDatCard } from './UnroutedDatCard';
import { useRoutingResults } from './useRoutingResults';

export function Inbox({ embedded = false }: { embedded?: boolean }) {
  const [params, setParams] = useSearchParams();
  const datId = params.get('dat');
  const receipt = importReceiptReturn(params);
  const history = importHistoryState(useLocation().state);
  const { canManageTitles } = usePermissions();
  const unroutedQuery = useUnroutedDats();
  const platformsQuery = usePlatforms();
  const statsQuery = useLibraryStats();
  const purgeMutation = usePurgeUnidentifiedRoms();
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [creation, setCreation] = useState<{
    target: Dat;
    rememberAlias: boolean;
  } | null>(null);
  const { results, onAssigned, dismiss } = useRoutingResults();

  const stats = statsQuery.isSuccess ? statsQuery.data : undefined;
  const unroutedDats = unroutedQuery.data ?? [];
  const targetDats = unroutedDats.filter(
    (dat) =>
      (!datId || dat.id === datId) &&
      (!unroutedQuery.isFetching || !results.some((result) => result.dat.id === dat.id)),
  );
  const allCaughtUp =
    unroutedQuery.isSuccess &&
    !datId &&
    unroutedDats.length === 0 &&
    stats?.unidentifiedCount === 0 &&
    stats.unroutedCount === 0;

  return (
    <Stack gap="lg">
      {receipt && (
        <Button
          component={Link}
          to={receipt}
          state={history}
          variant="subtle"
          color="gray"
          p={0}
          leftSection={<IconArrowLeft size={15} />}
          w="fit-content"
        >
          Back to import results
        </Button>
      )}
      {datId && (
        <Group justify="space-between">
          <Text size="sm">Catalog from this import</Text>
          <Button
            variant="subtle"
            onClick={() =>
              setParams(
                (prior) => {
                  const next = new URLSearchParams(prior);
                  next.delete('dat');
                  return next;
                },
                {
                  state: history,
                },
              )
            }
          >
            Show all catalogs
          </Button>
        </Group>
      )}
      {datId &&
        unroutedQuery.isSuccess &&
        targetDats.length === 0 &&
        !results.some((result) => result.dat.id === datId) && (
          <Alert color="gray">This catalog has been routed or is no longer available.</Alert>
        )}
      {!embedded && (
        <Title
          order={1}
          className={workspace.heading}
        >
          Inbox
        </Title>
      )}
      {results.map(({ dat, system, saving, error }) => (
        <Alert
          key={dat.id}
          color={error ? 'orange' : 'teal'}
          title={error ? 'Catalog assigned, alias not saved' : 'Catalog assigned'}
          role={error ? 'alert' : 'status'}
          withCloseButton={!saving}
          closeButtonLabel="Dismiss assignment result"
          onClose={() => dismiss(dat.id)}
        >
          <Stack gap="xs">
            <Text size="sm">
              {dat.name} assigned to{' '}
              <Anchor
                component={Link}
                to={`/systems/${system.key}`}
                size="sm"
              >
                {system.name}
              </Anchor>
              .
            </Text>
            {saving && <Text size="sm">Saving alias…</Text>}
            {error && (
              <Group gap="sm">
                <Text size="sm">{error}</Text>
                <Button
                  variant="default"
                  size="xs"
                  onClick={() => onAssigned(dat, system, true)}
                >
                  Retry alias
                </Button>
              </Group>
            )}
          </Stack>
        </Alert>
      ))}
      {purgeMutation.isSuccess && (
        <Alert
          role="status"
          color="teal"
          withCloseButton
          closeButtonLabel="Dismiss deletion result"
          onClose={() => purgeMutation.reset()}
        >
          Removed {purgeMutation.data.deletedCount.toLocaleString()} unidentified{' '}
          {purgeMutation.data.deletedCount === 1 ? 'file' : 'files'}.
          {purgeMutation.data.reclaimedFileCount > 0 &&
            ` Reclaimed ${purgeMutation.data.reclaimedFileCount.toLocaleString()} stored ${purgeMutation.data.reclaimedFileCount === 1 ? 'file' : 'files'}.`}
        </Alert>
      )}
      {allCaughtUp ? (
        <EmptyState
          icon={<IconInboxOff size={48} />}
          title="You're all caught up"
          description="Every DAT is routed and every stored file is identified. New uploads that need attention will land here."
        />
      ) : (
        <>
          {!datId && statsQuery.isError && (
            <Alert
              color="red"
              title="File counts unavailable"
            >
              <Button
                variant="subtle"
                onClick={() => void statsQuery.refetch()}
              >
                Retry file counts
              </Button>
            </Alert>
          )}
          {!datId && stats && (stats.unroutedCount > 0 || stats.unidentifiedCount > 0) && (
            <Group gap="sm">
              {stats.unroutedCount > 0 && (
                <Button
                  component={Link}
                  to="/roms?tab=all&status=unrouted"
                  variant="light"
                >
                  Review {stats.unroutedCount.toLocaleString()} unrouted{' '}
                  {stats.unroutedCount === 1 ? 'file' : 'files'}
                </Button>
              )}
              {stats.unidentifiedCount > 0 && (
                <Button
                  component={Link}
                  to="/roms?tab=all&status=unidentified"
                  variant="light"
                >
                  Review {stats.unidentifiedCount.toLocaleString()} unidentified{' '}
                  {stats.unidentifiedCount === 1 ? 'file' : 'files'}
                </Button>
              )}
            </Group>
          )}
          <Stack gap="sm">
            <Title
              order={2}
              className={workspace.sectionHeading}
            >
              Unrouted DATs{unroutedQuery.isSuccess && ` (${targetDats.length.toLocaleString()})`}
            </Title>
            {platformsQuery.isError && canManageTitles && targetDats.length > 0 && (
              <Alert
                color="red"
                title="Systems unavailable"
              >
                <Button
                  variant="subtle"
                  onClick={() => void platformsQuery.refetch()}
                >
                  Retry systems
                </Button>
              </Alert>
            )}
            <AsyncBoundary
              query={unroutedQuery}
              loadingFallback={
                <Skeleton
                  height={120}
                  radius="md"
                />
              }
              emptyFallback={
                !datId && (
                  <EmptyState
                    title="No unrouted DATs"
                    description="Catalogs that ROMD cannot match by header name will appear here."
                    size="sm"
                  />
                )
              }
            >
              {() => (
                <Stack gap="sm">
                  {targetDats.map((summary) => (
                    <UnroutedDatCard
                      key={summary.id}
                      summary={summary}
                      platforms={platformsQuery.data ?? []}
                      canRoute={canManageTitles}
                      onAssigned={onAssigned}
                      onCreateSystem={(target, rememberAlias) =>
                        setCreation({
                          target,
                          rememberAlias,
                        })
                      }
                    />
                  ))}
                </Stack>
              )}
            </AsyncBoundary>
          </Stack>

          {!datId && (
            <Stack gap="sm">
              <Group justify="space-between">
                <Title
                  order={2}
                  className={workspace.sectionHeading}
                >
                  Unidentified files{stats && ` (${stats.unidentifiedCount.toLocaleString()})`}
                </Title>
                {canManageTitles && stats && stats.unidentifiedCount > 0 && (
                  <Menu position="bottom-end">
                    <Menu.Target>
                      <ActionIcon
                        aria-label="Unidentified file actions"
                        variant="subtle"
                        color="gray"
                      >
                        <IconDots size={18} />
                      </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item
                        color="red"
                        leftSection={<IconTrash size={16} />}
                        onClick={() => {
                          purgeMutation.reset();
                          setConfirmPurge(true);
                        }}
                      >
                        Delete all unidentified files
                      </Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                )}
              </Group>
              {stats?.unidentifiedCount === 0 ? (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  No unidentified files.
                </Text>
              ) : (
                <>
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    Open a file to check its hashes. Import a matching DAT to identify files by
                    checksum.
                  </Text>
                  <UnidentifiedList />
                </>
              )}
            </Stack>
          )}
        </>
      )}

      {creation && (
        <NewSystemModal
          {...creation}
          onAssigned={onAssigned}
          onClose={() => setCreation(null)}
        />
      )}
      <Modal
        opened={confirmPurge}
        onClose={() => {
          if (!purgeMutation.isPending) setConfirmPurge(false);
        }}
        title="Delete all unidentified files?"
        centered
      >
        <Stack>
          <Text size="sm">
            This deletes every unidentified file across the server, including files outside the
            visible list. This cannot be undone.
          </Text>
          {purgeMutation.isError && (
            <Alert color="red">Could not delete the files. Try again.</Alert>
          )}
          <Group justify="flex-end">
            <Button
              variant="default"
              disabled={purgeMutation.isPending}
              onClick={() => setConfirmPurge(false)}
            >
              Cancel
            </Button>
            <Button
              color="red"
              disabled={!stats?.unidentifiedCount || !canManageTitles}
              loading={purgeMutation.isPending}
              onClick={() =>
                purgeMutation.mutate(undefined, {
                  onSuccess: () => setConfirmPurge(false),
                })
              }
            >
              Delete all {stats?.unidentifiedCount.toLocaleString()}{' '}
              {stats?.unidentifiedCount === 1 ? 'file' : 'files'}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
