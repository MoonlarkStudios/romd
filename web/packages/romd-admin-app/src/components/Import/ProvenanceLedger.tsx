import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Loader,
  Menu,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { JobItem, JobUploadJob } from '@romd/admin-api-client';
import {
  IconArrowUpRight,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconSearch,
  IconX,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useJobItems } from '../../hooks/api/useJobItems';
import { usePermissions } from '../../hooks/usePermissions';
import { authenticatedDownload } from '../../utils/download';
import { formatBytes } from '../../utils/format';
import {
  importHistoryState,
  importReceiptUrl,
  importResultTarget,
  receiptFilters,
  uploadImportUrl,
} from './importReceiptLinks';

import classes from './ProvenanceLedger.module.css';

const OUTCOMES: Record<
  string,
  {
    label: string;
    color: string;
  }
> = {
  ingested: {
    label: 'Stored',
    color: 'teal',
  },
  deduplicated: {
    label: 'Already stored',
    color: 'gray',
  },
  rejected: {
    label: 'Not stored',
    color: 'orange',
  },
  failed: {
    label: 'Failed',
    color: 'red',
  },
  dat_routed: {
    label: 'Catalog imported',
    color: 'teal',
  },
  dat_unrouted: {
    label: 'No system at import',
    color: 'orange',
  },
};

const OUTCOME_REASON_LABELS: Partial<Record<string, string>> = {
  OutsideTrackedSelection: 'Skipped by policy',
  KeptWithoutMatch: 'Kept without a match',
  UnchangedSource: 'Unchanged source',
};

function NextStep({
  item,
  destination,
  history,
  canRoute,
  canManageDiscs,
  canUploadAgain,
}: {
  item: JobItem;
  destination: (path: string) => string;
  history: ReturnType<typeof importHistoryState>;
  canRoute: boolean;
  canManageDiscs: boolean;
  canUploadAgain: boolean;
}) {
  if (item.currentStatus === 'Unavailable')
    return (
      <Text
        size="sm"
        c="dimmed"
      >
        File or catalog no longer available
      </Text>
    );
  if (item.kind === 'dat') {
    const systemKey = item.currentSystemKey ?? item.systemKey;
    if (
      item.datFileId &&
      (item.currentStatus === 'Unrouted' ||
        (!item.currentStatus && item.outcome === 'dat_unrouted'))
    ) {
      return canRoute ? (
        <Anchor
          component={Link}
          size="sm"
          state={history}
          to={destination(`/roms?tab=attention&dat=${item.datFileId}`)}
        >
          Route this catalog
        </Anchor>
      ) : (
        <Text size="sm">Ask a Manager to route this catalog.</Text>
      );
    }
    if (systemKey && item.datFileId) {
      return (
        <Anchor
          component={Link}
          size="sm"
          state={history}
          to={destination(`/systems/${systemKey}?tab=sources&dat=${item.datFileId}`)}
        >
          {item.currentSystemKey && item.currentSystemKey !== item.systemKey
            ? 'Open current system'
            : (item.platformName ?? 'Open system')}
        </Anchor>
      );
    }
    return item.outcome === 'failed' ? (
      <Text size="sm">Check the catalog before importing it again.</Text>
    ) : null;
  }
  if (
    item.romFileId &&
    (item.currentStatus === 'Unidentified' || item.currentStatus === 'Unrouted')
  ) {
    return (
      <Stack gap={4}>
        <Anchor
          component={Link}
          size="sm"
          state={history}
          to={destination(`/roms/${item.romFileId}?tab=all`)}
        >
          Review stored file
        </Anchor>
        <Text
          size="xs"
          c="dimmed"
        >
          {item.currentStatus === 'Unidentified'
            ? 'Import a matching DAT to identify it.'
            : 'Check the catalog routing.'}
        </Text>
      </Stack>
    );
  }
  if (item.reason === 'DiscDescriptorKept') {
    if (!canManageDiscs)
      return <Text size="sm">Ask an administrator to review disc descriptors.</Text>;
    return (
      <Anchor
        component={Link}
        size="sm"
        to="/disc-layouts"
      >
        Review disc descriptors
      </Anchor>
    );
  }
  if (item.outcome === 'rejected' || item.outcome === 'failed') {
    const guidance =
      item.reason === 'OutsideTrackedSelection'
        ? 'Check that this file matches a tracked title.'
        : item.reason === 'NoCatalogMatch'
          ? 'Check that the matching DAT is installed.'
          : item.reason === 'UnsupportedArchive'
            ? 'Use ZIP or 7z.'
            : item.outcome === 'failed'
              ? 'Review the error before trying again.'
              : 'Review the import settings.';
    return (
      <Stack gap={4}>
        <Text size="sm">{guidance}</Text>
        {canUploadAgain && (
          <Anchor
            component={Link}
            size="sm"
            to={uploadImportUrl}
          >
            Back to Upload
          </Anchor>
        )}
      </Stack>
    );
  }
  const systemKey =
    item.matchedTitles.length === 1 ? (item.currentSystemKey ?? item.systemKey) : undefined;
  return (
    <Stack gap={4}>
      {item.matchedTitles.map((title) => (
        <Anchor
          key={title.id}
          component={Link}
          size="sm"
          state={canRoute ? history : undefined}
          to={
            canRoute
              ? destination(
                  `/catalog?${new URLSearchParams({
                    view: 'review',
                    title: title.id,
                    ...(systemKey
                      ? {
                          systemKey,
                        }
                      : {}),
                  })}`,
                )
              : `/titles/${title.id}`
          }
        >
          {title.name}
        </Anchor>
      ))}
      <Text
        size="xs"
        c="dimmed"
      >
        {[
          item.platformName,
          canRoute && item.matchedTitles.length > 0 && 'Review in Catalog',
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </Stack>
  );
}

type ImportTotals = Pick<
  JobUploadJob,
  'romsIngested' | 'romsDeduplicated' | 'romsRejected' | 'trackedOnly' | 'datsSucceeded'
>;

function FileTotals({
  totals,
  filter,
  onFilter,
}: {
  totals: ImportTotals;
  filter: string;
  onFilter?: (next: string) => void;
}) {
  const counts = [
    {
      outcome: 'ingested',
      count: totals.romsIngested,
      label: 'stored',
      color: 'teal',
    },
    {
      outcome: 'deduplicated',
      count: totals.romsDeduplicated,
      label: 'already stored',
      color: 'gray',
    },
    {
      outcome: 'rejected',
      count: totals.romsRejected,
      label: totals.trackedOnly ? 'skipped' : 'not stored',
      color: totals.trackedOnly ? 'blue' : 'orange',
    },
  ];
  const catalogs = totals.datsSucceeded ?? 0;
  return (
    <Group
      gap="xs"
      role="group"
      aria-label="Import totals"
    >
      {counts.map(({ outcome, count, label, color }) => {
        if (!count) return null;
        const active = filter === outcome;
        const text = `${count.toLocaleString()} ${label}`;
        if (!onFilter)
          return (
            <Text
              key={outcome}
              size="sm"
            >
              {text}
            </Text>
          );
        return (
          <Button
            key={outcome}
            size="compact-sm"
            aria-pressed={active}
            color={color}
            variant={active ? 'filled' : 'light'}
            rightSection={
              active ? (
                <IconX
                  aria-hidden
                  size={14}
                />
              ) : undefined
            }
            onClick={() => onFilter(active ? 'all' : outcome)}
          >
            {text}
          </Button>
        );
      })}
      {catalogs > 0 && (
        <Text size="sm">
          {catalogs.toLocaleString()} {catalogs === 1 ? 'catalog' : 'catalogs'}
        </Text>
      )}
    </Group>
  );
}

export function ProvenanceLedger({
  jobId,
  totals,
  addressable = false,
  canUploadAgain = true,
  historyUrl,
}: {
  jobId: string;
  totals?: ImportTotals;
  addressable?: boolean;
  canUploadAgain?: boolean;
  historyUrl?: string;
}) {
  const location = useLocation();
  const history = importHistoryState(
    historyUrl
      ? {
          historyUrl,
        }
      : location.state,
  );
  const { canManageTitles, canManageUsers, canUploadRoms } = usePermissions();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const [filter, setFilter] = useState(() => {
    const outcome = addressable ? params.get('fileOutcome') : null;
    return outcome && Object.hasOwn(OUTCOMES, outcome) ? outcome : 'all';
  });
  const [search, setSearch] = useState(() =>
    addressable ? (params.get('fileQuery')?.slice(0, 200) ?? '') : '',
  );
  const [term] = useDebouncedValue(search, 250);
  const [exportError, setExportError] = useState<'csv' | 'json'>();
  const [exporting, setExporting] = useState(false);
  const [cursors, setCursors] = useState<(string | undefined)[]>(() => [
    addressable ? params.get('fileCursor') || undefined : undefined,
  ]);
  const cursor = cursors.at(-1);
  const itemId = addressable ? params.get('fileItem') : null;
  const returnRow = useRef<HTMLTableRowElement>(null);
  const query = useJobItems(jobId, filter === 'all' ? undefined : filter, {
    cursor,
    search: term || undefined,
  });
  useEffect(() => {
    if (itemId && query.isSuccess) returnRow.current?.focus();
  }, [
    itemId,
    query.isSuccess,
  ]);

  const updateFilters = (
    nextFilter: string,
    nextSearch: string,
    pages: (string | undefined)[] = [
      undefined,
    ],
  ) => {
    setFilter(nextFilter);
    setSearch(nextSearch);
    setCursors(pages);
    if (addressable) {
      const next = receiptFilters(nextFilter, nextSearch, pages.at(-1));
      void navigate(
        {
          search: next.toString(),
          hash: location.hash,
        },
        {
          replace: true,
          preventScrollReset: true,
          state: location.state,
        },
      );
    }
  };
  const exportItems = async (format: 'csv' | 'json') => {
    setExportError(undefined);
    setExporting(true);
    try {
      await authenticatedDownload(
        `/api/jobs/${jobId}/item-export?format=${format}`,
        `import.${format}`,
      );
    } catch {
      setExportError(format);
    } finally {
      setExporting(false);
    }
  };
  const noFiles =
    !query.isError &&
    query.data?.items.length === 0 &&
    filter === 'all' &&
    !search &&
    !term &&
    !cursor;
  const hasTotals = !!(
    totals?.romsIngested ||
    totals?.romsDeduplicated ||
    totals?.romsRejected ||
    totals?.datsSucceeded
  );
  const summary = (hasTotals || historyUrl) && (
    <Group
      justify="space-between"
      gap="xs"
    >
      {hasTotals && totals && (
        <FileTotals
          totals={totals}
          filter={filter}
          onFilter={noFiles ? undefined : (value) => updateFilters(value, search)}
        />
      )}
      {historyUrl && (
        <Anchor
          component={Link}
          size="sm"
          to={importReceiptUrl(jobId, filter, search, cursor)}
          state={history}
        >
          <Group gap={4}>
            Full receipt{' '}
            <IconArrowUpRight
              size={15}
              aria-hidden
            />
          </Group>
        </Anchor>
      )}
    </Group>
  );
  if (noFiles)
    return (
      <Stack gap="xs">
        {summary}
        <Text
          size="sm"
          c="dimmed"
        >
          No file outcomes were recorded.
        </Text>
        {!!totals?.romsRejected && (
          <Text size="sm">
            {totals.trackedOnly
              ? 'Check which titles are tracked before importing skipped files again.'
              : 'Check that the matching DAT is installed before importing unmatched files again.'}
          </Text>
        )}
      </Stack>
    );
  return (
    <Stack
      gap="sm"
      className={classes.ledger}
    >
      {summary}
      <div className={classes.toolbar}>
        <TextInput
          aria-label="Search imported files"
          placeholder="Search file paths"
          leftSection={<IconSearch size={16} />}
          value={search}
          maxLength={200}
          onChange={(event) => updateFilters(filter, event.currentTarget.value)}
          className={classes.search}
        />
        <Select
          aria-label="Filter outcomes"
          value={filter}
          onChange={(value) => updateFilters(value ?? 'all', search)}
          data={[
            {
              value: 'all',
              label: 'All outcomes',
            },
            ...Object.entries(OUTCOMES).map(([value, meta]) => ({
              value,
              label: meta.label,
            })),
          ]}
          allowDeselect={false}
        />
        <Menu>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label="Export details"
              size="lg"
              loading={exporting}
            >
              <IconDownload size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>All files in this import</Menu.Label>
            <Menu.Item onClick={() => void exportItems('csv')}>Download CSV</Menu.Item>
            <Menu.Item onClick={() => void exportItems('json')}>Download JSON</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      {cursor && (cursors[0] || query.isError || query.data?.items.length === 0) && (
        <Button
          variant="subtle"
          size="xs"
          w="fit-content"
          onClick={() => updateFilters(filter, search)}
        >
          First page
        </Button>
      )}
      {exportError && (
        <Alert
          color="red"
          title={`Could not download ${exportError.toUpperCase()}`}
        >
          <Button
            variant="subtle"
            onClick={() => void exportItems(exportError)}
          >
            Retry download
          </Button>
        </Alert>
      )}
      {query.isError ? (
        <Alert
          color="red"
          title="Could not load file results"
        >
          <Button
            variant="subtle"
            onClick={() => void query.refetch()}
          >
            Retry results
          </Button>
        </Alert>
      ) : query.isPending ? (
        <Group
          justify="center"
          py="lg"
        >
          <Loader size="sm" />
        </Group>
      ) : !query.data?.items.length ? (
        <Text
          size="sm"
          c="dimmed"
          py="lg"
        >
          No files match these filters.
        </Text>
      ) : (
        <>
          <Table
            className={classes.results}
            layout="fixed"
            verticalSpacing="sm"
            highlightOnHover
            aria-label="Import results"
          >
            <Table.Thead>
              <Table.Tr>
                <Table.Th w="48%">File</Table.Th>
                <Table.Th w="20%">Outcome</Table.Th>
                <Table.Th w="32%">Matches or next step</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {query.data.items.map((item) => {
                const destination = (path: string) =>
                  importResultTarget(path, jobId, receiptFilters(filter, term, cursor, item.id));
                const meta = OUTCOMES[item.outcome] ?? {
                  label: item.outcome,
                  color: 'gray',
                };
                return (
                  <Table.Tr
                    key={item.id}
                    ref={item.id === itemId ? returnRow : undefined}
                    tabIndex={item.id === itemId ? -1 : undefined}
                    style={{
                      verticalAlign: 'top',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <Table.Td>
                      <Stack gap={4}>
                        {item.romFileId && item.currentStatus !== 'Unavailable' ? (
                          <Anchor
                            component={Link}
                            size="sm"
                            state={history}
                            to={destination(`/roms/${item.romFileId}?tab=all`)}
                          >
                            {item.fileName}
                          </Anchor>
                        ) : (
                          <Text size="sm">{item.fileName}</Text>
                        )}
                        <Text
                          size="xs"
                          c="dimmed"
                        >
                          {formatBytes(item.sizeBytes)}
                        </Text>
                        {item.error && (
                          <Text
                            size="xs"
                            c="red"
                          >
                            {item.error}
                          </Text>
                        )}
                      </Stack>
                    </Table.Td>
                    <Table.Td>
                      <Badge
                        size="sm"
                        variant="light"
                        color={meta.color}
                        styles={{
                          root: {
                            height: 'auto',
                            minHeight: 'var(--badge-height)',
                            textAlign: 'left',
                          },
                          label: {
                            whiteSpace: 'normal',
                          },
                        }}
                      >
                        {(item.reason && OUTCOME_REASON_LABELS[item.reason]) || meta.label}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <NextStep
                        item={item}
                        destination={destination}
                        history={history}
                        canRoute={canManageTitles}
                        canManageDiscs={canManageUsers}
                        canUploadAgain={canUploadAgain && canUploadRoms}
                      />
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>

          <Group justify="space-between">
            <Text
              size="xs"
              c="dimmed"
            >
              {!cursors[0] && `Page ${cursors.length} · `}
              {query.data.items.length} {query.data.items.length === 1 ? 'file' : 'files'}
            </Text>
            {(cursors.length > 1 || query.data.hasNextPage) && (
              <Group gap="xs">
                <Button
                  variant="default"
                  size="xs"
                  leftSection={<IconChevronLeft size={14} />}
                  disabled={cursors.length === 1 || term !== search}
                  onClick={() => updateFilters(filter, search, cursors.slice(0, -1))}
                >
                  Previous
                </Button>
                <Button
                  variant="default"
                  size="xs"
                  rightSection={<IconChevronRight size={14} />}
                  disabled={term !== search || !query.data.hasNextPage || !query.data.nextCursor}
                  onClick={() =>
                    updateFilters(filter, search, [
                      ...cursors,
                      query.data.nextCursor ?? undefined,
                    ])
                  }
                >
                  Next
                </Button>
              </Group>
            )}
          </Group>
        </>
      )}
    </Stack>
  );
}
