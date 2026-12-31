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
import { useMediaQuery } from '@mantine/hooks';
import type { LibraryPublicationAttempt, LibraryPublicationGame } from '@romd/admin-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { publicationOutcomeCopy } from '../../components/Jobs/jobTypeRegistry';
import { ApiClientError, useForceMaterializeLibrary } from '../../hooks/api/useLibraryManagement';
import { cachedDraftObservation } from '../../hooks/api/useLibraryPreview';
import { useLibraryPublicationReview } from '../../hooks/api/useLibraryPublication';
import { ExceptionReview } from './ExceptionReview';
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
  libraryName,
  action,
  blockedReason,
  close,
  accepted,
}: {
  libraryId: string;
  libraryName: string;
  action: string;
  blockedReason?: string;
  close: () => void;
  accepted: (jobId: string) => void;
}) {
  const compact = useMediaQuery('(max-width: 36em)');
  const client = useQueryClient();
  const [preview] = useState(() => cachedDraftObservation(client, libraryId));
  const [acknowledged, setAcknowledged] = useState<string>();
  const [confirmed, setConfirmed] = useState<string>();
  const review = useLibraryPublicationReview(libraryId);
  const publish = useForceMaterializeLibrary();
  const data =
    review.isSuccess && review.isFetchedAfterMount && review.fetchStatus === 'idle'
      ? review.data
      : undefined;
  const changed = !!preview && !!data?.observationId && preview !== data.observationId;
  const needsReview = changed && acknowledged !== data?.observationId;
  const needsConfirmation = !!data?.exceptionReviewId && confirmed !== data.exceptionReviewId;
  const conflict = publish.error instanceof ApiClientError && publish.error.status === 409;
  return (
    <Modal
      opened
      onClose={close}
      title="Review & publish"
      size="lg"
      fullScreen={compact}
      closeOnEscape={!publish.isPending}
      closeOnClickOutside={!publish.isPending}
      withCloseButton={!publish.isPending}
    >
      <Stack gap="md">
        <Text fw={650}>{libraryName}</Text>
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
              {data.publishedAt && data.addedGames === 0 && data.removedGames === 0
                ? 'No change to game access'
                : data.publishedAt
                  ? `${data.publishedGames.toLocaleString()} → ${data.projectedGames.toLocaleString()} owned games`
                  : `${data.projectedGames.toLocaleString()} owned ${data.projectedGames === 1 ? 'game' : 'games'} in the first publication`}
            </Text>
            <Group gap="xs">
              {data.addedGames > 0 && (
                <Badge
                  variant="light"
                  color="teal"
                >
                  {data.addedGames.toLocaleString()} added
                </Badge>
              )}
              {data.removedGames > 0 && (
                <Badge
                  variant="light"
                  color="orange"
                >
                  {data.removedGames.toLocaleString()} removed
                </Badge>
              )}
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
            <ExceptionReview
              publication
              exceptions={data.exceptions}
            />
            {data.exceptionReviewId && (
              <Checkbox
                label={`Allow these exceptions for everyone assigned to ${libraryName}`}
                checked={!needsConfirmation}
                onChange={(e) =>
                  setConfirmed(
                    e.currentTarget.checked ? (data.exceptionReviewId ?? undefined) : undefined,
                  )
                }
              />
            )}
            {!!data.shelfChanges?.length && (
              <Stack gap="xs">
                <Text fw={600}>Shelf changes</Text>
                <Stack
                  gap="xs"
                  mah={200}
                  style={{
                    overflowY: 'auto',
                  }}
                >
                  {data.shelfChanges.map((s) => (
                    <div key={s.collectionId}>
                      <Text
                        size="sm"
                        fw={500}
                      >
                        {s.name} · {s.change}
                      </Text>
                      <Text
                        size="sm"
                        c="dimmed"
                      >
                        {[
                          `${s.liveCount.toLocaleString()} → ${s.draftCount.toLocaleString()} ${s.draftCount === 1 ? 'game' : 'games'}`,
                          s.orderChanged && `Position ${s.livePosition} → ${s.draftPosition}`,
                          s.change === 'Added' && `Position ${s.draftPosition}`,
                          (s.featuredChanged || s.change === 'Added') &&
                            (s.draftFeatured ? 'Featured on Home' : 'Browsable shelf'),
                          s.change === 'Removed' && s.liveFeatured && 'Removed from Home',
                          s.contentChanged && 'Lineup changed',
                          s.detailsChanged && 'Details changed',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </div>
                  ))}
                </Stack>
              </Stack>
            )}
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
                setConfirmed(undefined);
                setAcknowledged(undefined);
                void review.refetch();
              }}
              loading={review.isFetching}
            >
              Check again
            </Button>
          ) : (
            <Button
              disabled={!!blockedReason || !data || needsReview || needsConfirmation}
              loading={publish.isPending}
              onClick={() => {
                if (data)
                  publish.mutate(
                    {
                      libraryId,
                      reviewedRevision: data.revision,
                      ...(data.exceptionReviewId
                        ? {
                            exceptionReviewId: data.exceptionReviewId,
                          }
                        : {}),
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
