import { Alert, Box, Button, Group, Paper, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { Rom } from '@romd/admin-api-client';
import { useSearchParams } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { DEFAULT_ROW_HEIGHT, VirtualList } from '../../components/power-ui';
import { useDeleteRom } from '../../hooks/api/useRoms';
import { usePermissions } from '../../hooks/usePermissions';
import { RomRow } from '../Library/RomRow';
import { useLibraryData } from '../Library/useLibraryData';

/**
 * The unidentified-files tray: stored ROMs that matched no DAT entry.
 */
export function UnidentifiedList() {
  const { canManageTitles } = usePermissions();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set('tab', 'attention');

  const libraryData = useLibraryData('Unidentified');
  const deleteRomMutation = useDeleteRom();

  const handleDelete = (rom: Rom) => {
    if (
      !canManageTitles ||
      !window.confirm(`Delete ${rom.originalFilename}? This cannot be undone.`)
    )
      return;
    deleteRomMutation.mutate(rom.id);
  };

  return (
    <Paper
      withBorder
      radius="md"
      style={{
        overflow: 'hidden',
      }}
    >
      {deleteRomMutation.isError && (
        <Alert
          color="red"
          withCloseButton
          closeButtonLabel="Dismiss deletion error"
          onClose={() => deleteRomMutation.reset()}
        >
          Could not delete the file. Open its actions to try again.
        </Alert>
      )}
      {libraryData.isError && (
        <Alert color="red">
          Unidentified files could not be loaded.
          <Button
            variant="subtle"
            onClick={() => void libraryData.refetch()}
          >
            Retry files
          </Button>
        </Alert>
      )}
      <Group
        gap={0}
        align="stretch"
        wrap="nowrap"
        style={{
          height: 420,
        }}
      >
        <Box
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <Box
            style={{
              flex: 1,
              position: 'relative',
            }}
          >
            <Box
              style={{
                position: 'absolute',
                inset: 0,
                overflow: 'hidden',
              }}
            >
              <VirtualList
                items={libraryData.items}
                rowHeight={DEFAULT_ROW_HEIGHT}
                getItemKey={(rom: Rom) => rom.id}
                renderItem={(rom: Rom, _index: number, isSelected: boolean) => (
                  <RomRow
                    rom={rom}
                    to={`/roms/${rom.id}?${next}`}
                    isSelected={isSelected}
                    onDelete={
                      canManageTitles && !deleteRomMutation.isPending ? handleDelete : undefined
                    }
                    compact={isMobile}
                  />
                )}
                isLoading={libraryData.isLoading}
                emptyContent={!libraryData.isError && <EmptyState title="No unidentified files" />}
                height="100%"
                onScrollEnd={libraryData.hasMore ? libraryData.loadMore : undefined}
                striped
                highlightOnHover
              />
            </Box>
          </Box>
          <Group
            justify="space-between"
            px="md"
            py="xs"
            style={{
              borderTop: '1px solid var(--mantine-color-default-border)',
              flexShrink: 0,
            }}
          >
            <Text
              size="xs"
              c="dimmed"
            >
              {libraryData.items.length.toLocaleString()}{' '}
              {libraryData.items.length === 1 ? 'file' : 'files'} loaded
            </Text>
            {libraryData.hasMore && (
              <Button
                size="compact-xs"
                variant="subtle"
                loading={libraryData.isFetchingNextPage}
                onClick={() => void libraryData.loadMore()}
              >
                Load more files
              </Button>
            )}
          </Group>
        </Box>
      </Group>
    </Paper>
  );
}
