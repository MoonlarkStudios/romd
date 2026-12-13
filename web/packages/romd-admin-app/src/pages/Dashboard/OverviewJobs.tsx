import { Group, Progress, Text } from '@mantine/core';
import type { Job } from '@romd/admin-api-client';
import { Link } from 'react-router';
import { JobStatusBadge } from '../../components/Jobs/JobStatusBadge';
import { jobResultUrl } from '../../components/Jobs/jobResults';
import { getJobOutcome, getJobTitle } from '../../components/Jobs/jobTypeRegistry';
import classes from './Dashboard.module.css';
import { formatRelativeTime } from './utils';

export function OverviewJobs({ jobs }: { jobs: Job[] }) {
  return (
    <div>
      {jobs.map((job) => {
        const running = getJobOutcome(job) === 'running';
        const progress = Math.round(Number(job.progressPercent ?? 0));
        return (
          <Link
            key={job.id}
            to={jobResultUrl(job)}
            className={classes.job}
          >
            <Group
              justify="space-between"
              wrap="nowrap"
              gap="xs"
            >
              <Text
                size="sm"
                fw={550}
                className={classes.jobTitle}
              >
                {getJobTitle(job)}
              </Text>
              {running ? (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  {progress}%
                </Text>
              ) : (
                <JobStatusBadge job={job} />
              )}
            </Group>
            {running && (
              <Progress
                value={progress}
                aria-label={`${getJobTitle(job)} progress`}
                size="sm"
                color="teal"
              />
            )}
            <Group
              justify="space-between"
              gap={4}
            >
              {running && (
                <Text
                  size="xs"
                  c="dimmed"
                >
                  Running
                </Text>
              )}
              {job.createdAt && (
                <Text
                  size="xs"
                  c="dimmed"
                >
                  Created {formatRelativeTime(job.createdAt)}
                </Text>
              )}
            </Group>
          </Link>
        );
      })}
    </div>
  );
}
