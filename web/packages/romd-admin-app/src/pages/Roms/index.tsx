import { Badge, Button, Group, Stack, Tabs, Title } from '@mantine/core';
import { IconArrowLeft, IconUpload } from '@tabler/icons-react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { importHistoryState } from '../../components/Import/importReceiptLinks';
import workspace from '../../components/Workspace/Workspace.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibraryStats } from '../../hooks/api/useRoms';
import { usePermissions } from '../../hooks/usePermissions';
import { ImportPage } from '../Import';
import { Inbox } from '../Inbox';
import { RomInventory } from './RomInventory';

export function LegacyRomRedirect({ importing = false }: { importing?: boolean }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (!importing) params.set('tab', 'attention');
  return (
    <Navigate
      replace
      to={{
        pathname: importing ? '/roms/import' : '/roms',
        search: params.toString(),
        hash: location.hash,
      }}
    />
  );
}

function AttentionBadge() {
  const stats = useLibraryStats();
  const count = stats.isSuccess
    ? Number(stats.data.unidentifiedCount) + Number(stats.data.unroutedCount)
    : undefined;
  if (!count) return null;
  const unit = count === 1 ? 'file' : 'files';
  return (
    <Badge
      size="xs"
      color="orange"
      aria-label={`${count.toLocaleString()} ${unit} ${count === 1 ? 'needs' : 'need'} attention`}
    >
      {count.toLocaleString()} {unit}
    </Badge>
  );
}

export function Roms({ importing = false }: { importing?: boolean }) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const { canUploadRoms } = usePermissions();
  const origin = params.get('systemKey');
  const originTab = params.get('systemTab');
  const systemReturn =
    origin && /^[a-z0-9_-]+$/i.test(origin)
      ? `/systems/${origin}${originTab ? `?tab=${encodeURIComponent(originTab)}` : ''}`
      : undefined;
  const originFile = params.get('fromFile');
  const filePath = originFile && /^[a-z0-9-]+$/i.test(originFile) ? `/roms/${originFile}` : '/roms';
  const returnParams = new URLSearchParams(params);
  for (const key of [
    'batch',
    'job',
    'source',
    'systemKey',
    'systemTab',
    'fromFile',
  ])
    returnParams.delete(key);
  const tab = params.get('tab');
  const active =
    tab === 'all' || (!tab && !params.has('dat') && (params.has('status') || params.has('q')))
      ? 'all'
      : 'attention';
  return (
    <div className={workspace.page}>
      <Stack gap="md">
        {importing && (
          <Button
            component={Link}
            state={importHistoryState(state)}
            to={systemReturn ?? `${filePath}${returnParams.size ? `?${returnParams}` : ''}`}
            variant="subtle"
            color="gray"
            p={0}
            w="fit-content"
            leftSection={<IconArrowLeft size={15} />}
          >
            {systemReturn ? 'Back to system' : filePath === '/roms' ? 'ROMs' : 'Back to file'}
          </Button>
        )}
        {importing ? (
          <ImportPage />
        ) : (
          <>
            <Group
              justify="space-between"
              className={workspace.hero}
            >
              <Title
                order={1}
                className={workspace.heading}
              >
                ROMs
              </Title>
              {canUploadRoms && (
                <Button
                  {...workspaceActionProps}
                  component={Link}
                  to={`/roms/import?${params}`}
                  leftSection={<IconUpload size={16} />}
                >
                  Import ROMs
                </Button>
              )}
            </Group>
            <Tabs
              value={active}
              keepMounted={false}
              color="teal"
              classNames={{
                list: workspace.tabsList,
                tab: workspace.tab,
              }}
              onChange={(value) => {
                if (value) {
                  const next = new URLSearchParams(params);
                  next.set('tab', value);
                  setParams(next);
                }
              }}
            >
              <Tabs.List mb="md">
                <Tabs.Tab
                  value="attention"
                  rightSection={<AttentionBadge />}
                >
                  Needs attention
                </Tabs.Tab>
                <Tabs.Tab value="all">All files</Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel value="attention">
                <Inbox embedded />
              </Tabs.Panel>
              <Tabs.Panel value="all">
                <RomInventory />
              </Tabs.Panel>
            </Tabs>
          </>
        )}
      </Stack>
    </div>
  );
}
