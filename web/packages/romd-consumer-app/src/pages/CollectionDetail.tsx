import { Button, Group, SimpleGrid, Skeleton, Stack, Text, Title } from '@mantine/core';
import { TextSkeleton } from '@romd/consumer-ui';
import { IconArrowLeft, IconRefresh } from '@tabler/icons-react';
import { Link, useParams } from 'react-router';
import { PosterCard } from '../components/library/PosterCard';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { DestinationNavigationName } from '../components/navigation/titleNavigation';
import { StatusState } from '../components/status/StatusState';
import { useCollectionDetail, useCollectionTitles } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function CollectionDetail() {
  const { collectionId } = useParams();
  const collectionQuery = useCollectionDetail(collectionId);
  useDocumentTitle(collectionQuery.data?.name);
  const titlesQuery = useCollectionTitles(collectionId, {
    limit: 24,
  });

  const titles = titlesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  if (collectionQuery.isError || (!collectionQuery.isLoading && !collectionQuery.data)) {
    return (
      <Stack gap="var(--romd-page-gap)">
        <HomeBackButton />
        <StatusState
          kind="error"
          message="This collection could not be loaded."
          onRetry={() => void collectionQuery.refetch()}
          retrying={collectionQuery.isRefetching}
        />
      </Stack>
    );
  }

  return (
    <DestinationNavigationName value={collectionQuery.data?.name ?? null}>
      <Stack gap="var(--romd-page-gap)">
        <HomeBackButton />

        {collectionQuery.data ? (
          <Stack gap={4}>
            <Text className="romd-eyebrow">Shelf</Text>
            <Title
              order={1}
              className="romd-page-heading"
            >
              {collectionQuery.data.name}
            </Title>
            <Text
              size="sm"
              c="dimmed"
            >
              {collectionQuery.data.description ??
                collectionQuery.data.system?.name ??
                'Collection'}
            </Text>
          </Stack>
        ) : (
          <Stack
            gap={4}
            className="romd-loading-placeholder"
          >
            <TextSkeleton
              typeRole="romd-eyebrow"
              width="3rem"
            />
            <TextSkeleton
              typeRole="romd-page-heading"
              width="16rem"
            />
            <Text
              component="div"
              size="sm"
              className="romd-text-skeleton"
              aria-hidden
            >
              <Skeleton
                width="12rem"
                height="0.75em"
                radius="sm"
              />
            </Text>
          </Stack>
        )}

        {collectionQuery.isLoading || (titles.length === 0 && titlesQuery.isLoading) ? (
          <StatusState
            kind="loading"
            label={collectionQuery.isLoading ? 'Loading shelf' : 'Loading games'}
            skeleton={<PosterGridSkeleton />}
          />
        ) : titlesQuery.isError ? (
          <StatusState
            kind="error"
            message="Collection titles could not be loaded."
            onRetry={() => void titlesQuery.refetch()}
            retrying={titlesQuery.isRefetching}
          />
        ) : titles.length === 0 ? (
          <StatusState
            kind="empty"
            title="This shelf is empty"
            message="No titles are listed in this collection."
          />
        ) : (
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
              <PosterCard
                key={title.id}
                title={title}
                caption="below"
              />
            ))}
          </SimpleGrid>
        )}

        {titlesQuery.hasNextPage && (
          <Group justify="center">
            <Button
              leftSection={<IconRefresh size={16} />}
              onClick={() => titlesQuery.fetchNextPage()}
              loading={titlesQuery.isFetchingNextPage}
              variant="light"
            >
              Load more
            </Button>
          </Group>
        )}
      </Stack>
    </DestinationNavigationName>
  );
}

function HomeBackButton() {
  return (
    <Group>
      <Button
        variant="subtle"
        color="gray"
        leftSection={<IconArrowLeft size={16} />}
        component={Link}
        to="/"
      >
        Home
      </Button>
    </Group>
  );
}
