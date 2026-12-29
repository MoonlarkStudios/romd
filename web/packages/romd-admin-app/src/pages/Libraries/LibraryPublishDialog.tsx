import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  List,
  Modal,
  Skeleton,
  Stack,
  Text,
} from '@mantine/core';
import type { LibraryPublicationAttempt, LibraryPublicationGame } from '@romd/admin-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { publicationOutcomeCopy } from '../../components/Jobs/jobTypeRegistry';
import { ApiClientError, useForceMaterializeLibrary } from '../../hooks/api/useLibraryManagement';
import { cachedDraftObservation } from '../../hooks/api/useLibraryPreview';
import { useLibraryPublicationReview } from '../../hooks/api/useLibraryPublication';
import { exclusionReasons } from './libraryEvaluation';

export function LibraryPublicationProgress({
  attempt,
}: {
  attempt?:
    | (Pick<LibraryPublicationAttempt, 'jobId' | 'phase' | 'isTerminal'> & {
        outcome?: string | null;
      })
    | null;
}) {
  if (!attempt) return null;
  const active = !attempt.isTerminal;
  const label = active
    ? attempt.phase === 'Materializing'
      ? 'Publishing library'
      : 'Publication queued'
    : attempt.phase === 'Completed'
      ? 'Published'
      : attempt.phase;
  return (
    <Alert
      color={active ? 'blue' : attempt.phase === 'Failed' ? 'red' : 'gray'}
      role="status"
      mb="lg"
    >
      <Group
        justify="space-between"
        align="center"
      >
        <div>
          <Text
            fw={600}
            size="sm"
          >
            {label}
          </Text>
          {!active && (
            <Text size="sm">{publicationOutcomeCopy(attempt.phase, attempt.outcome)}</Text>
          )}
        </div>
        <Button
          component={Link}
          to={`/jobs/${attempt.jobId}`}
          variant="light"
          size="compact-sm"
        >
          View publication job
        </Button>
      </Group>
    </Alert>
  );
}

function Examples({ title, games }: { title: string; games: LibraryPublicationGame[] }) {
  if (!games.length) return null;
  return (
    <div>
      <Text
        size="sm"
        fw={600}
      >
        {title}
      </Text>
      <List size="sm">
        {games.map((game) => (
          <List.Item key={game.id}>
            {game.name}
            {game.reason && exclusionReasons[game.reason]
              ? ` · ${exclusionReasons[game.reason]}`
              : ''}
          </List.Item>
        ))}
      </List>
    </div>
  );
}

export function LibraryPublishDialog({
  libraryId,
  usesLiveRules,
  action,
  blockedReason,
  close,
  accepted,
}: {
  libraryId: string;
  usesLiveRules: boolean;
  action: string;
  blockedReason?: string;
  close: () => void;
  accepted: (jobId: string) => void;
}) {
  const client = useQueryClient();
  const [preview] = useState(() => cachedDraftObservation(client, libraryId));
  const [acknowledged, setAcknowledged] = useState<string>();
  const review = useLibraryPublicationReview(libraryId);
  const publish = useForceMaterializeLibrary();
  const data =
    review.isSuccess && review.isFetchedAfterMount && review.fetchStatus === 'idle'
      ? review.data
      : undefined;
  const changed = !!preview && !!data?.observationId && preview !== data.observationId;
  const needsReview = changed && acknowledged !== data?.observationId;
  const conflict = publish.error instanceof ApiClientError && publish.error.status === 409;
  return (
    <Modal
      opened
      onClose={close}
      title="Review publication"
      size="lg"
      closeOnEscape={!publish.isPending}
      closeOnClickOutside={!publish.isPending}
      withCloseButton={!publish.isPending}
    >
      <Stack gap="md">
        {usesLiveRules && (
          <Alert
            color="blue"
            title="Live rules"
          >
            This review includes saved changes from Live rules sources, even if they are
            unpublished. Publishing here only updates this library.
          </Alert>
        )}
        {review.isPaused && (
          <Text role="status">Waiting for a connection to check publication changes.</Text>
        )}
        {review.isFetching && (
          <Skeleton
            h={150}
            aria-label="Checking publication changes"
          />
        )}
        {review.isError && <Alert color="red">{review.error.message}</Alert>}
        {data && (
          <>
            {changed && (
              <Alert
                color="yellow"
                title="The audience changed since preview"
              >
                Check the new figures and shelf warnings below before publishing.
              </Alert>
            )}
            <Text
              size="sm"
              c="dimmed"
            >
              Checked {new Date(data.checkedAt).toLocaleString()}
            </Text>
            <Text fw={650}>
              {data.publishedAt
                ? `${data.publishedGames} → ${data.projectedGames} owned games`
                : `${data.projectedGames} owned games in the first publication`}
            </Text>
            <Group gap="xs">
              <Badge
                variant="light"
                color="teal"
              >
                {data.addedGames} added
              </Badge>
              <Badge
                variant="light"
                color="orange"
              >
                {data.removedGames} removed
              </Badge>
              <Badge
                variant="light"
                color="gray"
              >
                {data.assignedAccounts} assigned{' '}
                {data.assignedAccounts === 1 ? 'account' : 'accounts'}
              </Badge>
            </Group>
            <Examples
              title={
                data.removedGames > data.removedExamples.length
                  ? 'Examples of games removed'
                  : 'Games removed'
              }
              games={data.removedExamples}
            />
            <Examples
              title={
                data.addedGames > data.addedExamples.length
                  ? 'Examples of games added'
                  : 'Games added'
              }
              games={data.addedExamples}
            />
            {data.shelvesEmptied > 0 && (
              <Text size="sm">
                {data.shelvesEmptied} {data.shelvesEmptied === 1 ? 'shelf' : 'shelves'} would become
                empty with the current attachments. {data.shelvesEmptiedExamples.join(', ')}
              </Text>
            )}
            {changed && (
              <Checkbox
                label="I’ve reviewed the updated impact"
                checked={!needsReview}
                onChange={(event) =>
                  setAcknowledged(event.currentTarget.checked ? data.observationId : undefined)
                }
              />
            )}
            {data.publishedAt && (
              <Text
                size="xs"
                c="dimmed"
              >
                Last published {new Date(data.publishedAt).toLocaleString()}
              </Text>
            )}
          </>
        )}
        {blockedReason && !publish.isPending && <Alert color="yellow">{blockedReason}</Alert>}
        {publish.isError && <Alert color="red">{publish.error.message}</Alert>}
        <Group justify="end">
          <Button
            variant="default"
            onClick={close}
            disabled={publish.isPending}
          >
            Cancel
          </Button>
          {review.isError || conflict ? (
            <Button
              onClick={() => {
                publish.reset();
                setAcknowledged(undefined);
                void review.refetch();
              }}
              loading={review.isFetching}
            >
              Check again
            </Button>
          ) : (
            <Button
              disabled={!!blockedReason || !data || needsReview}
              loading={publish.isPending}
              onClick={() => {
                if (data)
                  publish.mutate(
                    {
                      libraryId,
                      reviewedRevision: data.revision,
                    },
                    {
                      onSuccess: (result) => accepted(result.jobId),
                    },
                  );
              }}
            >
              {action}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
