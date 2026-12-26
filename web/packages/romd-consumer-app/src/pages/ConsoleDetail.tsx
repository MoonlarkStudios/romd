import { Button, Group, SimpleGrid, Skeleton, Stack, Text, Title } from '@mantine/core';
import type { ConsumerPlatformDetail } from '@romd/consumer-api-client';
import { TextSkeleton } from '@romd/consumer-ui';
import { IconArrowDown, IconArrowLeft } from '@tabler/icons-react';
import { Link, useLocation, useParams } from 'react-router';
import { PosterCard } from '../components/library/PosterCard';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { readConsoleCardReturn } from '../components/navigation/directoryNavigation';
import { focusControl } from '../components/navigation/spatialNavigation';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { DestinationNavigationName } from '../components/navigation/titleNavigation';
import { StatusState } from '../components/status/StatusState';
import { useCatalogSearch, usePlatformDetail } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ConsoleLogo, useAvailableArtwork } from './ConsoleArtwork';
import { ConsoleCard } from './ConsoleCard';
import classes from './Consoles.module.css';

function ConsoleHeader({ system }: { system: ConsumerPlatformDetail }) {
  const controller = useAvailableArtwork(system.controllerArtwork);
  const generation = system.hardware?.generation;
  const facts = [
    system.manufacturer,
    system.hardware?.releaseYear,
    generation != null ? `Generation ${generation}` : null,
  ].filter((value) => value != null && value !== '');

  return (
    <header className={classes.header}>
      <div className={classes.headerCopy}>
        <div className={classes.headerIdentity}>
          {controller.src && <ConsoleLogo icon={system.icon} />}
          <Title
            order={1}
            className="romd-page-heading"
          >
            {system.name}
          </Title>
          {facts.length > 0 && <p className="romd-metadata">{facts.join(' · ')}</p>}
        </div>
        {system.description && (
          <p className={`romd-body ${classes.description}`}>{system.description}</p>
        )}
      </div>
      <div className={`${classes.artwork} ${classes.headerArtwork}`}>
        {controller.src ? (
          <img
            {...controller}
            alt={`${system.name} controller illustration`}
            decoding="async"
            className={classes.portrait}
          />
        ) : (
          <ConsoleLogo
            icon={system.icon}
            fallback
          />
        )}
      </div>
    </header>
  );
}

function ConsoleHeaderSkeleton() {
  return (
    <div
      className={`${classes.header} romd-loading-placeholder`}
      aria-hidden
    >
      <div className={classes.headerCopy}>
        <div className={classes.headerIdentity}>
          <TextSkeleton
            typeRole="romd-page-heading"
            width="18rem"
          />
          <TextSkeleton
            typeRole="romd-metadata"
            width="14rem"
          />
        </div>
        <Stack
          gap={0}
          className={classes.description}
        >
          <TextSkeleton
            typeRole="romd-body"
            width="36rem"
          />
          <TextSkeleton
            typeRole="romd-body"
            width="30rem"
          />
        </Stack>
      </div>
      <div className={`${classes.artwork} ${classes.headerArtwork}`}>
        <Skeleton
          height="100%"
          radius={0}
        />
      </div>
    </div>
  );
}

export function ConsoleDetail() {
  const { systemKey } = useParams();
  const location = useLocation();
  const cardReturn = readConsoleCardReturn(
    location.state?.consoleCardReturn ?? location.state?.restoreTitleReturn?.consoleCardReturn,
  );
  const detail = usePlatformDetail(systemKey);
  const system = detail.data;
  useDocumentTitle(system?.name);
  const games = useCatalogSearch(
    {
      systemKey: system?.key,
    },
    {
      enabled: !!system,
    },
  );
  const titles = games.data?.pages.flatMap((page) => page.items) ?? [];
  const eraPeers = system?.eraPeers ?? [];
  const waitingForGames = detail.isLoading || games.isLoading;

  return (
    <Stack gap="var(--romd-page-gap)">
      <Group>
        <Button
          component={Link}
          data-controller-back
          data-controller-default={(!waitingForGames && !titles.length) || undefined}
          to={{
            pathname: '/systems',
            search: cardReturn?.search,
          }}
          state={{
            restoreConsoleList: true,
            restoreConsoleCard: cardReturn,
          }}
          variant="subtle"
          color="gray"
          leftSection={<IconArrowLeft size={16} />}
        >
          Consoles
        </Button>
        {(waitingForGames || titles.length > 0) && (
          <Button
            data-controller-default
            data-controller-jump
            data-controller-loading={waitingForGames || undefined}
            aria-controls="console-games"
            variant="light"
            radius="xl"
            rightSection={
              <IconArrowDown
                size={16}
                aria-hidden
              />
            }
            disabled={!titles.length}
            onClick={() =>
              focusControl(
                document.querySelector<HTMLElement>('#console-games [data-title-card-link]') ??
                  undefined,
              )
            }
          >
            Browse games
          </Button>
        )}
      </Group>
      {detail.isError ? (
        <StatusState
          kind="error"
          message="This console could not be loaded."
          onRetry={() => void detail.refetch()}
          retrying={detail.isRefetching}
        />
      ) : !detail.isLoading && !system ? (
        <StatusState
          kind="empty"
          title="Console unavailable"
          message="There are no games for this console in your library."
        />
      ) : (
        <DestinationNavigationName value={system?.shortName ?? null}>
          {system ? <ConsoleHeader system={system} /> : <ConsoleHeaderSkeleton />}
          <Stack
            component="section"
            gap="lg"
            id="console-games"
            aria-labelledby="console-games-heading"
          >
            <Group
              gap="sm"
              align="baseline"
            >
              <Title
                order={2}
                id="console-games-heading"
              >
                Games
              </Title>
              {system && (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  {system.titleCount}
                </Text>
              )}
            </Group>
            {titles.length > 0 && (
              <SimpleGrid
                component="ul"
                className="romd-plain-list"
                cols={{
                  base: 2,
                  xs: 3,
                  md: 4,
                  xl: 6,
                }}
                spacing="lg"
              >
                {titles.map((title) => (
                  <TitleCardContext
                    key={title.id}
                    value={title}
                  >
                    <PosterCard
                      title={title}
                      caption="below"
                      showSystem={false}
                    />
                  </TitleCardContext>
                ))}
              </SimpleGrid>
            )}
            {(detail.isLoading || games.isLoading) && (
              <StatusState
                kind="loading"
                label={detail.isLoading ? 'Loading console' : 'Loading games'}
                skeleton={<PosterGridSkeleton showSystem={false} />}
              />
            )}
            {games.isError && !games.isFetchNextPageError && (
              <StatusState
                kind="error"
                message="Games for this console could not be loaded."
                onRetry={() => void games.refetch()}
                retrying={games.isRefetching}
              />
            )}
            {games.isSuccess && titles.length === 0 && (
              <StatusState
                kind="empty"
                title="No games available"
              />
            )}
            {games.hasNextPage && (
              <Group justify="center">
                <Button
                  variant="light"
                  onClick={() => void games.fetchNextPage()}
                  loading={games.isFetchingNextPage}
                >
                  {games.isFetchNextPageError ? 'Retry loading games' : 'Load more games'}
                </Button>
              </Group>
            )}
          </Stack>
          {eraPeers.length > 0 && (
            <Stack
              component="section"
              gap="md"
              aria-labelledby="console-era-peers"
            >
              <Title
                order={2}
                id="console-era-peers"
              >
                Also from this era
              </Title>
              <SimpleGrid
                component="ul"
                className="romd-plain-list"
                cols={{
                  base: 1,
                  xs: 2,
                  lg: 3,
                }}
                spacing="lg"
              >
                {eraPeers.map((peer) => (
                  <ConsoleCard
                    key={peer.key}
                    system={peer}
                    headingLevel={3}
                    variant="era"
                  />
                ))}
              </SimpleGrid>
            </Stack>
          )}
        </DestinationNavigationName>
      )}
    </Stack>
  );
}
