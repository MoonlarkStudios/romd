import { Alert, Badge, Button, Checkbox, Group, Paper, Select, Stack, Text } from '@mantine/core';
import type { Dat, SystemResource } from '@romd/admin-api-client';
import { IconDatabase, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useAssignDatPlatform } from '../../hooks/api/useDats';
import type { OnAssigned } from './useRoutingResults';

export interface UnroutedDatCardProps {
  summary: Dat;
  platforms: SystemResource[];
  /** Whether the current user can route DATs (Manager+) */
  canRoute: boolean;
  onAssigned: OnAssigned;
  /** Opens the new-system modal seeded with this DAT */
  onCreateSystem: (summary: Dat, rememberAlias: boolean) => void;
}

/**
 * One unrouted DAT with its routing controls. Assigning routes the DAT and,
 * when "remember" is checked, saves the DAT's header name as a name alias of
 * the chosen system — so the next DAT with this header routes itself.
 */
export function UnroutedDatCard({
  summary,
  platforms,
  canRoute,
  onCreateSystem,
  onAssigned,
}: UnroutedDatCardProps) {
  const dat = summary;
  const [selectedPlatformId, setSelectedPlatformId] = useState<string | null>(null);
  const [rememberAlias, setRememberAlias] = useState(true);

  const assignMutation = useAssignDatPlatform();

  const gameCount = Number(dat.gameCount ?? 0);
  const matchCount = dat.matchedRomFileCount;
  const isAssigning = assignMutation.isPending;
  const platform = platforms.find((item) => item.key === selectedPlatformId);
  const handleAssign = async () => {
    if (!platform || isAssigning) return;
    try {
      await assignMutation.mutateAsync({
        datId: dat.id,
        systemKey: platform.key,
      });
    } catch {
      // The card stays in the queue and displays the assignment error below.
      return;
    }
    onAssigned(dat, platform, rememberAlias);
  };

  return (
    <Paper
      p="lg"
      radius="md"
      withBorder
    >
      <Stack gap="sm">
        <Group
          justify="space-between"
          gap="sm"
        >
          <Group
            wrap="nowrap"
            gap="sm"
            style={{
              minWidth: 0,
            }}
          >
            <IconDatabase
              size={20}
              color="var(--mantine-color-dimmed)"
              style={{
                flexShrink: 0,
              }}
            />
            <div
              style={{
                minWidth: 0,
              }}
            >
              <Text
                fw={600}
                truncate
              >
                {dat.name}
              </Text>
              <Group
                gap={8}
                mt={2}
              >
                <Badge
                  size="sm"
                  variant="light"
                  color="gray"
                  radius="sm"
                >
                  {dat.type}
                </Badge>
                {dat.version && (
                  <Text
                    size="xs"
                    c="dimmed"
                    style={{
                      fontFamily: 'var(--mantine-font-family-monospace)',
                    }}
                  >
                    v{dat.version}
                  </Text>
                )}
              </Group>
            </div>
          </Group>

          <Stack
            gap={0}
            align="flex-end"
            style={{
              flexShrink: 0,
            }}
          >
            <Text
              size="sm"
              c="dimmed"
            >
              {gameCount.toLocaleString()} {gameCount === 1 ? 'game' : 'games'}
            </Text>
            {matchCount !== undefined && matchCount > 0 && (
              <Text
                size="sm"
                c="dimmed"
              >
                {matchCount.toLocaleString()} matching stored {matchCount === 1 ? 'file' : 'files'}
              </Text>
            )}
          </Stack>
        </Group>

        {canRoute ? (
          <Stack gap="xs">
            <Group gap="sm">
              <Select
                placeholder="Assign to system..."
                data={platforms.map((p) => ({
                  value: p.key,
                  label: p.name,
                }))}
                value={selectedPlatformId}
                onChange={(key) => {
                  assignMutation.reset();
                  setSelectedPlatformId(key);
                }}
                searchable
                disabled={isAssigning}
                style={{
                  flex: '1 1 220px',
                  maxWidth: 320,
                }}
                aria-label="Assign to system"
              />
              <Button
                {...workspaceActionProps}
                onClick={handleAssign}
                disabled={!platform}
                loading={isAssigning}
              >
                Assign
              </Button>
              <Button
                {...workspaceActionProps}
                variant="light"
                leftSection={<IconPlus size={16} />}
                onClick={() => onCreateSystem(summary, rememberAlias)}
                disabled={isAssigning}
              >
                New System
              </Button>
            </Group>
            <Checkbox
              size="sm"
              disabled={isAssigning}
              checked={rememberAlias}
              onChange={(e) => setRememberAlias(e.currentTarget.checked)}
              label={`Remember "${dat.name}" as an alias — future DATs with this header route automatically`}
            />
            {assignMutation.isError && (
              <Alert
                color="red"
                title="Could not assign catalog"
              >
                Check the selected system and try again.
              </Alert>
            )}
          </Stack>
        ) : (
          <Text
            size="sm"
            c="dimmed"
          >
            A Manager can route this DAT to a system.
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
