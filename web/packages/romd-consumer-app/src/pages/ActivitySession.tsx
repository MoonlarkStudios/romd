import { Button, Group, Stack, Title, VisuallyHidden } from '@mantine/core';
import { IconArrowLeft, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { GamePreview } from '../components/discovery/GamePreview';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { TitleLink } from '../components/navigation/TitleLink';
import { StatusState } from '../components/status/StatusState';
import { useTitleDetail } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useHistoryBack } from '../hooks/useHistoryBack';
import { usePlaySession } from '../hooks/usePlayActivity';
import { clockFormat, formatDuration, historyCard, playDay, playDevice } from '../utils/playTime';
import classes from './Activity.module.css';
import { type HistoryDeletion, HistoryDeletionDialog } from './HistoryDeletionDialog';

export function ActivitySession() {
  const { sessionId } = useParams();
  const goBack = useHistoryBack('/activity');
  const sessionQuery = usePlaySession(sessionId);
  const titleQuery = useTitleDetail(sessionQuery.data?.titleId);
  useDocumentTitle(titleQuery.data ? `Play session · ${titleQuery.data.name}` : 'Play session');
  const session = sessionQuery.data;

  if (sessionQuery.isLoading) {
    return <StatusState kind="loading" />;
  }

  if (sessionQuery.isError || !session) {
    return (
      <StatusState
        kind="error"
        message="This session does not exist or its title is no longer in your Library."
        onRetry={() => void sessionQuery.refetch()}
      />
    );
  }

  const game = historyCard(titleQuery.data);
  return (
    <Stack
      className={classes.detail}
      gap="lg"
    >
      <Button
        variant="subtle"
        color="gray"
        leftSection={<IconArrowLeft size={16} />}
        onClick={goBack}
        w="fit-content"
      >
        Back
      </Button>
      <div>
        <div className="romd-eyebrow">{playDay(session.startedAt)}</div>
        <Title
          order={1}
          className="romd-page-heading"
        >
          Play session{game && <VisuallyHidden> · {game.name}</VisuallyHidden>}
        </Title>
      </div>
      {game && (
        <div
          className={classes.scene}
          aria-hidden
        >
          <GamePreview
            game={game}
            variant="series"
          />
        </div>
      )}
      {titleQuery.isError && (
        <StatusState
          kind="error"
          message="Game details could not be loaded."
          onRetry={() => void titleQuery.refetch()}
        />
      )}
      <dl className={classes.facts}>
        <div>
          <dt>Time played</dt>
          <dd>{formatDuration(session.activeDurationSeconds)}</dd>
        </div>
        <div>
          <dt>Played on</dt>
          <dd>{playDevice(session.clientId)}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>
            <time dateTime={session.startedAt}>
              {clockFormat.format(new Date(session.startedAt))}
            </time>
          </dd>
        </div>
        <div>
          <dt>Ended</dt>
          <dd>
            {session.endedAt ? (
              <time dateTime={session.endedAt}>
                {playDay(session.endedAt) !== playDay(session.startedAt) &&
                  `${playDay(session.endedAt)} · `}
                {clockFormat.format(new Date(session.endedAt))}
              </time>
            ) : (
              'End not recorded'
            )}
          </dd>
        </div>
      </dl>
      <Group justify="space-between">
        {game && (
          <TitleCardContext value={game}>
            <Button
              component={TitleLink}
              data-controller-default
              to={`/titles/${session.titleId}`}
              size="md"
            >
              View game
            </Button>
          </TitleCardContext>
        )}
        <RemoveSession
          key={session.sessionId}
          sessionId={session.sessionId}
        />
      </Group>
    </Stack>
  );
}

// Changing session details must also discard the previous confirmation.
function RemoveSession({ sessionId }: { sessionId: string }) {
  const navigate = useNavigate();
  const [target, setTarget] = useState<HistoryDeletion | null>(null);
  return (
    <>
      <Button
        color="red"
        variant="light"
        leftSection={<IconTrash size={16} />}
        onClick={() =>
          setTarget({
            kind: 'session',
            sessionId,
          })
        }
        w="fit-content"
      >
        Delete session
      </Button>
      <HistoryDeletionDialog
        target={target}
        onClose={() => setTarget(null)}
        onDeleted={() =>
          void navigate('/activity', {
            replace: true,
          })
        }
      />
    </>
  );
}
