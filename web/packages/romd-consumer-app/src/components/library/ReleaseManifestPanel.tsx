import { Alert, Button, Stack, Text } from '@mantine/core';
import type {
  ConsumerRelease,
  ConsumerReleaseManifest,
  ConsumerReleaseManifestFormat,
} from '@romd/consumer-api-client';
import { startBrowserDownload } from '@romd/delivery';
import { IconDownload } from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { consumerServerOrigin } from '../../api/server';
import { useIssueReleaseManifest } from '../../hooks/useConsumerLibrary';
import { formatBytes } from '../../utils/format';
import classes from './ReleaseManifestPanel.module.css';

interface ReleaseManifestPanelProps {
  release: ConsumerRelease;
  autoDownload?: boolean;
  onDownloadStarted?: () => void;
}

type DownloadChoice =
  | {
      kind: 'format';
      path?: string;
      format: ConsumerReleaseManifestFormat['format'];
    }
  | {
      kind: 'derived';
      path: string;
    };

type FileDownload = {
  choice: DownloadChoice;
  filename: string;
  sizeBytes: string | null | undefined;
  label: string;
  available: boolean;
};

/** Saving uses browser-managed delivery; playback retains its separate integrity checks. */
export function ReleaseManifestPanel({
  release,
  autoDownload = false,
  onDownloadStarted,
}: ReleaseManifestPanelProps) {
  const { mutateAsync } = useIssueReleaseManifest();
  const [manifest, setManifest] = useState<ConsumerReleaseManifest | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lastAttempt = useRef<{
    download: boolean;
    choice: DownloadChoice;
  } | null>(null);
  const autoStarted = useRef(false);

  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
      autoStarted.current = false;
      lastAttempt.current = null;
    },
    [],
  );

  const prepare = useCallback(
    async (
      download: boolean,
      choice: DownloadChoice = {
        kind: 'format',
        format: 'original',
      },
    ) => {
      if (controller.current) return;
      lastAttempt.current = {
        download,
        choice,
      };
      const operation = new AbortController();
      controller.current = operation;
      setBusy(true);
      setError(null);
      setStatus(download ? 'Preparing download…' : 'Loading files…');
      try {
        // Issue fresh authorization for every attempt; no manual refresh step.
        const next = await mutateAsync(release.id);
        if (operation.signal.aborted) return;
        if (!next) throw new Error('Release unavailable');
        setManifest(next);
        if (!download) {
          setStatus('');
          return;
        }
        const item = choice.path
          ? next.items.find((candidate) => candidate.relativePath === choice.path)
          : next.items.length === 1
            ? next.items[0]
            : undefined;
        if (!item) {
          if (choice.path || next.items.length === 0) throw new Error('File unavailable');
          setStatus('Choose a file to download.');
          return;
        }
        if (choice.kind === 'format') {
          if (item.provenance !== 'Original') throw new Error('Format unavailable');
          const target = item.formats.find((candidate) => candidate.format === choice.format);
          if (
            !target ||
            target.state !== 'available' ||
            !target.contentGrant ||
            !target.filename ||
            target.sizeBytes == null ||
            !target.sha256
          )
            throw new Error('Format unavailable');
          startBrowserDownload(
            target.contentGrant.downloadUrl,
            target.filename,
            consumerServerOrigin(),
          );
        } else {
          if (
            item.provenance !== 'Derived' ||
            item.formats.length !== 0 ||
            !item.isAvailable ||
            !item.sha256 ||
            !item.contentGrant
          )
            throw new Error('File unavailable');
          startBrowserDownload(
            item.contentGrant.downloadUrl,
            item.relativePath.split('/').at(-1),
            consumerServerOrigin(),
          );
        }
        setStatus('Download started. Check your browser for progress.');
      } catch {
        if (!operation.signal.aborted) {
          setError(
            download
              ? 'We couldn’t prepare or download this file. Try again.'
              : 'We couldn’t load the files. Try again.',
          );
          setStatus('');
        }
      } finally {
        if (!operation.signal.aborted) setBusy(false);
        if (controller.current === operation) controller.current = null;
      }
    },
    [
      release,
      mutateAsync,
    ],
  );

  useEffect(() => {
    if (!autoDownload) autoStarted.current = false;
    if (busy || controller.current) return;
    if (autoDownload && !autoStarted.current) {
      autoStarted.current = true;
      onDownloadStarted?.();
      void prepare(true);
    } else if (!lastAttempt.current) {
      void prepare(false);
    }
  }, [
    autoDownload,
    busy,
    onDownloadStarted,
    prepare,
  ]);

  return (
    <Stack gap="sm">
      {status && (
        <Text
          role="status"
          size="sm"
          c="dimmed"
        >
          {status}
        </Text>
      )}
      {error && (
        <Alert
          color="red"
          title={lastAttempt.current?.download ? 'Download unavailable' : 'Files unavailable'}
        >
          <Stack gap="xs">
            <Text size="sm">{error}</Text>
            <Button
              variant="subtle"
              onClick={() => {
                const attempt = lastAttempt.current;
                if (attempt) void prepare(attempt.download, attempt.choice);
              }}
              disabled={busy}
            >
              Retry
            </Button>
          </Stack>
        </Alert>
      )}
      {manifest?.items.length === 0 && (
        <Text
          size="sm"
          c="dimmed"
        >
          No files are available.
        </Text>
      )}
      {manifest?.items.flatMap((item) => {
        const downloads: FileDownload[] =
          item.provenance === 'Derived'
            ? [
                {
                  choice: {
                    kind: 'derived',
                    path: item.relativePath,
                  },
                  filename: item.relativePath,
                  sizeBytes: item.sizeBytes,
                  label: 'Download generated CUE',
                  available:
                    item.formats.length === 0 &&
                    item.isAvailable &&
                    !!item.sha256 &&
                    !!item.contentGrant,
                },
              ]
            : item.formats.map((format) => ({
                choice: {
                  kind: 'format',
                  path: item.relativePath,
                  format: format.format,
                },
                filename: format.filename ?? format.relativePath,
                sizeBytes: format.sizeBytes,
                label:
                  format.state === 'available'
                    ? `Download ${format.label}`
                    : `${format.label} ${format.state}`,
                available:
                  format.state === 'available' &&
                  !!format.filename &&
                  format.sizeBytes != null &&
                  !!format.sha256 &&
                  !!format.contentGrant,
              }));
        if (!downloads.length)
          return (
            <Text
              key={item.relativePath}
              size="sm"
              c="dimmed"
            >
              {item.relativePath} · No downloads available.
            </Text>
          );
        return downloads.map((file) => {
          return (
            <div
              key={`${item.relativePath}:${file.label}`}
              className={classes.fileRow}
            >
              <Stack
                gap={2}
                className={classes.fileInfo}
              >
                <Text
                  size="sm"
                  style={{
                    overflowWrap: 'anywhere',
                  }}
                >
                  {file.filename}
                </Text>
                {file.sizeBytes != null && (
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {formatBytes(file.sizeBytes)}
                  </Text>
                )}
              </Stack>
              <Button
                variant="default"
                size="xs"
                leftSection={<IconDownload size={14} />}
                disabled={busy || !file.available}
                onClick={() => void prepare(true, file.choice)}
              >
                {file.label}
              </Button>
            </div>
          );
        });
      })}
    </Stack>
  );
}
