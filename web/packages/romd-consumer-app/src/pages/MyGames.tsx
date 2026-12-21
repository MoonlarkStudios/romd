import { Button, Group, Stack, Title } from '@mantine/core';
import type { RecentlyPlayedTitle } from '@romd/consumer-api-client';
import { IconBookmark, IconHistory } from '@tabler/icons-react';
import { Link } from 'react-router';
import { GamePreview } from '../components/discovery/GamePreview';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { TitleRail, TitleRailSkeleton } from '../components/library/TitleRail';
import { TitleLink } from '../components/navigation/TitleLink';
import { LibraryUnavailable } from '../components/status/LibraryUnavailable';
import { StatusState } from '../components/status/StatusState';
import { useCurrentLibrary } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRecentlyPlayed } from '../hooks/usePlayActivity';
import { usePlayLaterMembership, usePlayLaterTitles } from '../hooks/usePlayLater';
import { ConsumerLibraryUnavailableError } from '../services/libraryErrors';
import { playDay } from '../utils/playTime';
import classes from './MyGames.module.css';
import { PersonalSeries } from './PersonalSeries';

function RecentGames({ games }: { games: RecentlyPlayedTitle[] }) {
  const membership = usePlayLaterMembership([
    {
      items: games,
    },
  ]);
  return (
    <TitleRail
      title="Recently Played"
      titles={games}
      renderCard={(game, position) => {
        const day = playDay(game.lastPlayedAt);
        const system = game.system.compactLabel;
        return (
          <li className={`romd-poster ${classes.recent}`}>
            <TitleLink
              to={`/titles/${game.id}`}
              cardLinkRole="cover"
              aria-label={game.name}
              aria-description={`${system} · ${day}`}
              className={classes.link}
              data-controller-default
              data-controller-label={game.name}
              data-controller-system={system}
              data-controller-select="View game"
              data-controller-position={position}
            >
              <GamePreview
                variant="recent"
                game={game}
                metadata={
                  <>
                    {system}
                    <time dateTime={game.lastPlayedAt}>{day}</time>
                  </>
                }
              />
            </TitleLink>
            <div className="romd-poster-play-later">
              <PlayLaterButton
                compact
                title={game}
                membership={membership.get(game.id)}
              />
            </div>
          </li>
        );
      }}
    />
  );
}

export function MyGames() {
  useDocumentTitle('My Games');
  const library = useCurrentLibrary();
  const recent = useRecentlyPlayed(18, !!library.data);
  const later = usePlayLaterTitles(!!library.data);
  const games = recent.data ?? [];
  const saved = later.data?.pages[0]?.items ?? [];
  const loading = library.isLoading || recent.isLoading || later.isLoading;
  if (library.error instanceof ConsumerLibraryUnavailableError) return <LibraryUnavailable />;
  if (library.isError)
    return (
      <StatusState
        kind="error"
        message="Your library could not be loaded."
        onRetry={() => void library.refetch()}
      />
    );
  return (
    <Stack
      gap="md"
      className={`romd-home ${classes.page}`}
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Title
          order={1}
          className="romd-page-heading"
        >
          My Games
        </Title>
        <Group gap="xs">
          {!loading && !saved.length && !!games.length && !later.isError && (
            <Button
              component={Link}
              to="/play-later"
              variant="subtle"
              color="gray"
              radius="xl"
              aria-label="Play Later"
              className={classes.later}
            >
              <IconBookmark
                size={18}
                aria-hidden
              />
              <span className={classes.laterText}>Play Later</span>
            </Button>
          )}
          <Button
            component={Link}
            to="/activity"
            variant="default"
            radius="xl"
            leftSection={<IconHistory size={18} />}
          >
            Play history
          </Button>
        </Group>
      </Group>
      {loading && !games.length && !saved.length && (
        <StatusState
          kind="loading"
          label="Loading your games"
          skeleton={<TitleRailSkeleton />}
        />
      )}
      {recent.isError ? (
        <StatusState
          kind="error"
          message="Recently played games could not be loaded."
          onRetry={() => void recent.refetch()}
        />
      ) : (
        games.length > 0 && <RecentGames games={games} />
      )}
      {later.isError ? (
        <StatusState
          kind="error"
          message="Play Later could not be loaded."
          onRetry={() => void later.refetch()}
        />
      ) : (
        saved.length > 0 && (
          <TitleRail
            title="Play Later"
            titles={saved}
            seeAllTo="/play-later"
            seeAllLabel="See all"
          />
        )
      )}
      {!loading && !games.length && !saved.length && !recent.isError && !later.isError && (
        <div className={classes.empty}>
          <div
            aria-hidden
            className={classes.mark}
          >
            <span className="romd-brand-icon" />
          </div>
          <StatusState
            kind="empty"
            title="Make this space yours"
            message="Play a game or bookmark one for later. You’ll find it here."
            action={
              <Button
                component={Link}
                data-controller-default
                to="/library"
                size="md"
                radius="xl"
              >
                Browse games
              </Button>
            }
          />
        </div>
      )}
      {!recent.isError && games.length > 0 && <PersonalSeries recent={games} />}
    </Stack>
  );
}
