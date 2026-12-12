import { Alert, Button, Divider, Group, Select, Stack, Text, Title } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { relatedJobsUrl } from '../../components/Jobs/jobResults';
import { getJobOutcome, type JobOutcome, jobOutcomes } from '../../components/Jobs/jobTypeRegistry';
import workspace from '../../components/Workspace/Workspace.module.css';
import { ImportIntake } from './ImportIntake';
import { ImportJobCard } from './ImportJobCard';
import { RecentImports } from './RecentImports';
import { useImportSession } from './useImportSession';

export function ImportPage() {
  const session = useImportSession();
  const [addingFiles, setAddingFiles] = useState(false);
  useEffect(() => {
    if (session.isStarting) setAddingFiles(false);
  }, [
    session.isStarting,
  ]);
  const showStage =
    addingFiles ||
    session.staged.length > 0 ||
    session.isStarting ||
    session.activeJobIds.length === 0;
  const outcomes = new Map(
    session.batchJobs.map((job) => [
      job.id,
      {
        outcome: getJobOutcome(job),
        rejected: job.jobType === 'upload' && job.isTerminal ? Number(job.romsRejected ?? 0) : 0,
      },
    ]),
  );
  const counts = new Map<JobOutcome, number>();
  let notStored = 0;
  for (const { outcome, rejected } of outcomes.values()) {
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
    notStored += rejected;
  }
  const batchLabel =
    session.batchError === 'restore'
      ? 'Last checked'
      : session.hasMoreJobs ||
          session.batchError ||
          session.activeJobIds.some((id) => !outcomes.has(id))
        ? 'Loaded imports'
        : `${outcomes.size.toLocaleString()} ${outcomes.size === 1 ? 'import' : 'imports'}`;
  const batchSummary = Array.from(
    counts,
    ([outcome, count]) => `${count.toLocaleString()} ${jobOutcomes[outcome].label.toLowerCase()}`,
  );
  if (notStored > 0)
    batchSummary.push(
      `${notStored.toLocaleString()} ${notStored === 1 ? 'file' : 'files'} not stored`,
    );
  return (
    <Stack gap="md">
      <Group
        className={workspace.hero}
        justify="space-between"
        gap="xs"
      >
        <Title
          order={1}
          className={workspace.heading}
        >
          Import ROMs
        </Title>
        {!showStage && (
          <Button
            variant="default"
            leftSection={<IconPlus size={16} />}
            onClick={() => setAddingFiles(true)}
          >
            Import more files
          </Button>
        )}
      </Group>
      {showStage && (
        <ImportIntake
          session={session}
          onStarted={() => setAddingFiles(false)}
        />
      )}
      {session.batchError && (
        <Alert
          color="red"
          title={
            session.batchError === 'next-page'
              ? 'More imports could not be loaded'
              : 'Import could not be restored'
          }
        >
          <Button
            variant="subtle"
            loading={session.fetchingMoreJobs}
            onClick={session.retryBatch}
          >
            Retry loading imports
          </Button>
        </Alert>
      )}
      {session.batchId &&
        (session.activeJobIds.length > 1 ||
          outcomes.size > 1 ||
          session.hasMoreJobs ||
          session.batchError) && (
          <Group
            gap="sm"
            justify="space-between"
          >
            {batchSummary.length > 0 && (
              <Text
                size="sm"
                fw={500}
                role="status"
                style={{
                  textWrap: 'pretty',
                }}
                c={
                  counts.has('failed') || counts.has('partial') || notStored > 0
                    ? 'orange'
                    : undefined
                }
              >
                {batchLabel} · {batchSummary.join(' · ')}
              </Text>
            )}
            <Button
              component={Link}
              to={relatedJobsUrl(session.batchId)}
              variant="light"
              size="compact-sm"
            >
              Review this batch
            </Button>
          </Group>
        )}
      {(session.activeJobIds.length > 1 || session.hasMoreJobs) && (
        <Group align="flex-end">
          <Select
            label="Import to review"
            searchable
            allowDeselect={false}
            value={session.selectedJobId}
            onChange={(id) => {
              if (id) session.reopenJob(id);
            }}
            data={session.activeJobIds.map((id, index) => {
              const status = outcomes.get(id);
              return {
                value: id,
                label: [
                  `${index + 1}. ${session.jobNames.get(id) ?? 'Import'}`,
                  status && jobOutcomes[status.outcome].label,
                  status && status.rejected > 0 && `${status.rejected.toLocaleString()} not stored`,
                ]
                  .filter(Boolean)
                  .join(' · '),
              };
            })}
            style={{
              flex: 1,
            }}
          />
          {session.hasMoreJobs && session.batchError !== 'next-page' && (
            <Button
              variant="default"
              loading={session.fetchingMoreJobs}
              onClick={session.loadMoreJobs}
            >
              Load more imports
            </Button>
          )}
        </Group>
      )}
      {session.selectedJobId && (
        <ImportJobCard
          key={session.selectedJobId}
          jobId={session.selectedJobId}
          onDismiss={() => {
            if (session.selectedJobId) session.dismissJob(session.selectedJobId);
          }}
        />
      )}
      <Divider />
      <RecentImports
        activeJobIds={session.activeJobIds}
        onReopen={session.reopenJob}
      />
    </Stack>
  );
}
