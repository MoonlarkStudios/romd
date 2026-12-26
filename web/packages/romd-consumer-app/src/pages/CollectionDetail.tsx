import { Button, Group, Stack, Title } from '@mantine/core';
import type { ConsumerCollectionTitle } from '@romd/consumer-api-client';
import { TextSkeleton } from '@romd/consumer-ui';
import { IconArrowRight, IconChevronRight, IconStack2 } from '@tabler/icons-react';
import { useEffect } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { GamePreview } from '../components/discovery/GamePreview';
import { SurpriseMe } from '../components/discovery/SurpriseMe';
import { useCoverPreview } from '../components/discovery/useCoverPreview';
import { ArtworkFallback } from '../components/library/ArtworkFallback';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { gameCount } from '../components/library/CollectionCards';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { TitleCardContext } from '../components/navigation/TitleCardContext';
import { TitleLink } from '../components/navigation/TitleLink';
import {
  collectionsSearch,
  DestinationNavigationName,
} from '../components/navigation/titleNavigation';
import { StatusState } from '../components/status/StatusState';
import { useCollectionDetail, useCollectionTitles } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRecentlyPlayed } from '../hooks/usePlayActivity';
import { usePlayLaterMembership } from '../hooks/usePlayLater';
import { seriesPosition } from '../utils/series';
import classes from './CollectionDetail.module.css';

function Poster({ game }: { game: ConsumerCollectionTitle }) {
  return (
    <ArtworkImage
      artwork={game.artwork}
      fullImagePosition="center"
      fallback={
        <ArtworkFallback
          name={game.name}
          fontSize={24}
        />
      }
      style={{
        height: '100%',
        width: '100%',
      }}
    />
  );
}

function Breadcrumbs() {
  const { state } = useLocation();
  const search = collectionsSearch(state);
  const cardReturn = state?.collectionCardReturn ?? state?.restoreTitleReturn?.collectionCardReturn;
  return (
    <nav
      aria-label="Breadcrumb"
      className={classes.crumbs}
    >
      <Link to="/">Home</Link>
      <IconChevronRight
        size={14}
        aria-hidden
      />
      <Link
        data-controller-back
        to={{
          pathname: '/collections',
          search,
        }}
        state={
          cardReturn
            ? {
                restoreCollectionList: true,
                restoreCollectionCard: cardReturn,
              }
            : undefined
        }
      >
        Collections
      </Link>
    </nav>
  );
}

export function CollectionDetail() {
  const { collectionId } = useParams();
  const detail = useCollectionDetail(collectionId);
  const collection = detail.data;
  useDocumentTitle(collection?.name);
  const query = useCollectionTitles(collectionId, {
    limit: 24,
  });
  const membership = usePlayLaterMembership(query.data?.pages);
  const games = query.data?.pages.flatMap((page) => page.items) ?? [];
  const first = games[0];
  const recent = useRecentlyPlayed(18, !!collection);
  const position = seriesPosition(
    games,
    recent.isError ? [] : (recent.data ?? []),
    query.hasNextPage,
  );
  const { last, next } = position ?? {};
  // Include the immediate successor when the last play sits at a page boundary.
  const { hasNextPage, isFetching, isError, fetchNextPage } = query;
  useEffect(() => {
    if (last && !next && hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [
    last,
    next,
    hasNextPage,
    isFetching,
    isError,
    fetchNextPage,
  ]);
  const { previewId, events } = useCoverPreview(collectionId ?? '');
  const preview = games.find((g) => g.id === previewId) ?? last ?? first;
  const total = collection?.itemCount ?? games.length;
  if (detail.isError || (!detail.isLoading && !collection))
    return (
      <Stack gap="xl">
        <Breadcrumbs />
        <StatusState
          kind="error"
          message="This collection could not be loaded."
          onRetry={() => void detail.refetch()}
          retrying={detail.isRefetching}
        />
      </Stack>
    );
  return (
    <DestinationNavigationName value={collection?.name ?? null}>
      <Stack gap="xl">
        <Breadcrumbs />
        <div className={classes.layout}>
          {collection ? (
            <section
              className={classes.intro}
              aria-labelledby="collection-name"
            >
              {preview && (
                <div aria-hidden>
                  <GamePreview
                    game={preview}
                    variant="series"
                  />
                </div>
              )}
              <div className={classes.copy}>
                <div className={`romd-eyebrow ${classes.count}`}>
                  <IconStack2
                    size={18}
                    aria-hidden
                  />
                  {gameCount(collection.itemCount ?? games.length)}
                  {collection.system && ` · ${collection.system.compactLabel}`}
                </div>
                <Title
                  id="collection-name"
                  order={1}
                  className="romd-page-heading"
                >
                  {collection.name}
                </Title>
                {collection.description && <p className="romd-body">{collection.description}</p>}
                {last && (
                  <div className={classes.visit}>
                    <TitleCardContext value={last}>
                      <TitleLink
                        to={`/titles/${last.id}`}
                        data-controller-default
                        data-controller-label={`Last played · ${last.name}`}
                        aria-label={`Last played ${last.name}`}
                        cardLinkRole="details"
                        data-controller-select="View game"
                      >
                        <span className="romd-eyebrow">Last played</span>
                        <span>{last.name}</span>
                        <IconChevronRight
                          size={16}
                          aria-hidden
                        />
                      </TitleLink>
                    </TitleCardContext>
                    {next && (
                      <TitleCardContext value={next}>
                        <TitleLink
                          to={`/titles/${next.id}`}
                          aria-label={`Next in order ${next.name}`}
                          cardLinkRole="details"
                          data-controller-select="View game"
                        >
                          <span className="romd-eyebrow">Next in order</span>
                          <span>{next.name}</span>
                          <IconChevronRight
                            size={16}
                            aria-hidden
                          />
                        </TitleLink>
                      </TitleCardContext>
                    )}
                  </div>
                )}
                {first && (
                  <Group
                    gap="xs"
                    className={classes.buttons}
                  >
                    {first.id !== last?.id && (
                      <TitleCardContext value={first}>
                        <Button
                          component={TitleLink}
                          aria-label="View first game"
                          to={`/titles/${first.id}`}
                          cardLinkRole="details"
                          variant="default"
                          className="romd-spotlight-details"
                          rightSection={<IconArrowRight size={17} />}
                          size="md"
                        >
                          First game
                        </Button>
                      </TitleCardContext>
                    )}
                    <SurpriseMe
                      games={games}
                      label={collection.name}
                      cursor={query.data?.pages.at(-1)?.nextCursor}
                      source={{
                        collectionId: collection.id,
                      }}
                    />
                  </Group>
                )}
              </div>
            </section>
          ) : (
            <Stack className="romd-loading-placeholder">
              <TextSkeleton
                typeRole="romd-page-heading"
                width="60%"
              />
              <TextSkeleton
                typeRole="romd-body"
                width="85%"
              />
            </Stack>
          )}
          <div className={classes.games}>
            {detail.isLoading || (!games.length && query.isLoading) ? (
              <StatusState
                kind="loading"
                label={detail.isLoading ? 'Loading shelf' : 'Loading games'}
                skeleton={<PosterGridSkeleton />}
              />
            ) : query.isError && !query.isFetchNextPageError ? (
              <StatusState
                kind="error"
                message="Collection titles could not be loaded."
                onRetry={() => void query.refetch()}
                retrying={query.isRefetching}
              />
            ) : !games.length ? (
              <StatusState
                kind="empty"
                title="This shelf is empty"
                message="No titles are listed in this collection."
              />
            ) : (
              <>
                <Title
                  className="romd-section-heading"
                  order={2}
                >
                  Play order
                </Title>
                <ol
                  {...events}
                  className={`romd-plain-list ${classes.list}`}
                >
                  {games.map((game, index) => (
                    <li
                      key={game.id}
                      className={classes.row}
                    >
                      <TitleCardContext value={game}>
                        <TitleLink
                          className={classes.game}
                          data-controller-default={(!last && index === 0) || undefined}
                          data-controller-label={game.name}
                          data-controller-system={game.system.compactLabel}
                          data-controller-position={`${index + 1} / ${total}`}
                          data-controller-select="View game"
                          to={`/titles/${game.id}`}
                        >
                          <span
                            className={`romd-eyebrow ${classes.number}`}
                            aria-hidden
                          >
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <div className={classes.poster}>
                            <Poster game={game} />
                          </div>
                          <div className={classes.text}>
                            <span className="romd-metadata">
                              {game.id === last?.id && (
                                <strong className={classes.last}>Last played · </strong>
                              )}
                              {game.system.compactLabel}
                              {game.releaseDate && ` · ${game.releaseDate.slice(0, 4)}`}
                            </span>
                            <span className="romd-card-title">{game.name}</span>
                          </div>
                        </TitleLink>
                      </TitleCardContext>
                      <PlayLaterButton
                        compact
                        title={game}
                        membership={membership.get(game.id)}
                      />
                    </li>
                  ))}
                </ol>
                {query.isFetchNextPageError ? (
                  <StatusState
                    kind="error"
                    message="More games could not be loaded."
                    onRetry={() => void query.fetchNextPage()}
                    retrying={query.isFetchingNextPage}
                  />
                ) : (
                  query.hasNextPage && (
                    <Group justify="center">
                      <Button
                        variant="light"
                        loading={query.isFetchingNextPage}
                        onClick={() => void query.fetchNextPage()}
                      >
                        Load more
                      </Button>
                    </Group>
                  )
                )}
              </>
            )}
          </div>
        </div>
      </Stack>
    </DestinationNavigationName>
  );
}
