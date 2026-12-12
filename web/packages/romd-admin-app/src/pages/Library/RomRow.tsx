import { ActionIcon, Anchor, Badge, Checkbox, Group, Menu, Text, Tooltip } from '@mantine/core';
import { useClipboard } from '@mantine/hooks';
import type { Rom } from '@romd/admin-api-client';
import {
  IconCheck,
  IconCopy,
  IconDotsVertical,
  IconDownload,
  IconExternalLink,
  IconTrash,
} from '@tabler/icons-react';
import { type MouseEvent, useCallback, useState } from 'react';
import { Link } from 'react-router';
import { RomDownloadDialog } from '../../components/RomDownloadDialog';
import { formatBytes } from '../../utils/format';

function getStatusColor(status: string): string {
  switch (status.toLowerCase()) {
    case 'cataloged':
      return 'green';
    case 'unrouted':
      return 'orange';
    case 'unidentified':
      return 'red';
    default:
      return 'gray';
  }
}

export interface RomRowProps {
  rom: Rom;
  to?: string;
  isSelected?: boolean;
  isChecked?: boolean;
  showCheckbox?: boolean;
  onCheckboxChange?: (romId: string, checked: boolean, event: MouseEvent) => void;
  onDelete?: (rom: Rom) => void;
  compact?: boolean;
}

export function RomRow({
  rom,
  to,
  isChecked = false,
  showCheckbox = false,
  onCheckboxChange,
  onDelete,
  compact = false,
}: RomRowProps) {
  const clipboard = useClipboard();
  const [downloadOpen, setDownloadOpen] = useState(false);

  const handleDownload = useCallback((e: MouseEvent) => {
    e.stopPropagation();
    setDownloadOpen(true);
  }, []);

  const handleDelete = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      onDelete?.(rom);
    },
    [
      rom,
      onDelete,
    ],
  );

  const handleCopySha1 = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      clipboard.reset();
      if (rom.sha1) clipboard.copy(rom.sha1);
    },
    [
      clipboard,
      rom.sha1,
    ],
  );

  const handleSearchHash = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      if (rom.sha1) {
        window.open(`https://datomatic.no-intro.org/?page=search&s=sha1:${rom.sha1}`, '_blank');
      }
    },
    [
      rom.sha1,
    ],
  );

  const handleCheckboxClick = useCallback(
    (e: MouseEvent<HTMLInputElement>) => {
      e.stopPropagation();
      onCheckboxChange?.(rom.id, !isChecked, e);
    },
    [
      rom.id,
      isChecked,
      onCheckboxChange,
    ],
  );

  const isUnidentified = rom.status.toLowerCase() === 'unidentified';
  const copyStatus = clipboard.error ? 'Copy failed' : clipboard.copied ? 'Copied' : '';

  return (
    <>
      <Group
        gap="sm"
        wrap="nowrap"
        px="md"
        h="100%"
        align="center"
        style={{
          borderBottom: '1px solid var(--mantine-color-default-border)',
        }}
      >
        {showCheckbox && (
          <Checkbox
            aria-label={`Select ${rom.originalFilename}`}
            checked={isChecked}
            onChange={() => {}}
            onClick={handleCheckboxClick}
            size="sm"
            styles={{
              input: {
                cursor: 'pointer',
              },
            }}
          />
        )}

        {to ? (
          <Anchor
            component={Link}
            to={to}
            size="sm"
            truncate="end"
            flex={1}
            miw={0}
            title={rom.originalFilename}
          >
            {rom.originalFilename}
          </Anchor>
        ) : (
          <Text
            fw={500}
            size="sm"
            truncate="end"
            flex={1}
            miw={0}
            maw={400}
            title={rom.originalFilename}
          >
            {rom.originalFilename}
          </Text>
        )}
        {(!compact || !copyStatus) && (
          <Text
            size="sm"
            c="dimmed"
            ta="right"
          >
            {formatBytes(rom.size)}
          </Text>
        )}
        {!to && !compact && (
          <Badge
            variant="dot"
            size="sm"
            color={getStatusColor(rom.status)}
          >
            {rom.status}
          </Badge>
        )}
        <Text
          size="xs"
          role="status"
          c={clipboard.error ? 'red' : 'teal'}
        >
          {copyStatus}
        </Text>
        {!compact && (
          <Group
            gap={4}
            wrap="nowrap"
          >
            <ActionIcon
              variant="subtle"
              size="sm"
              onClick={handleDownload}
              aria-label={`Download formats for ${rom.originalFilename}`}
            >
              <IconDownload size={16} />
            </ActionIcon>
            <Tooltip label={copyStatus || 'Copy SHA1'}>
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label={`Copy SHA1 for ${rom.originalFilename}`}
                disabled={!rom.sha1}
                onClick={handleCopySha1}
              >
                {clipboard.copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
              </ActionIcon>
            </Tooltip>
            {!isUnidentified && (
              <ActionIcon
                variant="subtle"
                size="sm"
                aria-label={`Search SHA1 for ${rom.originalFilename} on DAT-o-MATIC`}
                onClick={handleSearchHash}
              >
                <IconExternalLink size={16} />
              </ActionIcon>
            )}
          </Group>
        )}

        <Menu
          withinPortal
          position="bottom-end"
          shadow="md"
        >
          <Menu.Target>
            <ActionIcon
              aria-label={`File actions for ${rom.originalFilename}`}
              variant="subtle"
              size="sm"
            >
              <IconDotsVertical size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item
              leftSection={<IconDownload size={14} />}
              onClick={handleDownload}
            >
              Download
            </Menu.Item>
            <Menu.Item
              leftSection={<IconCopy size={14} />}
              disabled={!rom.sha1}
              onClick={handleCopySha1}
            >
              Copy SHA1
            </Menu.Item>
            {!isUnidentified && (
              <Menu.Item
                leftSection={<IconExternalLink size={14} />}
                onClick={handleSearchHash}
              >
                Search Hash
              </Menu.Item>
            )}
            {onDelete && <Menu.Divider />}
            {onDelete && (
              <Menu.Item
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={handleDelete}
              >
                Delete
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      </Group>
      {downloadOpen && (
        <RomDownloadDialog
          romId={rom.id}
          onClose={() => setDownloadOpen(false)}
        />
      )}
    </>
  );
}
