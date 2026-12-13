import { ActionIcon, Button, Group, Menu, Stack, Text, Title } from '@mantine/core';
import type { PlaySession } from '@romd/consumer-api-client';
import { IconArrowLeft, IconChevronDown, IconClock, IconDots } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ArtworkFallback } from '../components/library/ArtworkFallback';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { TitleLink } from '../components/navigation/TitleLink';
import { StatusState } from '../components/status/StatusState';
import { useTitleDetail } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { usePlaySessions } from '../hooks/usePlayActivity';
import { clockFormat, historyCard, historyDays, playDevice, recordedTime } from '../utils/playTime';
import classes from './Activity.module.css';
import { type HistoryDeletion, HistoryDeletionDialog } from './HistoryDeletionDialog';

export function Activity() {
  useDocumentTitle('Play history');
  const sessionsQuery = usePlaySessions();
  const [pendingDeletion, requestDeletion] = useState<HistoryDeletion | null>(null);
  const sessions = sessionsQuery.data?.pages.flatMap((page) => page.items) ?? [];

  const days = historyDays(sessions);
  if (sessionsQuery.isLoading) return <StatusState kind="loading" />;
  if (sessionsQuery.isError && !sessionsQuery.data) {
    return (
      <StatusState
        kind="error"
        message="Your play history could not be loaded."
        onRetry={() => void sessionsQuery.refetch()}
      />
    );
  }

  return (
    <Stack
      gap="lg"
      className={classes.page}
    >
      <Link
        to="/my-games"
        className={classes.back}
      >
        <IconArrowLeft size={16} />
        My Games
      </Link>
      <Group
        justify="space-between"
        gap="xs"
      >
        <Title
          order={1}
          className="romd-page-heading"
        >
          Play history
        </Title>
        {sessions.length > 0 && (
          <Menu position="bottom-end">
            <Menu.Target>
              <Button
                variant="default"
                rightSection={<IconDots size={16} />}
              >
                Manage history
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item
                color="red"
                onClick={() =>
                  requestDeletion({
                    kind: 'all',
                  })
                }
              >
                Clear all history
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>

      {sessions.length === 0 ? (
        <StatusState
          kind="empty"
          title="Your next game starts here"
          message="Once you start playing, your games and sessions will appear here."
          action={
            <Button
              component={Link}
              to="/library"
              variant="light"
            >
              Browse games
            </Button>
          }
        />
      ) : (
        <>
          <section
            aria-label="Play history"
            className={classes.timeline}
          >
            {Array.from(days, ([day, entries]) => (
              <section
                key={day}
                className={classes.day}
              >
                <Title
                  order={2}
                  className="romd-section-heading"
                >
                  {day}
                </Title>
                <ul className="romd-plain-list">
                  {Array.from(entries, ([titleId, group]) => (
                    <GameSessions
                      key={titleId}
                      entries={group}
                      requestDeletion={requestDeletion}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </section>
          <Group justify="space-between">
            <Text
              size="sm"
              c="dimmed"
            >
              {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}
              {sessionsQuery.hasNextPage ? ' loaded' : ''}
            </Text>
            {sessionsQuery.hasNextPage && (
              <Button
                variant="subtle"
                loading={sessionsQuery.isFetchingNextPage}
                onClick={() => void sessionsQuery.fetchNextPage()}
              >
                Load older sessions
              </Button>
            )}
          </Group>
          {sessionsQuery.isError && (
            <StatusState
              kind="error"
              message="More history could not be loaded."
              onRetry={() => void sessionsQuery.fetchNextPage()}
              retrying={sessionsQuery.isFetchingNextPage}
            />
          )}
        </>
      )}

      <HistoryDeletionDialog
        target={pendingDeletion}
        onClose={() => requestDeletion(null)}
      />
    </Stack>
  );
}

function GameSessions({
  entries,
  requestDeletion,
}: {
  entries: PlaySession[];
  requestDeletion: (target: HistoryDeletion) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const disclosureId = useId();
  const session = entries[0];
  const title = useTitleDetail(session.titleId);
  const game = historyCard(title.data);
  const name = game?.name ?? (title.isLoading ? 'Loading game…' : 'Game unavailable');
  const multiple = entries.length > 1;
  const device = Array.from(new Set(entries.map((entry) => playDevice(entry.clientId)))).join(
    ' · ',
  );
  const time = recordedTime(entries);
  function options(entry: PlaySession) {
    return (
      <SessionMenu
        session={entry}
        name={multiple ? `${name} at ${clockFormat.format(new Date(entry.startedAt))}` : name}
        onDelete={() =>
          requestDeletion({
            kind: 'session',
            sessionId: entry.sessionId,
          })
        }
      />
    );
  }
  return (
    <li
      className={classes.group}
      data-navigation-entry={session.sessionId}
    >
      <div className={classes.row}>
        <TitleCardContext value={game}>
          <TitleLink
            className={classes.entry}
            aria-label={name}
            aria-description={`${game?.system.name ?? ''} · ${device} · ${time}`}
            to={`/titles/${session.titleId}`}
            data-controller-default
            data-controller-label={name}
            data-controller-select="View game"
            data-controller-system={game?.system.compactLabel}
          >
            <div className={classes.cover}>
              <ArtworkImage
                artwork={game?.artwork}
                style={{
                  height: '100%',
                }}
                fullImagePosition="center"
                fallback={
                  <ArtworkFallback
                    name={name}
                    fontSize={20}
                  />
                }
              />
            </div>
            <div className={classes.copy}>
              <span className="romd-card-title">{name}</span>
              <div className={`romd-metadata ${classes.meta}`}>
                {game && <span>{game.system.compactLabel}</span>}
                <span>{device}</span>
                {!multiple && (
                  <time dateTime={session.startedAt}>
                    {clockFormat.format(new Date(session.startedAt))}
                  </time>
                )}
              </div>
            </div>
            <div className={classes.duration}>
              <span>
                <IconClock
                  size={16}
                  aria-hidden
                />
                {time}
              </span>
              {!multiple && !session.endedAt && session.activeDurationSeconds != null && (
                <span className="romd-metadata">End not recorded</span>
              )}
            </div>
          </TitleLink>
        </TitleCardContext>
        {title.isError && (
          <Button
            variant="subtle"
            size="compact-xs"
            onClick={() => void title.refetch()}
          >
            Retry game details
          </Button>
        )}

        {multiple ? (
          <Button
            variant="subtle"
            color="gray"
            className={classes.toggle}
            aria-expanded={expanded}
            aria-controls={disclosureId}
            rightSection={
              <IconChevronDown
                size={16}
                aria-hidden
              />
            }
            onClick={() => setExpanded((current) => !current)}
          >
            {entries.length} sessions
          </Button>
        ) : (
          options(session)
        )}
      </div>
      {multiple && (
        <ol
          id={disclosureId}
          hidden={!expanded}
          className={`romd-plain-list ${classes.sessions}`}
        >
          {expanded &&
            entries.map((entry) => (
              <li key={entry.sessionId}>
                <time dateTime={entry.startedAt}>
                  {clockFormat.format(new Date(entry.startedAt))}
                </time>
                <span className="romd-metadata">{playDevice(entry.clientId)}</span>
                <span>
                  {recordedTime([
                    entry,
                  ])}
                  {!entry.endedAt && entry.activeDurationSeconds != null && ' · End not recorded'}
                </span>
                {options(entry)}
              </li>
            ))}
        </ol>
      )}
    </li>
  );
}

function SessionMenu({
  name,
  session,
  onDelete,
}: {
  name: string;
  session: PlaySession;
  onDelete: () => void;
}) {
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="lg"
          aria-label={`Session options for ${name}`}
        >
          <IconDots size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          component={Link}
          to={`/activity/sessions/${session.sessionId}`}
        >
          Session details
        </Menu.Item>
        <Menu.Item
          color="red"
          onClick={onDelete}
        >
          Remove from history
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
