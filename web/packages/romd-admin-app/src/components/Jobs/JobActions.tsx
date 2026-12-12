import { ActionIcon, Button, Group, Menu, Modal, Stack, Text } from '@mantine/core';
import type { Job } from '@romd/admin-api-client';
import {
  IconArchive,
  IconDotsVertical,
  IconDownload,
  IconPlayerStop,
  IconRefresh,
} from '@tabler/icons-react';
import { useState } from 'react';
import { downloadExportFile } from '../../hooks/api/useExport';
import { usePermissions } from '../../hooks/usePermissions';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import { canPerformJobAction } from './jobActionEligibility';
import { jobCancellationCopy } from './jobResults';
import { getJobTitle } from './jobTypeRegistry';

export interface JobActionsProps {
  job: Job;
  onCancel: (job: Job) => void;
  onArchive: (job: Job) => void;
  onRetry: (job: Job) => void;
  onDownloadError: (job: Job) => void;
  retryingId: string | null;
  actionsPending: boolean;
  inline?: boolean;
}

export function JobActions({
  job,
  onCancel,
  onArchive,
  onRetry,
  onDownloadError,
  actionsPending,
  retryingId,
  inline = false,
}: JobActionsProps) {
  const [downloading, setDownloading] = useState(false);
  const [confirming, setConfirming] = useState<'archive' | 'cancel' | null>(null);
  const { hasRole } = usePermissions();
  const manager = hasRole('Manager');
  const admin = hasRole('Admin');
  const archive = canPerformJobAction(job, 'archive', manager, admin);
  const cancel = canPerformJobAction(job, 'cancel', manager, admin);
  const retry = canPerformJobAction(job, 'retry', manager, admin);
  const download = job.isTerminal && job.jobType === 'export' && job.hasDownload;
  const prepareDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadExportFile(job.id);
    } catch {
      onDownloadError(job);
    } finally {
      setDownloading(false);
    }
  };
  const actions = [
    {
      kind: 'download',
      label: 'Download',
      available: download,
      icon: IconDownload,
      run: () => void prepareDownload(),
    },
    {
      kind: 'retry',
      label:
        job.jobType === 'media-reconciliation'
          ? 'Retry media'
          : `Retry ${job.jobType === 'bulk_enrichment' ? Number(job.failedCount) : 0} failed`,
      available: retry,
      icon: IconRefresh,
      run: () => onRetry(job),
    },
    {
      kind: 'cancel',
      label: 'Cancel',
      available: cancel,
      icon: IconPlayerStop,
      run: () => setConfirming('cancel'),
    },
    {
      kind: 'archive',
      label: 'Archive',
      available: archive,
      icon: IconArchive,
      run: () => setConfirming('archive'),
    },
  ].filter((action) => action.available);
  if (!actions.length) return null;
  const busy = actionsPending || retryingId === job.id || downloading;
  const title = getJobTitle(job);
  const cancelling = confirming === 'cancel';
  return (
    <>
      {inline ? (
        actions.map(({ kind, label, icon: Icon, run }) => (
          <Button
            key={kind}
            {...workspaceActionProps}
            variant={kind === 'archive' ? 'subtle' : 'light'}
            color={kind === 'cancel' ? 'red' : kind === 'archive' ? 'gray' : undefined}
            size="compact-xs"
            leftSection={<Icon size={14} />}
            onClick={run}
            disabled={busy}
          >
            {label}
          </Button>
        ))
      ) : (
        <Menu
          shadow="md"
          width={190}
          position="bottom-end"
        >
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={`Actions for ${title}`}
              disabled={busy}
            >
              <IconDotsVertical size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            {actions.map(({ kind, label, icon: Icon, run }) => (
              <Menu.Item
                key={kind}
                color={kind === 'cancel' ? 'red' : undefined}
                leftSection={<Icon size={14} />}
                onClick={run}
              >
                {label}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      )}
      {confirming && (
        <Modal
          opened
          onClose={() => setConfirming(null)}
          title={cancelling ? 'Cancel job?' : 'Archive job?'}
          centered
        >
          <Stack>
            <Text
              size="sm"
              style={{
                overflowWrap: 'anywhere',
              }}
            >
              {cancelling ? (
                <>
                  <strong>{title}</strong>
                  <br />
                  {jobCancellationCopy(job)}
                </>
              ) : (
                <>
                  <strong>{title}</strong> will leave Activity. The archived record remains in Jobs
                  for 30 days before scheduled deletion.
                </>
              )}
            </Text>
            <Group justify="flex-end">
              <Button
                variant="default"
                onClick={() => setConfirming(null)}
              >
                Keep job
              </Button>
              <Button
                {...workspaceActionProps}
                color={cancelling ? 'red' : undefined}
                disabled={busy || !(cancelling ? cancel : archive)}
                onClick={() => {
                  setConfirming(null);
                  if (cancelling) onCancel(job);
                  else onArchive(job);
                }}
              >
                {cancelling ? 'Confirm cancellation' : 'Confirm archive'}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </>
  );
}
